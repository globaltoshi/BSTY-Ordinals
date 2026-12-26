"""Wallet download links: picking the newest Android and Windows builds from GitHub releases.

Run: python3 -m unittest discover -s site/tests -v
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import downloads  # noqa: E402


def rel(tag, *names, draft=False, pre=False):
    return {"tag_name": tag, "draft": draft, "prerelease": pre, "html_url": f"https://example/{tag}", "published_at": "2026-12-25T00:00:00Z",
            "assets": [{"name": n, "browser_download_url": f"https://dl/{tag}/{n}", "size": 1000} for n in names]}


RELEASES = [
    rel("android-v0.5.0", "GlobalBoost-Wallet-Android-0.5.0.apk", draft=True),
    rel("android-v0.4.0", "GlobalBoost-Wallet-Android-0.4.0.apk", "GlobalBoost-Wallet-Android-0.4.0.apk.sha256"),
    rel("v1.0.0-rc1", "GlobalBoost_1.0.0_x64-setup.exe", pre=True),
    rel("android-v0.3.2", "GlobalBoost-Wallet-Android-0.3.2.apk"),
    rel("v0.9.3", "GlobalBoost-miner-package.zip", "GlobalBoost_0.9.3_x64-setup.exe", "GlobalBoost_0.9.3_x64-with-bootstrap-setup.exe",
        "GlobalBoost_0.9.3_x64_en-US.msi", "SHA256SUMS.txt"),
    rel("v0.9.2", "GlobalBoost_0.9.2_x64-setup.exe"),
    rel("extension-v0.1.0", "GlobalBoost-Wallet-Extension-0.1.0.zip", "GlobalBoost-Wallet-Extension-0.1.0.zip.sha256"),
]


class PickTest(unittest.TestCase):
    def test_newest_published_builds(self):
        d = downloads.pick(RELEASES)
        self.assertEqual(d["android"]["version"], "0.4.0")
        self.assertEqual(d["android"]["file"]["url"], "https://dl/android-v0.4.0/GlobalBoost-Wallet-Android-0.4.0.apk")
        self.assertTrue(d["android"]["sha256"]["name"].endswith(".sha256"))
        self.assertEqual(d["windows"]["version"], "0.9.3")
        self.assertEqual(d["windows"]["file"]["name"], "GlobalBoost_0.9.3_x64-setup.exe")
        self.assertEqual(d["windows"]["bootstrap"]["name"], "GlobalBoost_0.9.3_x64-with-bootstrap-setup.exe")
        self.assertEqual(d["windows"]["sums"]["name"], "SHA256SUMS.txt")
        self.assertEqual(len(d["android_cert_sha256"]), 64)
        self.assertEqual(d["extension"]["version"], "0.1.0")
        self.assertTrue(d["extension"]["sha256"]["name"].endswith(".zip.sha256"))

    def test_nothing_found(self):
        d = downloads.pick([])
        self.assertIsNone(d["android"])
        self.assertIsNone(d["windows"])
        self.assertIsNone(d["extension"])


class CacheTest(unittest.TestCase):
    def test_cached_links_and_fallback(self):
        calls = []
        dl = downloads.Downloads(fetch=lambda url: calls.append(url) or RELEASES, url="x")
        self.assertTrue(dl.link("android").endswith("Android-0.4.0.apk"))
        self.assertTrue(dl.link("windows-bootstrap").endswith("with-bootstrap-setup.exe"))
        self.assertTrue(dl.link("extension").endswith("Extension-0.1.0.zip"))
        self.assertEqual(len(calls), 1)  # second lookup came from the cache

    def test_github_down(self):
        def boom(url):
            raise OSError("no network")
        dl = downloads.Downloads(fetch=boom, url="x")
        self.assertEqual(dl.link("android"), downloads.RELEASES_PAGE)
        self.assertIsNone(dl.latest()["android"])

    def test_keeps_last_good_answer(self):
        state = {"ok": True}
        def fetch(url):
            if not state["ok"]:
                raise OSError("down")
            return RELEASES
        dl = downloads.Downloads(fetch=fetch, url="x")
        dl.latest()
        state["ok"] = False
        dl.until = 0  # force a new lookup
        self.assertEqual(dl.latest()["android"]["version"], "0.4.0")


if __name__ == "__main__":
    unittest.main()
