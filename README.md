# BSTY Ordinals

BSTY Ordinals is the indexer, website and API for inscriptions, BRC-20 tokens and Runes on GlobalBoost-Y (BSTY). "BSTY Ordinals" and "BSTY Inscriptions" mean the same thing.

It has three parts:

- **bsty-ord**, the indexer. It reads every block from a GlobalBoost-Y node and keeps track of inscriptions, BRC-20 balances and runes.
- **The website** in [`site/`](site). It has:
  - a showcase of the most popular inscriptions
  - a gallery with filters, plus search
  - token and rune pages
  - a knowledge base
  - an admin area with visitor analytics, moderation and editing

- **BSTY Scan** in [`explorer/`](explorer), the block explorer: blocks, transactions, addresses, mempool, mining, charts and a rich list, together with inscriptions, BRC-20 and runes.

It's a fork of [ord](https://github.com/ordinals/ord) 0.29.2, the indexer that Bitcoin's Ordinals ecosystem runs on. It's adapted to BSTY's chain:

- addresses
- genesis block
- reward schedule
- ports
- activation heights

It also adds a BRC-20 indexer that matches the tokens already minted on BSTY. It's meant to replace inscribe.globalboost.info as the place to look up BSTY inscriptions.

## What it indexes

| | From block | Notes |
| --- | --- | --- |
| Inscriptions | 465,000 | Every Ordinals envelope since the first one, at block 465,226. All are numbered from 0 up; there are no "cursed" negative numbers. |
| BRC-20 tokens | 465,000 | Deploy, mint and transfer. Includes BSTY's existing tokens: BSTY (on-chain ticker `bst`, deployed at 472,995), `nft` and `gm`. The site shows `bst` as BSTY. |
| BSTY Runes | 625,000 | The Runes protocol, active on BSTY from block 625,000. |
| Addresses | 0 | Outputs, inscriptions and rune balances per address. |
| Sats | optional | Sat numbers and rarity under BSTY's own reward schedule. Turn it on with `ORD_INDEX_SATS=true`. |

Full protocol details are in [docs/BSTY.md](docs/BSTY.md).

## One-command install on Ubuntu

On an Ubuntu 22.04 or 24.04 server with 4 GB of RAM and 25 GB free, point a domain at the server, then run:

```sh
curl -fsSLO https://raw.githubusercontent.com/globaltoshi/BSTY-Ordinals/main/scripts/install-ubuntu.sh
sudo bash install-ubuntu.sh ordinals.example.com
```

It does all of this:

- opens the firewall
- installs Docker
- downloads and checks the latest release, into `/opt/bsty-ordinals`
- creates strong random passwords
- starts the node, indexer and website
- sets up HTTPS with Caddy

Leave out the domain to serve plain HTTP on port 80. The server then **updates itself**: once a day it checks for a new release and installs it with your settings (logs: `journalctl -u bsty-ordinals-update`; turn off with `sudo AUTO_UPDATE=0 bash install-ubuntu.sh`). To update right away, run the installer again; your settings are kept.

**Website changes deploy themselves.** A change to `site/` on `main` that passes the website tests is published as a new website image, and the server puts it online within about 5 minutes. Only the website restarts, and it goes back to the previous build if the new one doesn't answer. A build made for a newer release waits until that release is installed. Logs: `journalctl -u bsty-ordinals-site`. Deploy now: `sudo systemctl start bsty-ordinals-site`. `AUTO_UPDATE=0` turns this off too.

The admin password is saved in `/root/bsty-ordinals-admin.txt`.

## Run it with Docker (recommended)

You need Docker with the compose plugin, about 15 GB of disk and 4 GB of RAM. The bundle includes the GlobalBoost-Y node, so nothing else needs to be running.

```sh
git clone https://github.com/globaltoshi/BSTY-Ordinals
cd BSTY-Ordinals
cp .env.example .env
nano .env                 # set RPC_PASSWORD and ADMIN_PASSWORD
docker compose up -d
docker compose logs -f    # watch progress
```

When the logs show the servers listening, open:

- http://localhost for the website
- http://localhost/admin for the admin area, signing in with `ADMIN_PASSWORD`
- http://localhost:8080 for the indexer's own explorer and API

On first start, three things happen in order:

1. The node downloads the verified blockchain snapshot (about 1.1 GB) from GlobalBoost Wallet's releases.
2. The node syncs the blocks mined since the snapshot.
3. The indexer works through the chain.
4. The website builds its catalog of inscriptions, which takes a few minutes.

Later restarts take seconds.

The images are also published, so you don't have to build them. To use the published images, run `docker compose pull` instead of letting compose build. You can also download a release's `bsty-ordinals-deploy` bundle, which pins the images to that version.

To use a node you already run, start only the indexer:

```sh
docker compose up -d indexer
```

Before you do, point `ORD_BITCOIN_RPC_URL` in `docker-compose.yml` at your node. Your node needs `txindex=1`.

## The website

The website is one Python program, [`site/server.py`](site/server.py). It uses only the standard library, so there's nothing to install.

```sh
cd site
ORD_URL=http://127.0.0.1:8080 ADMIN_PASSWORD=choose-one python3 server.py   # listens on :8000
```

| Setting | What it does |
| --- | --- |
| `ORD_URL` | Address of the bsty-ord server to read from |
| `ADMIN_PASSWORD` | Password for `/admin`. The admin area is off when this is empty. |
| `SITE_URL` | Public address, used in share cards and the sitemap |
| `TRUST_PROXY=1` | Read visitor addresses and country from your reverse proxy or Cloudflare |
| `DATA_DIR` | Where the site keeps `site.db`: analytics, settings and edits |

