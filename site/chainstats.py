"""Background chain statistics for /api/wallet/chain.

Everything here is too slow to compute on each request, so a thread refreshes it every few minutes
and requests read the latest snapshot. Sources:

  * the site's own GlobalBoost Core node (RPC): block stats over the last day and week, the reward
    schedule (found by searching where the block subsidy changes), the UTXO set (circulating supply),
    difficulty a day ago, soft-fork deployments, node uptime and traffic;
  * the public Iquidus explorer API (xplorer.globalboo.st, mirror explorer.globalboo.st), which is the
    API that XXplorer documents: its supply, hash rate, difficulty, peer list and rich-list distribution;
  * the coin facts published on globalboo.st (algorithm, block target, genesis date, about 30M max).

Environment:
  EXPLORER_URLS  comma-separated Iquidus base URLs (default https://xplorer.globalboo.st,https://explorer.globalboo.st)
"""

import json
import os
import sys
import threading
import time
import urllib.request

SAT = 100_000_000
DAY_BLOCKS = 137  # ~24h of ~630-second blocks; refined from block times below
WEEK_BLOCKS = 7 * DAY_BLOCKS
EXPLORER_URLS = [u.strip().rstrip("/") for u in os.environ.get(
    "EXPLORER_URLS", "https://xplorer.globalboo.st,https://explorer.globalboo.st").split(",") if u.strip()]

# Published on globalboo.st (home page and /coinomics.html).
FACTS = {
    "algorithm": "Yescrypt (proof of work)",
    "target_block_seconds": 600,
    "genesis_date": "2014-07-20",
    "max_supply_approx": 30_000_000,
    "premine": "None (mining-led launch, no ICO)",
    "source": "https://globalboo.st/coinomics.html",
}


