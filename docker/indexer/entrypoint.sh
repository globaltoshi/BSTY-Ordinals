#!/bin/sh
# Starts the BSTY Ordinals explorer. It keeps indexing new blocks while it serves.
# Settings come from ORD_* environment variables (see .env.example).
set -eu
# Empty variables from docker compose mean "off"; bsty-ord treats any value as "on".
for v in ORD_INDEX_SATS ORD_INDEX_TRANSACTIONS ORD_INDEX_RUNES ORD_INDEX_ADDRESSES; do
  eval "val=\${$v:-}"
  case "$val" in ""|0|false|no|off) unset "$v" ;; esac
done
exec bsty-ord "$@" server
