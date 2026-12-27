"""Light-wallet API for the GlobalBoost Android wallet (and other light clients).

Phones keep their keys and sign their own transactions. This API only reads the
chain and relays signed transactions:

  GET  /api/wallet/info        tip height, history start, fee estimates
  POST /api/wallet/utxos       unspent outputs of up to 200 addresses, with
                               inscription and rune flags (so wallets never spend them as fees)
  POST /api/wallet/history     transactions touching those addresses, newest first
  POST /api/wallet/broadcast   relay a signed transaction (checked with testmempoolaccept)
  GET  /api/wallet/tx/<txid>   confirmations of one transaction

History comes from a small index built here, from WALLET_API_START (or the tip
when the API first starts) onward: phone wallets are new, so that covers them.
Balances are always complete, because unspent outputs come from the indexer's
address index.

Environment:
  NODE_RPC_URL       GlobalBoost Core RPC (default http://127.0.0.1:8225)
  RPC_USER / RPC_PASSWORD
  WALLET_API_START   first block height to index history from (default: tip at first start)
  WALLET_API_RATE    requests per IP per minute (default 600)
"""

import base64
import json
import os
import re
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request

from chainstats import ChainStats

NODE_RPC_URL = os.environ.get("NODE_RPC_URL", "http://127.0.0.1:8225").rstrip("/")
RPC_USER = os.environ.get("RPC_USER", "")
RPC_PASSWORD = os.environ.get("RPC_PASSWORD", "")
START = os.environ.get("WALLET_API_START", "")
# Requests per IP per minute (broadcasts count 5). Phones on one mobile network can share an IP.
RATE = int(os.environ.get("WALLET_API_RATE", "600") or 600)

MAX_ADDRESSES = 200
MAX_TX_HEX = 2 * 400_000 + 2_000  # largest standard transaction
SAT = 100_000_000
TXID = re.compile(r"^[0-9a-f]{64}$")
# bech32 (gb1…, gbrt1…, tgb1…) or base58 (X/Y/x/y…); the node checks the rest
ADDRESS = re.compile(r"^((gb|gbrt|tgb)1[02-9ac-hj-np-z]{11,87}|[1-9A-HJ-NP-Za-km-z]{25,35})$")


class RpcError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def rpc(method, *params, timeout=60):
    body = json.dumps({"jsonrpc": "1.0", "id": "wapi", "method": method, "params": list(params)}).encode()
    req = urllib.request.Request(NODE_RPC_URL, data=body, headers={"Content-Type": "application/json"})
    token = base64.b64encode(f"{RPC_USER}:{RPC_PASSWORD}".encode()).decode()
    req.add_header("Authorization", f"Basic {token}")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            out = json.loads(resp.read())
    except urllib.error.HTTPError as e:
        try:
            out = json.loads(e.read())
        except Exception:
            raise RpcError(e.code, f"node HTTP {e.code}")
    if out.get("error"):
        raise RpcError(out["error"].get("code"), out["error"].get("message", "node error"))
    return out["result"]


def sats(value):
    return int(round(float(value) * SAT))


def spk_address(spk):
    return spk.get("address") or ((spk.get("addresses") or [None])[0])


