#!/bin/sh
# Runs globalboostd for the indexer: full node, transaction index on, RPC open to the
# compose network only. On first start with BOOTSTRAP=1 it loads the verified blockchain
# snapshot published by GlobalBoost Wallet, so only recent blocks have to sync.
set -eu
DATA=/data
: "${RPC_USER:?set RPC_USER in .env}"
: "${RPC_PASSWORD:?set RPC_PASSWORD in .env}"
BOOT_URL="${BOOTSTRAP_URL:-https://github.com/GlobalBoo-st/GlobalBoost-Wallet/releases/download/bootstrap}"

if [ "${BOOTSTRAP:-1}" = "1" ] && [ ! -d "$DATA/blocks" ]; then
  echo "Loading the BSTY blockchain bootstrap (about 1.1 GB)..."
  mkdir -p "$DATA/.bootstrap"
  curl -fsSL --retry 5 -o "$DATA/.bootstrap/bootstrap.json" "$BOOT_URL/bootstrap.json"
  curl -fL --retry 5 -o "$DATA/.bootstrap/bootstrap.zip" "$BOOT_URL/GlobalBoost-bootstrap.zip"
  # BOOTSTRAP_SHA256, if set, pins the snapshot you expect. Otherwise the published hash
  # is used, which catches corrupt downloads.
  want="${BOOTSTRAP_SHA256:-$(jq -r .sha256 "$DATA/.bootstrap/bootstrap.json")}"
  echo "$want  $DATA/.bootstrap/bootstrap.zip" | sha256sum -c -
  unzip -q "$DATA/.bootstrap/bootstrap.zip" -d "$DATA"
  rm -rf "$DATA/.bootstrap"
  echo "Bootstrap loaded."
fi

# Wallets stay off unless NODE_WALLET=1 (used only for testing the inscription wallet).
if [ "${NODE_WALLET:-0}" = 1 ]; then WALLET_OFF=0; echo "Node wallet enabled (NODE_WALLET=1)."; else WALLET_OFF=1; fi

exec globalboostd -datadir="$DATA" -printtoconsole=1 -server=1 -txindex=1 \
  -rpcuser="$RPC_USER" -rpcpassword="$RPC_PASSWORD" \
  -rpcbind=0.0.0.0 -rpcallowip=10.0.0.0/8 -rpcallowip=172.16.0.0/12 -rpcallowip=192.168.0.0/16 \
  -rpcport=8225 -port=8226 -disablewallet="$WALLET_OFF" -dbcache="${DBCACHE:-1000}" ${NODE_ARGS:-}
