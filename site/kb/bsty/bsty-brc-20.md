---
title: BSTY BRC-20
slug: bsty-brc-20
category: Tokens
order: 10
summary: The exact rules BSTY Ordinals uses for BRC-20 tokens, and how they differ from Bitcoin's.
---
# BSTY BRC-20

BRC-20 tokens are fungible tokens written as small JSON text inscriptions. BSTY follows the Bitcoin BRC-20 rules with two extensions, so the tokens inscribed on BSTY in 2024 stay valid.

> **BSTY:** BSTY's first BRC-20 token is called **BSTY** on this site. On chain its ticker is `bst`, because that's what its deploy inscription says, so mints and transfers of BSTY must use `"tick":"bst"`.

## The three operations

```json
{"p":"brc-20","op":"deploy","tick":"bst","max":"24000000","lim":"200000"}
{"p":"brc-20","op":"mint","tick":"bst","amt":"20000"}
{"p":"brc-20","op":"transfer","tick":"bst","amt":"5000"}
```

| Field | Used in | Meaning |
|---|---|---|
| `p` | all | Must be `brc-20` |
| `op` | all | `deploy`, `mint` or `transfer` |
| `tick` | all | The ticker, 1 to 4 characters, not case sensitive |
| `max` | deploy | Maximum supply |
| `lim` | deploy | Most a single mint may claim (defaults to `max`) |
| `dec` | deploy | Decimal places, 0 to 18 (defaults to 18) |
| `amt` | mint, transfer | Amount. In a deploy without `max`, BSTY reads it as the supply |

All values must be JSON strings, like `"20000"` and not `20000`. The inscription's content type must start with `text/plain` or `application/json`, and the content must not be compressed.

## Where BSTY differs from Bitcoin

1. **Tickers can be 1 to 4 characters.** Bitcoin requires exactly 4. The BSTY token's on-chain ticker, `bst`, has 3, and `GM` has 2.
2. **`amt` works as the supply in a deploy.** The BSTY (`bst`) and `nft` deploys gave their supply as `amt` instead of `max`. When both are present, `max` wins.

## Rules

**Deploy**

- The first valid deploy of a ticker wins; later deploys of the same ticker are ignored. This is why there's exactly one `gm` token, even though three deploys landed in block 507,520.
- The supply may be up to 18,446,744,073,709,551,615 whole tokens.

**Mint**

- A mint counts only after its ticker's deploy.
- It must claim between 1 unit and `lim`.
- When the supply runs out, the last mint is cut down to whatever is left, and later mints are invalid.
- The tokens go to the address the mint inscription is first sent to.

**Transfer**

- Inscribing a transfer locks that amount of the inscriber's *available* balance as *transferable*. It's invalid if the available balance is too small.
- Sending the transfer inscription moves the amount to the receiving address. Only the **first** send counts.
- If it's spent as a fee, the amount returns to the sender. If it's sent to an `OP_RETURN` output, the amount is burned.

**Never valid**

- Reinscriptions.
- Inscriptions made directly into a fee.
- Mints or deploys sent to an `OP_RETURN` output.

## Tokens on BSTY

At block 613,527:

| Token | Deployed | Supply | Mint limit | Mints | Minted |
|---|---|---|---|---|---|
| [BSTY](/token/bst) (on chain: `bst`) | 472,995 | 24,000,000 | 200,000 | 492 | 14,160,000 |
| [nft](/token/nft) | 474,139 | 10,000 | 50 | 37 | 1,850 |
| [GM](/token/gm) | 507,520 | 24,000,000 | 200 | 0 | 0 |

There were also 51 mints of `test`, but `test` was never deployed, so they don't count.

## Balances: available vs transferable

Each address has two balances per token:

- **Available** can be used to inscribe new transfers.
- **Transferable** is locked in transfer inscriptions that haven't been sent yet.

The [token pages](/tokens) show both.

## Checking the rules yourself

These rules are implemented in [bsty-ord](https://github.com/globaltoshi/BSTY-Ordinals), in `src/index/brc20.rs`, with tests. They're checked against the real BSTY chain on every release. Anyone running the indexer gets the same balances.
