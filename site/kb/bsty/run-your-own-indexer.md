---
title: Run your own BSTY Ordinals indexer
slug: run-your-own-indexer
category: Guides
order: 10
summary: Start a BSTY node, the indexer and this website with Docker in a few minutes.
---
# Run your own BSTY Ordinals indexer

The indexer, bsty-ord, and this website are open source. Running your own copy means you don't have to trust anyone's numbers. It's also how exchanges, wallets and marketplaces should integrate BSTY inscriptions and tokens.

## What you need

- A Linux server or PC with Docker and the compose plugin
- About 4 GB of RAM and 15 GB of disk
- An internet connection. The first start downloads a verified 1.1 GB snapshot of the chain.

## Start everything

```sh
git clone https://github.com/globaltoshi/BSTY-Ordinals
cd BSTY-Ordinals
cp .env.example .env
nano .env          # set RPC_PASSWORD and ADMIN_PASSWORD
docker compose up -d
docker compose logs -f
```

Three services start:

| Service | What it does | Port |
|---|---|---|
| `node` | GlobalBoost Core (globalboostd) with a transaction index | 8226 (peers) |
| `indexer` | bsty-ord: inscriptions, BRC-20 and Runes, plus its own explorer and API | 8080 |
| `site` | This website: showcase, search, knowledge base and admin | 80 |

The first start runs in this order:

1. The node loads the snapshot and syncs recent blocks.
2. The indexer works through the chain, which takes about half an hour.
3. The site builds its inscription catalog, which takes a few minutes.

After that, everything follows new blocks automatically.

## The admin area

Open `/admin` on your site and sign in with `ADMIN_PASSWORD`. From there you can:

- see visitor analytics
- pin inscriptions to the homepage showcase
- hide inscriptions from the site
- post an announcement banner
- edit this knowledge base

## Already running a node?

Point the indexer at it. Set `ORD_BITCOIN_RPC_URL`, `ORD_BITCOIN_RPC_USERNAME` and `ORD_BITCOIN_RPC_PASSWORD`, and start only the indexer and the site:

```sh
docker compose up -d indexer site
```

Your node needs `server=1` and `txindex=1`.

## Without Docker

Download `bsty-ord` for Linux, macOS or Windows from the [releases page](https://github.com/globaltoshi/BSTY-Ordinals/releases), then run:

```sh
export ORD_BITCOIN_RPC_USERNAME=you ORD_BITCOIN_RPC_PASSWORD=secret
bsty-ord --index-runes --index-addresses server --http-port 8080
```

The website is a single Python program with no dependencies:

```sh
cd site
ORD_URL=http://127.0.0.1:8080 ADMIN_PASSWORD=choose-one python3 server.py
```

## Going public

- Put the site behind a reverse proxy with HTTPS, such as Caddy, nginx or Cloudflare.
- Set `TRUST_PROXY=1` and `SITE_URL=https://your.domain` so analytics and share cards use the right addresses.
- With Cloudflare, visitor countries appear in the dashboard automatically.

## Updating

```sh
git pull
docker compose pull
docker compose up -d
```

Index data is kept in Docker volumes between updates.
