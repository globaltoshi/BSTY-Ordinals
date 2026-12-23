# BSTY Ordinals protocol notes

This page covers the BSTY Ordinals indexer:

- the GlobalBoost-Y parameters it uses
- where it differs from Bitcoin's ord
- the BRC-20 rules it applies

The parameters were read from the official globalboostd 25.x and the chain itself.

## Chain parameters

| | BSTY | Bitcoin, for comparison |
| --- | --- | --- |
| Genesis block | `2e28050194ad73f2405394d2f081361a23c2df8904ec7f026a018bbe148d5adf` | |
| P2PKH addresses | version 77, start with `X` or `Y` | version 0, `1…` |
| P2SH addresses | version 139, start with `x` or `y` | version 5, `3…` |
| SegWit and Taproot addresses | `gb1q…` and `gb1p…` | `bc1q…` and `bc1p…` |
| RPC and P2P ports | 8225 and 8226 | 8332 and 8333 |
| Node data folder | `~/.globalboost` (Linux), `GlobalBoost` (macOS and Windows) | `~/.bitcoin` |
| SegWit active | block 239,904 | |
| Taproot active | block 447,552; the first P2TR output is at 447,888 | |

### Block reward

| Blocks | Reward per block |
| --- | --- |
| 0 (genesis) | 367 BSTY |
| 1 to 17,290 | 347 BSTY |
| 17,291 to 239,999 | 50 BSTY |
| 240,000 to 479,999 | 25 BSTY |
| 480,000 to 719,999 | 12.5 BSTY |
| After that | halves every 240,000 blocks |

The total issued through block 613,527, genesis excluded, is 24,804,180 BSTY. That matches globalboostd's `gettxoutsetinfo` exactly. The total supply will be 29,135,446.9736 BSTY, which sets the range of sat numbers.

The rarity names follow ord:

| Rarity | First sat of… |
| --- | --- |
| uncommon | each block |
| rare | each 2,016-block period |
| epic | each halving (every 240,000 blocks) |

## Inscriptions

- Indexing starts at block 465,000. The first envelope on chain is at block 465,226.
- In BSTY Ordinals, every inscription gets a non-negative number in the order it was made. Bitcoin has a "cursed inscriptions" era, and inscriptions from it have negative numbers.
- The envelope format, content types, parents, delegates, metadata and recursion all work as in ord. Recursive endpoints include `/content`, `/r/blockheight` and `/r/sat`.

A scan with globalboostd found 11,298 envelopes in 3,131 blocks, from block 465,226 to block 613,396. The most common content types:

| Content type | Envelopes |
| --- | --- |
| text/plain | 5,205 |
| image/jpeg | 4,971 |
| image/png | 857 |
| video/mp4 | 95 |
| application/pdf | 85 |
| image/gif | 64 |

## BSTY Runes

BSTY Runes is the Runes protocol on GlobalBoost-Y. Etching, minting, transfers, edicts, cenotaphs and burns all work as on Bitcoin. A rune ID is `block:tx` in BSTY blocks.

**Activation.** Runes activate at block **625,000**. Before then, nothing on BSTY uses the Runes `OP_RETURN` marker (`OP_RETURN OP_13`). At that block:

- Names of 13 letters or more unlock.
- One shorter length unlocks every 20,000 blocks after that. This is a twelfth of BSTY's halving interval.
- Single-letter names are reached 240,000 blocks after activation.

**Reserved name.** Bitcoin's ord seeds a reserved rune, UNCOMMON•GOODS, into every new index. BSTY Ordinals doesn't.

## BSTY BRC-20

BRC-20 tokens are JSON text inscriptions. BSTY BRC-20 follows the Bitcoin standard, with two changes that keep BSTY's existing tokens valid.

### Format

An inscription is a BRC-20 operation when all of these hold:

- Its content type starts with `text/plain` or `application/json`.
- It isn't compressed.
- Its body is a JSON object with `"p": "brc-20"`, an `op`, and a `tick`.
- All values are strings.

```json
{"p":"brc-20","op":"deploy","tick":"bst","max":"24000000","lim":"200000"}
{"p":"brc-20","op":"mint","tick":"bst","amt":"20000"}
{"p":"brc-20","op":"transfer","tick":"bst","amt":"5000"}
```

### Where BSTY differs from Bitcoin BRC-20

1. **Ticker length.** Tickers are 1 to 4 bytes, compared case-insensitively. Bitcoin requires exactly 4. BSTY's first token, BSTY (on-chain ticker `bst`), has 3. The website shows `bst` as BSTY; the indexer and API use the on-chain ticker.
2. **Supply field.** A deploy may give its maximum supply as `amt` when it has no `max`. The `bst` and `nft` deploys in 2024 were written that way. When both fields are present, `max` wins.

### Rules (same as Bitcoin BRC-20)

**Deploy**

- The first valid deploy of a ticker wins; later deploys of it are ignored.
- `lim` defaults to `max`.
- `dec` defaults to 18 and may be 0 to 18.
- `max` may be at most 2^64 − 1 whole tokens.

**Mint**

- A mint is valid only after its ticker's deploy, with `amt` from 1 unit up to `lim`.
- When the supply runs out, the last mint is cut to what's left. Mints after that are invalid.
- The tokens go to the address the mint inscription is first sent to.

**Transfer**

- Inscribing a transfer locks `amt` of the inscriber's available balance as transferable. It's invalid if the available balance is too small.
- When the transfer inscription is sent for the first time, the amount moves to the receiving address. Moves after the first don't count.
- If the transfer inscription is spent as a fee, the amount returns to the sender's available balance.
- If it's sent to an `OP_RETURN` output, the amount is burned.

**Invalid**

- Reinscriptions.
- Unbound inscriptions.
- Inscriptions made directly into a fee.
- Mints or deploys sent to an `OP_RETURN` output.

**Owners.** Balances belong to addresses. An output script with no address is recorded as `script:<hex>`.

### Tokens on chain at block 613,527

| Ticker | Deployed | Max supply | Limit per mint | Mints | Minted |
| --- | --- | --- | --- | --- | --- |
| BSTY (`bst`) | 472,995 | 24,000,000 | 200,000 | 492 | 14,160,000 |
| nft | 474,139 | 10,000 | 50 | 37 | 1,850 |
| gm | 507,520 | 24,000,000 | the first deploy's | 0 | 0 |

Three `gm` deploys share block 507,520; the first one counts. The 51 `test` mints have no deploy, so they're invalid. No transfer inscriptions and no Runes exist yet.

## Differences from ord, for developers

| Area | Where | Change |
| --- | --- | --- |
| BSTY chain parameters | `vendor/bitcoin` (rust-bitcoin 0.32.102, patched through `[patch.crates-io]`) | `Network::Bitcoin` means GlobalBoost-Y mainnet: address versions, the `gb` prefix, genesis block, chain hash, and the 240,000-block halving interval. |
| Rewards and sat numbering | `crates/ordinals/src/height.rs`, `sat.rs`, `epoch.rs` | The BSTY reward schedule. |
| Network settings | `src/chain.rs`, `src/settings.rs` | Port, activation heights, data folder. |
| Runes | `crates/ordinals/src/rune.rs` | Runes activation height. |
| BRC-20 | `src/index/brc20.rs` (state machine), `src/index/brc20_read.rs` and `src/subcommand/server/brc20_api.rs` (API) | New. The updater changes are in `src/index/updater/inscription_updater.rs`. |
| Wallet | `bsty-ord wallet` | Inherited from ord but not yet adapted or tested for BSTY. Don't use it with real funds. |
