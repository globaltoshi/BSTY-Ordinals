---
title: Using the BSTY Ordinals API
slug: using-the-api
category: Developers
order: 10
summary: Fetch inscriptions, tokens and balances from code, with examples.
---
# Using the BSTY Ordinals API

Every page on this site is built from public JSON endpoints, so you can build bots, dashboards, wallets and marketplaces on top of them. The full list is on the [Developers](/developers) page. This article shows common tasks.

## Get the latest inscriptions

```sh
curl https://YOUR-SITE/api/inscriptions?size=10
```

Each item has the inscription `id`, `number`, `content_type`, `kind`, `height` and `timestamp`. BRC-20 operations also carry their `brc20` op and ticker. The raw file is at `/content/<id>`.

## Filter

```sh
# Images only, oldest first
curl "https://YOUR-SITE/api/inscriptions?kind=image&sort=oldest"
# Everything that mentions the BSTY token (on-chain ticker bst)
curl "https://YOUR-SITE/api/inscriptions?tick=bst"
# Text search
curl "https://YOUR-SITE/api/inscriptions?q=globalboost"
```

## Token supply and holders

API calls use the ticker written on chain. For the BSTY token, that's `bst`.

```sh
curl https://YOUR-SITE/api/ord/brc20/ticker/bst
curl https://YOUR-SITE/api/ord/brc20/ticker/bst/holders
```

Amounts come two ways:

- Plain fields such as `minted` are decimal strings, like `"14160000"`.
- `*_units` fields are whole numbers in the token's smallest unit, meaning the amount × 10^decimals.

## A wallet's tokens

```sh
curl https://YOUR-SITE/api/ord/brc20/address/gb1p…
```

Use `available` to show what the wallet can spend, and `transferable` to show what's locked in transfer inscriptions that haven't been sent yet.

## Follow new activity

- Poll `/api/inscriptions?size=20` and look for numbers you haven't seen.
- Poll `/api/ord/brc20/events?limit=50` for token activity.
- Or subscribe to `/feed.json`, a standard JSON Feed of the latest inscriptions.

## Be a good citizen

Cache responses, especially `/content/` files, which never change. Keep polling to once every few seconds at most. For heavy use, [run your own indexer](/learn/run-your-own-indexer). It has the same API, with no limits.
