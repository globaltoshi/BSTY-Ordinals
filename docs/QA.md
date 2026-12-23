# BSTY Ordinals QA protocol

This is how every change to the indexer and the website is checked before it reaches users, and how a live deployment is checked afterwards. A release ships only when every **gate** below passes.

## 1. Severity levels

| Level | Meaning | Examples | Rule |
|---|---|---|---|
| **P1 – blocker** | Security hole, data wrong, site down or a core page broken | XSS, wrong token balances, inscription page error | Fix before any release; patch release if already live |
| **P2 – major** | A feature doesn't work for some users, or looks clearly broken | Mobile menu unusable, filter returns wrong items | Fix in the next release |
| **P3 – minor** | Polish, wording, small visual issues | Spacing, contrast slightly low | Batch into a later release |

## 2. Automated gates (run by CI on every push)

| Gate | Command | What it proves |
|---|---|---|
| Chain parameters | `cargo test -p ordinals bsty` | BSTY reward schedule, sat numbering |
| BRC-20 and addresses | `cargo test --lib brc20` and `cargo test --lib bsty_` | Token rules; addresses and genesis match globalboostd |
| Website | `python3 -m unittest discover -s site/tests` | Catalog, filters, search, analytics, admin auth, moderation, knowledge base, safe Markdown |
| Website security | (same suite, `SecurityTest`) | Content sandbox, security headers, beacon validation, bad input handling, path traversal, session sign-out, settings validation |
| Browser smoke | `python3 site/tests/ui_smoke.py` | Every page at phone and desktop sizes: no JS errors, no error states, no sideways scrolling, titles, alt text, internal links, keyboard shortcuts, admin login |
| Mainnet verification | `scripts/verify-mainnet.sh` (Verify workflow) | Indexing the real chain gives the known results: 11,298 inscriptions, `bst` 492 mints and 14,160,000 minted, `nft` 37 and 1,850 |

A failing gate blocks the release. Never edit a test just to make it pass; fix the cause, or record why the expected value changed.

## 3. Manual release checklist

Do this on a staging copy (a `docker compose up -d` on a test machine is enough) before bumping the version.

### Pages: check at 390 px (phone) and 1440 px (desktop)

- [ ] Home: the showcase rotates, arrows and dots work, cards open the inscription, stats show the current height
- [ ] Inscriptions: each filter chip, each sort, the text filter, infinite scroll, quick view (arrows, Escape)
- [ ] Inscription pages for an image, text, BRC-20, HTML, video and PDF inscription
- [ ] Tokens list; the `bst` page with all four tabs; a nonexistent token shows the "Nothing here" page
- [ ] Runes countdown; blocks list and "Older blocks"; a block page; an address page
- [ ] Search: a number, a full ID, a block height, an address, a ticker, a word, nonsense
- [ ] Knowledge base: index, search, a long article (TOC links jump correctly), previous/next
- [ ] Every header menu and footer link; browser back/forward
- [ ] The banner shows when set and links correctly

### Admin

- [ ] A wrong password is refused; the right one signs in
- [ ] Dashboard: every range, the chart, CSV export opens in a spreadsheet without warnings
- [ ] Feature, reorder and remove a showcase pick; hide and unhide an inscription (its `/content` returns 451 while hidden)
- [ ] Edit an article with preview, save, view it, then restore it
- [ ] Sign out ends the session on every device

### Accessibility

- [ ] Every page can be used with the keyboard alone; focus is always visible
- [ ] Images have alt text; buttons and inputs have names
- [ ] Text contrast is at least 4.5:1, or 3:1 for large text
- [ ] With "reduce motion" on, nothing animates

### Security spot checks

- [ ] `curl -sI https://SITE/content/<an HTML inscription id>` shows `Content-Security-Policy: sandbox allow-scripts …`
- [ ] `curl -sI https://SITE/` shows the page CSP and `X-Frame-Options: SAMEORIGIN`; `/admin` shows `DENY` and `no-store`
- [ ] Open an HTML inscription's raw content while signed in as admin. In its console, `fetch('/api/admin/me')` must fail.
- [ ] The indexer port (8080) and RPC port (8225) aren't reachable from outside the server

## 4. After every deployment

1. `curl -s https://SITE/healthz` shows `"ok": true` and the catalog synced to the indexer's count.
2. The home page loads, and the block height matches XXplorer within a few blocks.
3. Sign in to `/admin`, then check **System**: the indexer is answering, the catalog was checked recently and there are no errors.
4. Visit a page from a phone, then confirm the visit shows under **Live visitors**.
5. Run the security spot checks above.

## 5. Ongoing

| How often | Task |
|---|---|
| Daily (automatic) | The site follows new blocks every 30 seconds; check **System** if the height stops moving |
| Weekly | Review **Moderation** for new inscriptions you don't want shown; skim **Dashboard** for unusual traffic spikes |
| Monthly | Pull updated images (`docker compose pull && docker compose up -d`); back up the `site-data` volume (analytics, settings, article edits) |
| Each GlobalBoost Core release | Re-run the Verify workflow against a fresh snapshot |
| Quarterly | Repeat the security review; rotate `ADMIN_PASSWORD` (this signs everyone out) |

## 6. Incidents

- **Bad content showing:** in **Admin → Moderation**, hide it by number. It disappears from the site immediately.
- **Admin password exposed:** change `ADMIN_PASSWORD` in `.env` and run `docker compose up -d site`. Every existing session stops working.
- **Wrong numbers on the site:** compare with the indexer's own explorer on port 8080 (from the server) and with XXplorer, then rerun `scripts/verify-mainnet.sh`. If the index is corrupt, see [Reindexing](https://github.com/globaltoshi/BSTY-Ordinals/blob/main/docs/src/guides/reindexing.md).
- **Site down:** check `docker compose ps` and `docker compose logs site indexer node`. The site keeps serving what it has while the indexer restarts.
