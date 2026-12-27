"""Explorer tests against a stand-in node, indexer and ordinals site. Run: python3 -m unittest discover -s explorer/tests"""

import hashlib
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
TMP = tempfile.TemporaryDirectory()


def h(*x):
    return hashlib.sha256(repr(x).encode()).hexdigest()


ALICE, BOB, POOL = ("gb1q" + c * 38 for c in "qpz")
KEY = "029fc774b863a3c9e988e97f3aacd316303c57ac66192fbf2eb858229d9ebee211"
INSCRIBE = "20" + "ab" * 32 + "ac0063036f7264010118746578742f706c61696e00" + b'{"p":"brc-20","op":"mint","tick":"bst","amt":"1"}'.hex() + "68"


def spk(a):
    if a == "p2pk":
        return {"type": "pubkey", "hex": "21" + KEY + "ac"}
    if isinstance(a, bytes):
        return {"type": "nulldata", "hex": "6a" + bytes([len(a)]).hex() + a.hex()}
    return {"type": "witness_v0_keyhash", "hex": "0014" + h(a)[:40], "address": a}


class Chain:
    """A tiny valid-looking chain with a mempool."""

    def __init__(self):
        self.blocks, self.txs, self.pool = [], {}, []

    def tx(self, ins, outs, witness=(), tag=""):
        vin = [{"txid": t, "vout": n, "txinwitness": list(witness), "sequence": 1,
                "prevout": {k: self.txs[t]["vout"][n][k] for k in ("value", "scriptPubKey")}} for t, n in ins]
        t = {"version": 2, "locktime": 0, "size": 200, "vsize": 150, "weight": 600, "vin": vin,
             "vout": [{"n": i, "value": v, "scriptPubKey": spk(a)} for i, (a, v) in enumerate(outs)]}
        t["txid"] = t["hash"] = h(ins, outs, tag, len(self.txs))
        t["fee"] = round(sum(v["prevout"]["value"] for v in vin) - sum(v for _, v in outs), 8)
        self.txs[t["txid"]] = t
        return t

    def mine(self, txs=(), to=POOL, tag="/zpool.ca/", branch=""):
        height = len(self.blocks)
        cb = self.tx([], [(to, 12.5)], tag=f"cb{height}{branch}")
        cb["vin"] = [{"coinbase": "03" + tag.encode().hex(), "sequence": 0}]
        cb.pop("fee")
        b = {"height": height, "time": int(time.time()) - 600 * (30 - height), "mediantime": 1, "size": 900, "weight": 3000, "strippedsize": 700,
             "difficulty": 0.25, "bits": "1d", "nonce": 1, "versionHex": "2", "merkleroot": h("m"), "chainwork": "0f", "nTx": 1 + len(txs),
             "tx": [cb, *txs], "hash": h("b", height, branch)}
        if height:
            b["previousblockhash"] = self.blocks[-1]["hash"]
        self.blocks.append(b)
        for t in b["tx"]:
            t["blockhash"], t["blocktime"] = b["hash"], b["time"]
        return cb

    def rpc(self, m, p):
        tip = len(self.blocks) - 1
        if m == "getblockcount":
            return tip
        if m == "getblockhash":
            if not 0 <= p[0] <= tip:
                raise LookupError(-8)
            return self.blocks[p[0]]["hash"]
        if m in ("getblock", "getblockheader"):
            b = next((b for b in self.blocks if b["hash"] == p[0]), None)
            if not b:
                raise LookupError(-5)
            b = dict(b, confirmations=tip - b["height"] + 1)
            if len(p) > 1 and p[1] == 1:
                b["tx"] = [t["txid"] for t in b["tx"]]
            return b
        if m == "getrawtransaction":
            t = self.txs.get(p[0])
            if not t:
                raise LookupError(-5)
            if not p[1]:
                return "00"
            t = json.loads(json.dumps(t))
            if "blockhash" not in t:  # like the node: no spent outputs for waiting transactions
                t.pop("fee", None)
                [v.pop("prevout", None) for v in t["vin"]]
            return t
        if m == "getrawmempool":
            return {t: {"time": 5, "weight": 600, "fees": {"base": self.txs[t]["fee"]}} for t in self.pool}
        if m == "getblockchaininfo":
            return {"blocks": tip, "bestblockhash": self.blocks[-1]["hash"], "time": 1, "difficulty": 0.25, "size_on_disk": 5}
        if m == "getnetworkhashps":
            return 1000.0
        if m == "gettxout":
            return {"value": 1}
        if m == "validateaddress":
            return {"isvalid": p[0].startswith("gb1q")}
        if m == "testmempoolaccept":
            return [{"allowed": p[0][0] == "aa", "reject-reason": "bad-txns"}]
        if m == "sendrawtransaction":
            return "f" * 64
        raise LookupError(-32601)


