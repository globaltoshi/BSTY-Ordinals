"""The explorer's own index: blocks, transactions, and every address's balance and history.

It reads blocks from GlobalBoost Core (getblock verbosity 3, which includes the coins each
transaction spends) into one SQLite file. The newest blocks are read first, so the site is
useful within seconds; older blocks fill in behind it, and new blocks keep being added.
Address totals are sums, so the order blocks arrive in doesn't matter.
"""

import base64
import http.client
import json
import os
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

import chain

SEQ = 65_536  # transaction key = block height * SEQ + position in the block
RECENT = 6_000  # blocks (about six weeks) whose address activity is kept for charts and reorgs
BATCH = 400


class RpcError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class Node:
    """GlobalBoost Core JSON-RPC with one kept-alive connection per thread."""

    def __init__(self, url, user, password):
        u = urllib.parse.urlparse(url)
        self.host, self.port, self.path = u.hostname, u.port or 8225, u.path or "/"
        self.auth = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()
        self.local = threading.local()

    def _post(self, body, timeout):
        fresh = getattr(self.local, "conn", None) is None
        for attempt in (0, 1):
            if getattr(self.local, "conn", None) is None:
                self.local.conn = http.client.HTTPConnection(self.host, self.port, timeout=timeout)
            c = self.local.conn
            try:
                if c.sock:
                    c.sock.settimeout(timeout)
                c.request("POST", self.path, body, {"Authorization": self.auth, "Content-Type": "application/json"})
                r = c.getresponse()
                data = r.read()
                if r.status == 401:
                    raise RpcError(401, "the node refused the RPC login")
                return data
            except (http.client.HTTPException, OSError):
                # An idle connection the node has closed: open a new one and try once more.
                self.close()
                if attempt or fresh:
                    raise

    def close(self):
        c = getattr(self.local, "conn", None)
        self.local.conn = None
        if c:
            c.close()

    def call(self, method, *params, timeout=60):
        data = self._post(json.dumps({"jsonrpc": "1.0", "id": 1, "method": method, "params": params}), timeout)
        try:
            out = json.loads(data)
        except ValueError:
            raise RpcError(503, "the node is busy")
        if out.get("error"):
            raise RpcError(out["error"].get("code"), out["error"].get("message", "node error"))
        return out["result"]

    def batch(self, calls, timeout=180):
        """[(method, params…)] -> results in order; a failed call gives None."""
        if not calls:
            return []
        body = json.dumps([{"jsonrpc": "1.0", "id": i, "method": m[0], "params": m[1:]} for i, m in enumerate(calls)])
        out = json.loads(self._post(body, timeout))
        if isinstance(out, dict):
            raise RpcError(503, "the node is busy")
        res = [None] * len(calls)
        for x in out:
            if not x.get("error"):
                res[x["id"]] = x["result"]
        return res


SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v);
CREATE TABLE IF NOT EXISTS blocks (
  height INTEGER PRIMARY KEY, hash BLOB, time INTEGER, txs INTEGER, size INTEGER, weight INTEGER,
  fees INTEGER, reward INTEGER, moved INTEGER, difficulty REAL, miner TEXT, miner_addr TEXT,
  rate_min REAL, rate_med REAL, rate_max REAL,
  inscriptions INTEGER, brc20 INTEGER, runes INTEGER, messages INTEGER);
CREATE INDEX IF NOT EXISTS blocks_hash ON blocks(hash);
CREATE INDEX IF NOT EXISTS blocks_time ON blocks(time);
CREATE TABLE IF NOT EXISTS txs (
  seq INTEGER PRIMARY KEY, txid BLOB, kind INTEGER, fee INTEGER, vsize INTEGER, value INTEGER,
  nin INTEGER, nout INTEGER, src TEXT, dst TEXT);
