#!/usr/bin/env bash
# Index the BSTY chain from the GlobalBoost Wallet bootstrap snapshot and check the
# indexer against facts read from the chain with globalboostd:
#   * BRC-20 "bst": deployed at 472,995, 492 mints, 14,160,000 minted
#   * BRC-20 "nft": 37 mints, 1,850 minted;  "gm": deployed;  "test": never deployed
#   * about 11,298 inscription envelopes between blocks 465,226 and 613,396
# usage: scripts/verify-mainnet.sh <bsty-ord> <work-dir>
set -euo pipefail
ord="$1"; work="$2"
mkdir -p "$work"; cd "$work"
BOOT="https://github.com/GlobalBoo-st/GlobalBoost-Wallet/releases/download/bootstrap"
REL="https://github.com/GlobalBoost/GlobalBoost-Y/releases/download/v25.x"
MIRROR="https://github.com/GlobalBoo-st/GlobalBoost-Wallet/releases/download/v0.6.0/GlobalBoost_0.6.0_amd64.deb"
BIN_SHA=d75efe8f5831ea2377bf79ce17f4406b665bd19f0516cf1c95d8d557594d0f2d
user=verify; pass=verify; port=18225

if [ ! -x globalboostd ]; then
  if curl -fsSL --retry 3 -o core.tgz "$REL/globalboost-25.0.0-x86_64-pc-linux-gnu.tar.gz"; then
    tar -xzf core.tgz && cp x86_64-pc-linux-gnu/globalboostd .
  else
    curl -fsSL --retry 3 -o gb.deb "$MIRROR" && dpkg-deb -x gb.deb deb && cp deb/usr/bin/globalboostd .
  fi
  echo "$BIN_SHA  globalboostd" | sha256sum -c -
fi

if [ ! -d data/blocks ]; then
  curl -fsSL -o bootstrap.json "$BOOT/bootstrap.json"
  curl -fsSL --retry 5 -o boot.zip "$BOOT/GlobalBoost-bootstrap.zip"
  echo "$(jq -r .sha256 bootstrap.json)  boot.zip" | sha256sum -c -
  mkdir -p data && unzip -q boot.zip -d data && rm boot.zip
fi
tip=$(jq -r .height bootstrap.json)
echo "Snapshot tip: $tip"

rpc() { curl -fsS --user "$user:$pass" -H 'content-type: text/plain' \
  --data-binary "{\"jsonrpc\":\"1.0\",\"id\":1,\"method\":\"$1\",\"params\":${2:-[]}}" "http://127.0.0.1:$port/"; }

./globalboostd -datadir="$PWD/data" -connect=0 -listen=0 -dnsseed=0 -server=1 -txindex=1 \
  -disablewallet=1 -rpcuser=$user -rpcpassword=$pass -rpcport=$port -rpcbind=127.0.0.1 \
  -rpcallowip=127.0.0.1 -dbcache=4000 -maxtipage=2000000000 -printtoconsole=0 &
node_pid=$!
trap 'kill $node_pid 2>/dev/null || true' EXIT
until rpc getblockcount >/dev/null 2>&1; do sleep 5; done
echo "Node up at $(rpc getblockcount | jq .result)"
until [ "$(rpc getindexinfo | jq -r '.result.txindex.synced')" = "true" ]; do
  echo "txindex at $(rpc getindexinfo | jq -r '.result.txindex.best_block_height')"; sleep 60
done
echo "txindex ready"

export ORD_BITCOIN_RPC_URL="http://127.0.0.1:$port" ORD_BITCOIN_RPC_USERNAME=$user ORD_BITCOIN_RPC_PASSWORD=$pass
export ORD_DATA_DIR="$PWD/index" ORD_INDEX_RUNES=true
start=$(date +%s)
"$ord" index update 2>&1 | tail -n 50 | tee index.log
echo "Indexed in $(( $(date +%s) - start ))s" | tee -a index.log
"$ord" index info > index-info.json || true

"$ord" server --http-port 18080 > server.log 2>&1 &
server_pid=$!
trap 'kill $server_pid $node_pid 2>/dev/null || true' EXIT
until curl -fsS http://127.0.0.1:18080/blockheight >/dev/null 2>&1; do sleep 2; done
get() { curl -fsS -H 'accept: application/json' "http://127.0.0.1:18080$1"; }
get /status > status.json
get /brc20/tickers > tickers.json
get "/brc20/events?limit=1000" > events.json
get /brc20/ticker/bst/holders > bst-holders.json
get /inscriptions > inscriptions.json || true

fail=0
check() { # label got want
  if [ "$2" = "$3" ]; then echo "PASS $1: $2"; else echo "FAIL $1: got $2, want $3"; fail=1; fi
}
{
  echo "## BSTY Ordinals mainnet verification (snapshot block $tip)"
  echo '```'
  check "indexed height" "$(get /blockheight)" "$tip"
  check "BSTY (bst) deploy height" "$(jq -r '.[] | select(.tick=="bst") | .deploy_height' tickers.json)" 472995
  check "BSTY (bst) mints" "$(jq -r '.[] | select(.tick=="bst") | .mints' tickers.json)" 492
  check "BSTY (bst) minted" "$(jq -r '.[] | select(.tick=="bst") | .minted' tickers.json)" 14160000
  check "BSTY (bst) max" "$(jq -r '.[] | select(.tick=="bst") | .max' tickers.json)" 24000000
  check "nft mints" "$(jq -r '.[] | select(.tick=="nft") | .mints' tickers.json)" 37
  check "nft minted" "$(jq -r '.[] | select(.tick=="nft") | .minted' tickers.json)" 1850
  check "gm deployed" "$(jq -r '[.[] | select(.tick=="gm")] | length' tickers.json)" 1
  check "test not deployed" "$(jq -r '[.[] | select(.tick=="test")] | length' tickers.json)" 0
  echo "BSTY (bst) holders: $(jq length bst-holders.json)"
  echo "inscriptions: $(jq -r '.inscriptions // empty' status.json) (envelopes found by scanning the chain: 11298)"
  echo "runes: $(jq -r '.runes // empty' status.json)"
  echo '```'
} | tee summary.log
cat summary.log >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit $fail