CHAIN = Chain()
CONTENT_ID = "a" * 64 + "i0"


class Fake(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, body, ctype="application/json"):
        body = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        d = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/outputs":
            return self.reply(200, [{} for _ in d])

        def one(c):
            try:
                return {"id": c["id"], "result": CHAIN.rpc(c["method"], c["params"]), "error": None}
            except LookupError as e:
                return {"id": c["id"], "result": None, "error": {"code": e.args[0], "message": "no"}}
        self.reply(200, [one(c) for c in d] if isinstance(d, list) else one(d))

    def do_GET(self):
        p = self.path
        tok = {"tick": "bst", "display": "bst", "holders": 2, "decimals": 18}
        if p == "/status":
            return self.reply(200, {"height": len(CHAIN.blocks)})
        if p == "/api/site":
            return self.reply(200, {"labels": {"bst": "BSTY"}})
        if p == "/brc20/tickers":
            return self.reply(200, [tok])
        if p == "/brc20/ticker/bst":
            return self.reply(200, tok)
        if p.startswith("/brc20/"):
            return self.reply(200, [])
        if p.startswith("/address/"):
            return self.reply(200, {"outputs": [], "inscriptions": [], "sat_balance": 7, "runes_balances": []})
        if p.startswith("/api/inscriptions"):
            return self.reply(200, {"items": [], "total": 0})
        if p.startswith("/content/" + CONTENT_ID):
            return self.reply(200, b"<script>1</script>", "text/html")
        if p.startswith("/content/"):
            return self.reply(451, b"hidden", "text/plain")
        self.reply(404, {})


fake = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=fake.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{fake.server_port}"
os.environ.update(NODE_RPC_URL=BASE, RPC_USER="u", RPC_PASSWORD="p", ORD_URL=BASE, ORDINALS_URL=BASE, DATA_DIR=TMP.name, EXPLORER_RATE="100000")
import chain  # noqa: E402
import indexer  # noqa: E402
import server  # noqa: E402


def build():
    c = CHAIN
    c.mine()  # genesis, whose coins don't count
    p2pk = c.mine(to="p2pk", tag="plain")
    cbs = [c.mine() for _ in range(20)]
    a = c.tx([(cbs[0]["txid"], 0)], [(ALICE, 10), (POOL, 2.4)])
    m = c.tx([(a["txid"], 0)], [(b"hello bsty", 0), (BOB, 4), (ALICE, 5.9)])
    c.mine([a, m])
    c.mine([c.tx([(cbs[1]["txid"], 0)], [(BOB, 12.4)], witness=[INSCRIBE])])
    return p2pk, a, m


P2PK, PAY, MSG = build()


def balances(ix):
    return dict(ix.db.execute("SELECT address, balance FROM addrs"))


def expected():
    """Balances worked out independently from the unspent outputs."""
    out = {}
    for b in CHAIN.blocks[1:]:
        for t in b["tx"]:
            for v in t["vin"]:
                if "prevout" in v:
                    a = chain.script_address(v["prevout"]["scriptPubKey"])
                    out[a] = out.get(a, 0) - chain.sats(v["prevout"]["value"])
            for o in t["vout"]:
                a = chain.script_address(o["scriptPubKey"])
                if a:
                    out[a] = out.get(a, 0) + chain.sats(o["value"])
    return out


class ChainFacts(unittest.TestCase):
    def test_supply(self):
        # The node's own gettxoutsetinfo total at this height.
        self.assertEqual(chain.issued(613_527), 24_804_180 * chain.COIN)
        self.assertEqual([chain.subsidy(x) / chain.COIN for x in (0, 1, 17_290, 17_291, 239_999, 240_000, 480_000, 720_000)], [367, 347, 347, 50, 50, 25, 12.5, 6.25])

    def test_ripemd160(self):
        self.assertEqual(chain.ripemd160(b"abc").hex(), "8eb208f7e05d987a9b044a8e98c6b087f15a0bfc")
        self.assertEqual(chain.ripemd160(b"").hex(), "9c1185a5c5e9fc54612808977ee8f548b2258d31")

    def test_kinds(self):
        self.assertEqual(chain.tx_kind(MSG, 5), chain.MESSAGE)
        self.assertEqual(chain.tx_kind(CHAIN.blocks[-1]["tx"][1], 5), chain.INSCRIPTION | chain.BRC20)
        rune = {"vin": [{"txid": "a"}], "vout": [{"scriptPubKey": {"hex": "6a5d0101"}}]}
        self.assertEqual(chain.tx_kind(rune, 625_000), chain.RUNE)
        self.assertEqual(chain.tx_kind(rune, 624_999), chain.MESSAGE)

    def test_messages(self):
        self.assertEqual(chain.readable(chain.op_return_data("6a03e282ac")), "€")
        self.assertEqual(chain.readable("abc€".encode()[:-1]), "abc")
        self.assertIsNone(chain.readable(b"\x00\xff\x01\x80\x99\x01"))
        self.assertIsNone(chain.readable(b""))

    def test_price_fallback(self):
        def get(u):
            if "paprika" in u:
                raise OSError
            return {"ticker": [{"symbol": "BSTY_USDT", "last": "0.0187", "change": "-2.5"}]}
        p = server.price_from(get)
        self.assertEqual((p["usd"], p["change"], p["source"]), (0.0187, -2.5, "Biconomy"))
        self.assertIsNone(server.price_from(lambda u: {}))


