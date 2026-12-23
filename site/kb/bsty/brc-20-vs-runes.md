---
title: BRC-20 or Runes? Choosing a token format
slug: brc-20-vs-runes
category: Tokens
order: 20
summary: A practical comparison for anyone planning to launch a token on BSTY.
---
# BRC-20 or Runes? Choosing a token format

BSTY supports two fungible-token formats. Both are indexed by BSTY Ordinals, and both are permanent. They make different trade-offs.

## At a glance

| | BRC-20 | Runes |
|---|---|---|
| **Built on** | Inscriptions (JSON text) | Transaction outputs, with data in `OP_RETURN` |
| **Available on BSTY** | Now | From block 625,000 |
| **Creating a token** | Inscribe a deploy | Etch a rune |
| **Names** | 1 to 4 characters | A to Z, 13+ letters at first, shorter over time |
| **Minting** | Inscribe mint messages | Send mint transactions |
| **Sending** | Two steps: inscribe a transfer, then send it | One transaction |
| **Premine** | No (everyone mints) | Optional |
| **Mint window** | Open until supply runs out | Can set start and end blocks and a mint cap |
| **Footprint** | Bigger: every action is an inscription | Smaller |
| **Tooling** | Widely supported | Needs rune-aware wallets |

## Choose BRC-20 if…

- you want a short ticker (1 to 4 characters) right now
- you want everyone to be able to see and inspect each action as an inscription
- you want to launch before block 625,000

## Choose Runes if…

- you want cheap, one-step transfers
- you want a premine, a fixed mint window or a mint cap
- you can wait for activation, and your community uses rune-aware tools

## Either way

- **Check the name is free.** On BRC-20, the first deploy wins. On Runes, each name can be etched only once.
- **Write down the rules** you're launching with, and link people to the token page here so they can verify supply and holders.
- **Warn holders about coin control.** Tokens can be lost by careless spending. See [Keeping inscriptions safe](/learn/keeping-inscriptions-safe).