class WalletApi:
    def __init__(self, data_dir, ord_client):
        self.ord = ord_client
        self.db = sqlite3.connect(os.path.join(data_dir, "wallet.db"), check_same_thread=False, timeout=30)
        self.lock = threading.Lock()
        with self.lock:
            self.db.executescript(
                """
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
                CREATE TABLE IF NOT EXISTS blocks (height INTEGER PRIMARY KEY, hash TEXT, time INTEGER);
                CREATE TABLE IF NOT EXISTS hist (
                  address TEXT, txid TEXT, height INTEGER, delta INTEGER,
                  PRIMARY KEY (address, txid));
                CREATE INDEX IF NOT EXISTS hist_height ON hist (height);
                """
            )
        self.fees = (0, None)
        self.chain_cache = (0, None)
        self.stats = ChainStats(rpc)
        self.hash_hist = (0, 0, [])  # (time, tip, points)
        self.mempool = (0, {})
        self.rate = {}
        self.ready = False
        self.error = ""

    # ------------------------------------------------------------ index

    def meta(self, k, v=None):
        with self.lock:
            if v is None:
                row = self.db.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
                return row[0] if row else None
            self.db.execute("INSERT OR REPLACE INTO meta VALUES (?,?)", (k, str(v)))
            self.db.commit()

    def start_height(self):
        s = self.meta("start")
        if s is None:
            s = int(START) if START.strip().isdigit() else rpc("getblockcount")
            self.meta("start", s)
        return int(s)

    def indexed_height(self):
        with self.lock:
            row = self.db.execute("SELECT MAX(height) FROM blocks").fetchone()
        return row[0] if row and row[0] is not None else self.start_height() - 1

    def block_deltas(self, block):
        """address -> {txid: delta sats} for one block (verbosity 3 includes prevouts)."""
        out = {}
        for tx in block.get("tx", []):
            txid = tx["txid"]
            for vin in tx.get("vin", []):
                prev = vin.get("prevout")
                if not prev:
                    continue
                a = spk_address(prev.get("scriptPubKey", {}))
                if a:
                    d = out.setdefault(a, {})
                    d[txid] = d.get(txid, 0) - sats(prev["value"])
            for vout in tx.get("vout", []):
                a = spk_address(vout.get("scriptPubKey", {}))
                if a:
                    d = out.setdefault(a, {})
                    d[txid] = d.get(txid, 0) + sats(vout["value"])
        return out

    def index_block(self, height):
        h = rpc("getblockhash", height)
        block = rpc("getblock", h, 3, timeout=120)
        rows = [(a, txid, height, delta) for a, txs in self.block_deltas(block).items() for txid, delta in txs.items()]
        with self.lock:
            self.db.execute("DELETE FROM hist WHERE height=?", (height,))
            self.db.executemany("INSERT OR REPLACE INTO hist VALUES (?,?,?,?)", rows)
            self.db.execute("INSERT OR REPLACE INTO blocks VALUES (?,?,?)", (height, h, block.get("time", 0)))
            self.db.commit()

    def rollback_reorg(self):
        """Undo blocks that are no longer on the best chain."""
        top = self.indexed_height()
        with self.lock:
            rows = self.db.execute("SELECT height, hash FROM blocks WHERE height > ? ORDER BY height DESC LIMIT 100", (top - 100,)).fetchall()
        for height, h in rows:
            try:
                if rpc("getblockhash", height) == h:
                    return
            except RpcError:
                pass
            with self.lock:
                self.db.execute("DELETE FROM hist WHERE height=?", (height,))
                self.db.execute("DELETE FROM blocks WHERE height=?", (height,))
                self.db.commit()

    def sync_once(self):
        self.rollback_reorg()
        tip = rpc("getblockcount")
        h = self.indexed_height()
        while h < tip:
            h += 1
            self.index_block(h)
        self.ready = True
        self.error = ""

    def run(self):
        while True:
            try:
                self.sync_once()
            except Exception as e:  # node starting, network blips
                self.error = str(e)[:200]
            time.sleep(10)

    # ------------------------------------------------------------ mempool

    def mempool_view(self):
        """address -> {txid: delta}, plus spent outpoints, for unconfirmed transactions (cached 10 s)."""
        at, view = self.mempool
        if time.time() - at < 10:
            return view
        deltas, spent, outputs = {}, set(), {}
        for txid in rpc("getrawmempool")[:3000]:
            try:
                tx = rpc("getrawtransaction", txid, True)
            except RpcError:
                continue
            for vin in tx.get("vin", []):
                if "txid" not in vin:
                    continue
                spent.add(f"{vin['txid']}:{vin['vout']}")
                try:
                    prev = rpc("getrawtransaction", vin["txid"], True)["vout"][vin["vout"]]
                except (RpcError, IndexError, KeyError):
                    continue
                a = spk_address(prev.get("scriptPubKey", {}))
                if a:
                    d = deltas.setdefault(a, {})
                    d[txid] = d.get(txid, 0) - sats(prev["value"])
            for vout in tx.get("vout", []):
                a = spk_address(vout.get("scriptPubKey", {}))
                if a:
                    d = deltas.setdefault(a, {})
                    d[txid] = d.get(txid, 0) + sats(vout["value"])
                    outputs.setdefault(a, []).append({
                        "txid": txid, "vout": vout["n"], "value": sats(vout["value"]),
                        "script": vout["scriptPubKey"].get("hex", ""),
                    })
        view = {"deltas": deltas, "spent": spent, "outputs": outputs}
        self.mempool = (time.time(), view)
        return view

    # ------------------------------------------------------------ requests

    def limited(self, ip, cost=1, per_min=None):
        per_min = per_min or RATE
        now = time.time()
        window = [t for t in self.rate.get(ip, []) if now - t < 60]
        if len(window) + cost > per_min:
            self.rate[ip] = window
            return True
        window.extend([now] * cost)
        self.rate[ip] = window
        if len(self.rate) > 5000:
            self.rate.clear()
        return False

    def fee_estimates(self):
        at, fees = self.fees
        if fees and time.time() - at < 60:
            return fees

        def one(target, fallback):
            try:
                r = rpc("estimatesmartfee", target)
                return max(1, int(-(-float(r["feerate"]) * 100_000 // 1))) if r.get("feerate") else fallback
            except Exception:
                return fallback

        e, n, f = one(24, 1), one(6, 2), one(2, 3)
        fees = {"economy": e, "normal": max(n, e), "fast": max(f, n, e)}
        self.fees = (time.time(), fees)
        return fees

    def info(self):
        tip = rpc("getblockcount")
        return {
            "chain": "main",
            "tip": tip,
            "historyFrom": self.start_height(),
            "indexed": self.indexed_height(),
            "ready": self.ready,
            "fees": self.fee_estimates(),
            "postage": 10_000,
            "maxInscriptionBytes": 389_000,
        }

    @staticmethod
    def clean_addresses(body):
        addrs = body.get("addresses")
        if not isinstance(addrs, list) or not addrs or len(addrs) > MAX_ADDRESSES:
            raise ValueError(f"send 1 to {MAX_ADDRESSES} addresses")
        out = []
        for a in addrs:
            if not isinstance(a, str) or not ADDRESS.match(a):
                raise ValueError("not an address: " + str(a)[:90])
            if a not in out:
                out.append(a)
        return out

    def utxos(self, body):
        addrs = self.clean_addresses(body)
        pool = self.mempool_view()
        outpoints, owner = [], {}
        for a in addrs:
            try:
                info = self.ord.get(f"/address/{a}", ttl=5)
            except urllib.error.HTTPError as e:
                if e.code in (400, 404):
                    continue
                raise
            for op in info.get("outputs", []):
                outpoints.append(op)
                owner[op] = a
        result = []
        for i in range(0, len(outpoints), 100):
            chunk = outpoints[i:i + 100]
            req = urllib.request.Request(
                self.ord.base + "/outputs", data=json.dumps(chunk).encode(),
                headers={"Accept": "application/json", "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                details = json.loads(resp.read())
            for op, d in zip(chunk, details):
                if d.get("spent") or op in pool["spent"]:
                    continue
                txid, vout = op.split(":")
                result.append({
                    "txid": txid, "vout": int(vout), "value": d.get("value", 0), "address": owner[op],
                    "script": d.get("script_pubkey", ""), "confirmations": d.get("confirmations", 0),
                    "inscriptions": d.get("inscriptions") or [], "runes": d.get("runes") or {},
                    "indexed": d.get("indexed", True),
                })
        for a in addrs:
            for o in pool["outputs"].get(a, []):
                if f"{o['txid']}:{o['vout']}" in pool["spent"]:
                    continue
                # Unconfirmed: inscription status unknown until it's in a block, so wallets
                # should only spend these when they created them (their own change).
                result.append(dict(o, address=a, confirmations=0, inscriptions=None, runes=None, indexed=False))
        return {"utxos": result}

    def history(self, body):
        addrs = self.clean_addresses(body)
        limit = max(1, min(int(body.get("limit", 100)), 500))
        marks = ",".join("?" * len(addrs))
        with self.lock:
            rows = self.db.execute(
                f"SELECT h.txid, h.height, SUM(h.delta), b.time, GROUP_CONCAT(h.address) FROM hist h LEFT JOIN blocks b ON b.height = h.height "
                f"WHERE h.address IN ({marks}) GROUP BY h.txid, h.height ORDER BY h.height DESC LIMIT ?",
                (*addrs, limit)).fetchall()
        tip = rpc("getblockcount")
        txs = [{"txid": t, "height": h, "confirmations": tip - h + 1, "delta": d, "time": tm, "addresses": sorted(set(a.split(",")))}
               for t, h, d, tm, a in rows]
        pool = self.mempool_view()["deltas"]
        pending, touched = {}, {}
        for a in addrs:
            for txid, d in pool.get(a, {}).items():
                pending[txid] = pending.get(txid, 0) + d
                touched.setdefault(txid, set()).add(a)
        txs = [{"txid": t, "height": None, "confirmations": 0, "delta": d, "time": int(time.time()), "addresses": sorted(touched[t])}
               for t, d in pending.items()] + txs
        return {"txs": txs[:limit], "historyFrom": self.start_height()}

    def broadcast(self, body):
        hexs = body.get("hex")
        if not isinstance(hexs, str) or not re.fullmatch(r"[0-9a-fA-F]+", hexs or "") or len(hexs) > MAX_TX_HEX:
            raise ValueError("send the signed transaction as hex")
        try:
            check = rpc("testmempoolaccept", [hexs])[0]
        except RpcError as e:  # e.g. the node can't decode it
            return 422, {"error": f"rejected: {e}"[:300]}
        if not check.get("allowed"):
            return 422, {"error": "rejected: " + str(check.get("reject-reason", "unknown")), "txid": check.get("txid")}
        try:
            txid = rpc("sendrawtransaction", hexs)
        except RpcError as e:
            return 422, {"error": f"rejected: {e}"[:300]}
        self.mempool = (0, {})
        return 200, {"txid": txid}

    def tx(self, txid):
        if not TXID.match(txid):
            raise ValueError("bad txid")
        try:
            t = rpc("getrawtransaction", txid, True)
        except RpcError:
            return 404, {"error": "not found"}
        return 200, {"txid": txid, "confirmations": t.get("confirmations", 0), "blockhash": t.get("blockhash"), "time": t.get("time")}

    # ------------------------------------------------------------ http glue

    # ------------------------------------------------------------ chain info

    def chain(self):
        """Chain, mining, mempool and network stats plus the node's peers. Cached for 15 seconds."""
        t, cached = self.chain_cache
        if cached and time.time() - t < 15:
            return cached

        def opt(method, *params, default=None):
            try:
                return rpc(method, *params, timeout=20)
            except (RpcError, urllib.error.URLError, TimeoutError, OSError):
                return default

        bc = rpc("getblockchaininfo", timeout=20)
        net = opt("getnetworkinfo", default={}) or {}
        mining = opt("getmininginfo", default={}) or {}
        mem = opt("getmempoolinfo", default={}) or {}
        txs = opt("getchaintxstats", default={}) or {}
        peers = opt("getpeerinfo", default=[]) or []
        tip = bc.get("blocks") or 0
        hashps = mining.get("networkhashps")
        if hashps is None:
            hashps = opt("getnetworkhashps", 120)
        best = opt("getblockheader", bc.get("bestblockhash"), default={}) if bc.get("bestblockhash") else {}
        out = {
            "chain": bc.get("chain"),
            "height": tip,
            "headers": bc.get("headers"),
            "best_hash": bc.get("bestblockhash"),
            "best_time": (best or {}).get("time"),
            "median_time": bc.get("mediantime"),
            "difficulty": bc.get("difficulty"),
            "chainwork": bc.get("chainwork"),
            "sync_progress": bc.get("verificationprogress"),
            "size_on_disk": bc.get("size_on_disk"),
            "pruned": bc.get("pruned"),
            "hashrate": hashps,
            "hashrate_history": self.hashrate_history(tip, opt),
            "transactions": txs.get("txcount"),
            "tx_rate": txs.get("txrate"),
            "mempool": {"count": mem.get("size"), "bytes": mem.get("bytes"), "min_fee": mem.get("mempoolminfee"),
                        "total_fee": sats(mem["total_fee"]) if mem.get("total_fee") is not None else None},
            "node": {
                "version": net.get("subversion"),
                "protocol": net.get("protocolversion"),
                "relay_fee": net.get("relayfee"),
                "networks": [n.get("name") for n in net.get("networks", []) if n.get("reachable")],
            },
            "connections": {
                "total": net.get("connections", len(peers)),
                "inbound": sum(1 for x in peers if x.get("inbound")),
                "outbound": sum(1 for x in peers if not x.get("inbound")),
            },
            "peers": sorted((self.peer(x) for x in peers), key=lambda x: (x["inbound"], -(x["height"] or 0), x["ping_ms"] or 1e9)),
            "time": int(time.time()),
        }
        # Slower stats from the background thread (block averages, reward schedule, supply, explorer)
        slow = self.stats.snapshot()
        extra = slow.pop("node_extra", None) or {}
        out["node"].update(extra)
        out.update(slow)
        try:
            out["fees"] = self.fee_estimates()
        except Exception:
            out["fees"] = None
        # Client versions seen across this node's peers and the explorer's peers
        versions = {}
        for x in out["peers"]:
            versions[x["client"] or "Unknown"] = versions.get(x["client"] or "Unknown", 0) + 1
        for x in (out.get("explorer") or {}).get("peers") or []:
            versions[x["version"] or "Unknown"] = versions.get(x["version"] or "Unknown", 0) + 1
        out["versions"] = sorted(({"version": k, "peers": v} for k, v in versions.items()), key=lambda r: -r["peers"])
        self.chain_cache = (time.time(), out)
        return out

    def hashrate_history(self, tip, opt):
        """About 30 points of network hash rate, one per ~day of blocks. Refreshed every 10 minutes."""
        t, at, pts = self.hash_hist
        if pts and time.time() - t < 600 and tip - at < 20:
            return pts
        step, pts = max(1, min(137, tip // 31)), []  # ~24h of 630-second blocks (less on a short chain)
        for h in range(tip, max(tip - step * 30, step) - 1, -step):
            v = opt("getnetworkhashps", step, h)
            if v is None:
                break
            pts.append({"height": h, "hashrate": v})
        pts.reverse()
        self.hash_hist = (time.time(), tip, pts)
        return pts

    @staticmethod
    def mask(addr, inbound):
        """Outbound peers are public nodes. Inbound peers may be someone's home connection, so hide the end."""
        if not inbound:
            return addr
        host = addr.rsplit(":", 1)[0] if addr.count(":") == 1 or addr.startswith("[") else addr
        host = host.strip("[]")
        if host.endswith(".onion") or host.endswith(".i2p"):
            return "Tor or I2P peer"
        if "." in host and host.count(".") == 3:
            a, b, c, _ = host.split(".")
            return f"{a}.{b}.{c}.x"
        if ":" in host:
            return ":".join(host.split(":")[:3]) + ":…"
        return "Hidden"

    def peer(self, x):
        inbound = bool(x.get("inbound"))
        ping = x.get("pingtime")
        return {
            "address": self.mask(x.get("addr", ""), inbound),
            "network": x.get("network") or ("onion" if ".onion" in x.get("addr", "") else "ipv6" if x.get("addr", "").startswith("[") else "ipv4"),
            "inbound": inbound,
            "client": (x.get("subver") or "").strip("/") or None,
            "protocol": x.get("version"),
            "height": x.get("synced_blocks") if x.get("synced_blocks", -1) >= 0 else x.get("startingheight"),
            "ping_ms": round(ping * 1000) if isinstance(ping, (int, float)) else None,
            "connected": x.get("conntime"),
            "sent": x.get("bytessent"),
            "received": x.get("bytesrecv"),
        }

    def handle(self, handler, method, path):
        """Returns True if the request was handled."""
        if not path.startswith("/api/wallet/"):
            return False
        ip = handler.client_ip()
        headers = {"Cache-Control": "no-store", "Access-Control-Allow-Origin": "https://globalboo.st", "Vary": "Origin"}
        if method == "OPTIONS":
            handler.send(204, b"", "text/plain", headers=dict(headers, **{
                "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400"}))
            return True
        if not (RPC_USER and RPC_PASSWORD):
            handler.send(503, {"error": "the wallet API is not configured on this server"}, headers=headers)
            return True
        if self.limited(ip, cost=5 if path.endswith("/broadcast") else 1):
            handler.send(429, {"error": "too many requests, slow down"}, headers=dict(headers, **{"Retry-After": "30"}))
            return True
        try:
            if method == "GET" and path == "/api/wallet/info":
                code, out = 200, self.info()
            elif method == "GET" and path == "/api/wallet/chain":
                code, out = 200, self.chain()
                headers = dict(headers, **{"Cache-Control": "public, max-age=10", "Access-Control-Allow-Origin": "*"})
            elif method == "GET" and path.startswith("/api/wallet/tx/"):
                code, out = self.tx(path.rsplit("/", 1)[-1])
            elif method == "POST" and path == "/api/wallet/utxos":
                code, out = 200, self.utxos(handler.json_body(40_000))
            elif method == "POST" and path == "/api/wallet/history":
                code, out = 200, self.history(handler.json_body(40_000))
            elif method == "POST" and path == "/api/wallet/broadcast":
                code, out = self.broadcast(handler.json_body(MAX_TX_HEX + 1000))
            else:
                code, out = 404, {"error": "not found"}
        except ValueError as e:
            code, out = 400, {"error": str(e)[:200]}
        except RpcError as e:
            code, out = 502, {"error": f"node: {e}"[:200]}
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            code, out = 503, {"error": "the node or indexer is not reachable"}
            sys.stderr.write(f"wallet api {path}: {e!r}\n")
        handler.send(code, out, headers=headers)
        return True