class Indexing(unittest.TestCase):
    def make(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        ix = indexer.Index(d.name, indexer.Node(BASE, "u", "p"))
        self.addCleanup(ix.db.close)
        return ix

    def test_order_does_not_matter(self):
        saved = indexer.BATCH
        try:
            for batch in (1, 3, 400):
                indexer.BATCH = batch
                ix, tip = self.make(), len(CHAIN.blocks) - 1
                ix.forward(tip - 4)
                while ix.backfill(tip - 4):
                    pass
                ix.forward(tip)
                self.assertEqual(balances(ix), expected())
                self.assertEqual(ix.db.execute("SELECT SUM(delta) FROM hist").fetchone()[0], sum(expected().values()))
        finally:
            indexer.BATCH = saved

    def test_reorg(self):
        ix, tip = self.make(), len(CHAIN.blocks) - 1
        ix.forward(tip)
        while ix.backfill(tip):
            pass
        saved = list(CHAIN.blocks)
        try:
            for keep, extra in ((-2, 3), (-3, 1)):  # a longer branch, then a shorter chain
                del CHAIN.blocks[keep:]
                for i in range(extra):
                    CHAIN.mine(to=BOB, branch=f"fork{keep}")
                tip = len(CHAIN.blocks) - 1
                ix.forward(tip)
                self.assertEqual({k: v for k, v in balances(ix).items() if v}, {k: v for k, v in expected().items() if v})
                self.assertEqual(ix.db.execute("SELECT hash FROM blocks ORDER BY height DESC LIMIT 1").fetchone()[0].hex(), CHAIN.blocks[-1]["hash"])
                self.assertEqual(ix.meta("hi"), tip)
        finally:
            CHAIN.blocks[:] = saved
        ix.forward(len(CHAIN.blocks) - 1)
        self.assertEqual({k: v for k, v in balances(ix).items() if v}, {k: v for k, v in expected().items() if v})


class Site(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app = server.Explorer()
        tip = len(CHAIN.blocks) - 1
        app.index.tip = tip
        app.index.forward(tip)
        while app.index.backfill(tip):
            pass
        server.Handler.app = cls.app = app
        cls.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.app.index.db.close()

    def get(self, path, data=None):
        try:
            with urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{self.http.server_port}{path}", data=data), timeout=10) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def api(self, path, want=200):
        st, _, body = self.get("/api/" + path)
        self.assertEqual(st, want, body)
        return json.loads(body)

    def test_every_endpoint(self):
        tip = len(CHAIN.blocks) - 1
        for p in ("home", "tip", "network", "blocks", "txs", "mempool", "fees", "activity", "day", "mining", "richlist", "tokens", "status", f"block/{tip}/txs",
                  *(f"chart?range={r}" for r in server.Explorer.RANGES), "chart?range=nonsense", "blocks?before=junk&size=-4", "richlist?page=99999999999999"):
            self.api(p)

    def test_address(self):
        d = self.api("address/" + ALICE)
        self.assertEqual((d["balance"], d["received"], d["sent"], d["txs"]), (590_000_000, 1_590_000_000, 1_000_000_000, 2))
        t = self.api(f"address/{ALICE}/txs?size=1")
        self.assertEqual(t["txs"][0]["delta"], -410_000_000)
        t2 = self.api(f"address/{ALICE}/txs?size=1&before={t['next']}")
        self.assertEqual(t2["txs"][0]["delta"], 1_000_000_000)
        self.assertEqual(self.api(f"address/{ALICE}/history")["points"][-1][1], 590_000_000)
        self.api("address/gb1qnew" + "q" * 30)
        self.api("address/<script>", 404)

    def test_early_coins_have_an_address(self):
        a = chain.pubkey_address(KEY)
        self.assertTrue(a.startswith(("X", "Y")))
        self.assertEqual(self.api("address/" + a)["balance"], 1_250_000_000)

    def test_transaction(self):
        t = self.api("tx/" + MSG["txid"])
        self.assertEqual((t["fee"], t["kind"], t["vout"][0]["message"], t["vin"][0]["address"]), (10_000_000, 8, "hello bsty", ALICE))
        self.api("tx/" + "0" * 64, 404)
        self.api("tx/zz", 404)

    def test_block(self):
        b = self.api("block/22")
        self.assertEqual((b["miner"], b["fees"], b["nTx"], b["messages"]), ("zpool", 20_000_000, 3, 1))
        self.assertEqual(self.api("block/" + b["hash"])["height"], 22)
        self.api("block/999", 404)

    def test_whole_chain_chart_names_its_blocks(self):
        pts = self.api("chart?range=all")["points"]
        self.assertEqual((pts[0]["from"], pts[-1]["to"], sum(p["blocks"] for p in pts)), (0, len(CHAIN.blocks) - 1, len(CHAIN.blocks)))
        self.assertEqual(self.api("day")["blocks"][0]["height"], len(CHAIN.blocks) - 1)

    def test_mempool(self):
        t = CHAIN.tx([(MSG["txid"], 1)], [(ALICE, 3.9)])
        CHAIN.pool.append(t["txid"])
        try:
            self.app.mempool.refresh()
            self.assertEqual(self.api("mempool")["txs"][0]["fee"], 10_000_000)
            d = self.api("address/" + BOB)
            self.assertEqual(d["pending"], -400_000_000)
            self.assertIsNone(self.api("tx/" + t["txid"])["height"])
        finally:
            CHAIN.pool.clear()
            del CHAIN.txs[t["txid"]]
            self.app.mempool.refresh()

    def test_search(self):
        for q, kind in (("5", "Block"), ("#1,0", "Block"), (MSG["txid"], "Transaction"), (CHAIN.blocks[3]["hash"].upper(), "Block"), (ALICE.upper(), "Address"), ("bsty", "BRC-20"), ("zpool", "Miner")):
            self.assertEqual(self.api("search?q=" + urllib.parse.quote(q))["results"][0]["kind"], kind, q)
        self.assertEqual(self.api("search?q=%00%27%22%25")["results"], [])

    def test_token_label(self):
        self.assertEqual(self.api("token/BSTY")["token"]["tick"], "bst")
        self.api("token/none", 404)

    def test_inscriptions_are_sandboxed_and_moderated(self):
        st, hd, _ = self.get("/content/" + CONTENT_ID)
        self.assertEqual(st, 200)
        self.assertIn("sandbox", hd["Content-Security-Policy"])
        self.assertEqual(hd["Access-Control-Allow-Origin"], "*")  # text previews fetch their content from a sandbox
        self.assertNotIn("allow-same-origin", hd["Content-Security-Policy"])
        self.assertEqual(self.get("/content/" + "b" * 64 + "i0")[0], 451)

    def test_pages(self):
        st, hd, body = self.get("/tx/%3Cscript%3Ealert(1)%3C%2Fscript%3E")
        self.assertNotIn(b"<script>alert", body)
        self.assertIn("script-src 'self'", hd["Content-Security-Policy"])
        st, _, body = self.get("/")
        self.assertIn(b"<title>BSTY Scan", body)
        self.assertNotIn(b"{{", body)
        for p in ("/assets/../server.py", "/assets/%2e%2e/server.py", "/r/../status", "/nope"):
            self.assertIn(self.get(p)[0], (400, 404), p)

    def test_broadcast(self):
        def post(body):
            st, _, b = self.get("/api/broadcast", data=body)
            return st, json.loads(b)
        self.assertEqual(post(b'{"hex":"aa"}'), (200, {"txid": "f" * 64}))
        self.assertEqual(post(b'{"hex":"bb"}')[0], 422)
        for bad in (b'{"hex":"xyz"}', b'{"hex":5}', b"[]", b"no"):
            self.assertEqual(post(bad)[0], 400)

    def test_rate_limit(self):
        saved, server.RATE = server.RATE, 3
        server.Handler.hits.clear()
        try:
            self.assertIn(429, [self.get("/api/fees")[0] for _ in range(8)])
        finally:
            server.RATE = saved
            server.Handler.hits.clear()


if __name__ == "__main__":
    unittest.main()
