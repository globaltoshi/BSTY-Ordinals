"""Light-wallet API tests, against a stand-in GlobalBoost node and indexer.

Run: python3 -m unittest discover -s site/tests -v
"""

import http.client
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)

A = "gb1p" + "q" * 58          # the phone wallet's receive address
B = "gb1p" + "z" * 58          # someone else
C = "gb1p" + "x" * 58          # holds an inscription
T1, T2, T3, T4 = ("11" * 32), ("22" * 32), ("33" * 32), ("44" * 32)
INSC = T4 + "i0"


def spk(addr):
    return {"address": addr, "hex": "5120" + "00" * 32}


BLOCKS = {
    98: {"hash": "98" * 32, "time": 1798000000, "tx": []},
    99: {"hash": "99" * 32, "time": 1798000630, "tx": [
        {"txid": T1, "vin": [{"coinbase": "00"}], "vout": [{"n": 0, "value": 2.0, "scriptPubKey": spk(A)}]},
    ]},
    100: {"hash": "a0" * 32, "time": 1798001260, "tx": [
        {"txid": T2, "vin": [{"txid": T1, "vout": 0, "prevout": {"value": 2.0, "scriptPubKey": spk(A)}}],
         "vout": [{"n": 0, "value": 1.5, "scriptPubKey": spk(B)}, {"n": 1, "value": 0.4999, "scriptPubKey": spk(A)}]},
        {"txid": T4, "vin": [{"coinbase": "00"}], "vout": [{"n": 0, "value": 0.0001, "scriptPubKey": spk(C)}]},
    ]},
}
MEMPOOL = {
    T3: {"txid": T3, "vin": [{"txid": "55" * 32, "vout": 0}], "vout": [{"n": 0, "value": 0.1, "scriptPubKey": spk(A)}]},
}
PREV = {"55" * 32: {"vout": [{"n": 0, "value": 0.2, "scriptPubKey": spk(B)}]}}
BROADCAST = []


