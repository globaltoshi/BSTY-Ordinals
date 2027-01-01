"""End-to-end tests for the BSTY Ordinals website, against a stand-in indexer.

Run: python3 -m unittest discover -s site/tests -v
"""

import http.client
import json
import os
import re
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
sys.path.insert(0, SITE)
import markdown_lite  # noqa: E402

TX = "ab" * 32
IDS = [f"{TX}i{i}" for i in range(6)]
INSCRIPTIONS = {
    IDS[0]: ("image/png", b"\x89PNG fake image" * 1000, 480000),
    IDS[1]: ("text/plain;charset=utf-8", b'{"p":"brc-20","op":"deploy","tick":"bst","amt":"24000000","lim":"200000"}', 472995),
    IDS[2]: ("text/plain;charset=utf-8", b'{"p":"brc-20","op":"mint","tick":"bst","amt":"20000"}', 473000),
    IDS[3]: ("text/html;charset=utf-8", b"<h1>Hello GlobalBoost</h1>" * 400, 500000),
    IDS[4]: ("text/plain;charset=utf-8", b"GlobalBoost forever", 510000),
    IDS[5]: ("video/mp4", b"\x00" * 5000, 520000),
}


class FakeOrd(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, obj, ctype="application/json"):
        body = obj if isinstance(obj, bytes) else json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        p = self.path
        if p == "/status":
            return self.reply({"height": 613527, "inscriptions": len(IDS), "runes": 0, "chain": "mainnet"})
        if p.startswith("/inscriptions/"):
            return self.reply({"ids": list(reversed(IDS)), "more": False, "page_index": 0})
        if p.startswith("/inscription/"):
            key = p.split("/")[2]
            iid = IDS[int(key)] if key.isdigit() else key
            ct, body, h = INSCRIPTIONS[iid]
            return self.reply({"id": iid, "number": IDS.index(iid), "content_type": ct, "content_length": len(body), "height": h, "timestamp": 1709248046 + h, "address": "gb1ptest", "satpoint": f"{TX}:0:0", "fee": 200, "value": 546, "children": [], "parents": []})
        if p.startswith("/content/") or p.startswith("/preview/"):
            ct, body, _ = INSCRIPTIONS[p.split("/")[2]]
            return self.reply(body, ct)
        if p.startswith("/brc20/tickers"):
            return self.reply([{"tick": "bst", "display": "bst", "max": "24000000", "minted": "20000", "mints": 1, "holders": 1, "progress": 0.0008, "limit": "200000", "deploy_height": 472995}])
        if p.startswith("/brc20/ticker/bst/holders"):
            return self.reply([{"tick": "bst", "owner": "gb1ptest", "available": "20000", "transferable": "0", "total": "20000", "available_units": "20000", "transferable_units": "0"}])
        if p.startswith("/brc20/events"):
            return self.reply([{"height": 473000, "inscription": IDS[2], "kind": "mint", "tick": "bst", "amount": "20000", "from": None, "to": "gb1ptest"}])
        if p.startswith("/brc20/address/"):
            return self.reply([{"tick": "bst", "owner": "gb1ptest", "available": "20000", "transferable": "0", "total": "20000"}])
        if p.startswith("/address/"):
            return self.reply({"inscriptions": IDS[:3], "outputs": [f"{TX}:0"], "runes_balances": [], "sat_balance": 546})
        if p.startswith("/runes"):
            return self.reply({"entries": [], "more": False})
        if p.startswith("/brc20/ticker/bst"):
            return self.reply({"tick": "bst", "display": "bst", "max": "24000000", "minted": "20000", "mints": 1, "holders": 1, "limit": "200000", "decimals": 18, "burned": "0", "progress": 0.0008, "deploy_height": 472995, "deploy_timestamp": 1709248046, "deployer": "gb1ptest"})
        if p.startswith("/r/blockinfo/"):
            h = int(p.rsplit("/", 1)[1])
            return self.reply({"height": h, "timestamp": 1797866344 - (613527 - h) * 630, "hash": "00" * 32, "transaction_count": 2, "total_size": 500, "subsidy": 1250000000})
        self.send_response(404)
        self.end_headers()


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class SiteTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ord = ThreadingHTTPServer(("127.0.0.1", 0), FakeOrd)
        threading.Thread(target=cls.ord.serve_forever, daemon=True).start()
        cls.port = free_port()
        cls.data = tempfile.mkdtemp()
        env = dict(os.environ, ORD_URL=f"http://127.0.0.1:{cls.ord.server_address[1]}", SITE_PORT=str(cls.port), DATA_DIR=cls.data, ADMIN_PASSWORD="s3cret-pass", SYNC_SECONDS="1", WALLET_RELEASES_URL="http://127.0.0.1:9/unreachable")
        cls.proc = subprocess.Popen([sys.executable, os.path.join(SITE, "server.py")], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        for _ in range(100):
            try:
                status = cls.get("/healthz")[1]
                if status["catalog"]["synced"] == len(IDS):
                    break
            except Exception:
                pass
            time.sleep(0.2)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(10)
        cls.ord.shutdown()

    @classmethod
    def request(cls, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", cls.port, timeout=10)
        data = json.dumps(body).encode() if body is not None else None
        h = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0", **(headers or {})}
        if data is not None:
            h["Content-Type"] = "application/json"
        conn.request(method, path, body=data, headers=h)
        resp = conn.getresponse()
        raw = resp.read()
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = raw.decode("utf-8", "replace")
        return resp.status, parsed, resp

    @classmethod
    def get(cls, path, **kw):
        status, body, _ = cls.request("GET", path, **kw)
        return status, body

    def admin_cookie(self):
        status, body, resp = self.request("POST", "/api/admin/login", {"password": "s3cret-pass"})
        self.assertEqual(status, 200, body)
        return resp.getheader("Set-Cookie").split(";")[0]

    # ------------------------------------------------------------------ public

    def test_catalog_kinds_and_brc20(self):
        status, stats = self.get("/api/stats")
        self.assertEqual(status, 200)
        self.assertEqual(stats["height"], 613527)
        self.assertEqual(stats["kinds"], {"image": 1, "brc20": 2, "html": 1, "text": 1, "video": 1})
        self.assertEqual(stats["runes_activation"]["blocks_left"], 625000 - 613527)
        _, tok = self.get("/api/inscriptions?tick=bst")
        self.assertEqual(tok["total"], 2)
        self.assertEqual({i["brc20"]["op"] for i in tok["items"]}, {"deploy", "mint"})

    def test_filters_sort_search_and_ids(self):
        _, imgs = self.get("/api/inscriptions?kind=image")
        self.assertEqual([i["number"] for i in imgs["items"]], [0])
        _, visual = self.get("/api/inscriptions?kind=visual")
        self.assertEqual(visual["total"], 3)
        _, oldest = self.get("/api/inscriptions?sort=oldest&size=2")
        self.assertEqual([i["number"] for i in oldest["items"]], [0, 1])
        self.assertTrue(oldest["more"])
        _, q = self.get("/api/inscriptions?q=forever")
        self.assertEqual([i["number"] for i in q["items"]], [4])
        _, early = self.get("/api/inscriptions?below=2")
        self.assertEqual([i["number"] for i in early["items"]], [1, 0])
        self.assertEqual(self.get("/api/inscriptions?days=1")[1]["total"], 0)
        self.assertEqual(self.get("/api/inscriptions?days=36500&below=nope")[1]["total"], 6)
        _, ids = self.get(f"/api/inscriptions?ids={IDS[3]},{IDS[5]},bogus")
        self.assertEqual(sorted(i["number"] for i in ids["items"]), [3, 5])
        status, one = self.get("/api/inscription?id=4")
        self.assertEqual((status, one["id"]), (200, IDS[4]))
        self.assertEqual(self.get("/api/inscription?id=999")[0], 404)

    def test_spa_routes_and_share_meta(self):
        status, page = self.get("/inscription/0")
        self.assertEqual(status, 200)
        self.assertIn("<title>Inscription 0 · BSTY Ordinals</title>", page)
        self.assertIn(f'og:image" content="http://127.0.0.1:{self.port}/content/{IDS[0]}"', page)
        status, page = self.get("/learn/bsty-brc-20")
        self.assertIn("BSTY BRC-20 · BSTY Ordinals", page)
        self.assertEqual(self.get("/nope/deeper/path")[0], 404)
        status, page = self.get("/wallet")
        self.assertEqual(status, 200)
        self.assertIn("GlobalBoost Wallet for Android, Windows, Chrome and Brave", page)
        self.assertIn("<title>Saved inscriptions · BSTY Ordinals</title>", self.get("/saved")[1])
        self.assertEqual(self.get("/assets/app.js")[0], 200)
        # Stylesheet and script links carry a content hash, so a deploy isn't hidden by caches.
        self.assertRegex(page, r'href="/assets/app\.css\?v=[0-9a-f]{10}"')
        js = re.search(r'src="(/assets/app\.js\?v=[0-9a-f]{10})"', page).group(1)
        self.assertEqual(self.get(js)[0], 200)

    def test_ecosystem_and_footer(self):
        _, page = self.get("/")
        footer = page[page.index('<footer') : page.index("</footer>")]
        for title in ("Use BSTY", "Ecosystem", "Network", "Project"):
            self.assertIn(f"<h2>{title}</h2>", footer)
        for url in ("https://scan.globalboo.st/", "https://globalboo.st/wallets/", "https://globalboo.st/inscribe/", "https://boostr.live/", "https://fsnn.net/", "https://globalboo.st/network/", "https://globalboo.st/explorers/"):
            self.assertIn(f'href="{url}"', footer)
        self.assertEqual(self.get("/assets/../server.py")[0], 404)

    def test_wallet_downloads_without_github(self):
        # GitHub unreachable: the page still works and the links go to the releases page.
        status, d = self.get("/api/downloads")
        self.assertEqual(status, 200)
        self.assertIsNone(d["android"])
        status, _, resp = self.request("GET", "/download/android")
        self.assertEqual(status, 302)
        self.assertEqual(resp.getheader("Location"), "https://github.com/GlobalBoo-st/GlobalBoost-Wallet/releases")
        self.assertEqual(self.get("/download/linux")[0], 404)

    def test_proxy_and_content(self):
        status, body = self.get("/api/ord/brc20/tickers")
        self.assertEqual((status, body[0]["tick"]), (200, "bst"))
        self.assertEqual(self.get("/api/ord/admin/secret")[0], 404)
        status, body, resp = self.request("GET", f"/content/{IDS[4]}")
        self.assertEqual((status, body), (200, "GlobalBoost forever"))
        # One day, so an inscription hidden by moderators drops out of caches.
        self.assertEqual(resp.getheader("Cache-Control"), "public, max-age=86400")

    def test_knowledge_base(self):
        _, arts = self.get("/api/kb")
        slugs = {a["slug"] for a in arts}
        for slug in ("what-is-bsty-ordinals", "bsty-brc-20", "runes", "recursion", "glossary", "faq"):
            self.assertIn(slug, slugs)
        status, a = self.get("/api/kb/bsty-brc-20")
        self.assertEqual(status, 200)
        self.assertIn("<table>", a["html"])
        self.assertTrue(a["toc"])
        _, hits = self.get("/api/kb/search?q=cenotaph")
        self.assertIn("glossary", [h["slug"] for h in hits])

    def test_feed_sitemap_robots(self):
        status, feed = self.get("/feed.json")
        self.assertEqual(status, 200)
        self.assertEqual(len(feed["items"]), len(IDS))
        _, sitemap = self.get("/sitemap.xml")
        self.assertIn("/learn/glossary", sitemap)
        self.assertIn("/token/bst", sitemap)
        _, robots = self.get("/robots.txt")
        self.assertIn("Disallow: /admin", robots)

    # ------------------------------------------------------------------ analytics + admin

    def test_admin_requires_login(self):
        self.assertEqual(self.get("/api/admin/analytics")[0], 401)
        status, body, _ = self.request("POST", "/api/admin/login", {"password": "wrong"})
        self.assertEqual(status, 401)
        cookie = self.admin_cookie()
        # Posts need the admin header as well as the cookie.
        status, _, _ = self.request("POST", "/api/admin/settings", {"banner": "x"}, {"Cookie": cookie})
        self.assertEqual(status, 403)
        self.assertEqual(self.get("/api/admin/me", headers={"Cookie": "bsty_admin=forged.token"})[0], 401)

    def test_tracking_and_analytics(self):
        for path, kind, item in [("/", "home", ""), ("/inscription/0", "inscription", IDS[0]), ("/inscription/0", "inscription", IDS[0]), ("/inscription/3", "inscription", IDS[3])]:
            status, _, _ = self.request("POST", "/api/t", {"p": path, "k": kind, "i": item, "s": "sess1", "r": "https://x.com/post", "n": 1}, {"CF-IPCountry": "DE"})
            self.assertEqual(status, 204)
        # Bots are not counted.
        self.request("POST", "/api/t", {"p": "/", "k": "home"}, {"User-Agent": "Googlebot/2.1"})
        self.request("POST", "/api/t", {"e": "search", "v": "BST"})
        cookie = self.admin_cookie()
        status, a = self.get("/api/admin/analytics?range=24h", headers={"Cookie": cookie})
        self.assertEqual(status, 200)
        self.assertGreaterEqual(a["totals"]["pageviews"], 4)
        self.assertEqual(a["top_inscriptions"][0]["id"], IDS[0])
        self.assertIn("x.com", [r["key"] for r in a["referrers"]])
        self.assertIn("DE", [r["key"] for r in a["countries"]])
        self.assertIn("bst", [r["key"] for r in a["searches"]])
        self.assertGreaterEqual(a["live"]["visitors"], 1)
        _, pop = self.get("/api/popular?days=1")
        self.assertEqual(pop["items"][0]["id"], IDS[0])
        status, csv = self.get("/api/admin/export.csv?days=1", headers={"Cookie": cookie})
        self.assertEqual(status, 200)
        self.assertIn("/inscription/0", csv)
        # No raw IP address is ever stored.
        self.assertNotIn("127.0.0.1", csv)

    def test_moderation_and_showcase(self):
        cookie = self.admin_cookie()
        h = {"Cookie": cookie, "X-Requested-With": "bsty-admin"}
        status, body, _ = self.request("POST", "/api/admin/featured", {"id": "3", "note": "launch"}, h)
        self.assertEqual(status, 200, body)
        _, show = self.get("/api/showcase")
        self.assertEqual((show["items"][0]["id"], show["items"][0]["reason"]), (IDS[3], "featured"))
        status, _, _ = self.request("POST", "/api/admin/hidden", {"id": "5", "reason": "test"}, h)
        self.assertEqual(status, 200)
        self.assertEqual(self.get(f"/content/{IDS[5]}")[0], 451)
        _, site = self.get("/api/site")
        self.assertIn(IDS[5], site["hidden"])
        # Hiding a featured inscription also unfeatures it.
        self.request("POST", "/api/admin/hidden", {"id": "3"}, h)
        _, show = self.get("/api/showcase")
        self.assertNotIn(IDS[3], [s["id"] for s in show["items"]])
        for iid in (IDS[3], IDS[5]):
            self.request("POST", "/api/admin/hidden/remove", {"id": iid}, h)
        self.assertEqual(self.get(f"/content/{IDS[5]}")[0], 200)
        status, body, _ = self.request("POST", "/api/admin/featured", {"id": "nope"}, h)
        self.assertEqual(status, 400)

    def test_settings_and_kb_editing(self):
        cookie = self.admin_cookie()
        h = {"Cookie": cookie, "X-Requested-With": "bsty-admin"}
        self.request("POST", "/api/admin/settings", {"banner": "Runes are coming", "hero_title": "Hello", "not_a_setting": 1}, h)
        _, site = self.get("/api/site")
        self.assertEqual((site["banner"], site["hero_title"]), ("Runes are coming", "Hello"))
        status, body, _ = self.request("POST", "/api/admin/kb", {"slug": "My Guide!", "title": "My guide", "category": "Guides", "body": "# Hi\n\n**bold** <script>x</script>"}, h)
        self.assertEqual((status, body["slug"]), (200, "my-guide"))
        _, a = self.get("/api/kb/my-guide")
        self.assertIn("<strong>bold</strong>", a["html"])
        self.assertNotIn("<script>", a["html"])
        self.request("POST", "/api/admin/kb/delete", {"slug": "my-guide"}, h)
        self.assertEqual(self.get("/api/kb/my-guide")[0], 404)


class SecurityTest(SiteTest):
    """Regression tests for the QA security review."""

    def test_content_is_sandboxed(self):
        for path in (f"/content/{IDS[3]}", f"/preview/{IDS[3]}", f"/content/{IDS[0]}"):
            _, _, resp = self.request("GET", path)
            csps = resp.headers.get_all("Content-Security-Policy") or []
            self.assertTrue(any(c.startswith("sandbox allow-scripts") for c in csps), (path, csps))

    def test_page_security_headers(self):
        _, _, resp = self.request("GET", "/")
        self.assertIn("script-src 'self'", resp.getheader("Content-Security-Policy"))
        self.assertEqual(resp.getheader("X-Frame-Options"), "SAMEORIGIN")
        _, _, resp = self.request("GET", "/admin")
        self.assertEqual(resp.getheader("X-Frame-Options"), "DENY")
        self.assertEqual(resp.getheader("Cache-Control"), "no-store")

    def test_beacon_rejects_injection(self):
        evil = [
            {"p": "javascript:alert(1)", "k": "page"},
            {"p": "/", "k": "inscription", "i": '"><img src=x onerror=alert(1)>'},
            {"p": "/", "k": "<script>"},
            {"p": "/", "k": "inscription", "i": "f" * 64 + "i0"},  # not a real inscription
        ]
        cookie = self.admin_cookie()
        for body in evil:
            self.request("POST", "/api/t", body)
        self.request("POST", "/api/t", {"p": "/x", "k": "page", "r": "http://<img src=x onerror=alert(1)>/"})
        _, csv = self.get("/api/admin/export.csv?days=1", headers={"Cookie": cookie})
        for bad in ("javascript:", "onerror", "<script>", "f" * 64):
            self.assertNotIn(bad, csv)

    def test_bad_input_is_handled(self):
        for path in ("/api/inscriptions?page=abc&size=-5", "/api/inscriptions?page=99999999999999999999", "/api/popular?days=x&limit=y", "/api/blocks?before=zz&size=9999"):
            self.assertEqual(self.get(path)[0], 200, path)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.putrequest("POST", "/api/t")
        conn.putheader("Content-Length", "-1")
        conn.endheaders()
        self.assertEqual(conn.getresponse().status, 400)
        for path in ("/api/ord/inscription/..%2f..%2fstatus", "/r/%2e%2e/status"):
            self.assertEqual(self.get(path)[0], 400, path)

    def test_logout_ends_all_sessions(self):
        a, b = self.admin_cookie(), self.admin_cookie()
        self.assertEqual(self.get("/api/admin/me", headers={"Cookie": b})[0], 200)
        self.request("POST", "/api/admin/logout", {}, {"Cookie": a, "X-Requested-With": "bsty-admin"})
        self.assertEqual(self.get("/api/admin/me", headers={"Cookie": b})[0], 401)

    def test_settings_validation(self):
        h = {"Cookie": self.admin_cookie(), "X-Requested-With": "bsty-admin"}
        for link in ("javascript:alert(1)", "//evil.example", "data:text/html,x"):
            status, _, _ = self.request("POST", "/api/admin/settings", {"banner_link": link}, h)
            self.assertEqual(status, 400, link)


class MarkdownTest(unittest.TestCase):
    def test_escapes_html_and_unsafe_links(self):
        html, _ = markdown_lite.render('<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) and `<b>`')
        self.assertNotIn("<img src=x", html)
        self.assertIn('href="#"', html)
        self.assertIn("<code>&lt;b&gt;</code>", html)

    def test_no_attribute_breakout(self):
        for src in ('![x" onerror="alert(1)](/a.png)', '[a" onmouseover="x](https://e.com)', 'https://x.com/a"onmouseover="alert(1)'):
            html, _ = markdown_lite.render(src)
            self.assertNotIn('" onerror="', html)
            self.assertNotIn('" onmouseover="', html)
            self.assertNotIn('"onmouseover="', html)

    def test_structures(self):
        html, toc = markdown_lite.render("# T\n\n## A\n\n- one\n  - two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> **Note:** hi\n\n```sh\nls\n```")
        self.assertEqual([t["id"] for t in toc], ["a"])
        for part in ("<ul><li>one<ul><li>two</li></ul>", "<table>", 'class="callout callout-note"', '<code class="lang-sh">ls</code>'):
            self.assertIn(part, html)


if __name__ == "__main__":
    unittest.main()
