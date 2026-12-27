#!/usr/bin/env python3
"""BSTY Scan: the GlobalBoost-Y block explorer.

Serves the explorer website and its JSON API. Chain data comes from GlobalBoost Core and the
explorer's own index (indexer.py); inscriptions, BRC-20 and runes come from the BSTY Ordinals
indexer and website. Standard library only.

Settings (environment variables):
  NODE_RPC_URL       GlobalBoost Core RPC                    (default http://127.0.0.1:8225)
  RPC_USER / RPC_PASSWORD
  ORD_URL            bsty-ord server                         (default http://127.0.0.1:8080)
  ORDINALS_URL       BSTY Ordinals website, server to server (default http://127.0.0.1:8000).
                     Inscription content comes from here, so its moderation applies here too.
  ORDINALS_PUBLIC_URL  its public address, for links         (default https://ordinals.globalboo.st)
  EXPLORER_PORT      port to listen on                       (default 8001)
  EXPLORER_URL       public address, for share cards         (default: from the request)
  DATA_DIR           where explorer.db is kept               (default ./data)
  TRUST_PROXY        1 when behind a reverse proxy
  EXPLORER_RATE      API requests per visitor per minute     (default 300)
"""

import gzip
import html
import ipaddress
import json
import mimetypes
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import chain  # noqa: E402
import indexer  # noqa: E402
from indexer import SEQ, RpcError  # noqa: E402

env = os.environ.get
NODE_RPC_URL = env("NODE_RPC_URL", "http://127.0.0.1:8225")
RPC_USER, RPC_PASSWORD = env("RPC_USER", ""), env("RPC_PASSWORD", "")
ORD_URL = env("ORD_URL", "http://127.0.0.1:8080").rstrip("/")
ORDINALS_URL = env("ORDINALS_URL", "http://127.0.0.1:8000").rstrip("/")
ORDINALS_PUBLIC_URL = (env("ORDINALS_PUBLIC_URL") or "https://ordinals.globalboo.st").rstrip("/")
PORT = int(env("EXPLORER_PORT", "8001"))
PUBLIC_URL = env("EXPLORER_URL", "").rstrip("/")
DATA_DIR = env("DATA_DIR", os.path.join(HERE, "data"))
TRUST_PROXY = env("TRUST_PROXY", "") in ("1", "true", "yes")
RATE = int(env("EXPLORER_RATE", "") or 300)
STATIC = os.path.join(HERE, "static")
VERSION = "1.0.0"
MAX_TX_HEX = 802_000

KINDS = {"inscriptions": 1, "brc20": 2, "runes": 4, "messages": 8}


class NotFound(Exception):
    pass


def int_param(value, default, lo, hi):
    try:
        return max(lo, min(hi, int(str(value).strip())))
    except (TypeError, ValueError):
        return default


def fetch(url, data=None, timeout=15, headers=None, limit=20_000_000):
    h = {"Accept": "application/json", "User-Agent": "BSTYScan/1.0", **(headers or {})}
    if data is not None:
        h["Content-Type"] = "application/json"
        data = json.dumps(data).encode()
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=h), timeout=timeout) as r:
        return json.loads(r.read(limit))


class Cache:
    """Small time-limited cache. One thread fills an entry while others keep the old value."""

    def __init__(self):
        self.d, self.lock, self.busy = {}, threading.Lock(), {}

    def get(self, key, ttl, fn):
        with self.lock:
            hit = self.d.get(key)
            if hit and hit[0] > time.time():
                return hit[1]
            gate = self.busy.setdefault(key, threading.Lock())
        if hit and not gate.acquire(blocking=False):
            return hit[1]
        if not hit:
            gate.acquire()
        try:
            with self.lock:
                again = self.d.get(key)
                if again and again[0] > time.time():
                    return again[1]
            v = fn()
            with self.lock:
                if len(self.d) > 4000:
                    self.d.clear()
                    self.busy = {key: gate}
                self.d[key] = (time.time() + ttl, v)
            return v
        finally:
            gate.release()

    def clear(self, prefix):
        with self.lock:
            for k in [k for k in self.d if k[0] == prefix]:
                del self.d[k]


# ---------------------------------------------------------------- price


def number(v):
    try:
        n = float(str(v).replace(",", ""))
        return n if n == n and 0 < n < 1e12 else None
    except ValueError:
        return None


def signed(v):
    try:
        n = float(str(v).replace("%", ""))
        return n if n == n else None
    except ValueError:
        return None


def price_from(get):
    """USD price from the first source that answers, in the same order as the GlobalBoost wallets."""
    def paprika():
        q = get("https://api.coinpaprika.com/v1/tickers/bsty-globalboost-y")["quotes"]["USD"]
        return number(q["price"]), signed(q.get("percent_change_24h")), "CoinPaprika"

    def tickers():
        return {t.get("symbol"): t for t in get("https://www.biconomy.com/api/v1/tickers")["ticker"]}

    def biconomy():
        t = tickers()["BSTY_USDT"]
        return number(t["last"]), signed(t.get("change")), "Biconomy"

    def frei():
        t = get("https://api.freiexchange.com/public/ticker/BSTY")["BSTY_BTC"]
        t = t[0] if isinstance(t, list) else t
        return number(t["last"]) * number(tickers()["BTC_USDT"]["last"]), signed(t.get("percent_change_24h")), "FreiExchange"

    for source in (paprika, biconomy, frei):
        try:
            usd, change, name = source()
            if usd:
                return {"usd": usd, "change": change, "source": name, "time": int(time.time())}
        except Exception:
            continue
    return None


# ---------------------------------------------------------------- mempool


