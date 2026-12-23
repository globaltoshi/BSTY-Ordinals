---
title: A short history of Ordinals, BRC-20 and Runes
slug: history-of-ordinals
category: Start here
order: 20
summary: From the first inscription on Bitcoin in 2023 to BSTY's own ordinals.
---
# A short history of Ordinals, BRC-20 and Runes

## 2021: the upgrade that made it possible

Bitcoin's Taproot upgrade activated in November 2021. Among other things, it relaxed the limits on the scripts revealed when coins are spent. Those scripts can carry arbitrary data, and their witness data is charged at a discount. Nobody designed Taproot for art, but it made storing files in transactions practical.

## January 2023: Ordinals launch

Developer Casey Rodarmor released **ord** and the Ordinals protocol in January 2023. Ordinal theory numbers every sat in the order it was mined. Inscriptions attach content to individual sats. The first inscriptions were mostly images and text, and within weeks hundreds of thousands had been made. It was the first widely adopted way to add new functionality to Bitcoin without changing the protocol itself.

## March 2023: BRC-20

On March 8, 2023, a pseudonymous developer known as **domo** published BRC-20, an experiment in fungible tokens built on inscriptions. A token is created by inscribing a small JSON "deploy" message, claimed with "mint" messages and moved with "transfer" messages. Nodes don't validate any of it; indexers read the JSON and keep the balances. The first token, `ordi`, was deployed at Bitcoin block 779,832 with a supply of 21,000,000 and was fully minted in under a day. Domo stressed that BRC-20 was an experiment, not a standard, but it became the most used token format on Bitcoin.

## 2023 to 2024: growth and new features

The ord project added features that let inscriptions do more:

- **Recursion**: inscriptions that load other inscriptions.
- **Provenance**: parent and child inscriptions that prove a common creator.
- **Delegates**: reusing another inscription's content.
- **Metadata** and **pointers**.

Inscription activity peaked in early 2024, when a single day saw more than 470,000 inscriptions on Bitcoin.

## April 2024: Runes

Rodarmor announced **Runes** in September 2023 as a simpler, more efficient token protocol that doesn't depend on inscriptions. Rune balances live in ordinary transaction outputs, and the protocol data rides in an `OP_RETURN` output. Runes launched on April 20, 2024 at block 840,000, the same block as Bitcoin's fourth halving. Demand pushed fees on that block to a record.

## 2025 to 2026: a mature ecosystem

The hype faded, but the technology stayed. By January 2026 Bitcoin carried more than 117 million inscriptions, and the count kept climbing through the year. Text inscriptions, many of them BRC-20 operations, make up a large share. Tooling matured, marketplaces came and went, and inscriptions settled in as a permanent part of the Bitcoin landscape.

## BSTY's own ordinals

GlobalBoost-Y, running since 2014, activated Taproot at block 447,552 in 2023. The first ordinal inscription on BSTY appeared at block 465,226 in January 2024. Activity peaked in March 2024 with more than 3,700 inscriptions that month. BSTY's first BRC-20 token, **BSTY** (on-chain ticker `bst`), was deployed on February 29, 2024 at block 472,995 with a 24,000,000 supply.

In December 2026, BSTY Ordinals launched its own indexer, bsty-ord, a fork of ord adapted to BSTY. It indexes all 11,298 inscriptions on BSTY up to block 613,527. It tracks BRC-20 balances under BSTY's rules and will index Runes from block 625,000. This site replaces the earlier inscribe.globalboost.info.

## Key dates

| Date | Event |
|---|---|
| Nov 2021 | Taproot activates on Bitcoin |
| Jan 2023 | ord and Ordinals launch |
| Mar 8, 2023 | BRC-20 published; `ordi` deployed |
| Sep 2023 | Runes announced |
| 2023 | Taproot activates on BSTY at block 447,552 |
| Jan 2024 | First inscription on BSTY (block 465,226) |
| Feb 29, 2024 | BSTY (ticker `bst`), the first BRC-20 token on BSTY, deployed |
| Apr 20, 2024 | Runes launch on Bitcoin at block 840,000 |
| Dec 2026 | BSTY Ordinals indexer and site launch |
| Block 625,000 | BSTY Runes activate |
