---
title: What is BSTY Ordinals?
slug: what-is-bsty-ordinals
category: Start here
order: 10
summary: The five-minute version: inscriptions, tokens and runes on GlobalBoost-Y.
---
# What is BSTY Ordinals?

BSTY Ordinals is the system for putting digital artifacts directly on the GlobalBoost-Y (BSTY) blockchain, tracking them, and finding them again. "BSTY Ordinals" and "BSTY Inscriptions" mean the same thing.

## The idea in one paragraph

Every BSTY coin is made of 100,000,000 tiny units, called sats. Ordinal theory gives each sat a serial number, in the order it was mined, and follows it from transaction to transaction. An **inscription** attaches content, such as an image, text, a web page or a token instruction, to one specific sat. Whoever controls that sat owns the inscription. The content lives inside a BSTY transaction, so it's stored by every full node for as long as the chain exists.

## What you can find here

| | What it is | Where |
|---|---|---|
| **Inscriptions** | Images, text, HTML pages, video, PDFs and more, inscribed on BSTY since January 2024 | [Inscriptions](/inscriptions) |
| **BRC-20 tokens** | Fungible tokens written as small JSON inscriptions: deploy, mint, transfer | [Tokens](/tokens) |
| **Runes** | A lighter token protocol that lives in normal transaction outputs, active on BSTY from block 625,000 | [Runes](/runes) |

## How is this different from an NFT?

Most NFTs on other chains store a link to a file that's hosted somewhere else, and the file can disappear. A BSTY inscription stores the file itself, on chain. There's no separate token contract, no admin key and no royalty logic: an inscription is just content on a sat. Read more in [Digital artifacts](/learn/digital-artifacts).

## Why GlobalBoost-Y?

GlobalBoost-Y has run since 2014. It supports SegWit (active since block 239,904) and Taproot (active since block 447,552), the two upgrades inscriptions need, and its fees are tiny. That makes it an affordable place to inscribe, while keeping the same proven design as Bitcoin's Ordinals.

## Where the data comes from

Everything on this site is read from the chain by **bsty-ord**. It's a fork of ord, the open-source indexer that Bitcoin's Ordinals ecosystem runs on, adapted to BSTY's addresses, reward schedule and activation heights. Anyone can [run the same indexer](/learn/run-your-own-indexer) and get exactly the same results.

## Next steps

- New to all this? Read [A short history of Ordinals](/learn/history-of-ordinals).
- Holding inscriptions? Read [Keeping inscriptions safe](/learn/keeping-inscriptions-safe) first.
- Interested in tokens? See [BSTY BRC-20](/learn/bsty-brc-20) and [BSTY Runes](/learn/bsty-runes).
- Unsure about a word? Check the [Glossary](/learn/glossary).