class ChainStats:
    def __init__(self, rpc, every=300):
        self.rpc = rpc
        self.every = every
        self.lock = threading.Lock()
        self.snap = {}
        self.blocks = {}  # height -> trimmed getblockstats
        self.eras = None  # reward schedule, found once
        self.utxo = (0, None)
        self.started = False

    # ------------------------------------------------------------ plumbing

    def opt(self, method, *params, timeout=30):
        try:
            return self.rpc(method, *params, timeout=timeout)
        except Exception:
            return None

    def snapshot(self):
        if not self.started:
            self.started = True
            threading.Thread(target=self.run, daemon=True).start()
        with self.lock:
            return dict(self.snap)

    def run(self):
        while True:
            try:
                self.refresh()
            except Exception as e:  # keep the last snapshot
                sys.stderr.write(f"chain stats: {e!r}\n")
            time.sleep(self.every)

    def put(self, **kw):
        with self.lock:
            self.snap.update(kw)

    # ------------------------------------------------------------ refresh

    def refresh(self):
        tip = self.rpc("getblockcount", timeout=20)
        self.put(explorer=self.explorer())
        self.put(**self.block_window(tip))
        self.put(reward=self.reward(tip))
        self.put(supply=self.supply(tip))
        self.put(node_extra=self.node_extra())
        self.put(facts=FACTS, computed_at=int(time.time()), computed_height=tip)

    def block_window(self, tip):
        """Averages over the last day and week of blocks, from getblockstats (cached by height)."""
        fields = ["height", "time", "subsidy", "totalfee", "txs", "total_size", "total_out", "avgfeerate", "ins", "outs"]
        lo = max(1, tip - WEEK_BLOCKS + 1)
        for h in list(self.blocks):
            if h < lo or h > tip:
                del self.blocks[h]
        for h in range(tip, lo - 1, -1):
            if h in self.blocks and h < tip - 6:  # recent blocks can reorganize; re-read them
                continue
            s = self.opt("getblockstats", h, fields)
            if not s:
                if h == tip:
                    return {}
                break
            self.blocks[h] = s
        rows = [self.blocks[h] for h in sorted(self.blocks)]
        if len(rows) < 2:
            return {}

        def window(n):
            w = rows[-n:]
            span = w[-1]["time"] - w[0]["time"]
            txs = sum(max(0, r["txs"] - 1) for r in w)  # without coinbases
            return {
                "blocks": len(w),
                "block_seconds": round(span / (len(w) - 1)) if len(w) > 1 and span > 0 else None,
                "transactions": txs,
                "fees": sum(r["totalfee"] for r in w),
                "volume": sum(r["total_out"] for r in w),
                "avg_block_bytes": round(sum(r["total_size"] for r in w) / len(w)),
                "avg_fee_rate": round(sum(r["avgfeerate"] for r in w if r["txs"] > 1) / max(1, sum(1 for r in w if r["txs"] > 1)), 2),
                "busiest_block_txs": max(max(0, r["txs"] - 1) for r in w),
                "empty_blocks": sum(1 for r in w if r["txs"] <= 1),
            }

        day_cut = rows[-1]["time"] - 86400
        day_n = max(2, sum(1 for r in rows if r["time"] > day_cut))
        day = window(day_n)
        week = window(len(rows))
        diff_then = None
        h_then = max(1, tip - day_n)
        hh = self.opt("getblockhash", h_then)
        hdr = self.opt("getblockheader", hh) if hh else None
        if hdr:
            diff_then = hdr.get("difficulty")
        hashps_week = self.opt("getnetworkhashps", min(WEEK_BLOCKS, tip - 1))
        recent = [{"height": r["height"], "time": r["time"], "txs": max(0, r["txs"] - 1), "fees": r["totalfee"], "size": r["total_size"]} for r in rows[-12:]][::-1]
        return {"day": day, "week": week, "difficulty_day_ago": diff_then, "hashrate_week": hashps_week, "recent_blocks": recent}

    def subsidy(self, h):
        s = self.opt("getblockstats", h, ["subsidy"])
        return s["subsidy"] if s else None

    def reward(self, tip):
        """The reward schedule, found by binary-searching where the block subsidy changes."""
        cur = self.subsidy(tip)
        if cur is None:
            return None
        if self.eras is None or self.eras[-1]["subsidy"] != cur:
            eras, hi, val = [], tip, cur
            for _ in range(8):  # at most 8 eras back
                lo, top = 1, hi  # first height with subsidy == val
                if (self.subsidy(lo) or -1) == val:
                    eras.append({"start": 0, "subsidy": val})  # the genesis era (block 0's reward is unspendable)
                    break
                while lo + 1 < top:
                    mid = (lo + top) // 2
                    if self.subsidy(mid) == val:
                        top = mid
                    else:
                        lo = mid
                eras.append({"start": top, "subsidy": val})
                prev = self.subsidy(top - 1)
                if prev is None or prev <= val:
                    break  # not a simple step down (or unreadable): stop here
                hi, val = top - 1, prev
            self.eras = eras[::-1]
        eras = self.eras
        out = {"subsidy": cur, "eras": eras, "next": None}
        if len(eras) >= 2:
            interval = eras[-1]["start"] - eras[-2]["start"]
            halves = abs(eras[-2]["subsidy"] - 2 * eras[-1]["subsidy"]) <= 1
            if interval > 0 and halves:
                out["next"] = {"height": eras[-1]["start"] + interval, "subsidy": cur // 2, "interval": interval}
        return out

    def supply(self, tip):
        """Circulating supply from the node's UTXO set (refreshed hourly; it's a full scan)."""
        t, cached = self.utxo
        if cached and time.time() - t < 3600:
            return cached
        info = self.opt("gettxoutsetinfo", "none", timeout=600) or self.opt("gettxoutsetinfo", timeout=600)
        if not info:
            return cached
        out = {"circulating": round(float(info["total_amount"]) * SAT), "utxos": info.get("txouts"), "height": info.get("height", tip)}
        self.utxo = (time.time(), out)
        return out

    def node_extra(self):
        out = {"uptime": self.opt("uptime")}
        tot = self.opt("getnettotals") or {}
        out["received"], out["sent"] = tot.get("totalbytesrecv"), tot.get("totalbytessent")
        dep = self.opt("getdeploymentinfo") or {}
        deployments = dep.get("deployments") or (self.opt("getblockchaininfo") or {}).get("softforks") or {}
        out["deployments"] = sorted(k for k, v in deployments.items() if v.get("active"))
        idx = self.opt("getindexinfo") or {}
        out["indexes"] = sorted(idx)
        return out

    # ------------------------------------------------------------ explorer

    @staticmethod
    def get_json(url, timeout=12):
        req = urllib.request.Request(url, headers={"User-Agent": "BSTY-Ordinals chain stats", "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())

    def explorer(self):
        """Summary, distribution and peers from the first Iquidus explorer that answers."""
        for base in EXPLORER_URLS:
            try:
                summary = self.get_json(f"{base}/ext/summary")["data"][0]
            except Exception:
                continue
            out = {
                "source": base,
                "height": summary.get("blockcount"),
                "difficulty": float(summary["difficulty"]) if summary.get("difficulty") not in (None, "") else None,
                "hashrate": float(summary["hashrate"]) * 1000 if summary.get("hashrate") not in (None, "", "-") else None,  # KH/s -> H/s
                "supply": float(summary["supply"]) if summary.get("supply") is not None else None,
                "connections": summary.get("connections"),
            }
            try:
                d = self.get_json(f"{base}/ext/getdistribution")
                out["distribution"] = [
                    {"group": label, "percent": float(d[k]["percent"]), "amount": float(d[k]["total"])}
                    for k, label in (("t_1_25", "Top 1-25"), ("t_26_50", "26-50"), ("t_51_75", "51-75"), ("t_76_100", "76-100"), ("t_101plus", "Everyone else"))
                    if k in d
                ]
            except Exception:
                out["distribution"] = None
            try:
                peers = self.get_json(f"{base}/ext/connections")
                out["peers"] = [{"version": (p.get("version") or "").strip("/"), "protocol": p.get("protocol"), "country": p.get("country_code")} for p in peers if isinstance(p, dict)]
            except Exception:
                out["peers"] = None
            return out
        return None
