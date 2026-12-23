---
title: Frequently asked questions
slug: faq
category: Reference
order: 20
summary: Quick answers about BSTY Ordinals, inscriptions, tokens and this site.
---
# Frequently asked questions

## General

### Is "BSTY Ordinals" the same as "BSTY Inscriptions"?

Yes. Both names mean inscriptions, BRC-20 tokens and Runes on GlobalBoost-Y.

### Does this replace inscribe.globalboost.info?

Yes. This site is the new home for BSTY inscriptions. It's built on a full indexer that anyone can run and check.

### Who controls the data?

Nobody. Everything comes from the BSTY blockchain. This site reads it with bsty-ord, which is open source. Run your own copy and you'll get the same numbers. See [Run your own indexer](/learn/run-your-own-indexer).

## Inscriptions

### Can an inscription be deleted or changed?

No. It's part of the chain forever. This site's moderators can hide an inscription from *this site*, for example illegal content, but it still exists on chain.

### Why are some inscriptions numbered differently on other sites?

Numbers depend on the indexer's rules. BSTY Ordinals numbers every BSTY inscription from 0 in the order it was made, with no "cursed" negative numbers. The inscription **ID** is the same everywhere and never changes.

### How big can an inscription be?

The content has to fit in one transaction, so a block's size limit is the hard cap. In practice, smaller files are cheaper and easier for wallets to handle. Images in efficient formats such as WebP or AVIF go a long way.

### What's in an inscription page?

- the content itself
- who owns it (an address)
- where it sits (the output and offset)
- when and in which block it was made
- the fee paid
- any parents or children

### How do I inscribe on BSTY?

Inscribing directly from this site is planned. Until then, use a tool that supports inscribing on GlobalBoost-Y, and inscribe to a Taproot (`gb1p…`) address you control.

## Tokens

### Why does the BSTY token have the ticker `bst` on chain?

That's what its deploy inscription, in February 2024, wrote. The ticker on chain can't change, so this site shows the token as **BSTY**. Mints and transfers still have to use `"tick":"bst"`.

### Why is a 3-letter ticker valid?

BSTY BRC-20 allows tickers of 1 to 4 characters. That way the tokens made on BSTY in 2024 stay valid. See [BSTY BRC-20](/learn/bsty-brc-20).

### There are three GM deploys. Which one counts?

The first one in the chain. Later deploys of the same ticker are ignored.

### Why don't my `test` tokens show up?

`test` was minted 51 times but never deployed. Under BRC-20 rules, mints of a ticker that hasn't been deployed don't count.

### When do Runes start?

At block 625,000. The [Runes page](/runes) has a live countdown.

## This site

### What do you track about visitors?

We count page views without cookies and without storing IP addresses. Visits are grouped by a code that changes every day, so you can't be followed over time. See [About](/about#privacy).

### Is there an API?

Yes, a free JSON API. See [Developers](/developers).

### I found a bug or want a feature

Open an issue on [GitHub](https://github.com/globaltoshi/BSTY-Ordinals/issues).