CREATE INDEX IF NOT EXISTS txs_k1 ON txs(seq) WHERE kind & 1;
CREATE INDEX IF NOT EXISTS txs_k2 ON txs(seq) WHERE kind & 2;
CREATE INDEX IF NOT EXISTS txs_k4 ON txs(seq) WHERE kind & 4;
CREATE INDEX IF NOT EXISTS txs_k8 ON txs(seq) WHERE kind & 8;
CREATE TABLE IF NOT EXISTS addrs (
  id INTEGER PRIMARY KEY, address TEXT UNIQUE, balance INTEGER, received INTEGER, sent INTEGER,
  txs INTEGER, first INTEGER, last INTEGER);
CREATE TABLE IF NOT EXISTS hist (aid INTEGER, seq INTEGER, delta INTEGER, PRIMARY KEY (aid, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS recent (seq INTEGER, aid INTEGER, received INTEGER, sent INTEGER, PRIMARY KEY (seq, aid)) WITHOUT ROWID;
"""


def parse_tx(tx, height):
    """Row values and per-address (received, sent) for one decoded transaction with prevouts."""
    moves, src, dst = {}, [], []
    coinbase = "coinbase" in tx["vin"][0]
    total_in = 0
    for vin in tx["vin"]:
        prev = vin.get("prevout")
        if not prev:
            continue
        v = chain.sats(prev["value"])
        total_in += v
        a = chain.script_address(prev["scriptPubKey"])
        if a:
            r, s = moves.get(a, (0, 0))
            moves[a] = (r, s + v)
            if a not in src:
                src.append(a)
    total_out = 0
    for o in tx["vout"]:
        v = chain.sats(o["value"])
        total_out += v
        a = chain.script_address(o["scriptPubKey"])
        if a:
            r, s = moves.get(a, (0, 0))
            moves[a] = (r + v, s)
            if a not in dst:
                dst.append(a)
    fee = 0 if coinbase else chain.sats(tx["fee"]) if "fee" in tx else max(0, total_in - total_out) if total_in else 0
    # The recipient shown in lists: the first output that isn't change back to a sender.
    to = [a for a in dst if a not in src] or dst
    row = {
        "txid": tx["txid"], "kind": chain.tx_kind(tx, height), "fee": fee, "vsize": tx["vsize"], "value": total_out,
        "nin": 0 if coinbase else len(tx["vin"]), "nout": len(tx["vout"]),
        "src": src[0] if len(src) == 1 else None, "dst": to[0] if len(to) == 1 else None,
    }
    return row, moves


class Index:
    def __init__(self, data_dir, node):
        os.makedirs(data_dir, exist_ok=True)
        self.path = os.path.join(data_dir, "explorer.db")
        self.node = node
        self.db = sqlite3.connect(self.path, check_same_thread=False, timeout=60, isolation_level=None)
        for p in ("journal_mode=WAL", "synchronous=NORMAL", "cache_size=-100000", "temp_store=MEMORY"):
            self.db.execute(f"PRAGMA {p}")
        self.db.executescript(SCHEMA)
        self.pool = ThreadPoolExecutor(3)
        self.error = None
        self.tip = None
        self.on_block = lambda: None

    # ---- reading (any thread)

    def reader(self):
        c = sqlite3.connect(f"file:{urllib.parse.quote(self.path)}?mode=ro", uri=True, timeout=20)
        c.row_factory = sqlite3.Row
        return c

    # ---- state

    def meta(self, k, default=None):
        r = self.db.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
        return r[0] if r else default

    def set_meta(self, k, v):
        self.db.execute("INSERT OR REPLACE INTO meta VALUES (?,?)", (k, v))

    # ---- writing (the indexer thread only)

    def fetch(self, heights):
        """Decoded blocks for a list of heights, a few requests at a time."""
        hashes = self.node.batch([("getblockhash", h) for h in heights])
        if None in hashes:
            raise RpcError(-1, "the chain changed while reading; trying again")
        parts = [hashes[i:i + 20] for i in range(0, len(hashes), 20)]
        for part in self.pool.map(lambda hs: self.node.batch([("getblock", h, 3) for h in hs]), parts):
            for b in part:
                if b is None:
                    raise RpcError(-1, "a block couldn't be read; trying again")
                yield b

    def add(self, blocks, tip, bounds):
        """Store blocks and the new index bounds in one transaction."""
        block_rows, tx_rows, totals, moves_rows = [], [], {}, []
        for b in blocks:
            h = b["height"]
            fees = moved = 0
            counts = [0, 0, 0, 0]
            rates = []
            for pos, tx in enumerate(b["tx"]):
                row, moves = parse_tx(tx, h)
                seq = h * SEQ + pos
                tx_rows.append((seq, bytes.fromhex(row["txid"]), row["kind"], row["fee"], row["vsize"], row["value"],
                                row["nin"], row["nout"], row["src"], row["dst"]))
                if pos:
                    fees += row["fee"]
                    moved += row["value"]
                    rates.append(row["fee"] / max(1, row["vsize"]))
                for i in range(4):
                    counts[i] += bool(row["kind"] >> i & 1)
                if h == 0:
                    continue  # the genesis reward can't be spent, so it isn't anyone's balance
                for a, (r, s) in moves.items():
                    moves_rows.append((a, seq, r, s))
                    t = totals.get(a)
                    if t is None:
                        totals[a] = [r, s, 1, h, h]
                    else:
                        t[0] += r
                        t[1] += s
                        t[2] += 1
                        t[3] = min(t[3], h)
                        t[4] = max(t[4], h)
            rates.sort()
            miner, maddr = chain.miner_of(b["tx"][0])
            block_rows.append((
                h, bytes.fromhex(b["hash"]), b["time"], len(b["tx"]), b["size"], b["weight"], fees,
                sum(chain.sats(o["value"]) for o in b["tx"][0]["vout"]), moved, b["difficulty"], miner, maddr,
                rates[0] if rates else None, rates[len(rates) // 2] if rates else None, rates[-1] if rates else None, *counts))
        db = self.db
        db.execute("BEGIN IMMEDIATE")
        try:
            db.executemany(f"INSERT INTO blocks VALUES ({','.join('?' * 19)})", block_rows)
            db.executemany("INSERT INTO txs VALUES (?,?,?,?,?,?,?,?,?,?)", tx_rows)
            ids = {}
            for a in sorted(totals):
                r, s, n, first, last = totals[a]
                ids[a] = db.execute(
                    "INSERT INTO addrs (address,balance,received,sent,txs,first,last) VALUES (?,?,?,?,?,?,?) "
                    "ON CONFLICT(address) DO UPDATE SET balance=balance+excluded.balance, received=received+excluded.received, "
                    "sent=sent+excluded.sent, txs=txs+excluded.txs, first=MIN(first,excluded.first), last=MAX(last,excluded.last) "
                    "RETURNING id", (a, r - s, r, s, n, first, last)).fetchone()[0]
            db.executemany("INSERT INTO hist VALUES (?,?,?)", sorted((ids[a], q, r - s) for a, q, r, s in moves_rows))
            floor = (tip - RECENT) * SEQ
            db.executemany("INSERT INTO recent VALUES (?,?,?,?)", sorted((q, ids[a], r, s) for a, q, r, s in moves_rows if q >= floor))
            for k, v in bounds.items():
                self.set_meta(k, v)
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            raise

    def undo_top(self, height):
        """Remove a block that is no longer on the best chain."""
        lo, hi = height * SEQ, (height + 1) * SEQ
        db = self.db
        db.execute("BEGIN IMMEDIATE")
        try:
            for seq, aid, r, s in db.execute("SELECT seq, aid, received, sent FROM recent WHERE seq>=? AND seq<?", (lo, hi)).fetchall():
                db.execute("DELETE FROM hist WHERE aid=? AND seq=?", (aid, seq))
                last = db.execute("SELECT MAX(seq) FROM hist WHERE aid=?", (aid,)).fetchone()[0]
                if last is None:
                    db.execute("DELETE FROM addrs WHERE id=?", (aid,))
                else:
                    db.execute("UPDATE addrs SET balance=balance-?, received=received-?, sent=sent-?, txs=txs-1, last=? WHERE id=?",
                               (r - s, r, s, last // SEQ, aid))
            for t, c in (("recent", "seq"), ("txs", "seq")):
                db.execute(f"DELETE FROM {t} WHERE {c}>=? AND {c}<?", (lo, hi))
            db.execute("DELETE FROM blocks WHERE height=?", (height,))
            self.set_meta("hi", height - 1)
            db.execute("COMMIT")
        except BaseException:
            db.execute("ROLLBACK")
            raise

    def forward(self, tip):
        """Follow the tip, stepping back first if the chain reorganized."""
        hi = self.meta("hi")
        if hi is None:
            self.db.execute("BEGIN")
            self.set_meta("hi", tip)
            self.set_meta("lo", tip + 1)
            self.db.execute("COMMIT")
            hi = tip
        while hi >= self.meta("lo"):
            row = self.db.execute("SELECT hash FROM blocks WHERE height=?", (hi,)).fetchone()
            if row is None:
                break
            try:
                if hi <= tip and self.node.call("getblockhash", hi) == row[0].hex():
                    break
            except RpcError as e:
                if e.code != -8:  # -8: height out of range, so the block is gone
                    raise
            self.undo_top(hi)
            hi -= 1
        changed = False
        while hi < tip:
            heights = list(range(hi + 1, min(tip, hi + BATCH) + 1))
            blocks = list(self.fetch(heights))
            # Every block must build on the one before it, or a reorg happened mid-read.
            prev = self.db.execute("SELECT hash FROM blocks WHERE height=?", (hi,)).fetchone()
            prev = prev[0].hex() if prev else None
            for b in blocks:
                if prev and b.get("previousblockhash") != prev:
                    return changed
                prev = b["hash"]
            self.add(blocks, tip, {"hi": heights[-1]})
            hi = heights[-1]
            changed = True
        if changed:
            self.db.execute("DELETE FROM recent WHERE seq < ?", ((tip - RECENT - 200) * SEQ,))
        return changed

    def backfill(self, tip):
        """One batch of older blocks. Returns False once the whole chain is in."""
        lo = self.meta("lo")
        if lo == 0:
            return False
        size = 100 if lo > tip - 300 else BATCH  # a small first batch, so the site has data right away
        start = max(0, lo - size)
        blocks = list(self.fetch(list(range(start, lo))))
        self.add(blocks, tip, {"lo": start})
        if start == 0:
            self.finish()
        return True

    def finish(self):
        self.db.execute("CREATE INDEX IF NOT EXISTS addrs_rich ON addrs(balance DESC)")
        self.db.execute("CREATE INDEX IF NOT EXISTS blocks_miner ON blocks(miner_addr, height)")
        self.db.execute("ANALYZE")
        self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")

    def progress(self, c):
        m = {r["k"]: r["v"] for r in c.execute("SELECT k, v FROM meta")}
        hi, lo = m.get("hi"), m.get("lo")
        if hi is None:
            return {"ready": False, "complete": False, "height": None, "from": None, "progress": 0.0}
        return {"ready": hi >= lo, "complete": lo == 0, "height": hi, "from": lo, "progress": round((hi - lo + 1) / (hi + 1), 4)}

    def run(self):
        while True:
            try:
                tip = self.node.call("getblockcount")
                self.tip = tip
                changed = self.forward(tip)
                more = self.backfill(tip)
                self.error = None
                if changed:
                    self.on_block()
                if not more:
                    time.sleep(5)
            except Exception as e:  # the node is starting, or restarting
                self.error = str(e)[:200]
                sys.stderr.write(f"index: {e!r}\n")
                time.sleep(5)
