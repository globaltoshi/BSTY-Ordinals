---
title: Glossary
slug: glossary
category: Reference
order: 10
summary: Every term you'll meet on this site, in plain language.
---
# Glossary

**Address.** Where BSTY, inscriptions and tokens are sent. Taproot addresses (`gb1p…`) are the usual home for inscriptions.

**BRC-20.** A token format made of JSON text inscriptions: deploy, mint and transfer. See [BSTY BRC-20](/learn/bsty-brc-20).

**BSTY.** The coin of the GlobalBoost-Y blockchain, running since 2014.

**Burn.** Destroying an inscription or tokens on purpose, usually by sending them to an `OP_RETURN` output.

**Cenotaph.** A malformed runestone. Any runes it touches are burned.

**Child / parent.** An inscription can name another as its parent. Only the parent's owner can make children, which proves a common creator. See [Provenance](/learn/provenance).

**Coin control.** A wallet feature that lets you choose exactly which outputs to spend. It's essential for keeping inscriptions safe.

**Commit and reveal.** Inscribing takes two transactions. The commit locks funds to a script that contains the content; the reveal spends it and publishes the content.

**Content type.** The kind of file an inscription holds, such as `image/png` or `text/plain`. It's also called a MIME type.

**Cursed inscription.** On Bitcoin, inscriptions made in unusual ways before a 2024 upgrade got negative numbers. BSTY has none.

**Delegate.** An inscription that shows another inscription's content instead of carrying its own. See [Delegate](/learn/delegate).

**Deploy.** The BRC-20 operation that creates a token and sets its supply and mint limit.

**Edict.** An instruction in a runestone that moves rune balances.

**Envelope.** The part of a transaction that carries an inscription's content and fields. It starts with `OP_FALSE OP_IF "ord"`.

**Etch.** Creating a new rune.

**Indexer.** Software that reads every block and keeps track of inscriptions and token balances. BSTY Ordinals uses bsty-ord.

**Inscription.** Content attached to a single sat and stored on chain.

**Inscription ID.** The reveal transaction ID followed by `i` and an index, such as `304e…ebdi0`. It never changes.

**Inscription number.** The order an inscription was made in, starting from 0. It's easier to say than the ID.

**Metaprotocol.** A label telling indexers that an inscription follows some extra protocol.

**Mint.** Claiming new tokens: a BRC-20 mint inscription, or a rune mint transaction.

**Ordinal theory.** The scheme that numbers every sat and follows it through transactions.

**Output (UTXO).** A chunk of BSTY created by a transaction and not yet spent. Inscriptions and runes live in outputs.

**Postage.** The small amount of BSTY in the output that carries an inscription.

**Recursion.** An inscription that loads other inscriptions or chain data. See [Recursion](/learn/recursion).

**Reinscription.** A second inscription on a sat that already has one. Reinscriptions never count as BRC-20 operations.

**Rune.** A fungible token in the Runes protocol. See [BSTY Runes](/learn/bsty-runes).

**Runestone.** The `OP_RETURN` output that carries rune instructions.

**Sat.** The smallest unit of BSTY: 1/100,000,000 of a coin.

**Satpoint.** Exactly where a sat is: transaction, output and offset.

**Taproot.** A protocol upgrade that inscriptions rely on. Active on BSTY since block 447,552.

**Ticker.** A BRC-20 token's short name: 1 to 4 characters on BSTY.

**Transferable balance.** BRC-20 tokens locked in transfer inscriptions that haven't been sent yet.
