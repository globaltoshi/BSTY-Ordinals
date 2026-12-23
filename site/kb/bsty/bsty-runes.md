---
title: BSTY Runes
slug: bsty-runes
category: Runes
order: 5
summary: When Runes activate on BSTY, how names unlock, and how Runes compare to BRC-20.
---
# BSTY Runes

Runes is a fungible-token protocol that doesn't use inscriptions. A rune's balance is attached to ordinary transaction outputs, and instructions travel in a small `OP_RETURN` output called a *runestone*. On BSTY, the protocol becomes active at **block 625,000**.

## Activation and the name schedule

| | BSTY |
|---|---|
| Runes activate | Block 625,000 |
| First names allowed | 13 letters or more |
| One letter shorter every | 20,000 blocks |
| Single-letter names | Block 865,000 |

Rune names are written in capital letters A to Z, with optional spacers (•) for readability, such as `GLOBAL•BOOST•RUNE`. Shorter names unlock over time so that early users can't grab every short name at once. The [Runes page](/runes) shows the full schedule and a countdown to activation.

## The life of a rune

1. **Etch**: create the rune. You set:
   - its name and symbol
   - divisibility (how many decimal places)
   - an optional premine for yourself
   - optional open-mint terms: how much each mint gives, how many mints, and between which blocks
2. **Mint**: anyone can claim units under the terms, in a normal BSTY transaction.
3. **Transfer**: *edicts* in a runestone move balances between outputs. Runes that aren't assigned go to the first non-`OP_RETURN` output.
4. **Burn**: a malformed runestone (a *cenotaph*) burns the runes in its inputs. Be careful with tools that aren't rune-aware.

## Runes vs BRC-20

| | BRC-20 | Runes |
|---|---|---|
| Lives in | Inscriptions (JSON text) | Transaction outputs + `OP_RETURN` |
| Transfer | Two steps: inscribe, then send | One transaction |
| Chain footprint | Larger, one inscription per action | Small |
| Names | 1 to 4 characters on BSTY | A to Z, 13+ letters at launch |
| On BSTY since | 2024 (`bst`) | Block 625,000 |

## Before you etch

- Runes need a rune-aware wallet or tool. An ordinary wallet may burn them by accident.
- Any output can hold runes as well as an inscription. Coin control matters even more. See [Keeping inscriptions safe](/learn/keeping-inscriptions-safe).
- Etching a rune with an inscription as its parent lets you prove who made it.

For the full technical details, read the [Runes overview](/learn/runes) and the [Runes specification](/learn/specification).
