#!/usr/bin/env bash
# End-to-end test of bsty-ord's wallet against a private GlobalBoost Core regtest chain.
#
#   scripts/regtest-e2e.sh path/to/bsty-ord [path/to/globalboostd]
#
# Starts globalboostd -regtest and a bsty-ord server, then uses the wallet to:
# create a wallet, fund it, inscribe a text file, deploy and mint a BRC-20
# token, and send the inscription to another address. Each step is checked
# against the indexer's JSON API. Exits non-zero on the first failure.
set -euo pipefail

ORD=$(realpath "${1:?usage: regtest-e2e.sh path/to/bsty-ord [path/to/globalboostd]}")
GBD=${2:-$(command -v globalboostd || true)}
[ -x "$GBD" ] || { echo "globalboostd not found"; exit 1; }

WORK=$(mktemp -d)
RPC_PORT=18225
HTTP_PORT=18080
USER=e2e
PASS=e2e-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
ORD_URL="http://127.0.0.1:$HTTP_PORT"

cleanup() {
  [ -n "${ORD_PID:-}" ] && kill "$ORD_PID" 2>/dev/null || true
  rpc stop >/dev/null 2>&1 || true
  sleep 2
  if [ "${KEEP:-}" != 1 ]; then rm -rf "$WORK"; else echo "kept $WORK"; fi
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*"; [ -f "$WORK/ord.log" ] && tail -40 "$WORK/ord.log"; exit 1; }

rpc() {
  local method=$1; shift
  local params
  params=$(printf '%s\n' "$@" | jq -sc '.')
  [ $# -eq 0 ] && params='[]'
  curl -s --user "$USER:$PASS" -H 'content-type: application/json' \
    --data "{\"jsonrpc\":\"1.0\",\"id\":1,\"method\":\"$method\",\"params\":$params}" \
    "http://127.0.0.1:$RPC_PORT/" | jq -e -c '.result' || { echo "rpc $method failed" >&2; return 1; }
}

ord() {
  "$ORD" --regtest --data-dir "$WORK/ord" \
    --bitcoin-rpc-url "http://127.0.0.1:$RPC_PORT" \
    --bitcoin-rpc-username "$USER" --bitcoin-rpc-password "$PASS" "$@"
}

wallet() { ord wallet --server-url "$ORD_URL" "$@"; }

api() { curl -fsS -H 'Accept: application/json' "$ORD_URL$1"; }

mine() { rpc generatetoaddress "$1" "\"$MINER\"" >/dev/null; wait_index; }

wait_index() {
  local want got
  # bsty-ord's /blockcount is the number of blocks (height + 1).
  want=$(( $(rpc getblockcount) + 1 ))
  for _ in $(seq 1 120); do
    got=$(api /blockcount 2>/dev/null || echo -1)
    [ "$got" = "$want" ] && return 0
    sleep 1
  done
  fail "indexer stuck at $got, node at $want"
}

step "start globalboostd -regtest"
mkdir -p "$WORK/node" "$WORK/ord"
cat > "$WORK/node/globalboost.conf" <<EOF
regtest=1
server=1
txindex=1
fallbackfee=0.0001
[regtest]
rpcport=$RPC_PORT
rpcuser=$USER
rpcpassword=$PASS
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
listen=0
EOF
"$GBD" -datadir="$WORK/node" -conf="$WORK/node/globalboost.conf" -daemon
for _ in $(seq 1 60); do rpc getblockcount >/dev/null 2>&1 && break; sleep 1; done
rpc getnetworkinfo | jq -c '{version, subversion}'

step "fund a throwaway miner wallet"
rpc createwallet '"miner"' >/dev/null
MINER=$(curl -s --user "$USER:$PASS" -H 'content-type: application/json' \
  --data '{"jsonrpc":"1.0","id":1,"method":"getnewaddress","params":["","bech32"]}' \
  "http://127.0.0.1:$RPC_PORT/wallet/miner" | jq -r .result)
echo "miner address $MINER"

step "start bsty-ord server"
ord --index-addresses --index-runes server --http-port "$HTTP_PORT" > "$WORK/ord.log" 2>&1 &
ORD_PID=$!
for _ in $(seq 1 60); do api /blockcount >/dev/null 2>&1 && break; sleep 1; done
api /status | jq -c '{chain, address_index, rune_index}'

step "create the inscriptions wallet"
wallet create | jq -e '.mnemonic | split(" ") | length == 12' >/dev/null || fail "no 12-word mnemonic"
ADDR=$(wallet receive | jq -r '.addresses[0]')
echo "receive address $ADDR"
[[ "$ADDR" == gbrt1p* ]] || fail "receive address is not taproot: $ADDR"

step "fund it"
rpc generatetoaddress 10 "\"$ADDR\"" >/dev/null
mine 101
wallet balance | tee "$WORK/balance.json"
jq -e '.cardinal > 0' "$WORK/balance.json" >/dev/null || fail "wallet has no spendable balance"

step "inscribe a text file"
echo "Hello from BSTY regtest" > "$WORK/hello.txt"
wallet inscribe --fee-rate 2 --file "$WORK/hello.txt" | tee "$WORK/inscribe.json"
ID=$(jq -r '.inscriptions[0].id' "$WORK/inscribe.json")
mine 1
api "/inscription/$ID" | tee "$WORK/inscription.json" | jq -c '{id, number, content_type, address}'
jq -e --arg id "$ID" '.id == $id' "$WORK/inscription.json" >/dev/null || fail "inscription $ID not indexed"
api "/content/$ID" | grep -q "Hello from BSTY regtest" || fail "content does not match"
wallet inscriptions | jq -e --arg id "$ID" 'map(.inscription) | index($id) != null' >/dev/null \
  || fail "wallet does not list $ID"

step "deploy and mint a BRC-20 token"
printf '{"p":"brc-20","op":"deploy","tick":"e2et","max":"21000","lim":"1000"}' > "$WORK/deploy.txt"
wallet inscribe --fee-rate 2 --file "$WORK/deploy.txt" > /dev/null
mine 1
printf '{"p":"brc-20","op":"mint","tick":"e2et","amt":"1000"}' > "$WORK/mint.txt"
wallet inscribe --fee-rate 2 --file "$WORK/mint.txt" > /dev/null
mine 1
api /brc20/ticker/e2et | tee "$WORK/ticker.json" | jq -c '{tick, max, minted, mints, holders}'
jq -e '.mints == 1 and .holders == 1' "$WORK/ticker.json" >/dev/null || fail "BRC-20 mint not indexed"

step "send the inscription to another address"
DEST=$(curl -s --user "$USER:$PASS" -H 'content-type: application/json' \
  --data '{"jsonrpc":"1.0","id":1,"method":"getnewaddress","params":["","bech32m"]}' \
  "http://127.0.0.1:$RPC_PORT/wallet/miner" | jq -r .result)
wallet send --fee-rate 2 "$DEST" "$ID" | tee "$WORK/send.json"
mine 1
api "/inscription/$ID" | jq -e --arg a "$DEST" '.address == $a' >/dev/null \
  || fail "inscription did not move to $DEST"
wallet inscriptions | jq -e --arg id "$ID" 'map(.inscription) | index($id) == null' >/dev/null \
  || fail "wallet still lists the sent inscription"

step "spending BSTY does not spend inscriptions"
BEFORE=$(wallet inscriptions | jq length)
wallet send --fee-rate 2 "$DEST" 1btc > /dev/null
mine 1
AFTER=$(wallet inscriptions | jq length)
[ "$BEFORE" = "$AFTER" ] || fail "an inscription was spent as fees ($BEFORE -> $AFTER)"

step "light-wallet API (site server) against the real node"
SITE_PORT=18090
ORD_URL="$ORD_URL" NODE_RPC_URL="http://127.0.0.1:$RPC_PORT" RPC_USER="$USER" RPC_PASSWORD="$PASS" \
  WALLET_API_START=1 SITE_PORT=$SITE_PORT DATA_DIR="$WORK/site" SYNC_SECONDS=5 \
  python3 "$(dirname "$0")/../site/server.py" > "$WORK/site.log" 2>&1 &
SITE_PID=$!
WAPI="http://127.0.0.1:$SITE_PORT/api/wallet"
TIP=$(rpc getblockcount)
for _ in $(seq 1 120); do
  [ "$(curl -fsS "$WAPI/info" 2>/dev/null | jq -r .indexed)" = "$TIP" ] && break; sleep 1
done
curl -fsS "$WAPI/info" | tee "$WORK/winfo.json" | jq -c '{tip, historyFrom, indexed, fees}'
jq -e --argjson t "$TIP" '.indexed == $t' "$WORK/winfo.json" >/dev/null || { tail -20 "$WORK/site.log"; fail "wallet API did not index to the tip"; }
curl -fsS -X POST -H 'content-type: application/json' --data "{\"addresses\":[\"$ADDR\",\"$DEST\"]}" "$WAPI/utxos" > "$WORK/wutxos.json"
jq -c '[.utxos[] | {value, inscriptions: (.inscriptions|length), confirmations}]' "$WORK/wutxos.json"
jq -e '[.utxos[] | select(.inscriptions != null and (.inscriptions|length) > 0)] | length >= 1' "$WORK/wutxos.json" >/dev/null \
  || fail "wallet API did not flag the inscription output at $DEST"
curl -fsS -X POST -H 'content-type: application/json' --data "{\"addresses\":[\"$ADDR\",\"$DEST\"]}" "$WAPI/history" > "$WORK/whist.json"
jq -e '.txs | length >= 3' "$WORK/whist.json" >/dev/null || fail "wallet API history is too short"
jq -c '.txs[:4][] | {txid: .txid[0:12], delta, confirmations}' "$WORK/whist.json"
RAW=$(curl -s --user "$USER:$PASS" -H 'content-type: application/json' \
  --data "{\"jsonrpc\":\"1.0\",\"id\":1,\"method\":\"createrawtransaction\",\"params\":[[],[{\"$DEST\":0.001}]]}" \
  "http://127.0.0.1:$RPC_PORT/" | jq -r .result)
curl -s -X POST -H 'content-type: application/json' --data "{\"hex\":\"$RAW\"}" "$WAPI/broadcast" | tee "$WORK/wbc.json"; echo
jq -e '.error | test("rejected")' "$WORK/wbc.json" >/dev/null || fail "an unsigned transaction was not rejected"
kill "$SITE_PID" 2>/dev/null || true

printf '\nPASS: regtest end-to-end (inscribe, BRC-20 deploy and mint, send, coin control, light-wallet API)\n'
