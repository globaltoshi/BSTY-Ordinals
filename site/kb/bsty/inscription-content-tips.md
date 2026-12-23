---
title: Making good inscriptions
slug: inscription-content-tips
category: Inscriptions
order: 5
summary: File types, sizes and tricks that make inscriptions cheaper and better looking.
---
# Making good inscriptions

An inscription is permanent, so it's worth getting right before you inscribe.

## What's on BSTY so far

At block 613,527, BSTY's 11,298 inscriptions break down like this:

| Content | Inscriptions |
|---|---|
| Text, including 585 BRC-20 operations | about 5,200 |
| JPEG images | about 4,970 |
| PNG images | about 860 |
| MP4 video | 95 |
| PDF | 85 |
| GIF | 64 |

## Pick the right format

| You have | Use | Why |
|---|---|---|
| Photo | WebP or AVIF | Much smaller than JPEG at the same quality |
| Pixel art | PNG (small) | It stays crisp. Explorers scale small images without blurring. |
| Logo or illustration | SVG | Tiny and sharp at any size |
| Interactive art | HTML | Can load other inscriptions with [recursion](/learn/recursion) |
| Long text | `text/plain` or `text/markdown` | Readable everywhere |
| Video | MP4 (H.264), short and small | Plays in every browser |

## Keep it small

Fees depend on size. Before inscribing:

- Resize images to the size they'll actually be seen at.
- Compress them. A few kilobytes is often enough for striking art.
- For collections, inscribe shared code or images once, then reference them with [recursion](/learn/recursion) or [delegates](/learn/delegate).

## HTML inscriptions run in a sandbox

Explorers, including this one, show HTML inscriptions in a sandbox:

- They **can't load files from other websites**. Images, fonts and scripts hosted elsewhere are blocked.
- They **can** load other inscriptions through `/content/<id>`, and chain data through the `/r/` endpoints.

So if your HTML pulls an image from a news site, it shows up broken. Inscribe the image, or embed it as a data URI.

## Prove it's yours

To show that several inscriptions come from the same creator, make them children of one parent inscription that you control. See [Provenance](/learn/provenance). You can also add a title and traits with [Properties](/learn/properties).

## Check before you go

- Is the content type right? A wrong type means it won't display.
- Are you inscribing to a Taproot (`gb1p…`) address that you control?
- Will your wallet keep the inscribed output separate from your spending money? See [Keeping inscriptions safe](/learn/keeping-inscriptions-safe).
