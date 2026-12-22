# BSTY Ordinals

BSTY Ordinals is the indexer, explorer and API for inscriptions, BRC-20 tokens and Runes on GlobalBoost-Y (BSTY). "BSTY Ordinals" and "BSTY Inscriptions" mean the same thing.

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
| BRC-20 tokens | 465,000 | Deploy, mint and transfer. Includes BSTY's existing tokens: `bst` (deployed at 472,995), `nft` and `gm`. |
| BSTY Runes | 625,000 | The Runes protocol, active on BSTY from block 625,000. |
| Addresses | 0 | Outputs, inscriptions and rune balances per address. |
| Sats | optional | Sat numbers and rarity under BSTY's own reward schedule. Turn it on with `ORD_INDEX_SATS=true`. |

Full protocol details are in [docs/BSTY.md](docs/BSTY.md).

## Run it with Docker (recommended)

You need Docker with the compose plugin, about 15 GB of disk and 4 GB of RAM. The bundle includes the GlobalBoost-Y node, so nothing else needs to be running.

```sh
git clone https://github.com/GlobalBoo-st/BSTY-Ordinals
cd BSTY-Ordinals
cp .env.example .env
nano .env                 # set RPC_PASSWORD to a long random string
docker compose up -d
docker compose logs -f    # watch progress
```

When the logs show the server listening, open http://localhost:8080.

On first start, three things happen in order:

1. The node downloads the verified blockchain snapshot (about 1.1 GB) from GlobalBoost Wallet's releases.
2. The node syncs the blocks mined since the snapshot.
3. The indexer works through the chain.

Later restarts take seconds.

The images are also published, so you don't have to build them. To use the published images, run `docker compose pull` instead of letting compose build. You can also download a release's `bsty-ordinals-deploy` bundle, which pins the images to that version.

To use a node you already run, start only the indexer:

```sh
docker compose up -d indexer
```

Before you do, point `ORD_BITCOIN_RPC_URL` in `docker-compose.yml` at your node. Your node needs `txindex=1`.

## Run it without Docker

1. Run globalboostd 25.x with `server=1` and `txindex=1`.
2. Download `bsty-ord` for your system from the [releases](https://github.com/GlobalBoo-st/BSTY-Ordinals/releases).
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

`cargo test -p ordinals bsty`, `cargo test --lib brc20` and `cargo test --lib bsty_` cover:

- BSTY's chain parameters
- the reward schedule
- addresses
- the BRC-20 rules

A separate CI job indexes the real BSTY chain from the bootstrap snapshot, with the node offline. It then checks the result against facts read from the chain with globalboostd:

- `bst`: 492 mints, 14,160,000 minted
- `nft`: 37 mints, 1,850 minted
- `gm`: deployed
- `test`: never deployed

## License

The fork keeps ord's license, CC0-1.0. ord is by the Ord Maintainers; BSTY changes are by GlobalBoost.