class FakeNode(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        m, p = req["method"], req["params"]
        res, err = None, None
        if self.headers.get("Authorization") != "Basic dXNlcjpwYXNz":  # user:pass
            self.send_response(401)
            self.end_headers()
            return
        if m == "getblockcount":
            res = max(BLOCKS)
        elif m == "getblockhash":
            res = BLOCKS[p[0]]["hash"] if p[0] in BLOCKS else None
            err = None if res else {"code": -8, "message": "Block height out of range"}
        elif m == "getblock":
            res = next(b for b in BLOCKS.values() if b["hash"] == p[0])
        elif m == "getrawmempool":
            res = list(MEMPOOL)
        elif m == "getrawtransaction":
            if p[0] in MEMPOOL:
                res = MEMPOOL[p[0]]
            elif p[0] in PREV:
                res = PREV[p[0]]
            elif p[0] == T2:
                res = dict(BLOCKS[100]["tx"][0], confirmations=1, blockhash=BLOCKS[100]["hash"], time=BLOCKS[100]["time"])
            else:
                err = {"code": -5, "message": "No such mempool or blockchain transaction"}
        elif m == "estimatesmartfee":
            res = {"feerate": {24: 0.00001, 6: 0.00002, 2: 0.00005}[p[0]], "blocks": p[0]}
        elif m == "testmempoolaccept":
            ok = not p[0][0].startswith("dead")
            res = [{"txid": "66" * 32, "allowed": ok, **({} if ok else {"reject-reason": "min relay fee not met"})}]
        elif m == "sendrawtransaction":
            BROADCAST.append(p[0])
            res = "66" * 32
        elif m == "getblockchaininfo":
            res = {"chain": "main", "blocks": 100, "headers": 100, "bestblockhash": BLOCKS[100]["hash"], "difficulty": 1234.5,
                   "mediantime": 1700000000, "verificationprogress": 0.99999, "chainwork": "00" * 32, "size_on_disk": 123456789, "pruned": False}
        elif m == "getnetworkinfo":
            res = {"subversion": "/GlobalBoost:0.17.1/", "protocolversion": 70015, "connections": 3, "relayfee": 0.00001,
                   "networks": [{"name": "ipv4", "reachable": True}, {"name": "onion", "reachable": False}]}
        elif m == "getmininginfo":
            res = {"networkhashps": 5.5e12, "difficulty": 1234.5}
        elif m == "getmempoolinfo":
            res = {"size": 2, "bytes": 500, "mempoolminfee": 0.00001}
        elif m == "getchaintxstats":
            res = {"txcount": 999, "txrate": 0.05}
        elif m == "getblockheader":
            res = {"time": BLOCKS[100]["time"]}
        elif m == "getnetworkhashps":
            res = 5e12 + p[1] if len(p) > 1 else 5e12
        elif m == "getpeerinfo":
            res = [
                {"addr": "198.51.100.7:8226", "inbound": False, "subver": "/GlobalBoost:0.17.1/", "version": 70015, "synced_blocks": 100, "pingtime": 0.042, "conntime": 1700000000},
                {"addr": "203.0.113.25:51234", "inbound": True, "subver": "/GlobalBoost:0.17.1/", "version": 70015, "startingheight": 99, "synced_blocks": -1, "pingtime": 0.12},
                {"addr": "[2001:db8:1234:5678::1]:40000", "inbound": True, "subver": "", "version": 70015, "synced_blocks": 98},
            ]
        else:
            err = {"code": -32601, "message": "Method not found"}
        body = json.dumps({"result": res, "error": err, "id": req["id"]}).encode()
        self.send_response(500 if err else 200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class FakeOrd(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, obj):
        body = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/status":
            return self.reply({"height": 100, "inscriptions": 1})
        if self.path.startswith("/inscriptions/"):
            return self.reply({"ids": [], "more": False, "page_index": 0})
        if self.path == f"/address/{A}":
            return self.reply({"outputs": [f"{T2}:1"], "inscriptions": [], "sat_balance": 49990000, "runes_balances": []})
        if self.path == f"/address/{C}":
            return self.reply({"outputs": [f"{T4}:0"], "inscriptions": [INSC], "sat_balance": 10000, "runes_balances": []})
        if self.path.startswith("/address/"):
            return self.reply({"outputs": [], "inscriptions": [], "sat_balance": 0, "runes_balances": []})
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        ops = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        out = []
        for op in ops:
            if op == f"{T2}:1":
                out.append({"value": 49990000, "script_pubkey": "5120" + "00" * 32, "confirmations": 1, "inscriptions": [], "runes": {}, "spent": False, "indexed": True})
            elif op == f"{T4}:0":
                out.append({"value": 10000, "script_pubkey": "5120" + "11" * 32, "confirmations": 1, "inscriptions": [INSC], "runes": {}, "spent": False, "indexed": True})
            else:
                out.append({"value": 0, "spent": True})
        self.reply(out)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class WalletApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.node = ThreadingHTTPServer(("127.0.0.1", 0), FakeNode)
        cls.ord = ThreadingHTTPServer(("127.0.0.1", 0), FakeOrd)
        for s in (cls.node, cls.ord):
            threading.Thread(target=s.serve_forever, daemon=True).start()
        cls.port = free_port()
        cls.data = tempfile.mkdtemp()
        env = dict(
            os.environ,
            ORD_URL=f"http://127.0.0.1:{cls.ord.server_address[1]}",
            NODE_RPC_URL=f"http://127.0.0.1:{cls.node.server_address[1]}",
            RPC_USER="user", RPC_PASSWORD="pass", WALLET_API_START="98", WALLET_API_RATE="120",
            SITE_PORT=str(cls.port), DATA_DIR=cls.data, SYNC_SECONDS="1",
        )
        cls.proc = subprocess.Popen([sys.executable, os.path.join(SITE, "server.py")], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        for _ in range(100):
            try:
                st, info = cls.request("GET", "/api/wallet/info")
                if st == 200 and info["indexed"] == 100:
                    break
            except Exception:
                pass
            time.sleep(0.2)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(10)
        cls.node.shutdown()
        cls.ord.shutdown()

    @classmethod
    def request(cls, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", cls.port, timeout=10)
        data = json.dumps(body).encode() if body is not None else None
        conn.request(method, path, body=data, headers={"Content-Type": "application/json", **(headers or {})})
        resp = conn.getresponse()
        raw = resp.read()
        cls.last_headers = dict(resp.getheaders())
        try:
            return resp.status, json.loads(raw)
        except ValueError:
            return resp.status, raw

    def test_info(self):
        st, info = self.request("GET", "/api/wallet/info")
        self.assertEqual(st, 200)
        self.assertEqual(info["tip"], 100)
        self.assertEqual(info["historyFrom"], 98)
        self.assertEqual(info["fees"], {"economy": 1, "normal": 2, "fast": 5})
        self.assertEqual(info["postage"], 10000)
        self.assertEqual(self.last_headers.get("Cache-Control"), "no-store")

    def test_utxos_merge_confirmed_and_mempool_and_flag_inscriptions(self):
        st, out = self.request("POST", "/api/wallet/utxos", {"addresses": [A, C]})
        self.assertEqual(st, 200)
        by = {(u["txid"], u["vout"]): u for u in out["utxos"]}
        self.assertEqual(by[(T2, 1)]["value"], 49990000)
        self.assertEqual(by[(T2, 1)]["inscriptions"], [])
        self.assertEqual(by[(T4, 0)]["inscriptions"], [INSC])
        self.assertEqual(by[(T3, 0)]["confirmations"], 0)
        self.assertIsNone(by[(T3, 0)]["inscriptions"])  # unknown until confirmed
        self.assertEqual(by[(T3, 0)]["value"], 10_000_000)

    def test_history(self):
        st, out = self.request("POST", "/api/wallet/history", {"addresses": [A]})
        self.assertEqual(st, 200)
        txs = out["txs"]
        self.assertEqual([t["txid"] for t in txs], [T3, T2, T1])  # pending first, then newest
        self.assertEqual(txs[0]["delta"], 10_000_000)
        self.assertEqual(txs[0]["confirmations"], 0)
        self.assertEqual(txs[1]["delta"], 49_990_000 - 200_000_000)
        self.assertEqual(txs[1]["confirmations"], 1)
        self.assertEqual(txs[2]["delta"], 200_000_000)
        self.assertEqual(txs[2]["time"], 1798000630)
        self.assertEqual(out["historyFrom"], 98)
        self.assertEqual(txs[1]["addresses"], [A])

    def test_broadcast(self):
        st, out = self.request("POST", "/api/wallet/broadcast", {"hex": "0200aa"})
        self.assertEqual((st, out["txid"]), (200, "66" * 32))
        self.assertIn("0200aa", BROADCAST)
        st, out = self.request("POST", "/api/wallet/broadcast", {"hex": "deadbeef"})
        self.assertEqual(st, 422)
        self.assertIn("min relay fee", out["error"])
        st, out = self.request("POST", "/api/wallet/broadcast", {"hex": "not hex"})
        self.assertEqual(st, 400)

    def test_chain_info(self):
        st, c = self.request("GET", "/api/wallet/chain")
        self.assertEqual(st, 200)
        self.assertEqual((c["height"], c["difficulty"], c["hashrate"], c["transactions"]), (100, 1234.5, 5.5e12, 999))
        self.assertEqual(c["mempool"]["count"], 2)
        self.assertEqual(c["node"]["version"], "/GlobalBoost:0.17.1/")
        self.assertEqual(c["node"]["networks"], ["ipv4"])
        self.assertEqual(c["connections"], {"total": 3, "inbound": 2, "outbound": 1})
        self.assertTrue(c["hashrate_history"])
        # outbound peers listed in full, inbound ones (possibly home connections) masked
        addrs = [x["address"] for x in c["peers"]]
        self.assertEqual(addrs[0], "198.51.100.7:8226")
        self.assertIn("203.0.113.x", addrs)
        self.assertIn("2001:db8:1234:…", addrs)
        self.assertFalse(any("25" in a and "203" in a for a in addrs))
        inbound = next(x for x in c["peers"] if x["address"] == "203.0.113.x")
        self.assertEqual((inbound["height"], inbound["ping_ms"], inbound["client"]), (99, 120, "GlobalBoost:0.17.1"))
        self.assertEqual(self.last_headers.get("Access-Control-Allow-Origin"), "*")

    def test_tx_status(self):
        st, out = self.request("GET", f"/api/wallet/tx/{T2}")
        self.assertEqual((st, out["confirmations"]), (200, 1))
        self.assertEqual(self.request("GET", "/api/wallet/tx/" + "77" * 32)[0], 404)
        self.assertEqual(self.request("GET", "/api/wallet/tx/zzz")[0], 400)

    def test_validation(self):
        self.assertEqual(self.request("POST", "/api/wallet/utxos", {"addresses": []})[0], 400)
        self.assertEqual(self.request("POST", "/api/wallet/utxos", {"addresses": ["<script>"]})[0], 400)
        self.assertEqual(self.request("POST", "/api/wallet/utxos", {"addresses": [A] * 1 + [f"gb1p{i:058d}".replace("1", "q") for i in range(201)]})[0], 400)
        st, _ = self.request("OPTIONS", "/api/wallet/utxos", headers={"Origin": "https://globalboo.st"})
        self.assertEqual(st, 204)
        self.assertEqual(self.last_headers.get("Access-Control-Allow-Origin"), "https://globalboo.st")

    def test_zz_rate_limit(self):
        codes = [self.request("POST", "/api/wallet/broadcast", {"hex": "0200bb"})[0] for _ in range(30)]
        self.assertIn(429, codes)


if __name__ == "__main__":
    unittest.main()
