#!/usr/bin/env python3
"""BSTY Ordinals website server.

Serves the public site and the admin interface, keeps a catalog of every inscription
for fast filtering and search, proxies the bsty-ord indexer, and records
privacy-friendly visitor analytics. Standard library only: no dependencies.

Settings (environment variables):
  ORD_URL         bsty-ord server to read from        (default http://127.0.0.1:8080)
  SITE_PORT       port to listen on                   (default 8000)
  SITE_URL        public URL, for share cards          (default: from the request)
  DATA_DIR        where site.db is kept                (default ./data)
  ADMIN_PASSWORD  password for /admin; admin is off when unset
  TRUST_PROXY     1 when behind a reverse proxy, to use X-Forwarded-For
  SYNC_SECONDS    how often to look for new inscriptions (default 30)
"""

import base64
import datetime as dt
import gzip
import hashlib
import hmac
import html
import ipaddress
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import markdown_lite  # noqa: E402
import walletapi  # noqa: E402
import downloads  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
KB_DIR = os.path.join(HERE, "kb")
ORD_URL = os.environ.get("ORD_URL", "http://127.0.0.1:8080").rstrip("/")
PORT = int(os.environ.get("SITE_PORT", "8000"))
SITE_URL = os.environ.get("SITE_URL", "").rstrip("/")
DATA_DIR = os.environ.get("DATA_DIR", os.path.join(HERE, "data"))
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
TRUST_PROXY = os.environ.get("TRUST_PROXY", "") in ("1", "true", "yes")
SYNC_SECONDS = int(os.environ.get("SYNC_SECONDS", "30"))
VERSION = "0.2.0"
SITE_BUILD = os.environ.get("SITE_BUILD", "")  # commit this image was built from


def versioned(page):
    """Add a content hash to stylesheet and script links, so browsers and Cloudflare fetch
    the new file right after a deploy instead of using a cached one with the new page."""

    def tag(m):
        with open(os.path.join(STATIC, m.group(1)), "rb") as f:
            return f"/assets/{m.group(1)}?v={hashlib.sha256(f.read()).hexdigest()[:10]}"

    return re.sub(r"/assets/([\w.-]+\.(?:css|js))(?=\")", tag, page)


RUNES_HEIGHT = 625_000
BLOCK_SECONDS = 630  # recent BSTY average, refined from the chain at runtime

SPA_ROUTES = re.compile(
    r"^/(|inscriptions|inscription/[^/]+|tokens|token/[^/]+|runes|rune/[^/]+|address/[^/]+|"
    r"blocks|block/[^/]+|live|learn|learn/[^/]+|search|developers|popular|about|wallet|chain|saved)$"
)
BOT_UA = re.compile(
    r"bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|quora link|"
    r"whatsapp|telegrambot|discordbot|preview|curl|wget|python-requests|httpclient|headless",
    re.I,
)

DEFAULT_SETTINGS = {
    "site_title": "BSTY Ordinals",
    "tagline": "Inscriptions, BRC-20 tokens and Runes on GlobalBoost-Y",
    "hero_title": "Digital artifacts on a blockchain built in 2014.",
    "hero_subtitle": "Explore every inscription, token and rune on GlobalBoost-Y, "
    "indexed straight from the chain.",
    "banner": "",
    "banner_link": "",
    "banner_level": "info",
    "showcase_size": 12,
    "analytics_retention_days": 400,
    # Display names for BRC-20 tickers. The token inscribed as "bst" is shown as BSTY.
    "ticker_labels": {"bst": "BSTY"},
}


def int_param(value, default, lo, hi):
    """Parse a query parameter as an int, clamped to [lo, hi]; bad input gives the default."""
    try:
        return max(lo, min(hi, int(str(value).strip())))
    except (TypeError, ValueError):
        return default


ID_RE = re.compile(r"^[0-9a-f]{64}i\d+$")
TRACK_KINDS = {
    "home", "inscriptions", "inscription", "popular", "live", "tokens", "token", "runes", "address",
    "blocks", "block", "search", "learn", "developers", "about", "wallet", "saved", "404",
}
SAFE_PATH = re.compile(r"^/[A-Za-z0-9/_.~%+=&?:@!$,;-]{0,199}$")
SAFE_TOKEN = re.compile(r"^[A-Za-z0-9_.:-]{0,80}$")
SAFE_LINK = re.compile(r"^(https?://|/(?!/))[^\s\"'<>]*$")

# Pages of this site: scripts and styles only from this origin. Inscriptions are shown in
# sandboxed frames from /preview and /content, which carry their own CSP.
PAGE_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; frame-src 'self'; "
    "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'"
)
# Raw inscription content is attacker-controlled. Serving it with a CSP sandbox gives it an
# opaque origin even when opened directly, so its scripts can't read this site or use the
# admin session. PDFs are exempt because browsers refuse to render sandboxed PDFs.
CONTENT_SANDBOX = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox"


def now() -> int:
    return int(time.time())


def today(ts=None) -> str:
    return dt.datetime.fromtimestamp(ts or now(), dt.timezone.utc).strftime("%Y-%m-%d")


# ---------------------------------------------------------------- database


