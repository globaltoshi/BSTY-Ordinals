"""Newest GlobalBoost Wallet downloads, for /wallet and the /download/* links.

Reads the wallet's GitHub releases (cached), so links on this site always point at the
newest Android APK, Windows installer and browser extension without editing the site for each release.
If GitHub can't be reached, the links fall back to the releases page.
"""

import json
import os
import re
import threading
import time
import urllib.request

REPO = os.environ.get("WALLET_RELEASES_REPO", "GlobalBoo-st/GlobalBoost-Wallet")
RELEASES_URL = os.environ.get("WALLET_RELEASES_URL", f"https://api.github.com/repos/{REPO}/releases?per_page=40")
RELEASES_PAGE = f"https://github.com/{REPO}/releases"
# SHA-256 of the certificate the Android app is signed with, so people can check a download.
ANDROID_CERT_SHA256 = os.environ.get(
    "ANDROID_CERT_SHA256", "0078d486200271be54f58744d540ccf0e6e9f64d6cab03b0c38de9eecfcc2d20"
)
TTL = 900          # seconds between GitHub lookups
RETRY = 120        # after a failed lookup


def _fetch(url):
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "bsty-ordinals-site"})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


def _asset(release, test):
    for a in release.get("assets") or []:
        name = a.get("name", "")
        if test(name):
            return {
                "name": name,
                "url": a.get("browser_download_url"),
                "size": a.get("size") or 0,
            }
    return None


def pick(releases):
    """The newest published Android, Windows and browser-extension builds from a GitHub releases list."""
    out = {"android": None, "windows": None, "extension": None, "releases_page": RELEASES_PAGE, "android_cert_sha256": ANDROID_CERT_SHA256}
    for r in releases or []:
        if r.get("draft") or r.get("prerelease"):
            continue
        tag = r.get("tag_name", "")
        base = {"tag": tag, "page": r.get("html_url") or RELEASES_PAGE, "published": r.get("published_at")}
        if out["android"] is None and tag.startswith("android-v"):
            apk = _asset(r, lambda n: n.endswith(".apk"))
            if apk:
                out["android"] = dict(base, version=tag[len("android-v"):], file=apk,
                                      sha256=_asset(r, lambda n: n.endswith(".apk.sha256")))
        if out["windows"] is None and re.match(r"^v\d+\.\d+", tag):
            exe = _asset(r, lambda n: n.endswith("-setup.exe") and "bootstrap" not in n)
            if exe:
                out["windows"] = dict(base, version=tag[1:], file=exe,
                                      bootstrap=_asset(r, lambda n: n.endswith("-setup.exe") and "bootstrap" in n),
                                      sums=_asset(r, lambda n: n.upper().startswith("SHA256SUMS")))
        if out["extension"] is None and tag.startswith("extension-v"):
            z = _asset(r, lambda n: n.endswith(".zip"))
            if z:
                out["extension"] = dict(base, version=tag[len("extension-v"):], file=z,
                                        sha256=_asset(r, lambda n: n.endswith(".zip.sha256")))
        if out["android"] and out["windows"] and out["extension"]:
            break
    return out


class Downloads:
    def __init__(self, fetch=_fetch, url=RELEASES_URL):
        self.fetch, self.url = fetch, url
        self.lock = threading.Lock()
        self.data, self.until = None, 0.0

    def latest(self):
        with self.lock:
            if time.time() < self.until and self.data is not None:
                return self.data
            try:
                self.data = pick(self.fetch(self.url))
                self.until = time.time() + TTL
            except Exception as e:  # keep serving the last good answer
                import sys
                sys.stderr.write(f"wallet downloads: GitHub lookup failed: {e!r}\n")
                self.until = time.time() + RETRY
                if self.data is None:
                    self.data = pick([])
            return self.data

    def link(self, which):
        """Direct download URL for 'android', 'windows', 'windows-bootstrap' or 'extension'."""
        d = self.latest()
        if which == "android" and d["android"]:
            return d["android"]["file"]["url"]
        if which == "windows" and d["windows"]:
            return d["windows"]["file"]["url"]
        if which == "windows-bootstrap" and d["windows"] and d["windows"].get("bootstrap"):
            return d["windows"]["bootstrap"]["url"]
        if which == "extension" and d["extension"]:
            return d["extension"]["file"]["url"]
        return RELEASES_PAGE