class Mempool:
    """Waiting transactions, decoded once each and refreshed every few seconds."""

    def __init__(self, node):
        self.node, self.txs, self.order = node, {}, []
        self.lock = threading.Lock()

    def refresh(self):
        raw = self.node.call("getrawmempool", True)
        with self.lock:
            known = dict(self.txs)
        new = {t: known[t] for t in raw if t in known}
        for txid in sorted((t for t in raw if t not in known), key=lambda t: raw[t].get("time", 0))[-5000:]:
            try:
                tx = self.node.call("getrawtransaction", txid, True)
            except RpcError:
                continue
            fill_prevouts(self.node, tx)
            row, moves = indexer.parse_tx(tx, 10**9)
            info = raw[txid]
            fees = info.get("fees", {})
            if fees.get("base") is not None:
                row["fee"] = chain.sats(fees["base"])
            row.update(time=info.get("time"), weight=info.get("weight") or row["vsize"] * 4, moves=moves,
                       rate=row["fee"] / max(1, row["vsize"]), height=None)
            new[txid] = row
        with self.lock:
            self.txs = new
            self.order = sorted(new, key=lambda t: -new[t]["rate"])

    def run(self):
        while True:
            try:
                self.refresh()
            except Exception:
                pass
            time.sleep(5)

    @staticmethod
    def public(row):
        return {k: row[k] for k in ("txid", "kind", "fee", "vsize", "value", "nin", "nout", "src", "dst", "time", "rate", "height")}

    def view(self, limit=100):
        with self.lock:
            rows = [self.txs[t] for t in self.order]
        # What the next blocks would hold if they were filled from the highest fee rate down.
        blocks, cur, weight = [], [], 0
        for r in rows:
            if weight + r["weight"] > chain.MAX_BLOCK_WEIGHT - 4000 and cur:
                blocks.append(cur)
                cur, weight = [], 0
            cur.append(r)
            weight += r["weight"]
        blocks.append(cur)
        return {
            "count": len(rows), "vsize": sum(r["vsize"] for r in rows), "fees": sum(r["fee"] for r in rows),
            "value": sum(r["value"] for r in rows),
            "blocks": [{
                "txs": len(b), "fees": sum(r["fee"] for r in b), "vsize": sum(r["vsize"] for r in b),
                "weight": sum(r["weight"] for r in b), "rate_min": b[-1]["rate"] if b else None,
                "rate_med": b[len(b) // 2]["rate"] if b else None, "rate_max": b[0]["rate"] if b else None,
            } for b in blocks[:6]],
            "txs": [self.public(r) for r in sorted(rows, key=lambda r: -(r["time"] or 0))[:limit]],
        }

    def for_address(self, a):
        with self.lock:
            hits = [(r, r["moves"][a]) for r in self.txs.values() if a in r["moves"]]
        return [dict(self.public(r), delta=x[0] - x[1]) for r, x in sorted(hits, key=lambda h: -(h[0]["time"] or 0))]


def fill_prevouts(node, tx):
    """Add the spent outputs to a transaction the node returned without them."""
    need = [v for v in tx["vin"] if "txid" in v and "prevout" not in v]
    if not need:
        return
    ids = list({v["txid"] for v in need})
    got = {}
    for i in range(0, len(ids), 50):
        part = ids[i:i + 50]
        got.update(zip(part, node.batch([("getrawtransaction", t, True) for t in part])))
    for v in need:
        prev = got.get(v["txid"])
        if prev and v["vout"] < len(prev["vout"]):
            o = prev["vout"][v["vout"]]
            v["prevout"] = {"value": o["value"], "scriptPubKey": o["scriptPubKey"]}


# ---------------------------------------------------------------- the explorer


def tx_row(r, delta=None):
    d = {
        "txid": r["txid"].hex(), "height": r["seq"] // SEQ, "pos": r["seq"] % SEQ, "kind": r["kind"], "fee": r["fee"], "vsize": r["vsize"],
        "value": r["value"], "nin": r["nin"], "nout": r["nout"], "src": r["src"], "dst": r["dst"],
        "rate": r["fee"] / max(1, r["vsize"]),
    }
    if "time" in r.keys():
        d["time"] = r["time"]
    if delta is not None:
        d["delta"] = delta
    return d


def block_row(r):
    d = dict(r)
    d["hash"] = d["hash"].hex()
    return d


TX_COLS = "t.seq, t.txid, t.kind, t.fee, t.vsize, t.value, t.nin, t.nout, t.src, t.dst, b.time"


class Explorer:
    def __init__(self):
        self.node = indexer.Node(NODE_RPC_URL, RPC_USER, RPC_PASSWORD)
        self.index = indexer.Index(DATA_DIR, self.node)
        self.mempool = Mempool(self.node)
        self.cache = Cache()
        self.index.on_block = lambda: [self.cache.clear(p) for p in ("home", "blocks", "txs", "chart", "mining", "rich")]
        self.price = None

    def start(self):
        for target in (self.index.run, self.mempool.run, self.price_loop):
            threading.Thread(target=target, daemon=True).start()

    def price_loop(self):
        while True:
            p = price_from(lambda u: fetch(u, timeout=12))
            if p or not self.price or time.time() - self.price["time"] > 6 * 3600:
                self.price = p
            time.sleep(120)

    def q(self, sql, args=()):
        c = self.index.reader()
        try:
            return c.execute(sql, args).fetchall()
        finally:
            c.close()

    def one(self, sql, args=()):
        rows = self.q(sql, args)
        return rows[0] if rows else None

    def progress(self):
        c = self.index.reader()
        try:
            p = self.index.progress(c)
        finally:
            c.close()
        p["tip"] = self.index.tip
        p["error"] = self.index.error
        return p

    # ---- upstream services: missing data never breaks a chain page

    def ord(self, path, ttl=15):
        return self.cache.get(("ord", path), ttl, lambda: fetch(ORD_URL + path))

    def site(self, path, ttl=15):
        return self.cache.get(("site", path), ttl, lambda: fetch(ORDINALS_URL + path))

    @staticmethod
    def quiet(fn, default=None):
        try:
            return fn()
        except (urllib.error.URLError, RpcError, OSError, ValueError, KeyError, TypeError):
            return default

    def ordinals_ready(self):
        """False while the ordinals index is well behind the chain, when its answers would be incomplete."""
        h = (self.quiet(lambda: self.ord("/status", 15)) or {}).get("height")
        return h is not None and h >= (self.index.tip or 0) - 3

    def labels(self):
        s = self.quiet(lambda: self.site("/api/site", 120), {}) or {}
        return s.get("labels") or {"bst": "BSTY"}

    # ---- overview

    def network(self):
        def load():
            bc = self.node.call("getblockchaininfo", timeout=20)
            h = bc["blocks"]
            day = self.one("SELECT COUNT(*) n, SUM(txs) txs, SUM(inscriptions) i, SUM(brc20) b, SUM(runes) r, SUM(messages) m, "
                           "SUM(fees) fees, SUM(moved) moved FROM blocks WHERE time > ?", (int(time.time()) - 86400,))
            return {
                "height": h, "hash": bc["bestblockhash"], "time": bc.get("time"), "difficulty": bc["difficulty"],
                "hashrate": self.quiet(lambda: self.node.call("getnetworkhashps", 120)),
                "supply": chain.issued(h), "max_supply": chain.MAX_SUPPLY, "subsidy": chain.subsidy(h + 1),
                "next_halving": (h // chain.HALVING + 1) * chain.HALVING,
                "chain_size": bc.get("size_on_disk"),
                "transactions": (self.quiet(lambda: self.node.call("getchaintxstats")) or {}).get("txcount"),
                "day": {k: day[k] or 0 for k in day.keys()},
                "runes_height": chain.RUNES_HEIGHT,
            }
        return self.cache.get(("home", "network"), 10, load)

    def fees(self):
        def load():
            res = self.quiet(lambda: self.node.batch([("estimatesmartfee", n) for n in (24, 6, 2)]), [None] * 3)
            out = []
            for r in res:
                rate = (r or {}).get("feerate")
                out.append(max(1.0, round(float(rate) * 1e5, 2)) if rate else 1.0)
            return {"low": out[0], "medium": max(out[:2]), "high": max(out)}
        return self.cache.get(("fees",), 60, load)

    def home(self):
        def load():
            return {
                "network": self.network(), "fees": self.fees(), "index": self.progress(),
                "blocks": self.blocks(None, 14)["blocks"], "txs": self.txs(None, None, 12)["txs"],
            }
        d = dict(self.cache.get(("home", "all"), 5, load))
        d["mempool"] = self.mempool.view(8)
        d["price"] = self.price
        d["labels"] = self.labels()
        return d

    def tip(self):
        r = self.one("SELECT height, hash, time FROM blocks ORDER BY height DESC LIMIT 1")
        m = self.mempool
        return {"height": r["height"] if r else None, "hash": r["hash"].hex() if r else None, "time": r["time"] if r else None,
                "mempool": len(m.txs), "price": self.price, "index": self.progress()}

    # ---- blocks

    def blocks(self, before, size):
        def load():
            rows = self.q("SELECT * FROM blocks WHERE height < ? ORDER BY height DESC LIMIT ?", (before if before is not None else 1 << 40, size))
            out = [block_row(r) for r in rows]
            return {"blocks": out, "next": out[-1]["height"] if len(out) == size and out[-1]["height"] > 0 else None}
        return self.cache.get(("blocks", before, size), 10, load)

    def block(self, key):
        key = key.lower()
        if key.isdigit() and len(key) < 10:
            h = int(key)
            try:
                bhash = self.node.call("getblockhash", h)
            except RpcError as e:
                if e.code == -8:
                    raise NotFound("That block hasn't been mined yet.")
                raise
        elif chain.HASH.match(key):
            bhash = key
        else:
            raise NotFound("That isn't a block height or hash.")

        def load():
            try:
                b = self.node.call("getblock", bhash, 1)
            except RpcError as e:
                if e.code == -5:
                    raise NotFound("No block has that hash.")
                raise
            head = {k: b.get(k) for k in ("hash", "height", "time", "mediantime", "size", "weight", "strippedsize", "difficulty", "bits", "nonce",
                                          "versionHex", "merkleroot", "chainwork", "previousblockhash", "nextblockhash", "nTx")}
            head["orphan"] = b["confirmations"] < 0
            row = self.one("SELECT * FROM blocks WHERE height=? AND hash=?", (b["height"], bytes.fromhex(bhash)))
            if row:
                head.update({k: v for k, v in block_row(row).items() if k not in head})
            else:
                full = self.node.call("getblock", bhash, 3)
                rows = [indexer.parse_tx(t, b["height"])[0] for t in full["tx"]]
                name, addr = chain.miner_of(full["tx"][0])
                head.update(txs=len(rows), fees=sum(r["fee"] for r in rows), miner=name, miner_addr=addr, moved=sum(r["value"] for r in rows[1:]),
                            reward=rows[0]["value"], rate_med=None)
            head["subsidy"] = chain.subsidy(b["height"])
            head["coinbase_text"] = self.quiet(lambda: chain.coinbase_text(self.node.call("getblock", bhash, 2)["tx"][0]["vin"][0]["coinbase"]), "")
            return head
        d = dict(self.cache.get(("block", bhash), 20, load))
        if not d["orphan"]:
            d["confirmations"] = max(1, (self.index.tip or d["height"]) - d["height"] + 1)
        return d

    def block_txs(self, height, page, size):
        n = self.one("SELECT txs FROM blocks WHERE height=?", (height,))
        if not n:
            bhash = self.quiet(lambda: self.node.call("getblockhash", height))
            if not bhash:
                raise NotFound("That block hasn't been mined yet.")
            b = self.node.call("getblock", bhash, 3)
            rows = [dict(indexer.parse_tx(t, height)[0], height=height, pos=i, time=b["time"]) for i, t in enumerate(b["tx"])]
            for r in rows:
                r["rate"] = r["fee"] / max(1, r["vsize"])
            return {"total": len(rows), "page": page, "size": size, "txs": rows[page * size:(page + 1) * size]}
        lo = height * SEQ + page * size
        rows = self.q(f"SELECT {TX_COLS} FROM txs t JOIN blocks b ON b.height=t.seq/{SEQ} WHERE t.seq>=? AND t.seq<? ORDER BY t.seq",
                      (lo, min(lo + size, (height + 1) * SEQ)))
        return {"total": n["txs"], "page": page, "size": size, "txs": [tx_row(r) for r in rows]}

    # ---- transactions

    def txs(self, kind, before, size):
        bit = KINDS.get(kind)

        def load():
            where = "t.seq < ?" + (f" AND t.kind & {bit}" if bit else "")
            rows = self.q(f"SELECT {TX_COLS} FROM (SELECT * FROM txs t WHERE {where} ORDER BY t.seq DESC LIMIT ?) t "
                          f"JOIN blocks b ON b.height=t.seq/{SEQ} ORDER BY t.seq DESC", (before or 1 << 60, size))
            return {"txs": [tx_row(r) for r in rows], "next": rows[-1]["seq"] if len(rows) == size else None}
        return self.cache.get(("txs", kind, before, size), 10, load)

    def tx(self, txid):
        if not chain.HASH.match(txid):
            raise NotFound("That isn't a transaction ID.")
        try:
            try:
                t = self.node.call("getrawtransaction", txid, 2)
            except RpcError as e:
                if e.code in (-5, None) and "genesis" in str(e).lower():
                    b = self.node.call("getblock", self.node.call("getblockhash", 0), 2)
                    t = dict(b["tx"][0], blockhash=b["hash"], blocktime=b["time"], confirmations=b["confirmations"])
                else:
                    raise
        except RpcError as e:
            if e.code in (-5, -8):
                raise NotFound("No transaction with that ID is in the chain or waiting to be mined.")
            raise
        fill_prevouts(self.node, t)
        height = None
        if t.get("blockhash"):
            hb = t["blockhash"]
            r = self.one("SELECT height FROM blocks WHERE hash=?", (bytes.fromhex(hb),))
            height = r["height"] if r else self.node.call("getblockheader", hb)["height"]
        row, _ = indexer.parse_tx(t, height if height is not None else 10**9)
        if height is None and txid in self.mempool.txs:
            row["fee"] = self.mempool.txs[txid]["fee"]
        coinbase = "coinbase" in t["vin"][0]
        vins = []
        for v in t["vin"]:
            p = v.get("prevout") or {}
            spk = p.get("scriptPubKey") or {}
            vins.append({
                "txid": v.get("txid"), "vout": v.get("vout"), "coinbase": v.get("coinbase"),
                "coinbase_text": chain.coinbase_text(v["coinbase"]) if coinbase else None,
                "value": chain.sats(p["value"]) if p else None, "address": chain.script_address(spk) if spk else None,
                "type": spk.get("type"), "sequence": v.get("sequence"), "script_sig": (v.get("scriptSig") or {}).get("asm") or None,
                # Inscription data can be hundreds of kilobytes; the raw link has all of it.
                "witness": [w if len(w) <= 400 else w[:400] + f"… ({len(w) // 2:,} bytes)" for w in v.get("txinwitness", [])],
            })
        outs = t["vout"]
        unspent = self.quiet(lambda: self.node.batch([("gettxout", txid, o["n"]) for o in outs[:200]]), [])
        extra = {}
        if height is not None:
            ops = [f"{txid}:{o['n']}" for o in outs[:100]]
            for op, d in zip(ops, self.quiet(lambda: fetch(ORD_URL + "/outputs", ops), []) or []):
                extra[int(op.split(":")[1])] = d
        vouts = []
        for i, o in enumerate(outs):
            spk = o["scriptPubKey"]
            d = {"n": o["n"], "value": chain.sats(o["value"]), "address": chain.script_address(spk), "type": spk.get("type"),
                 "script": spk.get("asm", "")[:2000], "hex": spk.get("hex", "")[:4000],
                 "spent": None if i >= len(unspent) or spk.get("type") == "nulldata" else unspent[i] is None}
            if spk.get("type") == "nulldata" or spk.get("hex", "").startswith("6a"):
                raw = self.quiet(lambda: chain.op_return_data(spk["hex"]), b"") or b""
                d["message"] = None if coinbase else chain.readable(raw)
                d["rune"] = spk["hex"].startswith("6a5d") and (height is None or height >= chain.RUNES_HEIGHT)
            e = extra.get(o["n"])
            if e:
                d["inscriptions"], d["runes"] = e.get("inscriptions") or [], e.get("runes") or {}
            vouts.append(d)
        made = [f"{txid}i{i}" for i in range(min(50, chain.envelopes(t)))] if height is not None else []
        return {
            "txid": txid, "wtxid": t.get("hash"), "height": height, "blockhash": t.get("blockhash"),
            "time": t.get("blocktime") or t.get("time") or (self.mempool.txs.get(txid) or {}).get("time"),
            "confirmations": t.get("confirmations", 0) or 0, "coinbase": coinbase, "version": t["version"], "locktime": t["locktime"],
            "size": t["size"], "vsize": t["vsize"], "weight": t["weight"], "kind": row["kind"], "fee": row["fee"],
            "rate": row["fee"] / max(1, t["vsize"]), "value": row["value"], "value_in": sum(v["value"] or 0 for v in vins) if not coinbase else None,
            "vin": vins, "vout": vouts, "inscriptions": self.inscriptions(made), "labels": self.labels(),
            "brc20": self.quiet(lambda: self.brc20_for(made, height), []) if row["kind"] & 2 else [],
        }

    def inscriptions(self, ids):
        """Catalog details for inscription ids, in order. Ids the indexer doesn't know are dropped."""
        ids = [i for i in ids if chain.INSCRIPTION_ID.match(i)][:200]
        if not ids:
            return []
        got = {}
        for i in range(0, len(ids), 80):
            part = ids[i:i + 80]
            res = self.quiet(lambda: self.site("/api/inscriptions?size=100&ids=" + ",".join(part), 30), {}) or {}
            got.update({x["id"]: x for x in res.get("items", [])})
        return [got[i] for i in ids if i in got]

    def brc20_for(self, ids, height):
        ev = self.ord(f"/brc20/events?height={height}&limit=1000", 60)
        want = set(ids)
        return [e for e in ev if any(v in want for v in e.values() if isinstance(v, str))]

    def raw_tx(self, txid):
        if not chain.HASH.match(txid):
            raise NotFound("That isn't a transaction ID.")
        try:
            return self.node.call("getrawtransaction", txid, False)
        except RpcError as e:
            if e.code == -5:
                raise NotFound("No transaction with that ID.")
            raise

    def broadcast(self, hexs):
        if not isinstance(hexs, str) or not re.fullmatch(r"(?:[0-9a-fA-F]{2})+", hexs.strip()) or len(hexs) > MAX_TX_HEX:
            raise ValueError("Paste a signed transaction as hex.")
        hexs = hexs.strip()
        try:
            check = self.node.call("testmempoolaccept", [hexs])[0]
            if not check.get("allowed"):
                return 422, {"error": "The node rejected it: " + str(check.get("reject-reason", "unknown reason"))}
            return 200, {"txid": self.node.call("sendrawtransaction", hexs)}
        except RpcError as e:
            return 422, {"error": f"The node rejected it: {e}"[:300]}

    # ---- addresses

    def address(self, a):
        if not chain.ADDRESS.match(a):
            raise NotFound("That isn't a BSTY address.")
        row = self.one("SELECT * FROM addrs WHERE address=?", (a,))
        if not row:
            v = self.node.call("validateaddress", a)
            if not v.get("isvalid"):
                raise NotFound("That isn't a valid BSTY address. Check it for a missing or mistyped character.")
        prog = self.progress()
        info = self.quiet(lambda: self.ord(f"/address/{a}", 10), None) if self.ordinals_ready() else None
        pend = self.mempool.for_address(a)
        d = {
            "address": a, "complete": prog["complete"], "indexed_from": prog["from"],
            "balance": row["balance"] if row else 0, "received": row["received"] if row else 0, "sent": row["sent"] if row else 0,
            "txs": row["txs"] if row else 0, "first": row["first"] if row else None, "last": row["last"] if row else None,
            "pending": sum(p["delta"] for p in pend), "pending_txs": pend,
            "inscriptions": len(info.get("inscriptions") or []) if info else None,
            "outputs": len(info.get("outputs") or []) if info else None,
            "runes": info.get("runes_balances") or [] if info else [],
            "brc20": self.quiet(lambda: self.ord(f"/brc20/address/{a}", 15), []), "labels": self.labels(),
            "rank": None,
        }
        if not prog["complete"]:
            # Older blocks are still being read: the ordinals index already has every unspent output.
            d["balance"] = info["sat_balance"] if info else None
            d["received"] = d["sent"] = None
        elif d["balance"]:
            d["rank"] = self.one("SELECT COUNT(*) n FROM addrs WHERE balance > ?", (d["balance"],))["n"] + 1
        mined = self.one("SELECT COUNT(*) n, MAX(miner) name FROM blocks WHERE miner_addr=?", (a,)) if prog["complete"] else None
        d["mined"], d["miner"] = (mined["n"], mined["name"]) if mined else (0, None)
        for k in ("first", "last"):
            if d[k] is not None:
                b = self.one("SELECT time FROM blocks WHERE height=?", (d[k],))
                d[k + "_time"] = b["time"] if b else None
        return d

    def address_txs(self, a, before, size):
        row = self.one("SELECT id FROM addrs WHERE address=?", (a,))
        if not row:
            return {"txs": [], "next": None}
        rows = self.q(f"SELECT {TX_COLS}, h.delta FROM hist h JOIN txs t ON t.seq=h.seq JOIN blocks b ON b.height=h.seq/{SEQ} "
                      "WHERE h.aid=? AND h.seq<? ORDER BY h.seq DESC LIMIT ?", (row["id"], before or 1 << 60, size))
        return {"txs": [tx_row(r, r["delta"]) for r in rows], "next": rows[-1]["seq"] if len(rows) == size else None}

    def address_history(self, a):
        """Balance over time, at most 400 points."""
        row = self.one("SELECT id, txs FROM addrs WHERE address=?", (a,))
        if not row or not self.progress()["complete"]:
            return {"points": []}

        def load():
            c = self.index.reader()
            try:
                step, bal, n, pts = max(1, row["txs"] // 400), 0, 0, []
                last = None
                for seq, delta in c.execute("SELECT seq, delta FROM hist WHERE aid=? ORDER BY seq", (row["id"],)):
                    bal += delta
                    n += 1
                    last = (seq // SEQ, bal)
                    if n % step == 0:
                        pts.append(last)
                if last and (not pts or pts[-1] != last):
                    pts.append(last)
                times = {h: t for h, t in (c.execute("SELECT height, time FROM blocks WHERE height=?", (h,)).fetchone() for h in {p[0] for p in pts})}
                return {"points": [[times[h], b] for h, b in pts]}
            finally:
                c.close()
        return self.cache.get(("addrhist", a), 120, load)

    def address_utxos(self, a, page, size=50):
        try:
            info = self.ord(f"/address/{a}", 10)
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):
                return {"total": 0, "utxos": []}
            raise
        ops = info.get("outputs") or []
        part = ops[page * size:(page + 1) * size]
        det = fetch(ORD_URL + "/outputs", part) if part else []
        return {"total": len(ops), "page": page, "size": size, "utxos": [
            {"txid": op.split(":")[0], "vout": int(op.split(":")[1]), "value": d.get("value"), "confirmations": d.get("confirmations"),
             "inscriptions": len(d.get("inscriptions") or []), "runes": d.get("runes") or {}} for op, d in zip(part, det)]}

    def address_inscriptions(self, a, page, size=24):
        try:
            ids = self.ord(f"/address/{a}", 10).get("inscriptions") or []
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):
                ids = []
            else:
                raise
        return {"total": len(ids), "page": page, "size": size, "items": self.inscriptions(ids[page * size:(page + 1) * size])}

    def rich(self, page, size):
        def load():
            p = self.progress()
            if not p["complete"]:
                return {"ready": False, "progress": p["progress"], "rows": []}
            supply = chain.issued(p["height"])
            rows = self.q("SELECT address, balance, txs, first, last FROM addrs INDEXED BY addrs_rich WHERE balance>0 ORDER BY balance DESC LIMIT ? OFFSET ?", (size, page * size))
            names = {}
            for r in rows:
                m = self.one("SELECT miner FROM blocks WHERE miner_addr=? AND miner IS NOT NULL ORDER BY height DESC LIMIT 1", (r["address"],))
                if m:
                    names[r["address"]] = m["miner"]
            out = [dict(r, rank=page * size + i + 1, share=r["balance"] / supply, miner=names.get(r["address"])) for i, r in enumerate(rows)]
            holders = self.cache.get(("rich", "holders"), 3600, lambda: self.holders(supply))
            return {"ready": True, "page": page, "size": size, "rows": out, "supply": supply, **holders}
        return self.cache.get(("rich", page, size), 120, load)

    def holders(self, supply):
        c = self.index.reader()
        try:
            total = c.execute("SELECT COUNT(*) FROM addrs WHERE balance>0").fetchone()[0]
            ever = c.execute("SELECT COUNT(*) FROM addrs").fetchone()[0]
            tops, run, n = [], 0, 0
            marks = (10, 50, 100, 500, 1000)
            for (b,) in c.execute("SELECT balance FROM addrs INDEXED BY addrs_rich WHERE balance>0 ORDER BY balance DESC LIMIT 1000"):
                run += b
                n += 1
                if n in marks:
                    tops.append({"n": n, "balance": run, "share": run / supply})
            bands = []
            for lo, hi in ((0, 1), (1, 100), (100, 1000), (1000, 10_000), (10_000, 100_000), (100_000, None)):
                r = c.execute("SELECT COUNT(*), COALESCE(SUM(balance),0) FROM addrs WHERE balance>? AND balance>=? AND balance<?",
                              (0, lo * chain.COIN, hi * chain.COIN if hi else 1 << 62)).fetchone()
                bands.append({"from": lo, "to": hi, "addresses": r[0], "balance": r[1]})
            return {"holders": total, "ever": ever, "top": tops, "bands": bands}
        finally:
            c.close()

    # ---- charts and mining

    RANGES = {"24h": (86400, 3600), "7d": (7 * 86400, 6 * 3600), "30d": (30 * 86400, 86400), "90d": (90 * 86400, 86400),
              "1y": (365 * 86400, 7 * 86400), "all": (None, 30 * 86400)}

    def chart(self, rng):
        span, step = self.RANGES.get(rng, self.RANGES["7d"])

        def load():
            now = int(time.time())
            last = self.one("SELECT MAX(time) t FROM blocks")["t"] or now
            now = max(now, last)
            start = ((now - span) // step + 1) * step if span else 0
            c = self.index.reader()
            try:
                rows = c.execute(
                    "SELECT (time/?)*? AS t, COUNT(*) AS blocks, SUM(txs) AS txs, SUM(fees) AS fees, SUM(moved) AS moved, SUM(weight) AS weight, "
                    "AVG(difficulty) AS difficulty, SUM(difficulty) AS work, SUM(inscriptions) AS inscriptions, SUM(brc20) AS brc20, SUM(runes) AS runes, "
                    "SUM(messages) AS messages, AVG(rate_med) AS rate, MIN(height) AS h0, MAX(height) AS h1 FROM blocks WHERE time>=? GROUP BY t ORDER BY t",
                    (step, step, start)).fetchall()
                pts = [dict(r) for r in rows]
                active = {}
                if span and span <= 30 * 86400 and pts:
                    # Distinct addresses per bucket, from the recent-activity table.
                    for t, n in c.execute(
                            f"SELECT (b.time/?)*? AS t, COUNT(DISTINCT r.aid) FROM recent r JOIN blocks b ON b.height=r.seq/{SEQ} "
                            "WHERE r.seq>=? GROUP BY t", (step, step, min(p["h0"] for p in pts) * SEQ)):
                        active[t] = n
            finally:
                c.close()
            if span:  # quiet periods are zero, not missing
                have = {p["t"]: p for p in pts}
                first = max(start, pts[0]["t"]) if pts else start
                blank = dict.fromkeys(("blocks", "txs", "fees", "moved", "weight", "work", "inscriptions", "brc20", "runes", "messages"), 0)
                pts = [have.get(t) or dict(blank, t=t, difficulty=None, rate=None) for t in range(first, now + 1, step)]
            for p in pts:
                p["from"], p["to"] = p.pop("h0", None), p.pop("h1", None)
                width = min(step, now - p["t"] + 1) or 1
                # Expected hashes are difficulty x 2^32 per block, the same formula the node uses.
                p["hashrate"] = p.pop("work") * 4294967296 / width
                p["partial"] = p["t"] + step > now
                if active:
                    p["active"] = active.get(p["t"], 0)
            return {"range": rng, "step": step, "points": pts}
        return self.cache.get(("chart", rng), 60, load)

    def activity(self):
        """The last 24 hours by protocol."""
        def load():
            since = int(time.time()) - 86400
            c = self.index.reader()
            try:
                lo = c.execute("SELECT MIN(height) FROM blocks WHERE time>?", (since,)).fetchone()[0]
                if lo is None:
                    return {"txs": 0, "active": 0, "kinds": {k: {"txs": 0, "active": 0} for k in KINDS}}
                n = c.execute("SELECT COUNT(*) FROM txs WHERE seq>=?", (lo * SEQ,)).fetchone()[0]
                act = c.execute("SELECT COUNT(DISTINCT aid) FROM recent WHERE seq>=?", (lo * SEQ,)).fetchone()[0]
                kinds = {}
                for k, bit in KINDS.items():
                    r = c.execute(f"SELECT COUNT(DISTINCT t.seq), COUNT(DISTINCT r.aid) FROM txs t LEFT JOIN recent r ON r.seq=t.seq WHERE t.seq>=? AND t.kind & {bit}", (lo * SEQ,)).fetchone()
                    kinds[k] = {"txs": r[0], "active": r[1]}
                return {"txs": n, "active": act, "kinds": kinds}
            finally:
                c.close()
        return self.cache.get(("chart", "activity"), 60, load)

    def day(self):
        """Every block of the last 24 hours, in the few fields the block clock draws."""
        def load():
            rows = self.q("SELECT height, time, txs, miner, miner_addr FROM blocks WHERE time>? ORDER BY height DESC LIMIT 1000", (int(time.time()) - 86400,))
            return {"blocks": [dict(r) for r in rows]}
        return self.cache.get(("chart", "day"), 30, load)

    def mining(self, rng):
        span = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400}.get(rng, 7 * 86400)

        def load():
            since = int(time.time()) - span
            pools = {}
            total = {"blocks": 0, "reward": 0, "fees": 0}
            for r in self.q("SELECT miner, miner_addr, COUNT(*) n, SUM(reward) reward, SUM(fees) fees, MAX(height) last, MAX(time) t FROM blocks WHERE time>? GROUP BY miner, miner_addr", (since,)):
                key = r["miner"] or r["miner_addr"] or "Unknown"
                p = pools.setdefault(key, {"name": r["miner"], "address": r["miner_addr"], "addresses": 0, "blocks": 0, "reward": 0, "last": 0, "last_time": 0, "best": 0})
                p["addresses"] += 1
                if r["n"] > p["best"]:
                    p["best"], p["address"] = r["n"], r["miner_addr"]
                p["blocks"] += r["n"]
                p["reward"] += r["reward"]
                if r["last"] > p["last"]:
                    p["last"], p["last_time"] = r["last"], r["t"]
                for k, v in (("blocks", r["n"]), ("reward", r["reward"]), ("fees", r["fees"])):
                    total[k] += v
            out = sorted(pools.values(), key=lambda p: -p["blocks"])
            links = {n: u for _, n, u in chain.POOLS}
            for p in out:
                p.pop("best")
                p["url"] = links.get(p["name"])
                p["share"] = p["blocks"] / max(1, total["blocks"])
            net = self.network()
            spacing = span / total["blocks"] if total["blocks"] else None
            left = net["next_halving"] - net["height"]
            return {"range": rng, "pools": out, "total": total, "spacing": spacing, "network": net,
                    "halving": {"height": net["next_halving"], "blocks_left": left, "eta": int(time.time() + left * (spacing or 630)),
                                "reward": chain.subsidy(net["next_halving"])},
                    "schedule": [{"from": a, "to": b, "reward": chain.subsidy(a), "supply": chain.issued(b)} for a, b in
                                 [(1, 17_290), (17_291, 239_999)] + [(n * chain.HALVING, (n + 1) * chain.HALVING - 1) for n in range(1, 8)]]}
        return self.cache.get(("mining", rng), 60, load)

    def peers(self):
        d = self.site("/api/wallet/chain", 30)
        return {k: d.get(k) for k in ("node", "connections", "peers", "height", "mempool", "size_on_disk", "sync_progress")}

    # ---- tokens

    def tokens(self):
        return {"tokens": self.ord("/brc20/tickers", 30), "labels": self.labels()}

    def token(self, tick):
        # A label such as BSTY also finds its on-chain ticker (bst), unless a ticker has that name.
        names = {v.lower(): k for k, v in self.labels().items()}
        known = {t["tick"] for t in self.ord("/brc20/tickers", 30)}
        t = tick.lower()
        t = t if t in known else names.get(t, t)
        if t not in known:
            raise NotFound("No BRC-20 token has that ticker.")
        q = urllib.parse.quote(t)
        return {"token": self.ord(f"/brc20/ticker/{q}", 15), "holders": self.ord(f"/brc20/ticker/{q}/holders", 30)[:200],
                "events": self.ord(f"/brc20/events?tick={q}&limit=100", 15), "labels": self.labels()}

    def runes(self, page):
        d = self.ord(f"/runes/{page}", 30)
        h = self.index.tip or 0
        return {"entries": d.get("entries", []), "more": d.get("more"), "height": h, "activation": chain.RUNES_HEIGHT}

    # ---- search

    def search(self, q):
        q = q.strip()[:200]
        low = q.lower().lstrip("#")
        out = []

        def add(kind, href, title, note=""):
            out.append({"kind": kind, "href": href, "title": title, "note": note})
        if not q:
            return out
        plain = low.replace(",", "")
        if plain.isdigit() and len(plain) < 10:
            n = int(plain)
            if n <= (self.index.tip or 0):
                add("Block", f"/block/{n}", f"Block {n:,}")
            r = self.quiet(lambda: self.site(f"/api/inscription?id={n}", 60))
            if r:
                add("Inscription", f"/inscription/{r['id']}", f"Inscription {n:,}", r.get("content_type") or "")
        if chain.INSCRIPTION_ID.match(low):
            add("Inscription", f"/inscription/{low}", "Inscription", low)
        if chain.HASH.match(low):
            if self.quiet(lambda: self.node.call("getblockheader", low)):
                add("Block", f"/block/{low}", "Block", low)
            elif low in self.mempool.txs or self.quiet(lambda: self.node.call("getrawtransaction", low, False)):
                add("Transaction", f"/tx/{low}", "Transaction", low)
        if chain.ADDRESS.match(q if not low.startswith("gb1") else low):
            a = low if low.startswith("gb1") else q
            if (self.quiet(lambda: self.node.call("validateaddress", a)) or {}).get("isvalid"):
                add("Address", f"/address/{a}", "Address", a)
        if len(low) <= 30 and not out:
            labels = self.labels()
            for t in self.quiet(lambda: self.ord("/brc20/tickers", 30), []) or []:
                name = labels.get(t["tick"], t["display"])
                if low in t["tick"] or low in name.lower():
                    add("BRC-20", f"/brc20/{urllib.parse.quote(t['tick'])}", name, f"{t['holders']:,} holders")
            rune = re.sub(r"[^A-Z]", "", q.upper())
            if rune and (self.index.tip or 0) >= chain.RUNES_HEIGHT:
                r = self.quiet(lambda: self.ord(f"/rune/{rune}", 30))
                if r:
                    add("Rune", f"/rune/{rune}", r["entry"]["spaced_rune"], f"Rune {r['id']}")
            for p in self.q("SELECT miner, COUNT(*) n FROM blocks WHERE height > ? AND instr(lower(miner), ?) GROUP BY miner LIMIT 3", ((self.index.tip or 0) - 5000, low)):
                add("Miner", "/mining", p["miner"], f"{p['n']:,} of the last 5,000 blocks")
        return out[:12]


# ---------------------------------------------------------------- HTTP

CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-src 'self'; "
       "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'")
# Inscriptions are made by anyone: a sandbox keeps their scripts away from this site.
SANDBOX = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox"

PAGES = re.compile(r"^/(|blocks|block/[^/]+|txs|tx/[^/]+|address/[^/]+|mempool|mining|charts|richlist|brc20|brc20/[^/]+|inscriptions|inscription/[^/]+|"
                   r"runes|rune/[^/]+|network|api|broadcast|search)$")
TITLES = {
    "": ("BSTY Scan, the GlobalBoost-Y block explorer", "Blocks, transactions, addresses, inscriptions, BRC-20 tokens and runes on GlobalBoost-Y (BSTY)."),
    "blocks": ("BSTY blocks", "Every GlobalBoost-Y block, newest first, with miner, fees and transactions."),
    "txs": ("BSTY transactions", "The latest GlobalBoost-Y transactions."), "mempool": ("BSTY mempool", "BSTY transactions waiting to be mined."),
    "mining": ("BSTY mining", "Who mines BSTY, hash rate, difficulty and the next halving."), "charts": ("BSTY charts", "Transactions, fees, hash rate and protocol activity on GlobalBoost-Y."),
    "richlist": ("BSTY rich list", "The largest BSTY addresses and how the supply is spread."), "brc20": ("BRC-20 tokens on BSTY", "Supply, holders and mint progress of every BRC-20 token on GlobalBoost-Y."),
    "inscriptions": ("BSTY inscriptions", "Every inscription on GlobalBoost-Y."), "runes": ("BSTY Runes", "Runes on GlobalBoost-Y."),
    "network": ("BSTY network", "The explorer's GlobalBoost node and its peers."), "api": ("BSTY Scan API", "Free JSON API for GlobalBoost-Y chain data."),
    "broadcast": ("Broadcast a BSTY transaction", "Send a signed transaction to the GlobalBoost-Y network."), "search": ("Search", "Search GlobalBoost-Y."),
}


class Handler(BaseHTTPRequestHandler):
    server_version, sys_version, timeout = "BSTYScan", "", 20
    protocol_version = "HTTP/1.1"
    app: Explorer = None
    hits = {}
    hits_lock = threading.Lock()

    def log_message(self, fmt, *args):
        if env("SITE_LOG"):
            sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    def client_ip(self):
        peer = self.client_address[0]
        # Only a proxy on this machine or a private network is believed about the visitor's address.
        if TRUST_PROXY and ipaddress.ip_address(peer.split("%")[0]).is_private:
            for h in ("CF-Connecting-IP", "X-Real-IP"):
                if self.headers.get(h):
                    return self.headers[h].strip()[:64]
            v = self.headers.get("X-Forwarded-For")
            if v:
                return v.split(",")[-1].strip()[:64]
        return peer

    def limited(self, cost=1):
        """Fixed one-minute windows per visitor."""
        key, win = self.client_ip(), int(time.time()) // 60
        with self.hits_lock:
            if len(self.hits) > 20_000:
                self.hits.clear()
            w, n = self.hits.get(key, (win, 0))
            n = n + cost if w == win else cost
            self.hits[key] = (win, n)
        return n > RATE

    def base_url(self):
        if PUBLIC_URL:
            return PUBLIC_URL
        proto = self.headers.get("X-Forwarded-Proto", "http") if TRUST_PROXY else "http"
        return f"{proto}://{self.headers.get('Host', 'localhost')}"

    def send(self, code, body, ctype="application/json", headers=None, cache="no-store"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, separators=(",", ":")).encode()
        elif isinstance(body, str):
            body = body.encode()
        headers = dict(headers or {})
        if len(body) > 1024 and "gzip" in self.headers.get("Accept-Encoding", "") and re.search(r"text/|json|javascript|svg|xml", ctype):
            body = gzip.compress(body, 5)
            headers["Content-Encoding"] = "gzip"
            headers["Vary"] = "Accept-Encoding"
        self.send_response(code)
        headers = {"Content-Type": ctype, "Content-Length": str(len(body)), "X-Content-Type-Options": "nosniff",
                   "Referrer-Policy": "strict-origin-when-cross-origin", "Cache-Control": cache, **headers}
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def api(self, body, ttl=5, code=200):
        self.send(code, body, cache=f"public, max-age={ttl}" if ttl else "no-store", headers={"Access-Control-Allow-Origin": "*"})

    def guard(self, fn):
        cors = {"Access-Control-Allow-Origin": "*"}
        try:
            fn()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except NotFound as e:
            self.send(404, {"error": str(e)}, headers=cors)
        except ValueError as e:
            self.send(400, {"error": str(e)[:200] if not isinstance(e, json.JSONDecodeError) else "That isn't valid JSON."}, headers=cors)
        except urllib.error.HTTPError as e:
            self.send(404 if e.code in (400, 404) else 502, {"error": "Not found." if e.code in (400, 404) else "The ordinals indexer had a problem."}, headers=cors)
        except (urllib.error.URLError, TimeoutError, OSError):
            self.send(503, {"error": "The node or the ordinals indexer isn't answering. It may be starting up."}, headers=cors)
        except RpcError as e:
            self.send(503 if e.code in (-28, 503, 401) else 502, {"error": "The node is starting up." if e.code == -28 else "The node had a problem with that request."}, headers=cors)
        except Exception as e:  # pragma: no cover
            sys.stderr.write(f"error on {self.path[:200]}: {e!r}\n")
            self.send(500, {"error": "Something went wrong."}, headers=cors)

    def do_HEAD(self):
        self.guard(self.route)

    def do_GET(self):
        self.guard(self.route)

    def do_OPTIONS(self):
        self.send(204, b"", "text/plain", headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST",
                                                   "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400"})

    def do_POST(self):
        self.guard(self.route_post)

    def route_post(self):
        n = int_param(self.headers.get("Content-Length"), -1, -1, 1 << 40)
        if n < 0 or n > MAX_TX_HEX + 1000:
            self.close_connection = True
            return self.send(413, {"error": "That's too large to be a transaction."})
        raw = self.rfile.read(n)
        if urllib.parse.urlparse(self.path).path != "/api/broadcast":
            return self.send(404, {"error": "Not found."})
        if self.limited(10):
            return self.send(429, {"error": "Too many requests. Wait a minute and try again."}, headers={"Retry-After": "60"})
        d = json.loads(raw)
        code, out = self.app.broadcast(d.get("hex") if isinstance(d, dict) else None)
        self.send(code, out, headers={"Access-Control-Allow-Origin": "*"})

    def page(self, path):
        parts = urllib.parse.unquote(path).strip("/").split("/")
        title, desc = TITLES.get(parts[0], TITLES[""])
        if len(parts) == 2:
            k = parts[1][:80]
            names = {"block": f"BSTY block {int(k):,}" if k.isdigit() and len(k) < 12 else f"BSTY block {k[:12]}…", "tx": f"BSTY transaction {k[:12]}…",
                     "address": f"BSTY address {k}", "brc20": f"{self.app.labels().get(k.lower(), k)} BRC-20 token on BSTY", "rune": f"{k} rune on BSTY",
                     "inscription": f"BSTY inscription {k[:12]}"}
            title = names.get(parts[0], title)
            desc = f"{title}: details on BSTY Scan, the GlobalBoost-Y block explorer."
        full = title if parts[0] == "" else f"{title} | BSTY Scan"
        e, base = html.escape, self.base_url()
        meta = (f"<title>{e(full)}</title>\n<meta name=\"description\" content=\"{e(desc)}\">\n<link rel=\"canonical\" href=\"{e(base + path)}\">\n"
                f"<meta property=\"og:type\" content=\"website\">\n<meta property=\"og:site_name\" content=\"BSTY Scan\">\n<meta property=\"og:title\" content=\"{e(full)}\">\n"
                f"<meta property=\"og:description\" content=\"{e(desc)}\">\n<meta property=\"og:url\" content=\"{e(base + path)}\">\n<meta name=\"twitter:card\" content=\"summary\">")
        with open(os.path.join(STATIC, "index.html"), encoding="utf-8") as f:
            page = f.read().replace("<!--META-->", meta).replace("{{ORDINALS}}", e(ORDINALS_PUBLIC_URL))
        if path == "/":  # laid out as the home page from the first paint, so nothing jumps
            page = page.replace("<body>", '<body class="home">', 1)
        self.send(200, page, "text/html; charset=utf-8", cache="no-cache", headers={
            "Content-Security-Policy": CSP, "X-Frame-Options": "SAMEORIGIN", "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()"})

    def static(self, rel):
        full = os.path.normpath(os.path.join(STATIC, rel))
        if not full.startswith(STATIC + os.sep) or not os.path.isfile(full):
            return self.send(404, "Not found", "text/plain")
        ctype = "font/woff2" if full.endswith(".woff2") else mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or "javascript" in ctype:
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            self.send(200, f.read(), ctype, cache="public, max-age=604800" if full.endswith(".woff2") else "public, max-age=300")

    def content(self, path):
        """Inscription content by way of the ordinals site, which holds back anything its moderators hid."""
        try:
            # The preview pages' own scripts and styles come from the indexer.
            base = ORD_URL if path.startswith("/static/") else ORDINALS_URL
            with urllib.request.urlopen(base + path, timeout=30) as r:
                body, ctype = r.read(20_000_000), r.headers.get("Content-Type", "application/octet-stream")
                h = {}
                if r.headers.get("Content-Encoding"):
                    h["Content-Encoding"] = r.headers["Content-Encoding"]
                csp = r.headers.get_all("Content-Security-Policy") or []
        except urllib.error.HTTPError as e:
            return self.send(e.code, "Not available", "text/plain")
        self.send_response(200)
        for k, v in {"Content-Type": ctype, "Content-Length": str(len(body)), "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=3600", **h}.items():
            self.send_header(k, v)
        for v in csp:
            self.send_header("Content-Security-Policy", v)
        self.send_header("Access-Control-Allow-Origin", "*")  # previews run sandboxed, so even their own files are cross-origin
        if not path.startswith("/static/") and not ctype.lower().startswith("application/pdf") and SANDBOX not in csp:
            self.send_header("Content-Security-Policy", SANDBOX)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def route(self):
        app, url = self.app, urllib.parse.urlparse(self.path)
        path = url.path
        p = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        if path != "/" and path.endswith("/"):
            path = path.rstrip("/") or "/"
        if PAGES.match(path):
            return self.page(path)
        if path.startswith("/assets/"):
            return self.static(path[8:])
        if path == "/healthz":
            return self.send(200, {"ok": True, "index": app.progress()})
        if path == "/robots.txt":
            return self.send(200, f"User-agent: *\nDisallow: /api/\nDisallow: /search\nSitemap: {self.base_url()}/sitemap.xml\n", "text/plain")
        if path == "/sitemap.xml":
            urls = "".join(f"<url><loc>{html.escape(self.base_url())}/{t}</loc></url>" for t in TITLES if t not in ("search",))
            return self.send(200, f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>', "application/xml", cache="public, max-age=3600")
        # Inscriptions may load others by relative address, so the recursive endpoints pass through too.
        raw = self.path.split("?", 1)[0].lower()
        if ".." in raw or "\\" in raw or re.search(r"%(2e|2f|5c)", raw):
            raise ValueError("Bad path.")
        if re.match(r"^/(content|preview)/[0-9a-f]{64}i\d{1,6}$", path) or re.match(r"^/r/[A-Za-z0-9/_:.-]{1,200}$", path) or re.match(r"^/static/preview[A-Za-z0-9_.-]*\.(js|mjs|css)$", path):
            return self.content(path)
        if not path.startswith("/api/"):
            return self.send(404, "Not found", "text/plain")
        if self.limited():
            return self.send(429, {"error": "Too many requests. Wait a minute and try again."}, headers={"Retry-After": "60", "Access-Control-Allow-Origin": "*"})
        a = path[5:]
        page = int_param(p.get("page"), 0, 0, 100_000)
        size = int_param(p.get("size"), 25, 1, 100)
        before = int_param(p.get("before"), None, 0, 1 << 60) if p.get("before") else None
        simple = {
            "home": lambda: (app.home(), 3), "tip": lambda: (app.tip(), 3), "network": lambda: (dict(app.network(), fees=app.fees(), price=app.price), 5),
            "blocks": lambda: (app.blocks(before, size), 5), "txs": lambda: (app.txs(p.get("kind"), before, size), 5),
            "mempool": lambda: (app.mempool.view(int_param(p.get("limit"), 100, 0, 1000)), 3), "fees": lambda: (app.fees(), 15),
            "chart": lambda: (app.chart(p.get("range", "7d") if p.get("range") in app.RANGES else "7d"), 30), "activity": lambda: (app.activity(), 30), "day": lambda: (app.day(), 15),
            "mining": lambda: (app.mining(p.get("range") if p.get("range") in ("24h", "7d", "30d") else "7d"), 30),
            "richlist": lambda: (app.rich(min(page, 400), size), 60), "peers": lambda: (app.peers(), 15), "tokens": lambda: (app.tokens(), 15),
            "runes": lambda: (app.runes(page), 15), "price": lambda: (app.price or {"usd": None}, 30),
            "search": lambda: ({"results": app.search(p.get("q", ""))}, 5), "status": lambda: (app.progress(), 3),
        }
        if a in simple:
            body, ttl = simple[a]()
            return self.api(body, ttl)
        if a == "supply":  # plain numbers, the form coin-listing sites read
            return self.send(200, f"{chain.issued(app.index.tip or 0) / chain.COIN:.8f}", "text/plain", cache="public, max-age=60", headers={"Access-Control-Allow-Origin": "*"})
        if a == "maxsupply":
            return self.send(200, f"{chain.MAX_SUPPLY / chain.COIN:.8f}", "text/plain", cache="public, max-age=60", headers={"Access-Control-Allow-Origin": "*"})
        if a == "inscriptions":
            q = {k: p[k] for k in ("kind", "sort", "q", "tick", "height", "page", "size") if k in p}
            return self.api(app.site("/api/inscriptions?" + urllib.parse.urlencode(q), 15), 10)
        m = re.match(r"^(block|tx|address|token|rune|inscription)/([^/]+)(?:/(txs|raw|utxos|inscriptions|history))?$", a)
        if not m:
            raise NotFound("There's no API method at that address. See /api for the list.")
        what, key, sub = m.group(1), urllib.parse.unquote(m.group(2)), m.group(3)
        if what == "block" and not sub:
            return self.api(app.block(key), 10)
        if what == "block" and sub == "txs":
            h = int(key) if key.isdigit() and len(key) < 10 else app.block(key)["height"]
            return self.api(app.block_txs(h, page, int_param(p.get("size"), 25, 1, 1000)), 10)
        if what == "tx" and not sub:
            return self.api(app.tx(key.lower()), 5)
        if what == "tx" and sub == "raw":
            return self.send(200, app.raw_tx(key.lower()), "text/plain", cache="public, max-age=60", headers={"Access-Control-Allow-Origin": "*"})
        if what == "address":
            if key.lower().startswith("gb1"):
                key = key.lower()
            if not chain.ADDRESS.match(key):
                raise NotFound("That isn't a BSTY address.")
            if sub is None:
                return self.api(app.address(key), 5)
            if sub == "txs":
                return self.api(app.address_txs(key, before, size), 5)
            if sub == "utxos":
                return self.api(app.address_utxos(key, page), 5)
            if sub == "inscriptions":
                return self.api(app.address_inscriptions(key, page), 10)
            if sub == "history":
                return self.api(app.address_history(key), 60)
        if what == "token" and not sub:
            return self.api(app.token(key), 10)
        if what == "rune" and not sub and re.match(r"^[A-Za-z•.0-9:]{1,60}$", key):
            return self.api(app.ord(f"/rune/{urllib.parse.quote(key)}", 15), 10)
        if what == "inscription" and not sub and re.match(r"^[0-9a-f]{64}i\d{1,6}$|^\d{1,9}$", key):
            cat = app.site(f"/api/inscription?id={key}", 30)
            return self.api({"catalog": cat, "detail": app.ord(f"/inscription/{cat['id']}", 15), "labels": app.labels()}, 10)
        raise NotFound("There's no API method at that address. See /api for the list.")


def main():
    if not (RPC_USER and RPC_PASSWORD):
        sys.exit("Set RPC_USER and RPC_PASSWORD so the explorer can read the GlobalBoost node.")
    app = Explorer()
    Handler.app = app
    app.start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    print(f"BSTY Scan {VERSION} on http://0.0.0.0:{PORT} (node {NODE_RPC_URL}, ordinals {ORDINALS_URL})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