class DB:
    def __init__(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False, timeout=30)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        with self.lock:
            self.conn.execute("PRAGMA journal_mode=WAL")
            self.conn.execute("PRAGMA synchronous=NORMAL")
            self.conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS inscriptions (
                  id TEXT PRIMARY KEY, number INTEGER UNIQUE, content_type TEXT,
                  content_length INTEGER, height INTEGER, timestamp INTEGER, kind TEXT,
                  brc20_op TEXT, brc20_tick TEXT, snippet TEXT
                );
                CREATE INDEX IF NOT EXISTS ins_kind ON inscriptions(kind, number);
                CREATE INDEX IF NOT EXISTS ins_height ON inscriptions(height);
                CREATE INDEX IF NOT EXISTS ins_tick ON inscriptions(brc20_tick);
                CREATE TABLE IF NOT EXISTS hits (
                  ts INTEGER, day TEXT, visitor TEXT, session TEXT, path TEXT, kind TEXT,
                  item TEXT, referrer TEXT, country TEXT, lang TEXT, browser TEXT, os TEXT,
                  device TEXT, new_visitor INTEGER
                );
                CREATE INDEX IF NOT EXISTS hits_ts ON hits(ts);
                CREATE INDEX IF NOT EXISTS hits_item ON hits(kind, item, ts);
                CREATE TABLE IF NOT EXISTS events (ts INTEGER, day TEXT, visitor TEXT, name TEXT, value TEXT);
                CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
                CREATE TABLE IF NOT EXISTS featured (id TEXT PRIMARY KEY, position INTEGER, note TEXT, added INTEGER);
                CREATE TABLE IF NOT EXISTS hidden (id TEXT PRIMARY KEY, reason TEXT, added INTEGER);
                CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
                CREATE TABLE IF NOT EXISTS kb (
                  slug TEXT PRIMARY KEY, title TEXT, category TEXT, summary TEXT, body TEXT,
                  position INTEGER, source TEXT, seed_hash TEXT, updated INTEGER, deleted INTEGER DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS salts (day TEXT PRIMARY KEY, salt TEXT);
                CREATE TABLE IF NOT EXISTS audit (ts INTEGER, action TEXT, detail TEXT);
                """
            )
            self.conn.commit()

    def q(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql, args).fetchall()]

    def one(self, sql, args=()):
        rows = self.q(sql, args)
        return rows[0] if rows else None

    def x(self, sql, args=()):
        with self.lock:
            cur = self.conn.execute(sql, args)
            self.conn.commit()
            return cur

    def many(self, sql, rows):
        with self.lock:
            self.conn.executemany(sql, rows)
            self.conn.commit()

    def setting(self, key):
        row = self.one("SELECT value FROM settings WHERE key=?", (key,))
        if row is None:
            return DEFAULT_SETTINGS.get(key)
        try:
            return json.loads(row["value"])
        except ValueError:
            return row["value"]

    def settings(self):
        out = dict(DEFAULT_SETTINGS)
        for r in self.q("SELECT key, value FROM settings"):
            try:
                out[r["key"]] = json.loads(r["value"])
            except ValueError:
                out[r["key"]] = r["value"]
        return out

    def audit(self, action, detail=""):
        self.x("INSERT INTO audit VALUES (?,?,?)", (now(), action, str(detail)[:500]))


# ---------------------------------------------------------------- indexer client


class Ord:
    def __init__(self, base):
        self.base = base
        self.cache = {}
        self.size = 0
        self.lock = threading.Lock()

    def get(self, path, ttl=10, raw=False, timeout=20):
        key = (path, raw)
        with self.lock:
            hit = self.cache.get(key)
            if hit and hit[0] > time.time():
                return hit[1]
        req = urllib.request.Request(self.base + path, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read()
            value = (body, resp.headers.get("Content-Type", "")) if raw else json.loads(body)
        if ttl and len(body) < 2_000_000:
            with self.lock:
                self.size += len(body)
                if len(self.cache) > 3000 or self.size > 64_000_000:
                    self.cache.clear()
                    self.size = len(body)
                self.cache[key] = (time.time() + ttl, value)
        return value

    def try_get(self, path, ttl=10):
        try:
            return self.get(path, ttl)
        except Exception:
            return None


# ---------------------------------------------------------------- catalog


def kind_of(content_type):
    ct = (content_type or "").lower()
    if ct.startswith("image/svg"):
        return "svg"
    for prefix, kind in (
        ("image/", "image"),
        ("video/", "video"),
        ("audio/", "audio"),
        ("text/html", "html"),
        ("model/", "model"),
        ("application/pdf", "pdf"),
        ("application/json", "text"),
        ("text/", "text"),
    ):
        if ct.startswith(prefix):
            return kind
    return "other"


def brc20_of(text):
    try:
        obj = json.loads(text)
    except ValueError:
        return None, None
    if not isinstance(obj, dict) or obj.get("p") != "brc-20":
        return None, None
    op, tick = obj.get("op"), obj.get("tick")
    if isinstance(op, str) and isinstance(tick, str):
        return op[:16], tick.lower()[:8]
    return None, None


class Catalog:
    """Local copy of inscription metadata, synced from the indexer."""

    def __init__(self, db, ord_client):
        self.db, self.ord = db, ord_client
        self.status = {"synced": 0, "total": None, "running": False, "error": None, "last": 0}

    def add(self, ids):
        rows = []
        for iid in ids:
            info = self.ord.get(f"/inscription/{iid}", ttl=0)
            kind = kind_of(info.get("content_type"))
            op = tick = snippet = None
            if kind == "text" and (info.get("content_length") or 0) <= 4096:
                try:
                    body, _ = self.ord.get(f"/content/{iid}", ttl=0, raw=True)
                    text = body.decode("utf-8", "replace")
                    op, tick = brc20_of(text)
                    if op:
                        kind = "brc20"
                    snippet = re.sub(r"\s+", " ", text).strip()[:200]
                except Exception:
                    pass
            rows.append(
                (
                    iid,
                    info.get("number"),
                    info.get("content_type"),
                    info.get("content_length"),
                    info.get("height"),
                    info.get("timestamp"),
                    kind,
                    op,
                    tick,
                    snippet,
                )
            )
        if rows:
            self.db.many("INSERT OR REPLACE INTO inscriptions VALUES (?,?,?,?,?,?,?,?,?,?)", rows)
        return len(rows)

    def sync_once(self):
        total = self.ord.get("/status", ttl=0).get("inscriptions") or 0
        self.status["total"] = total
        page = 0
        while True:
            data = self.ord.get(f"/inscriptions/{page}", ttl=0)
            ids = data.get("ids", [])
            have = set()
            if ids:
                marks = ",".join("?" * len(ids))
                have = {r["id"] for r in self.db.q(f"SELECT id FROM inscriptions WHERE id IN ({marks})", ids)}
            new = [i for i in ids if i not in have]
            if new:
                self.add(new)
            known = self.db.one("SELECT COUNT(*) AS n FROM inscriptions")["n"]
            self.status["synced"] = known
            # Pages run newest first: stop once a page has nothing new and the catalog is complete.
            if not data.get("more") or (not new and known >= total):
                break
            page += 1
        self.status["last"] = now()

    def run(self):
        while True:
            self.status["running"] = True
            try:
                self.sync_once()
                self.status["error"] = None
            except Exception as e:  # indexer not reachable yet, etc.
                sys.stderr.write(f"catalog sync: {e!r}\n")
                self.status["error"] = "The indexer isn't reachable." if isinstance(e, (urllib.error.URLError, OSError)) else "Sync failed; see the server log."
            self.status["running"] = False
            time.sleep(SYNC_SECONDS)


# ---------------------------------------------------------------- knowledge base


def parse_front_matter(text):
    meta, body = {}, text
    if text.startswith("---\n"):
        end = text.find("\n---\n", 4)
        if end > 0:
            for line in text[4:end].splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    meta[k.strip()] = v.strip().strip('"')
            body = text[end + 5 :]
    return meta, body


def seed_kb(db):
    if not os.path.isdir(KB_DIR):
        return
    for root, _, files in os.walk(KB_DIR):
        for name in sorted(files):
            if not name.endswith(".md"):
                continue
            with open(os.path.join(root, name), encoding="utf-8") as f:
                text = f.read()
            meta, body = parse_front_matter(text)
            slug = meta.get("slug") or re.sub(r"^\d+-", "", name[:-3])
            digest = hashlib.sha256(text.encode()).hexdigest()
            row = db.one("SELECT source, seed_hash FROM kb WHERE slug=?", (slug,))
            if row and (row["source"] == "admin" or row["seed_hash"] == digest):
                continue
            db.x(
                "INSERT OR REPLACE INTO kb (slug,title,category,summary,body,position,source,seed_hash,updated,deleted) "
                "VALUES (?,?,?,?,?,?,?,?,?,COALESCE((SELECT deleted FROM kb WHERE slug=?),0))",
                (
                    slug,
                    meta.get("title", slug),
                    meta.get("category", "General"),
                    meta.get("summary", ""),
                    body,
                    int(meta.get("order", "100")),
                    "seed",
                    digest,
                    now(),
                    slug,
                ),
            )


# ---------------------------------------------------------------- analytics


def parse_ua(ua):
    ua = ua or ""
    if re.search(r"edg/", ua, re.I):
        browser = "Edge"
    elif re.search(r"opr/|opera", ua, re.I):
        browser = "Opera"
    elif re.search(r"firefox|fxios", ua, re.I):
        browser = "Firefox"
    elif re.search(r"chrome|crios|chromium", ua, re.I):
        browser = "Chrome"
    elif re.search(r"safari", ua, re.I):
        browser = "Safari"
    else:
        browser = "Other"
    if re.search(r"windows", ua, re.I):
        os_name = "Windows"
    elif re.search(r"android", ua, re.I):
        os_name = "Android"
    elif re.search(r"iphone|ipad|ipod", ua, re.I):
        os_name = "iOS"
    elif re.search(r"mac os x|macintosh", ua, re.I):
        os_name = "macOS"
    elif re.search(r"linux|x11", ua, re.I):
        os_name = "Linux"
    else:
        os_name = "Other"
    if re.search(r"ipad|tablet", ua, re.I):
        device = "Tablet"
    elif re.search(r"mobi|iphone|android", ua, re.I):
        device = "Mobile"
    else:
        device = "Desktop"
    return browser, os_name, device


def daily_salt(db, day):
    row = db.one("SELECT salt FROM salts WHERE day=?", (day,))
    if row:
        return row["salt"]
    salt = secrets.token_hex(16)
    db.x("INSERT OR IGNORE INTO salts VALUES (?,?)", (day, salt))
    # Salts older than two days are deleted, so visitor hashes can't be linked across days.
    cutoff = today(now() - 2 * 86400)
    db.x("DELETE FROM salts WHERE day < ?", (cutoff,))
    return db.one("SELECT salt FROM salts WHERE day=?", (day,))["salt"]


RANGES = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400, "90d": 90 * 86400, "365d": 365 * 86400}


def analytics(db, rng):
    span = RANGES.get(rng, RANGES["7d"])
    start = now() - span
    prev_start = start - span

    def totals(a, b):
        r = db.one(
            "SELECT COUNT(*) AS pageviews, COUNT(DISTINCT day||visitor) AS visitors, "
            "COUNT(DISTINCT session) AS sessions, COUNT(DISTINCT CASE WHEN new_visitor=1 THEN day||visitor END) AS new_visitors "
            "FROM hits WHERE ts>=? AND ts<?",
            (a, b),
        )
        return {k: r[k] or 0 for k in r}

    cur, prev = totals(start, now() + 1), totals(prev_start, start)
    sess = db.one(
        "SELECT AVG(n) AS pages, AVG(dur) AS duration, AVG(CASE WHEN n=1 THEN 1.0 ELSE 0 END) AS bounce FROM "
        "(SELECT session, COUNT(*) AS n, MAX(ts)-MIN(ts) AS dur FROM hits WHERE ts>=? GROUP BY session)",
        (start,),
    )
    bucket = 3600 if span <= 86400 else 86400
    series = db.q(
        "SELECT (ts/?)*? AS t, COUNT(*) AS pageviews, COUNT(DISTINCT day||visitor) AS visitors "
        "FROM hits WHERE ts>=? GROUP BY t ORDER BY t",
        (bucket, bucket, start),
    )

    def top(col, limit=10, where=""):
        return db.q(
            f"SELECT {col} AS key, COUNT(*) AS views, COUNT(DISTINCT day||visitor) AS visitors "
            f"FROM hits WHERE ts>=? {where} GROUP BY {col} ORDER BY views DESC LIMIT ?",
            (start, limit),
        )

    top_ins = db.q(
        "SELECT h.item AS id, COUNT(*) AS views, COUNT(DISTINCT h.day||h.visitor) AS visitors, "
        "i.number, i.content_type, i.kind FROM hits h LEFT JOIN inscriptions i ON i.id=h.item "
        "WHERE h.ts>=? AND h.kind='inscription' GROUP BY h.item ORDER BY views DESC LIMIT 15",
        (start,),
    )
    entry = db.q(
        "SELECT path AS key, COUNT(*) AS views FROM hits h WHERE ts>=? AND ts=(SELECT MIN(ts) FROM hits "
        "WHERE session=h.session) GROUP BY path ORDER BY views DESC LIMIT 10",
        (start,),
    )
    searches = db.q(
        "SELECT value AS key, COUNT(*) AS views FROM events WHERE ts>=? AND name='search' "
        "GROUP BY value ORDER BY views DESC LIMIT 15",
        (start,),
    )
    live = db.q(
        "SELECT path, COUNT(DISTINCT visitor) AS visitors FROM hits WHERE ts>=? GROUP BY path ORDER BY visitors DESC",
        (now() - 300,),
    )
    live_total = db.one("SELECT COUNT(DISTINCT visitor) AS n FROM hits WHERE ts>=?", (now() - 300,))["n"]
    hours = db.q(
        "SELECT CAST(strftime('%H', ts, 'unixepoch') AS INTEGER) AS hour, COUNT(*) AS views FROM hits "
        "WHERE ts>=? GROUP BY hour",
        (start,),
    )
    return {
        "range": rng,
        "bucket": bucket,
        "totals": cur,
        "previous": prev,
        "pages_per_session": round(sess["pages"] or 0, 2),
        "avg_session_seconds": int(sess["duration"] or 0),
        "bounce_rate": round((sess["bounce"] or 0) * 100, 1),
        "series": series,
        "top_pages": top("path", 15),
        "top_kinds": top("kind", 12),
        "top_inscriptions": top_ins,
        "referrers": top("referrer", 12, "AND referrer!=''"),
        "countries": top("country", 15, "AND country!=''"),
        "languages": top("lang", 10, "AND lang!=''"),
        "browsers": top("browser", 8),
        "os": top("os", 8),
        "devices": top("device", 4),
        "entry_pages": entry,
        "searches": searches,
        "hours": hours,
        "live": {"visitors": live_total, "pages": live[:10]},
    }


# ---------------------------------------------------------------- sessions


SECRET_PATH = os.path.join(DATA_DIR, "secret.key")


def secret_key():
    os.makedirs(DATA_DIR, exist_ok=True)
    if not os.path.exists(SECRET_PATH):
        with open(SECRET_PATH, "w") as f:
            f.write(secrets.token_hex(32))
        os.chmod(SECRET_PATH, 0o600)
    with open(SECRET_PATH) as f:
        return f.read().strip().encode()


def sign(payload, key):
    raw = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode()
    mac = hmac.new(key, raw.encode(), hashlib.sha256).hexdigest()
    return f"{raw}.{mac}"


def verify(token, key):
    try:
        raw, mac = token.rsplit(".", 1)
        if not hmac.compare_digest(mac, hmac.new(key, raw.encode(), hashlib.sha256).hexdigest()):
            return None
        payload = json.loads(base64.urlsafe_b64decode(raw.encode()))
        return payload if payload.get("exp", 0) > now() else None
    except Exception:
        return None


# ---------------------------------------------------------------- app


class App:
    def __init__(self):
        self.db = DB(os.path.join(DATA_DIR, "site.db"))
        self.ord = Ord(ORD_URL)
        self.catalog = Catalog(self.db, self.ord)
        self.wallet = walletapi.WalletApi(DATA_DIR, self.ord)
        self.downloads = downloads.Downloads()
        self.key = secret_key() + hashlib.sha256(ADMIN_PASSWORD.encode()).hexdigest().encode()
        self.started = now()
        self.login_failures = {}
        self.beacons = {}
        seed_kb(self.db)
        with open(os.path.join(STATIC, "index.html"), encoding="utf-8") as f:
            self.index_html = versioned(f.read())

    # ---- public data

    def hidden_ids(self):
        return {r["id"] for r in self.db.q("SELECT id FROM hidden")}

    def stats(self):
        status = self.ord.try_get("/status", ttl=15) or {}
        height = status.get("height") or 0
        tickers = self.ord.try_get("/brc20/tickers", ttl=30) or []
        recent = self.ord.try_get(f"/r/blockinfo/{height}", ttl=60) if height else None
        older = self.ord.try_get(f"/r/blockinfo/{max(height - 2000, 1)}", ttl=3600) if height else None
        spacing = BLOCK_SECONDS
        if recent and older and recent.get("timestamp") and older.get("timestamp"):
            spacing = max(60, (recent["timestamp"] - older["timestamp"]) / 2000)
        kinds = {r["kind"]: r["n"] for r in self.db.q("SELECT kind, COUNT(*) AS n FROM inscriptions GROUP BY kind")}
        blocks_left = max(0, RUNES_HEIGHT - height)
        return {
            "height": height,
            "inscriptions": status.get("inscriptions"),
            "runes": status.get("runes"),
            "tokens": len(tickers),
            "token_holders": sum(t.get("holders", 0) for t in tickers),
            "kinds": kinds,
            "block_seconds": round(spacing),
            "last_block_time": recent.get("timestamp") if recent else None,
            "runes_activation": {
                "height": RUNES_HEIGHT,
                "blocks_left": blocks_left,
                "eta": now() + int(blocks_left * spacing) if blocks_left else None,
            },
            "catalog": self.catalog.status,
        }

    def ins_row_json(self, r, hidden):
        return {
            "id": r["id"],
            "number": r["number"],
            "content_type": r["content_type"],
            "content_length": r["content_length"],
            "height": r["height"],
            "timestamp": r["timestamp"],
            "kind": r["kind"],
            "brc20": {"op": r["brc20_op"], "tick": r["brc20_tick"]} if r["brc20_op"] else None,
            "snippet": r["snippet"],
            "hidden": r["id"] in hidden,
            **({"views": r["views"]} if "views" in r else {}),
        }

    def list_inscriptions(self, params):
        kind = params.get("kind", "")
        sort = params.get("sort", "newest")
        q = params.get("q", "").strip()[:100]
        tick = params.get("tick", "").lower()
        height = params.get("height")
        page = int_param(params.get("page"), 0, 0, 100_000)
        size = int_param(params.get("size"), 48, 1, 100)
        where, args = [], []
        if kind == "visual":
            where.append("kind IN ('image','svg','html','video')")
        elif kind:
            where.append("kind=?")
            args.append(kind)
        ids = [i for i in params.get("ids", "").split(",") if re.match(r"^[0-9a-f]{64}i\d+$", i)][:200]
        if params.get("ids") is not None:
            where.append(f"id IN ({','.join('?' * len(ids)) or 'NULL'})")
            args += ids
        if tick:
            where.append("brc20_tick=?")
            args.append(tick)
        if height:
            where.append("height=?")
            args.append(int_param(height, -1, -1, 10**9))
        # below=1000: early inscriptions, numbers 0 to 999. days=7: inscribed in the last week.
        below = int_param(params.get("below"), 0, 0, 10**9)
        if below:
            where.append("number>=0 AND number<?")
            args.append(below)
        days = int_param(params.get("days"), 0, 0, 36500)
        if days:
            where.append("timestamp>=?")
            args.append(now() - days * 86400)
        if q:
            where.append("(snippet LIKE ? OR content_type LIKE ? OR id LIKE ?)")
            args += [f"%{q}%", f"%{q}%", f"{q}%"]
        clause = ("WHERE " + " AND ".join(where)) if where else ""
        order = {
            "newest": "number DESC",
            "oldest": "number ASC",
            "largest": "content_length DESC",
            "smallest": "content_length IS NULL, content_length ASC",
        }.get(sort, "number DESC")
        total = self.db.one(f"SELECT COUNT(*) AS n FROM inscriptions {clause}", args)["n"]
        rows = self.db.q(
            f"SELECT * FROM inscriptions {clause} ORDER BY {order} LIMIT ? OFFSET ?",
            args + [size, page * size],
        )
        hidden = self.hidden_ids()
        return {
            "total": total,
            "page": page,
            "size": size,
            "more": (page + 1) * size < total,
            "items": [self.ins_row_json(r, hidden) for r in rows],
        }

    def popular(self, days=30, limit=24, kinds=None):
        hidden = self.hidden_ids()
        kind_clause = ""
        args = [now() - days * 86400]
        if kinds:
            kind_clause = f"AND i.kind IN ({','.join('?' * len(kinds))})"
            args += list(kinds)
        rows = self.db.q(
            "SELECT i.*, COUNT(DISTINCT h.day||h.visitor) AS views FROM hits h JOIN inscriptions i ON i.id=h.item "
            f"WHERE h.kind='inscription' AND h.ts>=? {kind_clause} GROUP BY h.item ORDER BY views DESC LIMIT ?",
            args + [limit * 2],
        )
        return [self.ins_row_json(r, hidden) for r in rows if r["id"] not in hidden][:limit]

    def showcase(self):
        size = int(self.db.setting("showcase_size") or 12)
        hidden = self.hidden_ids()
        visual = ("image", "svg", "html", "video")
        out, seen = [], set()

        def push(row, reason):
            if row and row["id"] not in seen and row["id"] not in hidden:
                seen.add(row["id"])
                item = self.ins_row_json(row, hidden)
                item["reason"] = reason
                out.append(item)

        for f in self.db.q(
            "SELECT i.*, f.note FROM featured f JOIN inscriptions i ON i.id=f.id ORDER BY f.position, f.added"
        ):
            push(f, "featured")
        for p in self.popular(days=30, limit=size * 2, kinds=visual):
            if len(out) >= size:
                break
            push(self.db.one("SELECT * FROM inscriptions WHERE id=?", (p["id"],)), "popular")
        if len(out) < size:
            # Not enough traffic yet: fill with the larger, more striking recent visuals.
            for r in self.db.q(
                "SELECT * FROM inscriptions WHERE kind IN ('image','svg','html') AND content_length > 8000 "
                "ORDER BY (kind='html'), number DESC LIMIT ?",
                (size * 6,),
            ):
                if len(out) >= size:
                    break
                push(r, "recent")
        return out

    def inscription_of_the_day(self):
        hidden = self.hidden_ids()
        rows = self.db.q(
            "SELECT * FROM inscriptions WHERE kind IN ('image','svg','html') AND content_length > 4000"
        )
        rows = [r for r in rows if r["id"] not in hidden]
        if not rows:
            return None
        seed = int(hashlib.sha256(today().encode()).hexdigest(), 16)
        return self.ins_row_json(rows[seed % len(rows)], hidden)

    def blocks(self, params):
        height = (self.ord.try_get("/status", ttl=15) or {}).get("height") or 0
        start = int_param(params.get("before"), height, 0, height)
        size = int_param(params.get("size"), 25, 1, 50)
        heights = [h for h in range(start, max(-1, start - size), -1)]
        counts = {
            r["height"]: r["n"]
            for r in self.db.q(
                f"SELECT height, COUNT(*) AS n FROM inscriptions WHERE height IN ({','.join('?' * len(heights))}) GROUP BY height",
                heights,
            )
        } if heights else {}
        out = []
        for h in heights:
            info = self.ord.try_get(f"/r/blockinfo/{h}", ttl=3600 if h < height - 6 else 30) or {}
            out.append(
                {
                    "height": h,
                    "hash": info.get("hash"),
                    "timestamp": info.get("timestamp"),
                    "transactions": info.get("transaction_count"),
                    "size": info.get("total_size"),
                    "fees": info.get("total_fee"),
                    "subsidy": info.get("subsidy"),
                    "inscriptions": counts.get(h, 0),
                }
            )
        return {"tip": height, "blocks": out, "next": start - size if start - size >= 0 else None}

    def inscribed_blocks(self, limit=12):
        return self.db.q(
            "SELECT height, COUNT(*) AS n, MAX(timestamp) AS timestamp FROM inscriptions GROUP BY height ORDER BY height DESC LIMIT ?",
            (limit,),
        )

    def kb_list(self):
        return self.db.q(
            "SELECT slug, title, category, summary, position, updated FROM kb WHERE deleted=0 "
            "ORDER BY position, title"
        )

    def kb_article(self, slug):
        row = self.db.one("SELECT * FROM kb WHERE slug=? AND deleted=0", (slug,))
        if not row:
            return None
        html_body, toc = markdown_lite.render(row["body"])
        row["html"], row["toc"] = html_body, toc
        siblings = self.db.q(
            "SELECT slug, title FROM kb WHERE deleted=0 AND category=? ORDER BY position, title",
            (row["category"],),
        )
        idx = next((i for i, s in enumerate(siblings) if s["slug"] == slug), 0)
        row["prev"] = siblings[idx - 1] if idx > 0 else None
        row["next"] = siblings[idx + 1] if idx + 1 < len(siblings) else None
        return row

    def kb_search(self, q):
        q = q.strip()[:100]
        if not q:
            return []
        like = f"%{q}%"
        rows = self.db.q(
            "SELECT slug, title, category, summary, body FROM kb WHERE deleted=0 AND "
            "(title LIKE ? OR summary LIKE ? OR body LIKE ?) ORDER BY (title LIKE ?) DESC, position LIMIT 20",
            (like, like, like, like),
        )
        for r in rows:
            body = r.pop("body")
            i = body.lower().find(q.lower())
            r["excerpt"] = re.sub(r"[#*`>\[\]]", "", body[max(0, i - 80) : i + 160]) if i >= 0 else r["summary"]
        return rows

    def public_site(self):
        s = self.db.settings()
        return {
            "title": s["site_title"],
            "tagline": s["tagline"],
            "hero_title": s["hero_title"],
            "hero_subtitle": s["hero_subtitle"],
            "banner": s["banner"],
            "banner_link": s["banner_link"],
            "banner_level": s["banner_level"],
            "hidden": sorted(self.hidden_ids()),
            "labels": s.get("ticker_labels") or {},
            "version": VERSION,
        }

    def track(self, handler, data):
        ua = handler.headers.get("User-Agent", "")
        if not ua or BOT_UA.search(ua) or not isinstance(data, dict):
            return
        ip = handler.client_ip()
        # At most 120 beacons per address per 10 minutes, so stats can't be flooded.
        window = now() // 600
        key = (ip, window)
        self.beacons[key] = self.beacons.get(key, 0) + 1
        if len(self.beacons) > 20000:
            self.beacons = {k: v for k, v in self.beacons.items() if k[1] == window}
        if self.beacons[key] > 120:
            return
        path = str(data.get("p", "/"))
        kind = str(data.get("k", "page"))
        item = str(data.get("i", ""))
        if data.get("e") != "search":
            if not (SAFE_PATH.match(path) and kind in TRACK_KINDS and SAFE_TOKEN.match(item)):
                return
            if kind == "inscription" and not (ID_RE.match(item) and self.db.one("SELECT 1 AS x FROM inscriptions WHERE id=?", (item,))):
                return
        day = today()
        visitor = hashlib.sha256(f"{daily_salt(self.db, day)}|{ip}|{ua}".encode()).hexdigest()[:16]
        session = hashlib.sha256(f"{visitor}|{str(data.get('s', ''))[:40]}".encode()).hexdigest()[:16]
        ref = str(data.get("r") or "")
        try:
            ref_host = (urllib.parse.urlparse(ref).hostname or "") if ref.startswith("http") else ""
        except ValueError:
            ref_host = ""
        if not re.match(r"^[a-z0-9.-]{1,100}$", ref_host):
            ref_host = ""
        own = urllib.parse.urlparse(SITE_URL).hostname if SITE_URL else handler.headers.get("Host", "").split(":")[0]
        if ref_host == own:
            ref_host = ""
        if data.get("e") == "search":
            self.db.x(
                "INSERT INTO events VALUES (?,?,?,?,?)",
                (now(), day, visitor, "search", str(data.get("v", ""))[:80].lower()),
            )
            return
        country = (
            handler.headers.get("CF-IPCountry")
            or handler.headers.get("X-Country-Code")
            or handler.headers.get("X-Vercel-IP-Country")
            or ""
        )[:2].upper()
        lang = (handler.headers.get("Accept-Language", "").split(",")[0].split(";")[0] or "")[:8]
        browser, os_name, device = parse_ua(ua)
        self.db.x(
            "INSERT INTO hits VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                now(),
                day,
                visitor,
                session,
                path[:200],
                kind[:20],
                item[:80],
                ref_host[:100],
                country if country not in ("XX", "T1") else "",
                lang,
                browser,
                os_name,
                device,
                1 if data.get("n") else 0,
            ),
        )

    def prune(self):
        days = int(self.db.setting("analytics_retention_days") or 400)
        cutoff = now() - days * 86400
        self.db.x("DELETE FROM hits WHERE ts < ?", (cutoff,))
        self.db.x("DELETE FROM events WHERE ts < ?", (cutoff,))

    def meta_for(self, path, base):
        title = self.db.setting("site_title")
        desc = self.db.setting("tagline")
        image = f"{base}/assets/og-card.jpg"
        m = re.match(r"^/inscription/([^/]+)$", path)
        if m:
            key = m.group(1)
            row = self.db.one(
                "SELECT * FROM inscriptions WHERE id=? OR number=?",
                (key, int(key) if key.isdigit() else -1),
            )
            if row and row["id"] not in self.hidden_ids():
                title = f"Inscription {row['number']} · {title}"
                desc = row["snippet"] or f"{row['content_type']} inscribed at BSTY block {row['height']}"
                if row["kind"] == "image":
                    image = f"{base}/content/{row['id']}"
        m = re.match(r"^/token/([^/]+)$", path)
        if m:
            t = self.ord.try_get(f"/brc20/ticker/{urllib.parse.quote(m.group(1))}", ttl=60)
            if t:
                name = (self.db.setting("ticker_labels") or {}).get(t["tick"], t["display"])
                title = f"{name} BRC-20 token · {title}"
                desc = f"{name}: {t['minted']} of {t['max']} minted by {t['mints']} mints, {t['holders']} holders."
        if path == "/chain":
            title = f"BSTY chain info: hash rate, difficulty and peers · {title}"
            desc = "Live GlobalBoost network stats: block height, hash rate, difficulty, mempool and the node's connected peers."
        if path == "/saved":
            title = f"Saved inscriptions · {title}"
        if path == "/wallet":
            title = f"GlobalBoost Wallet for Android, Windows, Chrome and Brave · {title}"
            desc = "Send, receive and inscribe BSTY from your phone, your PC or your browser. Your keys stay on your device."
        m = re.match(r"^/learn/([^/]+)$", path)
        if m:
            a = self.db.one("SELECT title, summary FROM kb WHERE slug=? AND deleted=0", (m.group(1),))
            if a:
                title, desc = f"{a['title']} · {title}", a["summary"] or desc
        e = html.escape
        url = base + path
        return (
            f"<title>{e(title)}</title>\n"
            f'<meta name="description" content="{e(desc)}">\n'
            f'<link rel="canonical" href="{e(url)}">\n'
            f'<meta property="og:type" content="website">\n'
            f'<meta property="og:site_name" content="BSTY Ordinals">\n'
            f'<meta property="og:title" content="{e(title)}">\n'
            f'<meta property="og:description" content="{e(desc)}">\n'
            f'<meta property="og:url" content="{e(url)}">\n'
            f'<meta property="og:image" content="{e(image)}">\n'
            f'<meta name="twitter:card" content="summary_large_image">\n'
        )


# ---------------------------------------------------------------- HTTP


PAGE_HEADERS = {
    "Content-Security-Policy": PAGE_CSP,
    "X-Frame-Options": "SAMEORIGIN",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Cross-Origin-Opener-Policy": "same-origin",
}
ADMIN_HEADERS = dict(PAGE_HEADERS, **{"X-Frame-Options": "DENY", "Content-Security-Policy": PAGE_CSP.replace("frame-ancestors 'self'", "frame-ancestors 'none'")})

PROXY_ALLOWED = re.compile(
    r"^/(inscription|inscriptions|block|blocks|blockheight|blockhash|blocktime|status|address|output|"
    r"rune|runes|brc20|children|parents|sat|tx|r)(/|$|\?)"
)


class Handler(BaseHTTPRequestHandler):
    server_version = "BSTYOrdinals"
    sys_version = ""
    timeout = 20  # seconds a client may take to send its request
    app: App = None  # set at startup

    def log_message(self, fmt, *args):
        if os.environ.get("SITE_LOG"):
            sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    # ---- helpers

    def client_ip(self):
        peer = self.client_address[0]
        # Forwarded-for headers are only believed when the request comes from a proxy on
        # this machine or a private network; anyone else could set them to anything.
        if TRUST_PROXY and ipaddress.ip_address(peer.split("%")[0]).is_private:
            for h in ("CF-Connecting-IP", "X-Real-IP"):
                v = self.headers.get(h)
                if v:
                    return v.strip()[:64]
            v = self.headers.get("X-Forwarded-For")
            if v:
                return v.split(",")[-1].strip()[:64]
        return peer

    def base_url(self):
        if SITE_URL:
            return SITE_URL
        proto = self.headers.get("X-Forwarded-Proto", "http") if TRUST_PROXY else "http"
        return f"{proto}://{self.headers.get('Host', 'localhost')}"

    def send(self, code, body, ctype="application/json", headers=None, cache=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, separators=(",", ":")).encode()
        elif isinstance(body, str):
            body = body.encode()
        if (
            len(body) > 1024
            and "gzip" in self.headers.get("Accept-Encoding", "")
            and (ctype.startswith("text/") or "json" in ctype or "javascript" in ctype or "svg" in ctype)
        ):
            body = gzip.compress(body, 6)
            headers = dict(headers or {}, **{"Content-Encoding": "gzip"})
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        if not cache and self.path.startswith("/api/admin"):
            cache = "no-store"
        if cache:
            self.send_header("Cache-Control", cache)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json_body(self, limit=200_000):
        try:
            n = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            raise ValueError("bad Content-Length")
        if n < 0 or n > limit:
            raise ValueError("body too large")
        raw = self.rfile.read(n) if n else b"{}"
        return json.loads(raw or b"{}")

    def admin(self):
        cookie = self.headers.get("Cookie", "")
        m = re.search(r"(?:^|;\s*)bsty_admin=([^;]+)", cookie)
        if not (ADMIN_PASSWORD and m):
            return False
        payload = verify(m.group(1), self.app.key)
        return bool(payload) and payload.get("e") == (self.app.db.setting("session_epoch") or 0)

    def params(self):
        return {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).items()}

    # ---- routing

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.route_get()
        except urllib.error.HTTPError as e:
            self.send(e.code, {"error": f"indexer: {e.reason}"})
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            self.send(503, {"error": "The indexer is not reachable yet."})
        except BrokenPipeError:
            pass
        except Exception:  # pragma: no cover
            sys.stderr.write(f"error on GET {self.path}: {sys.exc_info()[1]!r}\n")
            self.send(500, {"error": "Something went wrong."})

    def do_POST(self):
        try:
            self.route_post()
        except (ValueError, KeyError, TypeError) as e:
            msg = str(e) if isinstance(e, ValueError) and not isinstance(e, json.JSONDecodeError) else "Bad request."
            self.send(400, {"error": msg[:200]})
        except BrokenPipeError:
            pass
        except Exception:  # pragma: no cover
            sys.stderr.write(f"error on POST {self.path}: {sys.exc_info()[1]!r}\n")
            self.send(500, {"error": "Something went wrong."})

    def do_OPTIONS(self):
        path = urllib.parse.urlparse(self.path).path
        if not self.app.wallet.handle(self, "OPTIONS", path):
            self.send(405, {"error": "method not allowed"})

    def route_get(self):
        app = self.app
        url = urllib.parse.urlparse(self.path)
        path = url.path
        p = self.params()

        if app.wallet.handle(self, "GET", path):
            return
        if SPA_ROUTES.match(path):
            page = app.index_html.replace("<!--META-->", app.meta_for(path, self.base_url()))
            return self.send(200, page, "text/html; charset=utf-8", cache="no-cache", headers=PAGE_HEADERS)
        if path == "/api/downloads":
            return self.send(200, app.downloads.latest(), cache="public, max-age=300")
        m = re.match(r"^/download/(android|windows|windows-bootstrap|extension)$", path)
        if m:
            return self.send(302, b"", "text/plain", cache="public, max-age=300", headers={"Location": app.downloads.link(m.group(1))})
        if path in ("/admin", "/admin/"):
            with open(os.path.join(STATIC, "admin.html"), encoding="utf-8") as f:
                return self.send(200, versioned(f.read()), "text/html; charset=utf-8", cache="no-store", headers=ADMIN_HEADERS)
        if path.startswith("/assets/"):
            return self.static(path[len("/assets/") :], cache="public, max-age=3600")
        if path == "/robots.txt":
            return self.send(200, f"User-agent: *\nDisallow: /admin\nDisallow: /api/\nSitemap: {self.base_url()}/sitemap.xml\n", "text/plain")
        if path == "/sitemap.xml":
            return self.sitemap()
        if path == "/feed.json":
            return self.feed()
        if path == "/healthz":
            return self.send(200, {"ok": True, "build": SITE_BUILD, "catalog": app.catalog.status})

        # Raw inscription content and recursive endpoints, straight from the indexer.
        raw_path = self.path.split("?", 1)[0].lower()
        if ".." in raw_path or "%2e" in raw_path or "%2f" in raw_path or "%5c" in raw_path or "\\" in raw_path:
            return self.send(400, {"error": "bad path"})
        m = re.match(r"^/(content|preview)/([0-9a-f]{64}i\d+)$", path)
        if m:
            if m.group(2) in app.hidden_ids():
                return self.send(451, "Hidden by the site's moderators.", "text/plain")
            # A day, not forever: moderators can hide an inscription and caches should catch up.
            return self.passthrough(path, cache="public, max-age=86400")
        if path.startswith("/r/"):
            hidden = app.hidden_ids()
            if any(h in path for h in hidden):
                return self.send(451, "Hidden by the site's moderators.", "text/plain")
            return self.passthrough(path + (f"?{url.query}" if url.query else ""), cache="public, max-age=60")

        if path.startswith("/api/ord/"):
            sub = path[len("/api/ord") :] + (f"?{url.query}" if url.query else "")
            if not PROXY_ALLOWED.match(sub):
                return self.send(404, {"error": "not found"})
            ttl = 3600 if re.match(r"^/(inscription/|r/blockinfo/\d+)", sub) else 15
            return self.send(200, app.ord.get(sub, ttl=ttl), cache="public, max-age=10")

        if path == "/api/site":
            return self.send(200, app.public_site(), cache="no-cache")
        if path == "/api/stats":
            return self.send(200, app.stats(), cache="public, max-age=10")
        if path == "/api/inscriptions":
            return self.send(200, app.list_inscriptions(p), cache="public, max-age=10")
        if path == "/api/inscription":
            key = p.get("id", "")
            row = app.db.one(
                "SELECT * FROM inscriptions WHERE id=? OR number=?",
                (key, int(key) if key.lstrip("-").isdigit() else -(10**12)),
            )
            if not row:
                return self.send(404, {"error": "unknown inscription"})
            views = app.db.one(
                "SELECT COUNT(*) AS n FROM hits WHERE kind='inscription' AND item=?", (row["id"],)
            )["n"]
            out = app.ins_row_json(row, app.hidden_ids())
            out["views"] = views
            return self.send(200, out)
        if path == "/api/blocks":
            return self.send(200, app.blocks(p), cache="public, max-age=15")
        if path == "/api/showcase":
            return self.send(200, {"items": app.showcase(), "daily": app.inscription_of_the_day()}, cache="public, max-age=30")
        if path == "/api/popular":
            days = int_param(p.get("days"), 30, 1, 3650)
            return self.send(200, {"items": app.popular(days=days, limit=int_param(p.get("limit"), 24, 1, 100))})
        if path == "/api/kb":
            return self.send(200, app.kb_list(), cache="public, max-age=60")
        if path == "/api/kb/search":
            return self.send(200, app.kb_search(p.get("q", "")))
        m = re.match(r"^/api/kb/([a-z0-9-]+)$", path)
        if m:
            a = app.kb_article(m.group(1))
            return self.send(200 if a else 404, a or {"error": "not found"}, cache="public, max-age=60")

        if path.startswith("/api/admin/"):
            if not self.admin():
                return self.send(401, {"error": "login required", "enabled": bool(ADMIN_PASSWORD)}, cache="no-store")
            return self.admin_get(path, p)

        if path.startswith("/api/"):
            return self.send(404, {"error": "not found"})
        if path.startswith("/assets") or "." in path.rsplit("/", 1)[-1]:
            return self.send(404, "Not found", "text/plain")
        page = app.index_html.replace("<!--META-->", app.meta_for("/", self.base_url()))
        return self.send(404, page, "text/html; charset=utf-8", headers=PAGE_HEADERS)

    def route_post(self):
        app = self.app
        path = urllib.parse.urlparse(self.path).path
        if app.wallet.handle(self, "POST", path):
            return
        if path == "/api/t":
            app.track(self, self.json_body(4000))
            return self.send(204, b"", "text/plain")
        if path == "/api/admin/login":
            return self.login()
        if path == "/api/admin/logout":
            # Signing out ends every admin session, on every device.
            if self.admin() and self.headers.get("X-Requested-With") == "bsty-admin":
                epoch = (app.db.setting("session_epoch") or 0) + 1
                app.db.x("INSERT OR REPLACE INTO settings VALUES (?,?)", ("session_epoch", json.dumps(epoch)))
                app.db.audit("logout", self.client_ip())
            return self.send(200, {"ok": True}, headers={"Set-Cookie": "bsty_admin=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict"})
        if path.startswith("/api/admin/"):
            if not self.admin():
                return self.send(401, {"error": "login required"})
            if self.headers.get("X-Requested-With") != "bsty-admin":
                return self.send(403, {"error": "missing request header"})
            return self.admin_post(path, self.json_body())
        return self.send(404, {"error": "not found"})

    # ---- responders

    def static(self, rel, cache=None, headers=None):
        full = os.path.normpath(os.path.join(STATIC, rel))
        if not full.startswith(STATIC + os.sep) or not os.path.isfile(full):
            return self.send(404, "Not found", "text/plain")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            return self.send(200, f.read(), ctype, cache=cache, headers=headers)

    def passthrough(self, sub, cache):
        req = urllib.request.Request(ORD_URL + sub)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                body = resp.read()
                headers = {}
                for h in ("Content-Security-Policy", "Content-Encoding", "Access-Control-Allow-Origin"):
                    if resp.headers.get(h):
                        headers[h] = resp.headers.get(h)
                ctype = resp.headers.get("Content-Type", "application/octet-stream")
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                if not ctype.lower().startswith("application/pdf"):
                    self.send_header("Content-Security-Policy", CONTENT_SANDBOX)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", cache)
                self.send_header("X-Content-Type-Options", "nosniff")
                for k, v in headers.items():
                    self.send_header(k, v)
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)
        except urllib.error.HTTPError as e:
            self.send(e.code, f"{e.code} {e.reason}", "text/plain")

    def sitemap(self):
        base = self.base_url()
        urls = ["/", "/inscriptions", "/tokens", "/runes", "/blocks", "/learn", "/developers", "/popular", "/about", "/wallet", "/chain"]
        urls += [f"/learn/{a['slug']}" for a in self.app.kb_list()]
        urls += [f"/token/{t['tick']}" for t in (self.app.ord.try_get("/brc20/tickers", ttl=300) or [])]
        urls += [f"/inscription/{r['number']}" for r in self.app.db.q("SELECT number FROM inscriptions ORDER BY number DESC LIMIT 5000")]
        body = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        body += "".join(f"<url><loc>{html.escape(base + u)}</loc></url>\n" for u in urls)
        body += "</urlset>\n"
        return self.send(200, body, "application/xml", cache="public, max-age=3600")

    def feed(self):
        base = self.base_url()
        hidden = self.app.hidden_ids()
        rows = self.app.db.q("SELECT * FROM inscriptions ORDER BY number DESC LIMIT 50")
        items = [
            {
                "id": f"{base}/inscription/{r['id']}",
                "url": f"{base}/inscription/{r['number']}",
                "title": f"Inscription {r['number']} ({r['content_type']})",
                "content_text": r["snippet"] or f"{r['content_type']}, {r['content_length']} bytes, block {r['height']}",
                "date_published": dt.datetime.fromtimestamp(r["timestamp"] or 0, dt.timezone.utc).isoformat(),
                **({"image": f"{base}/content/{r['id']}"} if r["kind"] == "image" else {}),
            }
            for r in rows
            if r["id"] not in hidden
        ]
        return self.send(
            200,
            {"version": "https://jsonfeed.org/version/1.1", "title": "BSTY Ordinals: latest inscriptions", "home_page_url": base, "feed_url": f"{base}/feed.json", "items": items},
            "application/feed+json",
            cache="public, max-age=60",
        )

    # ---- admin

    def login(self):
        app = self.app
        if not ADMIN_PASSWORD:
            return self.send(403, {"error": "Admin is turned off. Set ADMIN_PASSWORD to turn it on."})
        ip = self.client_ip()
        fails = [t for t in app.login_failures.get(ip, []) if t > now() - 900]
        total = sum(1 for v in app.login_failures.values() for t in v if t > now() - 900)
        if len(fails) >= 8 or total >= 40:
            return self.send(429, {"error": "Too many attempts. Try again in 15 minutes."})
        data = self.json_body(2000)
        if not hmac.compare_digest(str(data.get("password", "")).encode(), ADMIN_PASSWORD.encode()):
            fails.append(now())
            app.login_failures[ip] = fails
            if len(app.login_failures) > 5000:
                app.login_failures = {k: v for k, v in app.login_failures.items() if v and v[-1] > now() - 900}
            time.sleep(0.5)
            return self.send(401, {"error": "Wrong password."})
        app.login_failures.pop(ip, None)
        app.db.audit("login", ip)
        token = sign({"exp": now() + 12 * 3600, "n": secrets.token_hex(4), "e": app.db.setting("session_epoch") or 0}, app.key)
        secure = "; Secure" if self.base_url().startswith("https") else ""
        return self.send(
            200,
            {"ok": True},
            headers={"Set-Cookie": f"bsty_admin={token}; Path=/; Max-Age=43200; HttpOnly; SameSite=Strict{secure}"},
        )

    def admin_get(self, path, p):
        app, db = self.app, self.app.db
        if path == "/api/admin/me":
            return self.send(200, {"ok": True})
        if path == "/api/admin/analytics":
            return self.send(200, analytics(db, p.get("range", "7d")))
        if path == "/api/admin/featured":
            return self.send(200, db.q("SELECT f.*, i.number, i.content_type, i.kind FROM featured f LEFT JOIN inscriptions i ON i.id=f.id ORDER BY f.position, f.added"))
        if path == "/api/admin/hidden":
            return self.send(200, db.q("SELECT h.*, i.number, i.content_type, i.kind FROM hidden h LEFT JOIN inscriptions i ON i.id=h.id ORDER BY h.added DESC"))
        if path == "/api/admin/settings":
            return self.send(200, db.settings())
        if path == "/api/admin/kb":
            return self.send(200, db.q("SELECT slug, title, category, summary, position, source, updated, deleted FROM kb ORDER BY category, position, title"))
        m = re.match(r"^/api/admin/kb/([a-z0-9-]+)$", path)
        if m:
            return self.send(200, db.one("SELECT * FROM kb WHERE slug=?", (m.group(1),)) or {})
        if path == "/api/admin/system":
            size = sum(os.path.getsize(os.path.join(DATA_DIR, f)) for f in os.listdir(DATA_DIR) if f.startswith("site.db"))
            return self.send(
                200,
                {
                    "version": VERSION,
                    "uptime": now() - app.started,
                    "ord_url": ORD_URL,
                    "indexer": app.ord.try_get("/status", ttl=0),
                    "catalog": app.catalog.status,
                    "db_bytes": size,
                    "hits": db.one("SELECT COUNT(*) AS n FROM hits")["n"],
                    "audit": db.q("SELECT * FROM audit ORDER BY ts DESC LIMIT 30"),
                },
            )
        if path == "/api/admin/export.csv":
            days = int_param(p.get("days"), 30, 1, 3650)
            rows = db.q("SELECT ts, path, kind, item, referrer, country, lang, browser, os, device, new_visitor FROM hits WHERE ts>=? ORDER BY ts", (now() - days * 86400,))
            lines = ["time,path,kind,item,referrer,country,language,browser,os,device,new_visitor"]
            for r in rows:
                vals = [dt.datetime.fromtimestamp(r["ts"], dt.timezone.utc).isoformat()] + [str(r[k] if r[k] is not None else "") for k in list(r)[1:]]
                vals = [("'" + v) if v[:1] in ("=", "+", "-", "@", "\t", "\r") else v for v in vals]
                lines.append(",".join('"' + v.replace('"', '""') + '"' for v in vals))
            return self.send(200, "\n".join(lines) + "\n", "text/csv", headers={"Content-Disposition": f'attachment; filename="bsty-ordinals-visits-{today()}.csv"'})
        return self.send(404, {"error": "not found"})

    def admin_post(self, path, data):
        app, db = self.app, self.app.db

        def resolve(key):
            key = str(key).strip()
            row = db.one("SELECT id FROM inscriptions WHERE id=? OR number=?", (key, int(key) if key.isdigit() else -1))
            if not row:
                raise ValueError(f"Unknown inscription: {key}")
            return row["id"]

        if path == "/api/admin/featured":
            iid = resolve(data["id"])
            pos = db.one("SELECT COALESCE(MAX(position),0)+1 AS p FROM featured")["p"]
            db.x("INSERT OR REPLACE INTO featured VALUES (?,?,?,?)", (iid, data.get("position", pos), str(data.get("note", ""))[:200], now()))
            db.audit("feature", iid)
            return self.send(200, {"ok": True, "id": iid})
        if path == "/api/admin/featured/remove":
            db.x("DELETE FROM featured WHERE id=?", (data["id"],))
            db.audit("unfeature", data["id"])
            return self.send(200, {"ok": True})
        if path == "/api/admin/featured/order":
            for i, iid in enumerate(data["ids"]):
                db.x("UPDATE featured SET position=? WHERE id=?", (i, iid))
            return self.send(200, {"ok": True})
        if path == "/api/admin/hidden":
            iid = resolve(data["id"])
            db.x("INSERT OR REPLACE INTO hidden VALUES (?,?,?)", (iid, str(data.get("reason", ""))[:200], now()))
            db.x("DELETE FROM featured WHERE id=?", (iid,))
            db.audit("hide", iid)
            return self.send(200, {"ok": True, "id": iid})
        if path == "/api/admin/hidden/remove":
            db.x("DELETE FROM hidden WHERE id=?", (data["id"],))
            db.audit("unhide", data["id"])
            return self.send(200, {"ok": True})
        if path == "/api/admin/settings":
            link = str(data.get("banner_link", "") or "")
            if link and not SAFE_LINK.match(link):
                raise ValueError("The banner link must start with https://, http:// or /.")
            if "banner_level" in data and data["banner_level"] not in ("info", "warning", "alert"):
                raise ValueError("Unknown banner style.")
            if "showcase_size" in data:
                data["showcase_size"] = int_param(data["showcase_size"], 12, 3, 40)
            if "analytics_retention_days" in data:
                data["analytics_retention_days"] = int_param(data["analytics_retention_days"], 400, 7, 3650)
            if "ticker_labels" in data:
                labels = data["ticker_labels"]
                if not isinstance(labels, dict) or len(labels) > 50 or not all(
                    isinstance(k, str) and isinstance(v, str) and re.match(r"^[a-z0-9]{1,4}$", k) and re.match(r"^[A-Za-z0-9 ._-]{1,16}$", v)
                    for k, v in labels.items()
                ):
                    raise ValueError("Ticker labels look like bst=BSTY: a 1-4 character ticker and a short name.")
                db.x("INSERT OR REPLACE INTO settings VALUES (?,?)", ("ticker_labels", json.dumps(labels)))
            for k, v in data.items():
                if k in DEFAULT_SETTINGS and isinstance(v, (str, int, float)):
                    if isinstance(v, str):
                        v = v[:500]
                    db.x("INSERT OR REPLACE INTO settings VALUES (?,?)", (k, json.dumps(v)))
            db.audit("settings", ",".join(data))
            return self.send(200, db.settings())
        if path == "/api/admin/kb":
            slug = re.sub(r"[^a-z0-9-]", "", str(data.get("slug", "")).lower().replace(" ", "-"))[:80]
            if not slug or not str(data.get("title", "")).strip():
                raise ValueError("An article needs a title and a slug.")
            db.x(
                "INSERT OR REPLACE INTO kb (slug,title,category,summary,body,position,source,seed_hash,updated,deleted) VALUES (?,?,?,?,?,?,?,?,?,0)",
                (slug, data["title"][:200], str(data.get("category", "General"))[:60], str(data.get("summary", ""))[:300], str(data.get("body", "")), int(data.get("position", 100)), "admin", None, now()),
            )
            db.audit("kb save", slug)
            return self.send(200, {"ok": True, "slug": slug})
        if path == "/api/admin/kb/delete":
            db.x("UPDATE kb SET deleted=1, source='admin', updated=? WHERE slug=?", (now(), data["slug"]))
            db.audit("kb delete", data["slug"])
            return self.send(200, {"ok": True})
        if path == "/api/admin/kb/restore":
            db.x("UPDATE kb SET deleted=0, updated=? WHERE slug=?", (now(), data["slug"]))
            return self.send(200, {"ok": True})
        if path == "/api/admin/kb/preview":
            html_body, toc = markdown_lite.render(str(data.get("body", "")))
            return self.send(200, {"html": html_body, "toc": toc})
        if path == "/api/admin/resync":
            threading.Thread(target=app.catalog.sync_once, daemon=True).start()
            return self.send(200, {"ok": True})
        return self.send(404, {"error": "not found"})


def main():
    app = App()
    Handler.app = app
    threading.Thread(target=app.catalog.run, daemon=True).start()
    if walletapi.RPC_USER and walletapi.RPC_PASSWORD:
        threading.Thread(target=app.wallet.run, daemon=True).start()

    def housekeeping():
        while True:
            try:
                app.prune()
            except Exception:
                pass
            time.sleep(6 * 3600)

    threading.Thread(target=housekeeping, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    print(f"BSTY Ordinals site {VERSION} on http://0.0.0.0:{PORT} (indexer {ORD_URL}, admin {'on' if ADMIN_PASSWORD else 'off'})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
