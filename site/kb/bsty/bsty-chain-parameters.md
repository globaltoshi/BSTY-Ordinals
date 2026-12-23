---
title: BSTY chain parameters
slug: bsty-chain-parameters
category: BSTY
order: 10
summary: Addresses, ports, upgrades and the reward schedule that BSTY Ordinals uses.
---
# BSTY chain parameters

These are the GlobalBoost-Y settings BSTY Ordinals is built on. They were read from the official GlobalBoost Core 25.x node and the chain itself.

## Network

| | Value |
|---|---|
| Genesis block | `2e28050194ad73f2405394d2f081361a23c2df8904ec7f026a018bbe148d5adf` |
| Legacy addresses (P2PKH) | Version 77, start with `X` or `Y` |
| Script addresses (P2SH) | Version 139, start with `x` or `y` |
| SegWit addresses | `gb1q…` |
| Taproot addresses | `gb1p…` (where inscriptions usually live) |
| RPC port | 8225 |
| Peer-to-peer port | 8226 |
| Node data folder | `~/.globalboost` on Linux, `GlobalBoost` on macOS and Windows |
| Average block time | About 10.5 minutes |

## Upgrades

| Upgrade | Active from |
|---|---|
| SegWit | Block 239,904 |
| Taproot | Block 447,552 (first Taproot output at 447,888) |
| BSTY Ordinals inscriptions | Indexed from block 465,000 (first inscription at 465,226) |
| BSTY Runes | Block 625,000 |

## Block reward

| Blocks | Reward |
|---|---|
| 0 (genesis) | 367 BSTY |
| 1 to 17,290 | 347 BSTY |
| 17,291 to 239,999 | 50 BSTY |
| 240,000 to 479,999 | 25 BSTY |
| 480,000 to 719,999 | 12.5 BSTY |
| Then | Halves every 240,000 blocks |

Through block 613,527, BSTY issued 24,804,180 BSTY, not counting the genesis reward, which can't be spent. That figure matches the node's own `gettxoutsetinfo` exactly. Total issuance will approach about 29.1 million BSTY.

## Sat numbers on BSTY

Ordinal theory numbers sats in the order they're mined, so BSTY's sat numbers follow BSTY's reward schedule, not Bitcoin's:

- Block 1's first sat is number 36,700,000,000, because the genesis block paid 367 BSTY.
- The 50 BSTY era starts at block 17,291, with sat 1,713,544,700,000,000.
- Rarity names work as in ord:

  | Rarity | First sat of… |
  |---|---|
  | Uncommon | each block |
  | Rare | each 2,016-block period |
  | Epic | each halving |

## Numbering inscriptions

On Bitcoin, inscriptions made in certain unusual ways before a 2024 upgrade were "cursed" and got negative numbers. BSTY Ordinals has no cursed era: every BSTY inscription is numbered from 0 upward, in the order it was made.
