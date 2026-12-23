---
title: Keeping inscriptions safe
slug: keeping-inscriptions-safe
category: Start here
order: 30
summary: How not to lose an inscription by spending it as an ordinary coin, plus scams to avoid.
---
# Keeping inscriptions safe

An inscription lives on one specific sat inside one specific transaction output. To a normal wallet that output looks like any other small amount of BSTY. **If your wallet spends that output to pay someone or to cover a fee, the inscription goes with it.** Usually that means it ends up with the recipient, or with the miner.

## The golden rules

1. **Keep inscriptions in their own wallet.** Use a separate wallet (or at least separate addresses) for inscriptions, and don't spend ordinary BSTY from it.
2. **Use coin control.** If your wallet lets you choose which outputs to spend, never select an output that holds an inscription. In GlobalBoost Core, turn on coin control under *Settings → Options → Wallet*.
3. **Check before you send.** Look up your address on this site. Every inscription you hold is listed, along with the output it sits in (its *location*).
4. **Send inscriptions on purpose.** When you transfer an inscription, make sure its output is the first input. Make sure the output going to the recipient is big enough to carry the inscribed sat.
5. **Back up your wallet.** An inscription is only as safe as the keys that control it.

## Why it's easy to get wrong

BSTY nodes and wallets don't know about inscriptions. Ordinal theory is a way of *interpreting* the chain, not a rule the network enforces. A wallet that isn't inscription-aware will happily merge an inscribed output with others to make a payment. The sats are spent "first in, first out". Your inscribed sat simply follows those rules and lands wherever the transaction sends it.

## BRC-20 transfers need extra care

A BRC-20 transfer happens in two steps: first you inscribe a *transfer* to yourself, then you send that inscription to the recipient.

- If the transfer inscription gets **spent as a fee**, the amount goes back to your available balance. That's safe, but your effort and fees are wasted.
- If it's sent to an `OP_RETURN` output, the tokens are **burned for good**.

See [BSTY BRC-20](/learn/bsty-brc-20).

## Scams to watch for

- **Fake support.** No one from GlobalBoost will ever ask for your seed phrase, private keys or wallet file. Anyone who does is a scammer.
- **Look-alike sites.** Check the address bar. Bookmark the real sites and links you use, starting from [globalboo.st](https://globalboo.st/).
- **"Airdrops" that need a signature.** Signing a message can't move coins, but signing a *transaction* can. Read what you sign.
- **Fake tokens.** On BRC-20, the first valid deploy of a ticker is the real one. A later deploy with the same ticker is ignored, however it's marketed. Check the token page here for its deploy block.
- **Inscriptions that look valuable.** Anyone can inscribe anything, including copies of famous images. Check the inscription number, the block and the provenance (parent inscriptions).

## If something went wrong

Transactions on BSTY are final. If an inscription was sent somewhere by mistake, only whoever now controls it can send it back. Look up its new owner on its inscription page.