**Public site:**
- a home page showcase of the most popular inscriptions (most viewed, plus pins from the admin), and an inscription of the day
- an inscription gallery with type filters, text search and quick view
- inscription, address and block pages
- BRC-20 token pages with mint progress, holders, activity and a mint helper
- a Runes countdown
- a live feed
- search across inscriptions, tokens, addresses, blocks and articles
- developer API docs
- a JSON feed and sitemap
- share cards for X and other sites
- menus that link the whole globalboo.st ecosystem

**Knowledge base:** 32 articles. Twenty are chapters of the ord handbook (public domain, CC0) adapted to BSTY. Twelve are written for BSTY:

- history
- BRC-20 rules
- Runes
- keeping inscriptions safe
- running the indexer
- the API
- glossary
- FAQ

They live as Markdown in [`site/kb`](site/kb) and can be edited from the admin area.

**Admin (`/admin`):**
- visitor analytics: live visitors, traffic chart, top pages and inscriptions, referrers, countries, devices, browsers, busiest hours, searches, and CSV export
- showcase pins
- moderation: hide inscriptions from the site
- an announcement banner
- homepage text
- a knowledge-base editor with live preview
- system health

The analytics use no cookies and store no IP addresses. Each visitor is counted with a code that changes daily and can't be traced back to them.

## BSTY Scan, the block explorer

It's one Python program, [`explorer/server.py`](explorer/server.py), using only the standard library. It reads the GlobalBoost node, and builds its own index of every block, transaction and address in one SQLite file (about 530 MB at block 613,527, built in about 15 minutes). The newest blocks are read first, so it's usable within seconds of starting. Inscriptions, BRC-20 and runes come from the indexer and website above, so anything hidden by a moderator there is hidden here too.

To publish it, add a DNS record for its domain, then run the installer again with that domain:

```sh
sudo EXPLORER_DOMAIN=scan.example.com bash install-ubuntu.sh
```

Automatic updates remember the domain. Without one, the explorer listens on `127.0.0.1:8001` only.

- **Pages:** block strip and block maps, transactions with decoded messages, address history and balance over time, mempool, miners and halving, charts, rich list, peers, transaction broadcast, and search across everything.
- **API:** free JSON at `/api/…`, documented at `/api`. `/api/supply` and `/api/maxsupply` return plain numbers for listing sites.
- **Tests:** `python3 -m unittest discover -s explorer/tests`

## Run it without Docker

1. Run globalboostd 25.x with `server=1` and `txindex=1`.
2. Download `bsty-ord` for your system from the [releases](https://github.com/globaltoshi/BSTY-Ordinals/releases).
3. Start the indexer:

   ```sh
   export ORD_BITCOIN_RPC_USERNAME=youruser ORD_BITCOIN_RPC_PASSWORD=yourpassword
   bsty-ord --index-runes --index-addresses server --http-port 8080
   ```

By default, `bsty-ord` reads the node's cookie from `~/.globalboost/.cookie`, and talks to RPC on `127.0.0.1:8225`. On macOS and Windows the cookie is in the `GlobalBoost` data folder.

For servers, there are systemd units in [deploy/systemd](deploy/systemd).

To build from source, use Rust 1.95 or newer:

```sh
cargo build --release --bin bsty-ord
```

## API

All of ord's JSON API works: send `Accept: application/json`. Some useful endpoints:

| Endpoint | What it returns |
| --- | --- |
| `/inscriptions`, `/inscription/{id}` | Inscriptions |
| `/content/{id}` | Raw inscription content |
| `/address/{address}` | Outputs, inscriptions and runes of an address |
| `/runes`, `/rune/{name}` | Runes |
| `/status` | Index height and counts |

These BRC-20 endpoints always return JSON:

| Endpoint | What it returns |
| --- | --- |
| `/brc20/tickers` | Every token: supply, minted, mints, holders, deploy |
| `/brc20/ticker/{tick}` | One token |
| `/brc20/ticker/{tick}/holders` | Holders and balances, largest first |
| `/brc20/address/{address}` | An address's balances: available, transferable, total |
| `/brc20/events?tick=&height=&limit=` | Deploys, mints and transfers, newest first |
| `/brc20/transferable/{inscription_id}` | What an unsent transfer inscription carries |

Amounts come in two forms. The plain fields are decimal strings such as `"20000"`. The `*_units` fields are integers in the token's smallest unit.

## Tests and verification

`python3 -m unittest discover -s site/tests` tests the website against a stand-in indexer. It covers:

- the catalog
- filters and search
- analytics
- admin login and the security checks on admin changes
- moderation
- the knowledge base
- safe Markdown

`cargo test -p ordinals bsty`, `cargo test --lib brc20` and `cargo test --lib bsty_` cover:

- BSTY's chain parameters
- the reward schedule
- addresses
- the BRC-20 rules

A separate CI job indexes the real BSTY chain from the bootstrap snapshot, with the node offline. It then checks the result against facts read from the chain with globalboostd:

- BSTY (`bst`): 492 mints, 14,160,000 minted
- `nft`: 37 mints, 1,850 minted
- `gm`: deployed
- `test`: never deployed

## License

The fork keeps ord's license, CC0-1.0. ord is by the Ord Maintainers; BSTY changes are by GlobalBoost.
