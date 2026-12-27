"use strict";
(() => {
  // ---------------------------------------------------------------- safe HTML
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
  const put = (v) => v == null || v === false ? "" : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(put).join("") : esc(v);
  // Everything interpolated into h`…` is escaped, unless it came from h`…` itself.
  const h = (parts, ...vals) => new Raw(parts.reduce((a, p, i) => a + p + (i < vals.length ? put(vals[i]) : ""), ""));
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const view = $("#view"), root = document.documentElement, ORD = root.dataset.ordinals;
  const css = (n) => getComputedStyle(root).getPropertyValue(n).trim();

  // ---------------------------------------------------------------- formats
  const nf = new Intl.NumberFormat("en-US"), n = (v) => v == null ? "–" : nf.format(v);
  const COIN = 1e8;
  let PRICE = null, LABELS = { bst: "BSTY" }, TIP = null, INDEX = null;
  function coins(sat, max = 8) {
    if (sat == null) return "–";
    const v = sat / COIN;
    return v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: Math.abs(v) >= 100000 ? 2 : max });
  }
  const bsty = (sat, max) => h`<span class="num">${coins(sat, max)}</span> <span class="dim">BSTY</span>`;
  const plusminus = (sat) => h`<span class="num ${sat < 0 ? "bad" : "good"}">${sat < 0 ? "−" : "+"}${coins(Math.abs(sat))}</span> <span class="dim">BSTY</span>`;
  function dollars(v) {
    if (v === 0) return "$0";
    if (v < 0.01) return "under $0.01";
    return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  const usd = (sat) => PRICE && PRICE.usd && sat ? h` <small class="dim num">(${dollars(sat / COIN * PRICE.usd)})</small>` : "";
  const price = (v) => "$" + v.toLocaleString("en-US", { maximumSignificantDigits: 4 });
  const compact = (v) => v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: v < 10 ? 2 : 1 });
  const pct = (v) => v > 0 && v < 0.0001 ? "under 0.01%" : (v * 100).toLocaleString("en-US", { maximumFractionDigits: v < 0.1 ? 2 : 1 }) + "%";
  const rate = (v) => v == null ? "–" : v < 0.995 ? v.toFixed(2) : v < 10 ? String(+v.toFixed(2)) : n(Math.round(v));
  function bytes(b) { if (b == null) return "–"; const u = ["B", "KB", "MB", "GB"]; let i = 0; while (b >= 1000 && i < 3) { b /= 1000; i++; } return (i ? b.toFixed(b < 10 ? 2 : 1) : n(b)) + " " + u[i]; }
  function hashrate(v) { if (v == null) return "–"; const u = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s"]; let i = 0; while (v >= 1000 && i < 4) { v /= 1000; i++; } return v.toFixed(v < 10 ? 2 : 1) + " " + u[i]; }
  const short = (s, a = 8, b = 6) => s && s.length > a + b + 1 ? s.slice(0, a) + "…" + s.slice(-b) : s || "";
  const span = (s) => s < 60 ? "under a minute" : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : `${n(Math.round(s / 86400))} days`;
  function ago(t) {
    const s = Math.max(0, Date.now() / 1000 - t);
    const [v, u] = s < 60 ? [0, ""] : s < 3600 ? [s / 60, "minute"] : s < 86400 ? [s / 3600, "hour"] : s < 86400 * 45 ? [s / 86400, "day"] : s < 86400 * 365 ? [s / 86400 / 30.4, "month"] : [s / 86400 / 365.25, "year"];
    if (!u) return "just now";
    const k = Math.max(1, Math.floor(v)); return `${k} ${u}${k > 1 ? "s" : ""} ago`;
  }
  const full = (t) => new Date(t * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  const time = (t) => t ? h`<time data-t="${t}" title="${full(t)}">${ago(t)}</time>` : "–";
  const label = (tick, fallback) => LABELS[(tick || "").toLowerCase()] || fallback || tick;
  const amount = (s) => { const [a, b] = String(s).split("."); return a.replace(/\B(?=(\d{3})+$)/g, ",") + (b && /[1-9]/.test(b) ? "." + b.replace(/0+$/, "") : ""); };
  // Exact integer base units to a decimal string.
  const units = (s, d) => { const neg = s[0] === "-", x = s.replace("-", "").padStart(d + 1, "0"); return (neg ? "-" : "") + amount(d ? x.slice(0, -d) + "." + x.slice(-d) : x); };

  const KIND = [[1, "Inscription", "--k1"], [2, "BRC-20", "--k2"], [4, "Rune", "--k4"], [8, "Message", "--k8"]];
  // The one group a transaction is counted in on maps: the most specific thing it does.
  const GROUPS = [["Transfers", "--k0"], ["Inscriptions", "--k1"], ["BRC-20", "--k2"], ["Runes", "--k4"], ["Messages", "--k8"]];
  const group = (k) => k & 2 ? 2 : k & 1 ? 1 : k & 4 ? 3 : k & 8 ? 4 : 0;
  const tags = (k, coinbase) => coinbase ? h`<span class="tag" style="--c:var(--dim)">Block reward</span>` : KIND.filter(([b]) => k & b && !(b === 1 && k & 2)).map(([, t, c]) => h`<span class="tag" style="--c:var(${c})">${t}</span>`);

  const copy = (v) => h`<button class="copy" type="button" data-copy="${v}" aria-label="Copy"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" d="M9 9h11v11H9zM15 9V4H4v11h5"/></svg></button>`;
  const txLink = (t, a = 10, b = 8) => h`<a class="mono" href="/tx/${t}">${short(t, a, b)}</a>`;
  const adLink = (a, x = 9, y = 7) => a ? h`<a class="mono" href="/address/${a}">${short(a, x, y)}</a>` : "";
  const blLink = (b) => h`<a class="num" href="/block/${b}">${n(b)}</a>`;
  const minerName = (b) => b.miner || (b.miner_addr ? short(b.miner_addr, 6, 4) : "Unknown");
  const minerLink = (b) => b.miner_addr ? h`<a href="/address/${b.miner_addr}" class="${b.miner ? "" : "mono"}">${minerName(b)}</a>` : minerName(b);
  const party = (a, count, one) => a ? h`${adLink(a)}` : h`<span class="mute">${n(count)} ${one}${count === 1 ? "" : "s"}</span>`;
  const empty = (t, d) => h`<div class="empty"><b>${t}</b>${d || ""}</div>`;
  const dl = (rows, cls = "facts") => h`<dl class="${cls}">${rows.filter(Boolean).map(([k, v, c]) => h`<div class="${c || ""}"><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`;
  const pager = (page, total, size, href) => total <= size ? "" : h`<div class="more hop">${page > 0 ? h`<a href="${href(page - 1)}">Previous</a>` : ""}<span class="mute num" style="padding:0 10px">Page ${n(page + 1)} of ${n(Math.ceil(total / size))}</span>${(page + 1) * size < total ? h`<a href="${href(page + 1)}">Next</a>` : ""}</div>`;

  // ---------------------------------------------------------------- data
  async function api(path) {
    let r;
    try { r = await fetch("/api/" + path); } catch (_) { throw Object.assign(new Error("Can't reach the explorer. Check your connection and try again."), { status: 0 }); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || "Something went wrong."), { status: r.status });
    return d;
  }
  const soft = (p) => api(p).catch(() => null);

  // ---------------------------------------------------------------- router
  const routes = [], route = (re, fn) => routes.push([re, fn]);
  let run = 0, live = null;
  function go(href) { history.pushState({}, "", href); render(true); }
  async function render(scroll) {
    const id = ++run, url = new URL(location.href), path = decodeURIComponent(url.pathname).replace(/\/+$/, "") || "/";
    live = null; Charts.hideTip(); closeNav();
    document.body.classList.toggle("home", path === "/");
    $$("#nav a[href^='/'], #nav .menu > button").forEach((a) => a.classList.remove("on"));
    const cur = $$("#nav a[href^='/']").find((a) => a.getAttribute("href") === path + (path === "/txs" ? url.search : "")) || $$("#nav a[href^='/']").find((a) => a.getAttribute("href") !== "/" && path.startsWith(a.getAttribute("href").replace(/s$/, "") + "/"));
    if (cur) { cur.classList.add("on"); const m = cur.closest(".menu"); if (m) $("button", m).classList.add("on"); }
    const hit = routes.map(([re, fn]) => [path.match(re), fn]).find(([m]) => m);
    if (scroll) scrollTo(0, 0);
    const wait = setTimeout(() => { if (id === run) view.innerHTML = '<div class="skel">Loading…</div>'; }, view.childElementCount ? 180 : 0);
    // `show` ignores a page that finishes loading after the visitor has moved on.
    const show = (html) => { clearTimeout(wait); if (id !== run) return false; view.innerHTML = String(html); return true; };
    const ctx = { show, active: () => id === run, q: url.searchParams, on: (fn) => { if (id === run) live = fn; } };
    try {
      if (!hit) throw Object.assign(new Error("There's no page at this address."), { status: 404 });
      await hit[1](ctx, ...hit[0].slice(1));
    } catch (e) {
      if (!e.status && e.status !== 0) console.error(e);
      if (show(h`<div class="wrap">${empty(e.status === 404 ? "Not found" : "This page couldn't load", h`<p>${e.message}</p><p><a class="btn" href="/">Go to the home page</a> ${e.status === 404 ? "" : h`<button class="btn" data-retry>Try again</button>`}</p>`)}</div>`)) setTitle(e.status === 404 ? "Not found" : "Problem");
    }
    if (scroll && id === run) view.focus({ preventScroll: true });
  }
  const setTitle = (t) => { document.title = t ? `${t} | BSTY Scan` : "BSTY Scan, the GlobalBoost-Y block explorer"; };
  addEventListener("popstate", () => render(false));
  document.addEventListener("click", (e) => {
    const c = e.target.closest("[data-copy]");
    if (c) { e.preventDefault(); navigator.clipboard?.writeText(c.dataset.copy).then(() => toast("Copied")).catch(() => toast("Your browser blocked copying")); return; }
    if (e.target.closest("[data-retry]")) return render();
    const a = e.target.closest("a[href]");
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
    const u = new URL(a.href);
    if (u.origin !== location.origin || /^\/(api\/|content\/|preview\/)/.test(u.pathname)) return;
    if (u.hash && u.pathname === location.pathname) return;
    e.preventDefault(); go(u.pathname + u.search);
  });
  let toastT; function toast(t) { const x = $("#toast"); x.textContent = t; x.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { x.hidden = true; }, 1800); }

  // ---------------------------------------------------------------- shared pieces
  const legend = (items) => h`<div class="legend">${items.map(([name, color, value]) => h`<span><i style="--c:var(${color})"></i>${name}${value != null ? h` <b class="num">${value}</b>` : ""}</span>`)}</div>`;
  function txItem(t) {
    const cb = t.nin === 0;
    return h`<li><div class="ell">${txLink(t.txid, 14, 10)} ${tags(t.kind, cb)}</div><div class="r dim">${t.height == null ? "Waiting" : time(t.time)}</div>
      <div class="ell mute">${cb ? "Mined to" : h`From ${party(t.src, t.nin, "input")} to`} ${party(t.dst, t.nout, "output")}</div><div class="r">${bsty(t.value, 4)}</div></li>`;
  }
  const txTable = (rows, delta) => h`<div class="scroll"><table class="stack t-tx"><thead><tr><th>Transaction</th><th>Block</th><th>Time</th><th>From</th><th>To</th><th class="r">${delta ? "Change" : "Amount"}</th><th class="r">Fee</th></tr></thead><tbody>${rows.map((t) => h`<tr>
    <td>${txLink(t.txid)} ${tags(t.kind, t.nin === 0)}</td><td>${t.height == null ? h`<span class="mute">Waiting</span>` : blLink(t.height)}</td><td class="mute">${time(t.time)}</td>
    <td>${t.nin === 0 ? h`<span class="mute">New coins</span>` : party(t.src, t.nin, "input")}</td><td>${party(t.dst, t.nout, "output")}</td>
    <td class="r">${delta ? plusminus(t.delta) : bsty(t.value)}</td><td class="r mute num">${t.nin === 0 ? "none" : coins(t.fee)}</td></tr>`)}</tbody></table></div>`;
  const blockTable = (rows) => h`<div class="scroll"><table class="stack t-bl"><thead><tr><th>Block</th><th>Time</th><th>Miner</th><th class="r">Transactions</th><th class="r">Size</th><th class="r">Fees</th><th class="r">Reward</th><th>Contains</th></tr></thead><tbody>${rows.map((b) => h`<tr>
    <td>${blLink(b.height)}</td><td class="mute">${time(b.time)}</td><td>${minerLink(b)}</td><td class="r">${n(b.txs)}</td><td class="r">${bytes(b.size)}</td><td class="r">${coins(b.fees)}</td><td class="r">${bsty(b.reward, 4)}</td>
    <td>${[[b.inscriptions - b.brc20, "inscription", "--k1"], [b.brc20, "BRC-20", "--k2"], [b.runes, "rune", "--k4"], [b.messages, "message", "--k8"]].filter(([c]) => c > 0).map(([c, t, k]) => h`<span class="tag" style="--c:var(${k})">${n(c)} ${t}${c > 1 && t !== "BRC-20" ? "s" : ""}</span>`)}</td></tr>`)}</tbody></table></div>`;

  // Adds "Show more" behaviour to a cursor-paged list.
  function loadMore(box, next, load) {
    const b = document.createElement("div"); b.className = "more";
    const set = (cur) => {
      b.innerHTML = cur == null ? "" : '<button class="btn">Show more</button>';
      const btn = $("button", b);
      if (btn) btn.onclick = async () => { btn.disabled = true; btn.textContent = "Loading…"; try { set(await load(cur)); } catch (e) { toast(e.message); set(cur); } };
    };
    set(next); box.append(b);
  }
  const appendRows = (box, html) => { const t = document.createElement("template"); t.innerHTML = String(html); $("tbody", box).append(...$("tbody", t.content).children); };

  function drawMap(box, txs) {
    const W = box.clientWidth, H = box.clientHeight;
    const items = txs.map((t) => ({ size: Math.max(t.vsize, 1), t, g: group(t.kind) }));
    const gs = GROUPS.map((_, g) => ({ g, items: items.filter((i) => i.g === g).sort((a, b) => b.size - a.size) })).filter((g) => g.items.length)
      .map((g) => ({ ...g, size: g.items.reduce((a, i) => a + i.size, 0) })).sort((a, b) => b.size - a.size);
    const total = gs.reduce((a, g) => a + g.size, 0);
    gs.forEach((g) => { g.size = Math.max(g.size, total * .015); });
    box.innerHTML = String(h`${Charts.treemap(gs, W, H).flatMap((r) => Charts.treemap(r.item.items, r.w, r.h).map((c) => {
      const t = c.item.t, name = t.nin === 0 ? "Block reward" : GROUPS[c.item.g][0].replace(/s$/, "");
      const w = Math.max(1, c.w - 2), hh = Math.max(1, c.h - 2);
      return h`<a class="lt ${t.nin === 0 ? "kr" : "k" + c.item.g}" href="/tx/${t.txid}" style="left:${(r.x + c.x + 1).toFixed(1)}px;top:${(r.y + c.y + 1).toFixed(1)}px;width:${w.toFixed(1)}px;height:${hh.toFixed(1)}px;--c:var(${t.nin === 0 ? "--kr" : GROUPS[c.item.g][1]})" data-i="${items.indexOf(c.item)}" tabindex="-1" aria-label="${name}, ${short(t.txid)}, ${t.vsize} vB">${w > 78 && hh > 38 ? h`<span>${name}<br>${n(t.vsize)} vB</span>` : ""}</a>`;
    }))}`);
    box.onpointermove = (e) => {
      const a = e.target.closest("a"); if (!a || e.pointerType === "touch") return Charts.hideTip();
      const t = items[a.dataset.i].t;
      Charts.showTip(e.clientX, e.clientY, short(t.txid), [[null, coins(t.value) + " BSTY", t.nin === 0 ? "block reward" : GROUPS[group(t.kind)][0].toLowerCase()], [null, n(t.vsize) + " vB", "size"], ...(t.nin ? [[null, rate(t.rate) + " sat/vB", "fee rate"]] : [])]);
    };
    box.onpointerleave = Charts.hideTip;
  }
  const mapCounts = (txs) => GROUPS.map(([name, c], i) => [name, c, txs.filter((t) => t.nin !== 0 && group(t.kind) === i).length]).filter((x) => x[2]);

  // charts
  const day = (t) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const fmts = (rng) => ({
    tick: (t) => rng === "24h" ? new Date(t * 1000).toLocaleTimeString("en-US", { hour: "numeric" }) : rng === "all" ? new Date(t * 1000).toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }) : day(t),
    date: (t) => rng === "24h" || rng === "7d" ? new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric" }) : (rng === "all" ? "30 days from " : rng === "1y" ? "Week of " : "") + new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }),
  });
  const redraws = new Set();
  function chart(box, spec) { const f = () => box.isConnected ? Charts.draw(box, spec()) : redraws.delete(f); redraws.add(f); f(); }
  let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { redraws.forEach((f) => f()); $$(".map").forEach((m) => m._txs && drawMap(m, m._txs)); }, 150); });
  const c = (name, key, color) => ({ key, name, color: `var(${color})` });
  function protoPoints(d) { return d.points.map((p) => ({ ...p, art: p.inscriptions - p.brc20, transfers: Math.max(0, p.txs - (p.blocks || 0) - p.inscriptions - p.runes - p.messages) })); }
  const PROTO = [c("Transfers", "transfers", "--k0"), c("Inscriptions", "art", "--k1"), c("BRC-20", "brc20", "--k2"), c("Runes", "runes", "--k4"), c("Messages", "messages", "--k8")];
  const seg = (opts, cur, name) => h`<div class="seg" role="group" aria-label="${name}">${opts.map(([v, t]) => h`<button type="button" data-v="${v}" class="${v === cur ? "on" : ""}" aria-pressed="${v === cur}">${t}</button>`)}</div>`;
  function onSeg(box, fn) { box.addEventListener("click", (e) => { const b = e.target.closest("button[data-v]"); if (!b) return; $$("button", box).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", x === b); }); fn(b.dataset.v); }); }

  // ---------------------------------------------------------------- home
  function mix(b) {
    const parts = [[b.txs - 1 - b.inscriptions - b.runes - b.messages, "--k0"], [b.inscriptions - b.brc20, "--k1"], [b.brc20, "--k2"], [b.runes, "--k4"], [b.messages, "--k8"]].filter(([v, k]) => v > 0 && k !== "--k0");
    const plain = Math.max(0, b.txs - 1 - parts.reduce((a, p) => a + p[0], 0));
    return parts.length ? h`<span class="mix">${plain ? h`<i style="flex:${plain};background:transparent"></i>` : ""}${parts.map(([v, k]) => h`<i style="flex:${v};background:var(${k})"></i>`)}</span>` : "";
  }
  const G = "https://globalboo.st", ECO = [["BSTY Ordinals", "Inscriptions and BRC-20", ORD + "/", "gem"], ["Inscribe", "Put a file on the chain", G + "/inscribe/", "pen"], ["GlobalBoost Wallet", "Desktop, Android, browser", ORD + "/wallet", "wallet"], ["Miner", "Mine with your processor", G + "/miner/", "pick"], ["boostr.live", "Video calls, no login", "https://boostr.live/", "video"], ["FSNN", "Free Speech News Network", "https://fsnn.net/", "news"]];
  const more = (...l) => h`<div class="next">${l.map(([t, u]) => h`<a class="btn" href="${u}" target="_blank" rel="noopener">${t}</a>`)}</div>`;
  let coin = null;
  function hero(d) {
    const s = $("#scene"); if (!coin) coin = FX.coin(s, go); coin.set(d);
    const left = d.network.next_halving - d.network.height; $("#halve").innerHTML = String(h`<b class="num">${n(left)}</b> blocks until the block reward halves. <a href="/mining">See the schedule</a>`);
  }
  const cube = (b, sel, fresh) => h`<a class="cube ${b.height === sel ? "sel" : ""} ${fresh ? "new" : ""}" href="/block/${b.height}" data-h="${b.height}"><span class="cap num">${n(b.height)}</span><span class="box">
    <span>${b.rate_med == null ? "No fees" : `~${rate(b.rate_med)} sat/vB`}</span><b class="num">${coins(b.reward, 3)}</b><span>${n(b.txs)} transaction${b.txs === 1 ? "" : "s"}</span><span>${time(b.time)}</span>${mix(b)}</span><span class="by" style="display:block">${minerName(b)}</span></a>`;
  // A chain link as long as the wait between two blocks: 1 px a minute, within limits.
  const link = (sec, open) => { const m = Math.max(0, sec / 60), w = Math.round(Math.min(innerWidth < 760 ? 56 : 88, 34 + m)); return h`<span class="link" style="--w:${w}px" title="${span(Math.max(0, sec))} ${open ? "since the last block" : "between these blocks"}"><svg aria-hidden="true"><path d="M3 7a5 5 0 0 1 5-5H${(w / 2 + 3).toFixed(0)}a5 5 0 0 1 0 10H8a5 5 0 0 1-5-5zM${(w / 2 - 6).toFixed(0)} 7a5 5 0 0 1 5-5H${w - 8}a5 5 0 0 1 0 10H${(w / 2 - 1).toFixed(0)}a5 5 0 0 1-5-5z"${open ? h` stroke-dasharray="3 3"` : ""}/></svg>${m >= 20 ? h`<span>${m < 100 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`}</span>` : ""}</span>`; };
  const pendCube = (b, i, wait) => h`<a class="cube pend" href="/mempool"><span class="cap"><i></i>${i ? `Next +${i}` : "Next block"}</span><span class="box">
    ${b.txs ? h`<span>~${rate(b.rate_med)} sat/vB</span><b class="num">${n(b.txs)}</b><span>waiting</span><span>in about ${Math.max(1, Math.round((i + 1) * wait / 60))} min</span>` : h`<b>Empty</b><span>Nothing is<br>waiting</span>`}</span></a>`;

  route(/^\/$/, async (x) => {
    setTitle("");
    let d = await api("home");
    learn(d);
    if (!d.blocks.length) { x.show(h`<div class="wrap">${empty("Reading the first blocks", "The explorer has just started. This page fills in within a minute.")}</div>`); x.on(() => render()); return; }
    let sel = d.blocks[0].height, follow = true;
    const net = d.network, spacing = () => d.blocks.length > 5 ? Math.max(60, (d.blocks[0].time - d.blocks[d.blocks.length - 1].time) / (d.blocks.length - 1)) : 630;
    const strip = (old) => h`${[...d.mempool.blocks].slice(0, 3).reverse().map((b, i, a) => pendCube(b, a.length - 1 - i, spacing()))}${link(Date.now() / 1000 - d.blocks[0].time, true)}${d.blocks.map((b, i) => h`${cube(b, sel, old && b.height > old)}${i + 1 < d.blocks.length ? link(b.time - d.blocks[i + 1].time) : ""}`)}`;
    const top = () => dl([
      d.price && d.price.usd && ["BSTY price", h`${price(d.price.usd)} ${d.price.change != null ? h`<small class="${d.price.change < 0 ? "bad" : "good"}">${d.price.change > 0 ? "+" : ""}${d.price.change.toFixed(2)}%</small>` : ""}`],
      ["Last block", h`${n(d.network.height)} <small>${time(d.blocks[0].time)}</small>`],
      d.fees.low === d.fees.high ? ["Fee rate", h`${rate(d.fees.low)} <small>sat/vB</small>`] : ["Fee rate, low to high", h`${rate(d.fees.low)} to ${rate(d.fees.high)} <small>sat/vB</small>`],
      ["Hash rate", h`<a href="/mining">${hashrate(d.network.hashrate)}</a>`], ["Difficulty", d.network.difficulty.toPrecision(4)],
      ["Supply", h`${n(Math.floor(d.network.supply / COIN))} <small>of ${compact(d.network.max_supply / COIN)}</small>`],
    ], "stats");
    if (!x.show(h`<div class="strip" id="strip" aria-label="Recent blocks">${strip()}</div><div class="rule"></div><div class="wrap">
      <section class="sec" id="blk" style="min-height:420px"></section>
      <section class="sec" id="whole"><div class="sechead"><h2>A chain with a long memory</h2><div id="rm">${seg([["txs", "Transactions"], ["inscriptions", "Inscriptions"], ["messages", "Messages"]], "txs", "Colour by")}</div><p>All ${n(d.network.height + 1)} blocks since 2014. Each cell is 30 days.</p></div><div class="panel"><div id="ribbon" style="min-height:170px"></div></div></section>
      <section class="sec"><div class="sechead"><h2>Network activity</h2><div id="rng">${seg([["24h", "24 h"], ["7d", "7 days"], ["30d", "30 days"]], "7d", "Range")}</div></div>
        <div id="top">${top()}</div>
        <div class="g2"><div class="panel"><div class="phead"><h2>Transactions and active addresses</h2></div>${legend([["Transactions", "--k0"], ["Active addresses", "--k8"]])}<div id="c1" style="min-height:260px"></div></div>
        <div class="panel"><div class="phead"><h2>Network hash rate</h2></div><div id="c2" style="min-height:290px"></div></div></div>
        <div class="panel" style="margin-top:16px"><div class="phead"><h2>What transactions do</h2></div>${legend(GROUPS)}<div id="c3" style="min-height:260px"></div></div></section>
      <section class="sec"><div class="sechead"><h2>The last 24 hours</h2></div><div class="panel g-day"><div class="clock" id="clock" style="min-height:270px"></div><div><h3>Who mined them</h3><ul class="who" id="who"></ul></div><div class="day"><h3>What they carried</h3><div id="day" style="min-height:190px"></div></div></div></section>
      <section class="sec g-last"><div class="panel"><div class="phead"><h2>Latest blocks</h2></div><ul class="list" id="lb"></ul><div class="more"><a class="btn" href="/blocks">View all blocks</a></div></div>
        <div class="panel"><div class="phead"><h2>Latest transactions</h2></div><ul class="list" id="lt"></ul><div class="more"><a class="btn" href="/txs">View all transactions</a></div></div></section>
      <section class="sec"><div class="sechead"><h2>One blockchain. An ecosystem of utility.</h2></div><div class="eco">${ECO.map(([t, d, u, i]) => h`<a href="${u}" target="_blank" rel="noopener"><svg class="ic" aria-hidden="true"><use href="#i-${i}"/></svg><b>${t}</b><small>${d}</small></a>`)}</div></section></div>`)) return;
    hero(d);
    let whole = null; const paintRibbon = (m) => { if (whole) FX.ribbon($("#ribbon"), whole, { metric: m, name: m === "txs" ? "transactions" : m }); };
    soft("chart?range=all").then((r) => { if (!r || !x.active()) return; whole = r.points; $("#whole").classList.add("reveal"); paintRibbon("txs"); setTimeout(() => $("#whole")?.classList.remove("reveal"), 1400); });
    onSeg($("#rm"), paintRibbon);
    async function lastDay() {
      const r = await soft("day"); if (!r || !x.active()) return;
      const by = new Map(); r.blocks.forEach((b) => { const k = b.miner || b.miner_addr; by.set(k, (by.get(k) || 0) + 1); });
      const rank = [...by].sort((a, b) => b[1] - a[1]), pal = ["--m0", "--m1", "--m2", "--m3"], col = (b) => { const i = rank.findIndex(([k]) => k === (b.miner || b.miner_addr)); return `var(${pal[i] || "--dim"})`; };
      FX.clock($("#clock"), r.blocks, { color: col, miner: minerName, open: go });
      const rest = rank.slice(4), row = (c, name, v) => h`<li><i class="sw" style="--c:var(${c})"></i><span class="ell">${name}</span><span class="num"><b>${n(v)}</b> <span class="dim">${pct(v / r.blocks.length)}</span></span></li>`;
      $("#who").innerHTML = String(r.blocks.length ? h`${rank.slice(0, 4).map(([k, v], i) => row(pal[i], k && k.length > 24 ? h`<a class="mono" href="/address/${k}">${short(k, 8, 6)}</a>` : k || "Unknown", v))}${rest.length ? row("--dim", `${n(rest.length)} more`, rest.reduce((a, q) => a + q[1], 0)) : ""}` : h`<li><span></span><span class="mute">No blocks yet</span></li>`);
    }
    lastDay();
    const lists = () => {
      $("#lb").innerHTML = String(h`${d.blocks.slice(0, 9).map((b) => h`<li><div>${blLink(b.height)}</div><div class="r dim">${time(b.time)}</div><div class="mute ell">${n(b.txs)} transactions, ${minerName(b)}</div><div class="r">${bsty(b.reward, 4)}</div></li>`)}`);
      $("#lt").innerHTML = String(h`${[...d.mempool.txs, ...d.txs].slice(0, 9).map(txItem)}`);
    };
    lists();
    const seen = new Map();
    async function pick(height) {
      sel = height; $$("#strip .cube[data-h]").forEach((c) => c.classList.toggle("sel", +c.dataset.h === height));
      if (!seen.has(height)) seen.set(height, Promise.all([api(`block/${height}`), api(`block/${height}/txs?size=1000`)]).catch((e) => { seen.delete(height); throw e; }));
      let b, t; try { [b, t] = await seen.get(height); } catch (_) { return; }
      if (sel !== height || !x.active()) return;
      $("#blk").innerHTML = String(h`<div class="sechead"><h2 class="hop"><a href="/block/${height - 1}" data-step="${height - 1}" aria-label="Previous block">‹</a>&nbsp;Block ${n(height)}&nbsp;${height < d.blocks[0].height ? h`<a href="/block/${height + 1}" data-step="${height + 1}" aria-label="Next block">›</a>` : ""}</h2><a class="btn" href="/block/${height}">View block details</a></div>
        <div class="g-block"><div class="panel">${dl([["Hash", h`<span class="mono">${short(b.hash)}</span>${copy(b.hash)}`], ["Miner", minerLink(b)], ["Mined", h`${time(b.time)}<br><small>${full(b.time)}</small>`], ["Transactions", n(b.nTx)], ["Reward", h`${bsty(b.reward)}${usd(b.reward)}`], ["Fees", h`${bsty(b.fees)}`], ["Size", bytes(b.size)], ["Weight", h`${n(b.weight)} <small>${pct(b.weight / 4e6)} full</small>`]])}</div>
        <div class="panel">${legend(mapCounts(t.txs))}<div class="map" id="map"></div></div></div>`);
      const m = $("#map"); m._txs = t.txs; drawMap(m, t.txs);
    }
    pick(sel);
    $("#strip").onclick = $("#blk").onclick = (e) => {
      const a = e.target.closest("[data-h], [data-step]"); if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault(); const to = +(a.dataset.h || a.dataset.step); follow = to === d.blocks[0].height; pick(to);
    };
    let rng = "7d";
    async function charts() {
      const [cd, a] = await Promise.all([soft("chart?range=" + rng), soft("activity")]);
      if (!x.active()) return;
      if (cd) {
        const f = fmts(cd.range);
        chart($("#c1"), () => ({ ...f, type: "line", points: cd.points, series: [c("Transactions", "txs", "--k0"), c("Active addresses", "active", "--k8")], fmt: n, axis: compact, dropPartial: true, label: "Transactions and active addresses over time" }));
        chart($("#c2"), () => ({ ...f, type: "line", points: cd.points, series: [c("Hash rate", "hashrate", "--k0")], fmt: hashrate, axis: (v) => hashrate(v).replace(/\.0+ /, " "), height: 262, dropPartial: true, label: "Hash rate over time" }));
        const pp = protoPoints(cd); chart($("#c3"), () => ({ ...f, type: "stack", points: pp, series: PROTO, fmt: n, axis: compact, label: "Transactions by what they do" }));
      }
      if (a) $("#day").innerHTML = String(h`<dl><dt></dt><dd class="th">Transactions</dd><dd class="th">Addresses</dd><dt>All</dt><dd>${n(a.txs)}</dd><dd>${n(a.active)}</dd>${[["inscriptions", "Inscriptions", "--k1"], ["brc20", "BRC-20", "--k2"], ["runes", "Runes", "--k4"], ["messages", "Messages", "--k8"]].map(([k, t, col]) => h`<dt><i class="sw" style="--c:var(${col})"></i>${t}</dt><dd>${n(a.kinds[k].txs)}</dd><dd>${n(a.kinds[k].active)}</dd>`)}</dl><p class="dim" style="font-size:13.5px;margin:16px 0 0">BRC-20 transactions are inscriptions too, so they count in both rows.</p>`);
    }
    charts();
    onSeg($("#rng"), (v) => { rng = v; $$("#c1,#c2,#c3").forEach((e) => e.classList.add("reload")); charts().finally(() => $$(".reload").forEach((e) => e.classList.remove("reload"))); });
    let sig = d.blocks[0].hash + d.mempool.count + d.mempool.vsize;
    x.on(async () => {
      const nd = await soft("home"); if (!nd || !x.active() || !nd.blocks.length) return;
      const old = d.blocks[0], s = nd.blocks[0].hash + nd.mempool.count + nd.mempool.vsize; learn(nd); d = nd; hero(nd); $("#top").innerHTML = String(top());
      if (s === sig) return; sig = s;
      const st = $("#strip"), left = st.scrollLeft, isNew = nd.blocks[0].hash !== old.hash;
      if (isNew && follow) sel = nd.blocks[0].height;
      const held = st.contains(document.activeElement) && document.activeElement.dataset.h;
      st.innerHTML = String(strip(isNew ? old.height : 0)); st.scrollLeft = left; if (held) $(`[data-h="${held}"]`, st)?.focus({ preventScroll: true }); lists();
      if (isNew) { seen.clear(); if (follow) pick(sel); charts(); lastDay(); }
    });
  });

  // ---------------------------------------------------------------- blocks
  route(/^\/blocks$/, async (x) => {
    setTitle("Blocks");
    const from = x.q.get("before"), d = await api("blocks?size=50" + (from ? "&before=" + from : ""));
    if (!x.show(h`<div class="wrap"><div class="pagehead"><h1>Blocks</h1><p>A new block is mined about every ten minutes.</p></div><div class="panel" id="p">${blockTable(d.blocks)}</div></div>`)) return;
    loadMore($("#p"), d.next, async (cur) => { const m = await api(`blocks?size=50&before=${cur}`); appendRows($("#p"), blockTable(m.blocks)); return m.next; });
  });

  route(/^\/block\/([^/]+)$/, async (x, key) => {
    const b = await api("block/" + encodeURIComponent(key)), page = Math.max(0, +x.q.get("page") || 0), size = 50;
    setTitle("Block " + n(b.height));
    const [all, ins] = await Promise.all([b.orphan ? null : api(`block/${b.height}/txs?size=1000`), b.orphan ? null : soft(`inscriptions?height=${b.height}&size=24`)]);
    if (!x.show(h`<div class="wrap"><div class="pagehead"><div class="sechead" style="margin:0"><h1>Block ${n(b.height)}</h1><span class="hop">${b.height ? h`<a href="/block/${b.height - 1}">‹ Previous</a>` : ""}${b.nextblockhash ? h`<a href="/block/${b.height + 1}">Next ›</a>` : ""}</span></div><div class="id">${b.hash}${copy(b.hash)}</div></div>
      ${b.orphan ? h`<div class="panel bad" style="margin-bottom:16px">This block was replaced by another at the same height, so its transactions don't count.</div>` : ""}
      <div class="g-block"><div class="panel">${dl([["Mined", h`${time(b.time)}<br><small>${full(b.time)}</small>`], ["Confirmations", b.orphan ? "None" : n(b.confirmations)], ["Miner", minerLink(b)], ["Transactions", n(b.nTx)], ["Reward", h`${bsty(b.reward)}${usd(b.reward)}`], ["Fees", bsty(b.fees)], ["Amount moved", bsty(b.moved)], ["Median fee rate", b.rate_med == null ? "None" : `${rate(b.rate_med)} sat/vB`], ["Size", bytes(b.size)], ["Weight", h`${n(b.weight)} <small>${pct(b.weight / 4e6)} full</small>`]])}</div>
      <div class="panel">${all ? h`${legend(mapCounts(all.txs))}<div class="map" id="map" style="height:330px"></div>` : empty("No map for replaced blocks")}</div></div>
      <details class="panel"><summary>Technical details</summary>${dl([["Difficulty", b.difficulty], ["Bits", h`<span class="mono">${b.bits}</span>`], ["Nonce", n(b.nonce)], ["Version", h`<span class="mono">0x${b.versionHex}</span>`], ["Median time", full(b.mediantime)], ["Coinbase text", h`<span class="mono">${b.coinbase_text || "none"}</span>`], ["Merkle root", h`<span class="mono">${b.merkleroot}</span>`, "full"], ["Chain work", h`<span class="mono">${b.chainwork}</span>`, "full"], b.previousblockhash && ["Previous block", h`<a class="mono" href="/block/${b.previousblockhash}">${b.previousblockhash}</a>`, "full"]])}</details>
      ${ins && ins.items.length ? h`<section class="sec"><div class="sechead"><h2>${n(ins.total)} inscription${ins.total > 1 ? "s" : ""}</h2>${ins.total > 24 ? h`<a href="/inscriptions?height=${b.height}">View all</a>` : ""}</div><div class="cards">${ins.items.map(insCard)}</div></section>` : ""}
      ${all ? h`<section class="sec"><div class="sechead"><h2>Transactions</h2></div><div class="panel" id="txs"></div></section>` : ""}</div>`) || !all) return;
    const m = $("#map"); m._txs = all.txs; drawMap(m, all.txs);
    const list = async (p) => { const t = all.total <= 1000 ? { txs: all.txs.slice(p * size, (p + 1) * size) } : await api(`block/${b.height}/txs?size=${size}&page=${p}`); $("#txs").innerHTML = String(h`${txTable(t.txs)}${pager(p, all.total, size, (q) => `/block/${b.height}?page=${q}`)}`); };
    await list(page);
  });

  // ---------------------------------------------------------------- transactions
  const TXK = [["", "All"], ["inscriptions", "Inscriptions"], ["brc20", "BRC-20"], ["runes", "Runes"], ["messages", "Messages"]];
  route(/^\/txs$/, async (x) => {
    const k = x.q.get("kind") || "", q = (b) => `txs?size=50${k ? "&kind=" + encodeURIComponent(k) : ""}${b ? "&before=" + b : ""}`;
    setTitle(k === "messages" ? "Messages" : "Transactions");
    const d = await api(q());
    if (!x.show(h`<div class="wrap"><div class="pagehead"><h1>${k === "messages" ? "Messages on the chain" : "Transactions"}</h1><p>${k === "messages" ? "Transactions that carry text or data in an OP_RETURN output. Open one to read it." : "Confirmed transactions, newest first."}</p></div>
      <div class="seg" style="margin-bottom:14px">${TXK.map(([v, t]) => h`<a href="/txs${v ? "?kind=" + v : ""}" class="${v === k ? "on" : ""}">${t}</a>`)}</div>
      <div class="panel" id="p">${d.txs.length ? txTable(d.txs) : empty(k === "runes" ? "No rune transactions yet" : "None yet", k === "runes" ? "Runes start on BSTY at block 625,000." : "")}</div></div>`)) return;
    loadMore($("#p"), d.next, async (cur) => { const m = await api(q(cur)); appendRows($("#p"), txTable(m.txs)); return m.next; });
  });

  const TYPES = { pubkeyhash: "P2PKH", scripthash: "P2SH", witness_v0_keyhash: "SegWit", witness_v0_scripthash: "SegWit script", witness_v1_taproot: "Taproot", pubkey: "Public key", nulldata: "OP_RETURN", multisig: "Multisig" };
  const PART = 30;
  route(/^\/tx\/([^/]+)$/, async (x, id) => {
    const t = await api("tx/" + encodeURIComponent(id)); LABELS = t.labels || LABELS;
    setTitle("Transaction " + short(t.txid));
    const input = (v) => h`<li><div class="ell">${v.coinbase ? h`New coins${v.coinbase_text ? h` <span class="dim mono">${v.coinbase_text}</span>` : ""}` : v.address ? h`${adLink(v.address, 14, 10)}` : "No address"}</div><div class="r">${v.value == null ? "" : bsty(v.value)}</div>${v.txid ? h`<div class="dim ell">from output ${v.vout} of ${txLink(v.txid, 8, 6)}</div>` : ""}</li>`;
    const output = (o) => h`<li><div class="ell">${o.address ? adLink(o.address, 14, 10) : o.rune ? "Rune instructions" : o.type === "nulldata" ? (o.message != null ? "Message" : "Data") : "No address"} <span class="dim">${TYPES[o.type] || o.type}</span></div><div class="r">${bsty(o.value)}</div>
      <div class="dim">Output ${o.n} ${o.spent == null ? "" : o.spent ? "spent" : h`<span class="good">unspent</span>`}${(o.inscriptions || []).length ? h` <a href="/inscription/${o.inscriptions[0]}">Holds ${n(o.inscriptions.length)} inscription${o.inscriptions.length > 1 ? "s" : ""}</a>` : ""}${Object.entries(o.runes || {}).map(([r, p]) => h` <a href="/rune/${r}">${runeAmount(p)} ${r}</a>`)}</div>
      ${o.message ? h`<div class="msg">${o.message}</div>` : ""}</li>`;
    const list = (rows, f, id) => h`<ul class="list" id="${id}">${rows.slice(0, PART).map(f)}</ul>${rows.length > PART ? h`<button class="btn" data-all="${id}">Show all ${n(rows.length)}</button>` : ""}`;
    if (!x.show(h`<div class="wrap"><div class="pagehead"><h1>Transaction ${tags(t.kind, t.coinbase)}</h1><div class="id">${t.txid}${copy(t.txid)}</div></div>
      ${dl([["Status", t.height == null ? h`Waiting <small>not in a block yet</small>` : h`<span class="good">Confirmed</span> <small>${n(t.confirmations)} confirmation${t.confirmations === 1 ? "" : "s"}</small>`], ["Block", t.height == null ? "None yet" : blLink(t.height)], [t.height == null ? "First seen" : "Mined", h`${time(t.time)}`], ["Amount", h`${bsty(t.value)}${usd(t.value)}`], ["Fee", t.coinbase ? "None" : h`${bsty(t.fee)} <small>${rate(t.rate)} sat/vB</small>`]], "stats")}
      ${t.inscriptions.length ? h`<section class="panel" style="margin-bottom:16px"><div class="phead"><h2>Inscribed here</h2></div><div class="cards">${t.inscriptions.map(insCard)}</div></section>` : ""}
      <div class="panel" style="margin-bottom:16px" id="flowp"><div class="phead"><h2>Where the coins went</h2></div><div class="flow" id="flow"></div>${legend(t.coinbase ? [["New coins and fees", "--k1"], ["Unspent", "--k8"], ["Spent since", "--kr"]] : [["Inputs", "--k0"], ["Unspent", "--k8"], ["Spent since", "--kr"], ["Fee", "--k1"]])}</div>
      <div class="panel io"><div><h3>${t.coinbase ? "Source" : `${n(t.vin.length)} input${t.vin.length > 1 ? "s" : ""}`}</h3>${list(t.vin, input, "vin")}</div><svg class="arrow" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" d="M4 12h15m-6-6 6 6-6 6"/></svg><div><h3>${n(t.vout.length)} output${t.vout.length > 1 ? "s" : ""}</h3>${list(t.vout, output, "vout")}</div></div>
      <div class="panel" style="margin-top:16px">${dl([["Size", bytes(t.size)], ["Virtual size", `${n(t.vsize)} vB`], ["Weight", n(t.weight)], ["Version", t.version], ["Lock time", n(t.locktime)], t.blockhash && ["Time", full(t.time)], t.wtxid !== t.txid && ["Witness hash", h`<span class="mono">${t.wtxid}</span>`, "full"]], "facts wide")}
      <details><summary>Scripts and witness data</summary><pre>${JSON.stringify({ inputs: t.vin.map((v) => ({ script: v.script_sig || undefined, witness: v.witness.length ? v.witness : undefined, sequence: v.sequence })), outputs: t.vout.map((o) => o.script) }, null, 2)}</pre></details>
      <p style="margin:12px 0 0"><a href="/api/tx/${t.txid}/raw" target="_blank">Raw hex</a> &nbsp; <a href="/api/tx/${t.txid}" target="_blank">JSON</a></p></div></div>`)) return;
    const flow = () => $("#flow") && FX.flow($("#flow"), t, { coins, type: (o) => TYPES[o.type] || o.type }); flow(); redraws.add(flow); if ($("#flow").hidden) $("#flowp").hidden = true;
    $$("[data-all]").forEach((b) => { b.onclick = () => { const u = $("#" + b.dataset.all); u.innerHTML = String(h`${b.dataset.all === "vin" ? t.vin.map(input) : t.vout.map(output)}`); b.remove(); }; });
    if (t.height == null) x.on(async () => { const s = await soft("tx/" + t.txid); if (s && s.height != null && x.active()) render(); });
  });
  const runeAmount = (p) => units(String(p.amount), p.divisibility || 0) + (p.symbol ? " " + p.symbol : "");

  // ---------------------------------------------------------------- addresses
  route(/^\/address\/([^/]+)$/, async (x, a) => {
    const d = await api("address/" + encodeURIComponent(a)); a = d.address; LABELS = d.labels || LABELS; setTitle("Address " + short(a));
    const tokens = (d.brc20 || []).filter((t) => t.total !== "0");
    const tabs = [["txs", "Transactions", d.txs + d.pending_txs.length], d.balance && d.complete && ["hist", "Balance over time"], d.outputs != null && ["utxos", "Unspent outputs", d.outputs], d.inscriptions != null && ["ins", "Inscriptions", d.inscriptions], (tokens.length || d.runes.length) && ["tok", "Tokens", tokens.length + d.runes.length]].filter(Boolean);
    if (!x.show(h`<div class="wrap"><div class="pagehead"><h1>${d.miner ? `${d.miner} payout address` : "Address"}</h1><div class="id">${a}${copy(a)}</div></div>
      ${dl([["Balance", d.balance == null ? "–" : h`${coins(d.balance)} <small>BSTY</small>${usd(d.balance)}`], d.received != null && ["Received", h`${coins(d.received)} <small>BSTY</small>`], d.sent != null && ["Sent", h`${coins(d.sent)} <small>BSTY</small>`], ["Transactions", n(d.txs)], d.rank && ["Rich list", h`<a href="/richlist?page=${Math.floor((d.rank - 1) / 50)}">#${n(d.rank)}</a>`], d.mined > 0 && ["Blocks mined", n(d.mined)]], "stats")}
      ${d.pending ? h`<p>Waiting to confirm: ${plusminus(d.pending)}</p>` : ""}
      ${d.first_time ? h`<p class="mute">First used ${time(d.first_time)} in block ${blLink(d.first)}, last used ${time(d.last_time)} in block ${blLink(d.last)}.</p>` : d.pending_txs.length ? "" : h`<p class="mute">This address is valid, but nothing on the chain has used it${d.complete ? "" : " in the blocks read so far"}.</p>`}
      ${d.complete ? "" : h`<p class="mute">Older blocks are still being read, so transactions before block ${n(d.indexed_from)} aren't listed yet.</p>`}
      <div class="tabs" role="tablist">${tabs.map(([k, t, c]) => h`<button role="tab" data-tab="${k}">${t}${c != null ? h` <span class="dim num">${n(c)}</span>` : ""}</button>`)}</div><div class="panel" id="p" role="tabpanel"></div></div>`)) return;
    const p = $("#p"), T = {
      async txs() {
        const l = await api(`address/${a}/txs?size=50`), rows = [...d.pending_txs, ...l.txs];
        return [rows.length ? txTable(rows, true) : empty("No transactions"), () => loadMore(p, l.next, async (cur) => { const m = await api(`address/${a}/txs?size=50&before=${cur}`); appendRows(p, txTable(m.txs, true)); return m.next; })];
      },
      async hist() {
        const r = await api(`address/${a}/history`), pts = r.points.map(([t, v]) => ({ t, v: v / COIN }));
        if (pts.length) pts.push({ t: Math.floor(Date.now() / 1000), v: pts[pts.length - 1].v });
        // One point per equal slice of time, carrying the balance forward, so the axis is a true timeline.
        const N = 160, t0 = pts.length ? pts[0].t : 0, t1 = pts.length ? pts[pts.length - 1].t : 0, even = []; let j = 0;
        for (let i = 0; i <= N && t1 > t0; i++) { const t = t0 + (t1 - t0) * i / N; while (j + 1 < pts.length && pts[j + 1].t <= t) j++; even.push({ t: Math.round(t), v: pts[j].v }); }
        return [h`<div id="hc"></div>`, () => chart($("#hc"), () => ({ type: "line", points: even, series: [c("BSTY", "v", "--k0")], fmt: (v) => v.toLocaleString("en-US", { maximumFractionDigits: 4 }), axis: compact, height: 280, ...fmts(t1 - t0 > 200 * 86400 ? "all" : "30d"), date: (t) => full(t), label: "Balance over time" }))];
      },
      async utxos(page = 0) {
        const r = await api(`address/${a}/utxos?page=${page}`);
        return [r.total ? h`<div class="scroll"><table><thead><tr><th>Output</th><th class="r">Confirmations</th><th>Holds</th><th class="r">Amount</th></tr></thead><tbody>${r.utxos.map((u) => h`<tr><td>${txLink(u.txid)} <span class="dim">output ${u.vout}</span></td><td class="r">${n(u.confirmations)}</td><td>${u.inscriptions ? h`<span class="tag" style="--c:var(--k1)">${n(u.inscriptions)} inscription${u.inscriptions > 1 ? "s" : ""}</span>` : ""}${Object.keys(u.runes).map((k) => h`<span class="tag" style="--c:var(--k4)">${k}</span>`)}</td><td class="r">${bsty(u.value)}</td></tr>`)}</tbody></table></div>${steps(page, r)}` : empty("No unspent outputs"), () => stepper("utxos")];
      },
      async ins(page = 0) { const r = await api(`address/${a}/inscriptions?page=${page}`); return [r.total ? h`<div class="cards">${r.items.map(insCard)}</div>${steps(page, r)}` : empty("No inscriptions"), () => stepper("ins")]; },
      async tok() { return [h`<div class="scroll"><table><thead><tr><th>Token</th><th>Type</th><th class="r">Available</th><th class="r">Transferable</th><th class="r">Total</th></tr></thead><tbody>${tokens.map((t) => h`<tr><td><a href="/brc20/${t.tick}">${label(t.tick)}</a></td><td class="mute">BRC-20</td><td class="r">${amount(t.available)}</td><td class="r">${amount(t.transferable)}</td><td class="r">${amount(t.total)}</td></tr>`)}${d.runes.map(([name, amt, sym]) => h`<tr><td><a href="/rune/${name}">${name}</a></td><td class="mute">Rune</td><td class="r">${amount(amt)}</td><td class="r"></td><td class="r">${amount(amt)} ${sym || ""}</td></tr>`)}</tbody></table></div>`]; },
    };
    const steps = (page, r) => r.total > r.size ? h`<div class="more hop">${page ? h`<button class="btn" data-p="${page - 1}">Previous</button>` : ""}${(page + 1) * r.size < r.total ? h`<button class="btn" data-p="${page + 1}">Next</button>` : ""}</div>` : "";
    const stepper = (k) => $$("[data-p]", p).forEach((b) => { b.onclick = () => open(k, +b.dataset.p); });
    let turn = 0;
    async function open(k, arg) {
      const my = ++turn; $$("[data-tab]").forEach((b) => { b.classList.toggle("on", b.dataset.tab === k); b.setAttribute("aria-selected", b.dataset.tab === k); }); p.classList.add("reload");
      let html, after; try { [html, after] = await T[k](arg); } catch (e) { html = empty("This list couldn't load", e.message); }
      if (my !== turn || !x.active()) return; p.classList.remove("reload"); p.innerHTML = String(html); if (after) after();
    }
    $$("[data-tab]").forEach((b) => { b.onclick = () => open(b.dataset.tab); });
    await open("txs");
  });

  route(/^\/richlist$/, async (x) => {
    setTitle("Rich list");
    const page = Math.max(0, +x.q.get("page") || 0), d = await api(`richlist?size=50&page=${page}`);
    if (!d.ready) { x.show(h`<div class="wrap"><div class="pagehead"><h1>Rich list</h1></div><div class="panel">${empty("Still reading the chain", `The rich list needs every block. ${pct(d.progress)} are in so far.`)}</div></div>`); return; }
    x.show(h`<div class="wrap"><div class="pagehead"><h1>Rich list</h1><p>${n(d.holders)} addresses hold BSTY, out of ${n(d.ever)} ever used. One person or exchange can own many addresses.</p></div>
      <div class="g2" style="margin-bottom:16px"><div class="panel"><div class="phead"><h2>Held by the largest addresses</h2></div><table><tbody>${d.top.map((t) => h`<tr><td>Top ${n(t.n)}</td><td class="r">${bsty(t.balance, 0)}</td><td class="r">${pct(t.share)}<span class="bar"><i style="width:${t.share * 100}%"></i></span></td></tr>`)}</tbody></table></div>
      <div class="panel"><div class="phead"><h2>Addresses by balance</h2></div><table><thead><tr><th>Balance in BSTY</th><th class="r">Addresses</th><th class="r">Share of supply</th></tr></thead><tbody>${d.bands.map((b) => h`<tr><td>${b.to == null ? `${n(b.from)} or more` : b.from === 0 ? "Under 1" : `${n(b.from)} to ${n(b.to)}`}</td><td class="r">${n(b.addresses)}</td><td class="r">${pct(b.balance / d.supply)}</td></tr>`)}</tbody></table></div></div>
      <div class="panel"><div class="scroll"><table class="stack t-ri"><thead><tr><th>Rank</th><th>Address</th><th class="r">Balance</th><th class="r">Share</th><th class="r">Transactions</th><th class="r">Last used in block</th></tr></thead><tbody>${d.rows.map((r) => h`<tr><td class="mute">${n(r.rank)}</td><td>${adLink(r.address, 16, 10)}${r.miner ? h` <span class="tag" style="--c:var(--k0)">${r.miner}</span>` : ""}</td><td class="r">${bsty(r.balance, 2)}${usd(r.balance)}</td><td class="r">${pct(r.share)}</td><td class="r">${n(r.txs)}</td><td class="r">${blLink(r.last)}</td></tr>`)}</tbody></table></div>${pager(page, Math.min(d.holders, 20000), 50, (q) => `/richlist?page=${q}`)}</div></div>`);
  });

  // ---------------------------------------------------------------- mempool, mining, charts, network
  route(/^\/mempool$/, async (x) => {
    setTitle("Mempool");
    const body = (d, f) => h`<div class="wrap"><div class="pagehead"><h1>Mempool</h1><p>Transactions the node has accepted that are waiting for a miner. This page updates itself.</p></div>
      ${dl([["Waiting", h`${n(d.count)} <small>transaction${d.count === 1 ? "" : "s"}</small>`], ["Size", `${n(d.vsize)} vB`], ["Fees on offer", h`${coins(d.fees)} <small>BSTY</small>`], ["Next block fee", h`${rate(f.high)} <small>sat/vB</small>`]], "stats")}
      <div class="panel">${d.txs.length ? txTable(d.txs) : empty("Nothing is waiting", "Every transaction the node knows about has been mined.")}</div></div>`;
    const load = () => Promise.all([api("mempool?limit=200"), api("fees")]);
    x.show(body(...await load()));
    let sig; x.on(async () => { const r = await load().catch(() => null); if (r && x.active() && sig !== (sig = JSON.stringify(r[0].txs.map((t) => t.txid)))) view.innerHTML = String(body(...r)); });
  });

  route(/^\/mining$/, async (x) => {
    setTitle("Mining");
    const rng = x.q.get("range") || "7d", [d, cd] = await Promise.all([api("mining?range=" + rng), api("chart?range=90d")]), N = d.network;
    if (!x.show(h`<div class="wrap"><div class="pagehead"><h1>Mining</h1><p>BSTY is mined with Yescrypt, which runs on ordinary processors.</p>${more(["Download the Windows miner", G + "/miner/"], ["Read the mining guide", G + "/how-to-mine-globalboost-bsty/"])}</div>
      ${dl([["Hash rate", hashrate(N.hashrate)], ["Difficulty", N.difficulty.toPrecision(4)], ["Block reward", h`${coins(N.subsidy)} <small>BSTY</small>${usd(N.subsidy)}`], ["Average block time", d.spacing ? h`${(d.spacing / 60).toFixed(1)} <small>minutes</small>` : "–"], ["Next halving", h`${n(d.halving.blocks_left)} <small>blocks, about ${new Date(d.halving.eta * 1000).toLocaleDateString("en-US", { month: "short", year: "numeric" })}</small>`]], "stats")}
      <div class="panel"><div class="phead"><h2>Who mined the last ${n(d.total.blocks)} blocks</h2><div class="seg">${[["24h", "24 h"], ["7d", "7 days"], ["30d", "30 days"]].map(([v, t]) => h`<a href="/mining?range=${v}" class="${v === rng ? "on" : ""}">${t}</a>`)}</div></div>
      ${d.pools.length ? h`<div class="scroll"><table class="stack t-mi"><thead><tr><th>Miner</th><th class="r">Blocks</th><th>Share</th><th class="r">Estimated hash rate</th><th class="r">Earned</th><th>Last block</th></tr></thead><tbody>${d.pools.slice(0, 40).map((p) => h`<tr><td>${p.name ? h`<b>${p.name}</b> <span class="dim">${p.addresses > 1 ? `${p.addresses} addresses` : adLink(p.address, 6, 5)}</span>` : adLink(p.address, 12, 8)}</td><td class="r">${n(p.blocks)}</td><td><span style="display:inline-block;width:52px">${pct(p.share)}</span><span class="bar" style="margin:0"><i style="width:${p.share * 100}%"></i></span></td><td class="r">${hashrate(N.hashrate * p.share)}</td><td class="r">${bsty(p.reward, 2)}</td><td>${blLink(p.last)} <span class="mute">${time(p.last_time)}</span></td></tr>`)}</tbody></table></div><p class="dim" style="margin:12px 0 0;font-size:13.5px">Names come from the signature a pool puts in its blocks. Miners without one are listed by payout address.</p>` : empty("No blocks in this range")}</div>
      <div class="g2 sec"><div class="panel"><div class="phead"><h2>Hash rate, 90 days</h2></div><div id="c1"></div></div><div class="panel"><div class="phead"><h2>Difficulty, 90 days</h2></div><div id="c2"></div></div></div>
      <section class="sec panel"><div class="phead"><h2>Every BSTY that will be mined</h2></div><div id="supply" style="min-height:210px"></div><div class="phead" style="margin:22px 0 6px"><h2>Reward schedule</h2></div><div class="scroll"><table><thead><tr><th>Blocks</th><th class="r">Reward per block</th><th class="r">Supply at the end</th><th></th></tr></thead><tbody>${d.schedule.map((s) => h`<tr><td>${n(s.from)} to ${n(s.to)}</td><td class="r">${coins(s.reward)} BSTY</td><td class="r">${n(Math.floor(s.supply / COIN))}</td><td>${N.height >= s.from && N.height <= s.to ? h`<span class="tag" style="--c:var(--k8)">Now</span>` : ""}</td></tr>`)}</tbody></table></div></section></div>`)) return;
    const sup = () => $("#supply") && FX.supply($("#supply"), d.schedule, N); sup(); redraws.add(sup);
    const f = fmts("90d");
    chart($("#c1"), () => ({ ...f, type: "line", points: cd.points, series: [c("Hash rate", "hashrate", "--k0")], fmt: hashrate, axis: (v) => hashrate(v).replace(/\.0+ /, " "), dropPartial: true, label: "Hash rate" }));
    chart($("#c2"), () => ({ ...f, type: "line", points: cd.points, series: [c("Difficulty", "difficulty", "--k0")], fmt: (v) => v.toPrecision(4), axis: (v) => String(+v.toFixed(3)), label: "Difficulty" }));
  });

  route(/^\/charts$/, async (x) => {
    setTitle("Charts");
    let rng = x.q.get("range") || "30d";
    if (!x.show(h`<div class="wrap"><div class="pagehead"><h1>Charts</h1></div><div id="rng" style="margin-bottom:16px">${seg([["24h", "24 h"], ["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["1y", "1 year"], ["all", "All time"]], rng, "Range")}</div>
      <div class="g2">${[["What transactions do", 1], ["Amount moved"], ["Network hash rate"], ["Difficulty"], ["Blocks mined"], ["Fees paid"], ["Median fee rate"], ["Block space used"]].map(([t, l], i) => h`<div class="panel"><div class="phead"><h2>${t}</h2></div>${l ? legend(GROUPS) : ""}<div id="k${i}" style="min-height:260px"></div></div>`)}</div></div>`)) return;
    async function load() {
      const d = await api("chart?range=" + rng); if (!x.active()) return;
      const f = fmts(rng), pts = protoPoints(d).map((p) => ({ ...p, movedB: p.moved / COIN, feesB: p.fees / COIN, full: p.blocks ? p.weight / p.blocks / 4e6 : null }));
      const one = (i, key, name, type, fmt, axis, extra) => chart($("#k" + i), () => ({ ...f, type, points: pts, series: [c(name, key, "--k0")], fmt, axis: axis || fmt, label: name, ...extra }));
      chart($("#k0"), () => ({ ...f, type: "stack", points: pts, series: PROTO, fmt: n, axis: compact, label: "Transactions by what they do" }));
      const b = (v) => v.toLocaleString("en-US", { maximumFractionDigits: 4 }) + " BSTY", small = (v) => v >= 1000 ? compact(v) : String(+v.toPrecision(3));
      one(1, "movedB", "Moved", "stack", b, small); one(2, "hashrate", "Hash rate", "line", hashrate, (v) => hashrate(v).replace(/\.0+ /, " "), { dropPartial: true });
      one(3, "difficulty", "Difficulty", "line", (v) => v.toPrecision(4), small); one(4, "blocks", "Blocks", "stack", n, compact); one(5, "feesB", "Fees", "stack", b, small);
      one(6, "rate", "sat/vB, average of block medians", "line", (v) => rate(v), small); one(7, "full", "of block space, on average", "line", pct, pct);
    }
    await load();
    onSeg($("#rng"), (v) => { rng = v; history.replaceState({}, "", "/charts?range=" + v); $$("[id^=k]", view).forEach((e) => e.classList.add("reload")); load().catch((e) => toast(e.message)).finally(() => $$(".reload").forEach((e) => e.classList.remove("reload"))); });
  });

  route(/^\/network$/, async (x) => {
    setTitle("Network and peers");
    const [d, s] = await Promise.all([api("peers"), api("network")]);
    x.show(h`<div class="wrap"><div class="pagehead"><h1>Network and peers</h1><p>What the GlobalBoost node behind this explorer sees.</p>${more(["Run a GlobalBoost node", G + "/wallets/"])}</div>
      ${dl([["Software", (d.node.version || "").replace(/\//g, "") || "–"], ["Peers", h`${n(d.connections.total)} <small>${n(d.connections.outbound)} out, ${n(d.connections.inbound)} in</small>`], ["Block height", n(s.height)], ["Transactions ever", n(s.transactions)], ["Chain size", bytes(s.chain_size)]], "stats")}
      <div class="panel"><div class="phead"><h2>Connected peers</h2></div>${d.peers && d.peers.length ? h`<div class="scroll"><table><thead><tr><th>Address</th><th>Software</th><th>Direction</th><th class="r">Block</th><th class="r">Ping</th><th>Connected</th></tr></thead><tbody>${d.peers.map((p) => h`<tr><td class="mono">${p.address}</td><td>${p.client || "Unknown"}</td><td class="mute">${p.inbound ? "Inbound" : "Outbound"}</td><td class="r">${n(p.height)}</td><td class="r">${p.ping_ms == null ? "–" : p.ping_ms + " ms"}</td><td class="mute">${time(p.connected)}</td></tr>`)}</tbody></table></div><p class="dim" style="margin:12px 0 0;font-size:13.5px">Addresses of inbound peers are shortened, because they can be home connections.</p>` : empty("No peers connected")}</div></div>`);
  });

  // ---------------------------------------------------------------- inscriptions
  function insCard(i) {
    const img = i.kind === "image" || i.kind === "svg", b = i.brc20;
    const pic = i.hidden ? h`<span class="dim">Hidden</span>` : img ? h`<img src="/content/${i.id}" alt="Inscription ${i.number}" loading="lazy">` : b ? h`<span style="text-align:center"><b style="font:700 20px var(--display)">${label(b.tick)}</b><br><span class="mute">${b.op}</span></span>` : i.snippet && i.kind === "text" ? h`<pre>${i.snippet}</pre>` : h`<span class="mute">${(i.content_type || "Unknown").split(";")[0]}</span>`;
    return h`<a class="ins" href="/inscription/${i.id}"><div class="pic">${pic}</div><p><span class="num">${n(i.number)}</span><span class="dim ell">${bytes(i.content_length)}</span></p></a>`;
  }
  // Small pixel art stays sharp when it's enlarged.
  view.addEventListener("load", (e) => { if (e.target.tagName === "IMG" && e.target.naturalWidth <= 64) e.target.style.imageRendering = "pixelated"; }, true);
  const IK = [["", "All"], ["image", "Images"], ["brc20", "BRC-20"], ["text", "Text"], ["video", "Video"], ["html", "HTML"], ["svg", "SVG"], ["audio", "Audio"], ["pdf", "PDF"]];
  route(/^\/inscriptions$/, async (x) => {
    setTitle("Inscriptions");
    const k = x.q.get("kind") || "", page = Math.max(0, +x.q.get("page") || 0), height = x.q.get("height"), qs = (o) => { const u = new URLSearchParams(Object.entries({ kind: k, height, ...o }).filter(([, v]) => v)); return u.toString(); };
    const d = await api("inscriptions?size=48&" + qs({ page }));
    x.show(h`<div class="wrap"><div class="pagehead"><h1>Inscriptions</h1><p>${n(d.total)} ${height ? `made in block ${n(+height)}` : k ? "of this type" : "made on BSTY so far"}. Showcases, search and guides are on <a href="${ORD}/" target="_blank" rel="noopener">BSTY Ordinals</a>.</p>${more(["Create an inscription", G + "/inscribe/"])}</div>
      <div class="seg" style="margin-bottom:16px">${IK.map(([v, t]) => h`<a href="/inscriptions${v ? "?kind=" + v : ""}" class="${v === k ? "on" : ""}">${t}</a>`)}</div>${d.items.length ? h`<div class="cards">${d.items.map(insCard)}</div>${pager(page, d.total, 48, (p) => `/inscriptions?${qs({ page: p })}`)}` : empty("None yet")}</div>`);
  });
  route(/^\/inscription\/([^/]+)$/, async (x, key) => {
    const r = await api("inscription/" + encodeURIComponent(key)), i = r.catalog, d = r.detail; LABELS = r.labels || LABELS; setTitle("Inscription " + n(i.number));
    const txid = i.id.slice(0, 64), loc = String(d.satpoint || "").split(":");
    x.show(h`<div class="wrap"><div class="pagehead"><div class="sechead" style="margin:0"><h1>Inscription ${n(i.number)}</h1><span class="hop">${d.previous ? h`<a href="/inscription/${d.previous}">‹ Previous</a>` : ""}${d.next ? h`<a href="/inscription/${d.next}">Next ›</a>` : ""}</span></div><div class="id">${i.id}${copy(i.id)}</div></div>
      <div class="g2"><div class="stage">${i.hidden ? h`<span class="mute">Hidden by the site's moderators</span>` : h`<iframe src="/preview/${i.id}" sandbox="allow-scripts" title="Inscription ${i.number}" loading="lazy"></iframe>`}</div>
      <div class="panel">${dl([["Owner", d.address ? h`${adLink(d.address, 14, 10)}${copy(d.address)}` : "Spent or unowned", "full"], i.brc20 && ["BRC-20", h`${i.brc20.op} <a href="/brc20/${i.brc20.tick}">${label(i.brc20.tick)}</a>`], ["Type", d.content_type || "Unknown"], ["Size", bytes(d.content_length)], ["Block", blLink(d.height)], ["Inscribed", h`${time(d.timestamp)}<br><small>${full(d.timestamp)}</small>`], ["Fee", bsty(d.fee)], ["Sits on", bsty(d.value)], ["Transaction", txLink(txid, 14, 10), "full"], loc.length === 3 && loc[0] !== txid && ["Now in", h`output ${loc[1]} of ${txLink(loc[0])}`, "full"], (d.parents || []).length && ["Parents", d.parents.map((p) => h`<a class="mono" href="/inscription/${p}">${short(p)}</a> `), "full"], d.child_count > 0 && ["Children", n(d.child_count)], i.brc20 && i.snippet && ["Content", h`<pre>${i.snippet}</pre>`, "full"]])}
      <p style="margin:20px 0 0"><a class="btn" href="${ORD}/inscription/${i.id}" target="_blank" rel="noopener">Open on BSTY Ordinals</a> ${i.hidden ? "" : h`<a class="btn" href="/content/${i.id}" target="_blank">Raw content</a>`}</p></div></div></div>`);
  });

  // ---------------------------------------------------------------- tokens
  route(/^\/brc20$/, async (x) => {
    setTitle("BRC-20 tokens"); const d = await api("tokens"); LABELS = d.labels;
    const list = [...d.tokens].sort((a, b) => b.holders - a.holders);
    x.show(h`<div class="wrap"><div class="pagehead"><h1>BRC-20 tokens</h1><p>Tokens made with text inscriptions. The token inscribed as “bst” is shown as BSTY; it's separate from the BSTY coin.</p>${more(["Read the BSTY BRC-20 rules", ORD + "/learn/bsty-brc-20"])}</div><div class="panel"><div class="scroll"><table><thead><tr><th>Token</th><th>Minted</th><th class="r">Max supply</th><th class="r">Per mint</th><th class="r">Mints</th><th class="r">Holders</th><th>Deployed in</th></tr></thead><tbody>${list.map((t) => h`<tr><td><a href="/brc20/${t.tick}"><b>${label(t.tick, t.display)}</b></a>${label(t.tick, t.display).toLowerCase() !== t.tick ? h` <span class="dim">${t.tick} on chain</span>` : ""}</td><td>${pct(t.progress)}<span class="bar"><i style="width:${t.progress * 100}%;background:var(--k2)"></i></span></td><td class="r">${amount(t.max)}</td><td class="r">${amount(t.limit)}</td><td class="r">${n(t.mints)}</td><td class="r">${n(t.holders)}</td><td>${blLink(t.deploy_height)}</td></tr>`)}</tbody></table></div></div></div>`);
  });
  const OPS = { deploy: "Deploy", mint: "Mint", "inscribe-transfer": "Transfer inscribed", transfer: "Transfer", burn: "Burn", return: "Returned" };
  route(/^\/brc20\/([^/]+)$/, async (x, tick) => {
    const d = await api("token/" + encodeURIComponent(tick)), t = d.token; LABELS = d.labels; const name = label(t.tick, t.display); setTitle(name + " BRC-20 token");
    const total = Number(t.minted_units) || 1;
    x.show(h`<div class="wrap"><div class="pagehead"><h1>${name}</h1><p>BRC-20 token${name.toLowerCase() !== t.tick ? h`, “${t.tick}” on chain` : ""}, deployed in block ${blLink(t.deploy_height)} ${time(t.deploy_timestamp)}.</p></div>
      ${dl([["Minted", h`${pct(t.progress)} <small>${amount(t.minted)} of ${amount(t.max)}</small>`], ["Per mint", amount(t.limit)], ["Mints", n(t.mints)], ["Holders", n(t.holders)], ["Burned", amount(t.burned)], ["Decimals", t.decimals]], "stats")}
      <div class="g2"><div class="panel"><div class="phead"><h2>Holders</h2></div>${d.holders.length ? h`<div class="scroll"><table><thead><tr><th></th><th>Address</th><th class="r">Balance</th><th class="r">Share</th></tr></thead><tbody>${d.holders.slice(0, 100).map((o, i) => h`<tr><td class="mute">${i + 1}</td><td>${o.owner.startsWith("script:") ? "No address" : adLink(o.owner)}</td><td class="r">${amount(o.total)}</td><td class="r">${pct((Number(o.available_units) + Number(o.transferable_units)) / total)}</td></tr>`)}</tbody></table></div>` : empty("No holders yet", "Nobody has minted this token.")}</div>
      <div class="panel"><div class="phead"><h2>Activity</h2></div>${d.events.length ? h`<div class="scroll"><table><thead><tr><th>Action</th><th class="r">Amount</th><th>To</th><th>Block</th></tr></thead><tbody>${d.events.map((e) => h`<tr><td><a href="/inscription/${e.inscription}">${OPS[e.kind] || e.kind}</a></td><td class="r">${e.kind === "deploy" ? "" : units(e.amount, t.decimals)}</td><td>${e.to && !e.to.startsWith("script:") ? adLink(e.to, 7, 5) : ""}</td><td>${blLink(e.height)}</td></tr>`)}</tbody></table></div>` : empty("No activity")}</div></div></div>`);
  });
  route(/^\/runes$/, async (x) => {
    setTitle("Runes"); const page = Math.max(0, +x.q.get("page") || 0), d = await api("runes?page=" + page), left = d.activation - d.height;
    x.show(h`<div class="wrap"><div class="pagehead"><h1>Runes</h1><p>Fungible tokens carried by ordinary BSTY outputs.</p></div><div class="panel">${d.entries.length ? h`<div class="scroll"><table><thead><tr><th>Rune</th><th>ID</th><th class="r">Mints</th><th class="r">Premine</th><th class="r">Burned</th><th>Etched</th></tr></thead><tbody>${d.entries.map(([id, e]) => h`<tr><td><a href="/rune/${e.spaced_rune}"><b>${e.spaced_rune}</b></a> ${e.symbol || ""}</td><td class="mono">${id}</td><td class="r">${n(e.mints)}</td><td class="r">${units(String(e.premine), e.divisibility)}</td><td class="r">${units(String(e.burned), e.divisibility)}</td><td class="mute">${time(e.timestamp)}</td></tr>`)}</tbody></table></div>${page || d.more ? h`<div class="more hop">${page ? h`<a href="/runes?page=${page - 1}">Previous</a>` : ""}${d.more ? h`<a href="/runes?page=${page + 1}">Next</a>` : ""}</div>` : ""}` : left > 0 ? empty(`Runes start at block ${n(d.activation)}`, `${n(left)} blocks to go, about ${n(Math.round(left * 630 / 86400))} days. New runes will be listed here as they're etched.`) : empty("No runes yet", "The first rune anyone etches will be listed here.")}</div></div>`);
  });
  route(/^\/rune\/([^/]+)$/, async (x, name) => {
    const d = await api("rune/" + encodeURIComponent(name)), e = d.entry, u = (v) => units(String(v), e.divisibility); setTitle(e.spaced_rune);
    x.show(h`<div class="wrap"><div class="pagehead"><h1>${e.spaced_rune} ${e.symbol || ""}</h1><p>Rune ${d.id}, etched ${time(e.timestamp)}.</p></div>${dl([["Mints", h`${n(e.mints)}${e.terms && e.terms.cap ? h` <small>of ${n(e.terms.cap)}</small>` : ""}`], ["Per mint", e.terms && e.terms.amount ? u(e.terms.amount) : "Not mintable"], ["Minting", d.mintable ? h`<span class="good">Open</span>` : "Closed"], ["Premine", u(e.premine)], ["Burned", u(e.burned)], ["Decimals", e.divisibility]], "stats")}<div class="panel">${dl([["Etching transaction", txLink(e.etching, 20, 14), "full"], d.parent && ["Etched with", h`<a class="mono" href="/inscription/${d.parent}">${short(d.parent, 14, 8)}</a>`, "full"]])}</div></div>`);
  });

  // ---------------------------------------------------------------- tools
  route(/^\/broadcast$/, async (x) => {
    setTitle("Broadcast a transaction");
    if (!x.show(h`<div class="wrap" style="max-width:860px"><div class="pagehead"><h1>Broadcast a transaction</h1><p>Paste a signed BSTY transaction as hex. The node checks it, then sends it to the network. A sent transaction can't be taken back.</p></div><form class="panel" id="f"><label class="sr" for="hex">Signed transaction hex</label><textarea id="hex" spellcheck="false" autocapitalize="off" placeholder="0200000001…"></textarea><p style="margin:14px 0 0"><button class="btn main">Broadcast</button></p><div id="out" role="status"></div></form></div>`)) return;
    $("#f").onsubmit = async (e) => {
      e.preventDefault(); const b = $("button", e.target), out = $("#out"), hex = $("#hex").value.replace(/\s+/g, ""); if (!hex) return $("#hex").focus();
      b.disabled = true;
      try { const r = await fetch("/api/broadcast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hex }) }), d = await r.json(); out.innerHTML = String(r.ok ? h`<p class="good">Broadcast.</p><p>${txLink(d.txid, 20, 14)}</p>` : h`<p class="bad">${d.error}</p>`); } catch (_) { out.innerHTML = '<p class="bad">Can\'t reach the explorer. Check your connection and try again.</p>'; }
      b.disabled = false;
    };
  });
  const DOCS = [["Chain", [["network", "Height, hash rate, difficulty, supply, fees and price"], ["blocks?size=25&before=600000", "Blocks, newest first. “before” is a height."], ["block/600000", "One block, by height or hash"], ["block/600000/txs?page=0&size=50", "A block's transactions"], ["txs?kind=inscriptions&size=25", "Latest transactions. “kind” can be inscriptions, brc20, runes or messages."], ["tx/{txid}", "One transaction with inputs, outputs, inscriptions and messages"], ["tx/{txid}/raw", "The transaction as hex"], ["mempool", "Waiting transactions and what the next block could hold"], ["fees", "Fee rates in satoshis per virtual byte"]]],
    ["Addresses", [["address/{address}", "Balance, totals, tokens and waiting transactions"], ["address/{address}/txs?size=50&before={next}", "History, newest first. Pass “next” back as “before”."], ["address/{address}/utxos", "Unspent outputs, with inscription and rune flags"], ["address/{address}/inscriptions", "Inscriptions it holds"], ["address/{address}/history", "Balance over time"], ["richlist?page=0&size=50", "Largest balances"]]],
    ["Statistics", [["chart?range=30d", "Activity over 24h, 7d, 30d, 90d, 1y or all"], ["activity", "The last 24 hours by protocol"], ["day", "Every block of the last 24 hours, with its miner"], ["mining?range=7d", "Blocks by miner, halving and reward schedule"], ["supply", "Circulating supply as a plain number"], ["maxsupply", "Maximum supply as a plain number"], ["price", "BSTY price in US dollars"]]],
    ["Protocols", [["inscriptions?kind=image&page=0", "Inscriptions, newest first"], ["inscription/{id or number}", "One inscription"], ["tokens", "Every BRC-20 token"], ["token/bst", "One token with holders and activity"], ["runes", "Runes"], ["search?q=600000", "Search everything"]]]];
  route(/^\/api$/, async (x) => {
    setTitle("API"); const base = location.origin + "/api/";
    x.show(h`<div class="wrap" style="max-width:980px"><div class="pagehead"><h1>API</h1><p>Free JSON, no key needed, and callable from any website. The limit is 300 requests a minute for each visitor. Amounts are in satoshis: 100,000,000 make 1 BSTY.</p>${more(["More developer resources", G + "/developers/"])}</div>
      ${DOCS.map(([t, list]) => h`<section class="panel" style="margin-bottom:16px"><h2>${t}</h2><ul class="list">${list.map(([p, d]) => h`<li style="grid-template-columns:1fr"><div class="mono" style="overflow-wrap:anywhere">${p.includes("{") ? h`GET /api/${p}` : h`GET <a href="/api/${p}" target="_blank">/api/${p}</a>`}</div><div class="mute">${d}</div></li>`)}</ul></section>`)}
      <section class="panel"><h2>Send a transaction</h2><pre>curl -X POST ${base}broadcast \\
  -H "Content-Type: application/json" \\
  -d '{"hex":"0200000001…"}'</pre></section></div>`);
  });

  // ---------------------------------------------------------------- search
  const q = $("#q"), hits = $("#hits"); if (matchMedia("(max-width: 760px)").matches) q.placeholder = "Block, transaction, address"; let sT, sN = 0, results = [], pickI = -1;
  const paint = () => {
    hits.innerHTML = String(results.length ? h`${results.map((r, i) => h`<a href="${r.href}" role="option" id="hit${i}" aria-selected="${i === pickI}" class="${i === pickI ? "sel" : ""}"><span class="k">${r.kind}</span><b>${r.title}</b><span class="n">${r.note}</span></a>`)}` : h`<p class="mute">Nothing matches. Try a block height, a transaction ID, an address or a token name.</p>`);
    hits.hidden = false; q.setAttribute("aria-expanded", "true"); q.setAttribute("aria-activedescendant", pickI >= 0 ? "hit" + pickI : "");
  };
  const closeHits = () => { hits.hidden = true; q.setAttribute("aria-expanded", "false"); };
  async function find(v) { const id = ++sN, d = await api("search?q=" + encodeURIComponent(v)); if (id !== sN) return null; results = d.results; pickI = -1; return results; }
  q.addEventListener("input", () => { clearTimeout(sT); const v = q.value.trim(); if (!v) { sN++; return closeHits(); } sT = setTimeout(() => find(v).then((r) => r && q.value.trim() && paint()).catch(() => {}), 220); });
  q.addEventListener("keydown", (e) => { if (e.key === "Escape") return closeHits(); if (hits.hidden || !results.length || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return; e.preventDefault(); pickI = (pickI + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length; paint(); });
  $("#search").addEventListener("submit", async (e) => {
    e.preventDefault(); clearTimeout(sT); const v = q.value.trim(); if (!v) return q.focus();
    if (pickI >= 0 && results[pickI]) return leave(results[pickI].href);
    try { const r = await find(v); if (!r) return; if (r.length === 1) return leave(r[0].href); paint(); } catch (err) { toast(err.message); }
  });
  const leave = (href) => { q.value = ""; q.blur(); closeHits(); results = []; go(href); };
  hits.addEventListener("click", (e) => { const a = e.target.closest("a"); if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); leave(a.getAttribute("href")); } });
  document.addEventListener("click", (e) => { if (!e.target.closest("#search")) closeHits(); if (!e.target.closest(".menu")) closeMenus(); });
  document.addEventListener("keydown", (e) => { if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); q.focus(); } if (e.key === "Escape") { if (nav.classList.contains("open")) burger.focus(); else { const m = $(".menu.open"); if (m && m.contains(document.activeElement)) $("button", m).focus(); } closeMenus(); closeNav(); } });
  route(/^\/search$/, async (x) => { const v = x.q.get("q") || ""; setTitle("Search"); const r = (await api("search?q=" + encodeURIComponent(v))).results; if (r.length === 1) { history.replaceState({}, "", r[0].href); return render(); } x.show(h`<div class="wrap"><div class="pagehead"><h1>Search</h1></div><div class="panel">${r.length ? h`<ul class="list">${r.map((i) => h`<li><a href="${i.href}">${i.title}</a><span class="mute">${i.kind}</span></li>`)}</ul>` : empty(v ? `Nothing matches “${v}”` : "Type something to search for", "Try a block height, a transaction ID, an address or a token name.")}</div></div>`); });

  // ---------------------------------------------------------------- header
  const closeMenus = (but) => $$(".menu.open").forEach((m) => { if (m !== but) { m.classList.remove("open"); $("button", m).setAttribute("aria-expanded", "false"); } });
  $$(".menu").forEach((m) => {
    const b = $("button", m), set = (o) => { closeMenus(m); m.classList.toggle("open", o); b.setAttribute("aria-expanded", o); };
    const wide = () => matchMedia("(min-width: 1081px) and (hover: hover)").matches;
    b.addEventListener("click", () => set(wide() && m.matches(":hover") ? true : !m.classList.contains("open")));
    m.addEventListener("focusout", (e) => { if (wide() && e.relatedTarget && !m.contains(e.relatedTarget)) set(false); });
    m.addEventListener("mouseenter", () => wide() && set(true)); m.addEventListener("mouseleave", () => wide() && set(false));
  });
  const nav = $("#nav"), burger = $("#burger");
  const behind = [$("#hero"), view, $("footer")];
  function closeNav() { nav.classList.remove("open"); behind.forEach((e) => { e.inert = false; }); burger.setAttribute("aria-expanded", "false"); document.body.style.overflow = ""; closeMenus(); }
  burger.onclick = () => { const o = nav.classList.toggle("open"); burger.setAttribute("aria-expanded", o); document.body.style.overflow = o ? "hidden" : ""; behind.forEach((e) => { e.inert = o; }); if (o) $(".menu > button", nav).focus({ preventScroll: true }); else closeMenus(); };
  $("#theme").onclick = () => { const t = root.dataset.theme === "light" ? "dark" : "light"; root.dataset.theme = t; try { localStorage.setItem("theme", t); } catch (_) {} $("meta[name=theme-color]").content = css("--bg"); redraws.forEach((f) => f()); };

  // ---------------------------------------------------------------- live updates
  function learn(d) {
    if (d.price) PRICE = d.price; if (d.labels) LABELS = d.labels; if (d.index) INDEX = d.index;
    const f = d.fees; if (f) { const p = $("#feepill"); p.innerHTML = String(h`Fee&nbsp;<b class="num">${rate(f.high)}</b> sat/vB`); p.hidden = false; }
    const note = $("#notice"), i = INDEX;
    if (i && i.tip != null && i.height != null && i.tip - i.height > 3) { note.textContent = `Catching up: ${n(i.tip - i.height)} blocks to go.`; note.hidden = false; }
    else if (i && !i.complete) { note.textContent = `Setting up: ${pct(i.progress || 0)} of blocks read. Balances and history are complete once this finishes.`; note.hidden = false; }
    else note.hidden = true;
  }
  setInterval(() => $$("time[data-t]").forEach((e) => { const t = ago(+e.dataset.t); if (e.textContent !== t) e.textContent = t; }), 15000);
  let busy = false;
  setInterval(async () => {
    if (document.hidden || busy) return; busy = true;
    try { const t = await soft("tip"); if (t) { learn(t); TIP = t; } if (live) await live(); } finally { busy = false; }
  }, 8000);
  soft("network").then((d) => d && learn(d));
  render();
})();
