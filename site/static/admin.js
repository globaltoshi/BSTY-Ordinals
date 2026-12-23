/* BSTY Ordinals — admin interface. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (n) => (n == null ? "–" : Number(n).toLocaleString("en-US"));
  const view = $("#admin-view");
  const COUNTRY = (cc) => {
    if (!cc || cc.length !== 2) return cc || "Unknown";
    const flag = String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));
    let name = cc;
    try {
      name = new Intl.DisplayNames(["en"], { type: "region" }).of(cc.toUpperCase());
    } catch (_) {}
    return `${flag} ${name}`;
  };
  // Only on-site paths become links; anything else (for example javascript:) stays text.
  const pathLink = (p) => (/^\/(?!\/)[^\s"'<>]*$/.test(String(p)) ? `<a href="${esc(p)}" target="_blank" rel="noopener">${esc(p)}</a>` : esc(p));
  const insLink = (r, bold) => {
    const label = r.number != null ? `#${fmt(r.number)}` : esc(String(r.id || "").slice(0, 16));
    const inner = bold ? `<b>${label}</b>` : label;
    return r.number != null ? `<a href="/inscription/${encodeURIComponent(r.number)}" target="_blank" rel="noopener">${inner}</a>` : inner;
  };
  const dur = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
  const ago = (ts) => {
    const s = Date.now() / 1000 - ts;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(ts * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  };

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.hidden = true), 2400);
  }
  async function api(path, body) {
    const opts = body !== undefined ? { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "bsty-admin" }, body: JSON.stringify(body) } : {};
    const res = await fetch(path, opts);
    if (res.status === 401) {
      showLogin();
      throw new Error("login required");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  // ------------------------------------------------------------------ login
  function showLogin(note) {
    $("#app").hidden = true;
    $("#login").hidden = false;
    if (note) $("#login-note").textContent = note;
  }
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#login-err").textContent = "";
    const res = await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: e.target.password.value }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return ($("#login-err").textContent = data.error || "Sign-in failed.");
    e.target.reset();
    start();
  });
  $("#logout").addEventListener("click", async () => {
    await fetch("/api/admin/logout", { method: "POST", headers: { "X-Requested-With": "bsty-admin" } });
    showLogin("Signed out.");
  });

  // ------------------------------------------------------------------ helpers
  const thumb = (r) => {
    if (!r || !/^[0-9a-f]{64}i\d+$/.test(r.id || "")) return `<span class="mini-thumb">?</span>`;
    if (r.kind === "image" || r.kind === "svg") return `<span class="mini-thumb"><img src="/content/${r.id}" alt="" loading="lazy"></span>`;
    const icon = { text: "T", brc20: "◎", html: "</>", video: "▶", audio: "♫", pdf: "▤" }[r.kind] || "◈";
    return `<span class="mini-thumb">${icon}</span>`;
  };
  const bars = (rows, { label = (r) => esc(r.key), value = (r) => r.views, cls = "", empty = "No data yet." } = {}) => {
    if (!rows?.length) return `<p class="dim">${empty}</p>`;
    const max = Math.max(...rows.map(value), 1);
    return `<div class="bars">${rows.map((r) => `<div class="bar ${cls}" style="--w:${((value(r) / max) * 100).toFixed(1)}%"><span>${label(r)}</span><b>${fmt(value(r))}</b></div>`).join("")}</div>`;
  };
  const delta = (cur, prev) => {
    if (!prev) return cur ? `<span class="delta up">new</span>` : `<span class="delta flat">–</span>`;
    const d = ((cur - prev) / prev) * 100;
    const cls = Math.abs(d) < 1 ? "flat" : d > 0 ? "up" : "down";
    return `<span class="delta ${cls}">${d > 0 ? "▲" : d < 0 ? "▼" : ""} ${Math.abs(d).toFixed(0)}% vs previous</span>`;
  };

  function lineChart(series, bucket, startTs) {
    // Fill gaps so the chart shows zero periods.
    const end = Math.floor(Date.now() / 1000 / bucket) * bucket;
    const start = Math.floor(startTs / bucket) * bucket + bucket;
    const map = new Map(series.map((s) => [s.t, s]));
    const pts = [];
    for (let t = start; t <= end; t += bucket) pts.push(map.get(t) || { t, pageviews: 0, visitors: 0 });
    const W = 900, H = 240, L = 44, R = 12, T = 14, B = 28;
    const max = Math.max(4, ...pts.map((p) => p.pageviews));
    const nice = Math.ceil(max / 4) * 4;
    const x = (i) => L + (i * (W - L - R)) / Math.max(1, pts.length - 1);
    const y = (v) => T + (H - T - B) * (1 - v / nice);
    const path = (key) => pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");
    const area = `${path("pageviews")}L${x(pts.length - 1)},${y(0)}L${x(0)},${y(0)}Z`;
    const ticks = [0, 1, 2, 3, 4].map((i) => (nice / 4) * i);
    const every = Math.max(1, Math.ceil(pts.length / 8));
    const label = (t) => (bucket < 86400 ? new Date(t * 1000).toLocaleTimeString("en-US", { hour: "numeric" }) : new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" }));
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Pageviews and visitors over time">
      <defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e1051d" stop-opacity=".35"/><stop offset="1" stop-color="#e1051d" stop-opacity="0"/></linearGradient></defs>
      <g class="grid">${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${fmt(v)}</text>`).join("")}</g>
      <path d="${area}" fill="url(#ga)"/>
      <path d="${path("pageviews")}" fill="none" stroke="#ff4b5f" stroke-width="2.2" vector-effect="non-scaling-stroke"/>
      <path d="${path("visitors")}" fill="none" stroke="#4aa8ff" stroke-width="2.2" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>
      ${pts.map((p, i) => (i % every === 0 || i === pts.length - 1 ? `<text x="${x(i)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle"}">${label(p.t)}</text>` : "")).join("")}
      ${pts.map((p, i) => `<rect x="${x(i) - (W - L - R) / pts.length / 2}" y="${T}" width="${(W - L - R) / pts.length}" height="${H - T - B}" fill="transparent"><title>${label(p.t)}: ${p.pageviews} pageviews, ${p.visitors} visitors</title></rect>`).join("")}
    </svg>
    <div class="row-flex" style="gap:18px;font-size:13px;margin-top:6px"><span><b style="color:#ff4b5f">━</b> Pageviews</span><span><b style="color:#4aa8ff">┅</b> Visitors</span></div>`;
  }

  // ------------------------------------------------------------------ pages
  const pages = {};
  let timers = [];
  const clearTimers = () => (timers.forEach(clearInterval), (timers = []));

  pages.dashboard = async () => {
    const range = sessionStorage.getItem("bsty_range") || "7d";
    const a = await api(`/api/admin/analytics?range=${range}`);
    const spans = { "24h": 86400, "7d": 604800, "30d": 2592000, "90d": 7776000, "365d": 31536000 };
    const t = a.totals, p = a.previous;
    view.innerHTML = `<div class="a-head"><div><h1>Dashboard</h1><p>Visitor analytics for BSTY Ordinals. Counted without cookies or stored IP addresses.</p></div>
      <div class="row-flex"><div class="chips" id="ranges">${["24h", "7d", "30d", "90d", "365d"].map((r) => `<button class="chip${r === range ? " on" : ""}" data-r="${r}">${r}</button>`).join("")}</div>
      <a class="btn btn-sm" href="/api/admin/export.csv?days=${Math.round(spans[range] / 86400)}">Export CSV</a></div></div>
      <div class="a-kpis">
        <div class="a-kpi"><div class="l"><span class="live-dot"></span>Live now</div><div class="v">${fmt(a.live.visitors)}</div><span class="delta flat">last 5 minutes</span></div>
        <div class="a-kpi"><div class="l">Visitors</div><div class="v">${fmt(t.visitors)}</div>${delta(t.visitors, p.visitors)}</div>
        <div class="a-kpi"><div class="l">Pageviews</div><div class="v">${fmt(t.pageviews)}</div>${delta(t.pageviews, p.pageviews)}</div>
        <div class="a-kpi"><div class="l">New visitors</div><div class="v">${fmt(t.new_visitors)}</div>${delta(t.new_visitors, p.new_visitors)}</div>
        <div class="a-kpi"><div class="l">Pages / visit</div><div class="v">${a.pages_per_session}</div><span class="delta flat">${fmt(t.sessions)} visits</span></div>
        <div class="a-kpi"><div class="l">Avg. visit</div><div class="v">${dur(a.avg_session_seconds)}</div><span class="delta flat">bounce rate ${a.bounce_rate}%</span></div>
      </div>
      <div class="a-card" style="margin-bottom:16px"><h3>Traffic <small>${a.bucket < 86400 ? "per hour" : "per day"}</small></h3>${lineChart(a.series, a.bucket, Date.now() / 1000 - spans[range])}</div>
      <div class="a-grid">
        <div class="a-card"><h3>Top pages</h3>${bars(a.top_pages, { label: (r) => pathLink(r.key) })}</div>
        <div class="a-card"><h3>Top inscriptions <a class="btn btn-sm" href="#content">More</a></h3>${a.top_inscriptions.length ? `<table class="a-table"><tbody>${a.top_inscriptions.slice(0, 8).map((r) => `<tr><td><div class="row-flex">${thumb(r)}${insLink(r)}</div></td><td class="dim">${esc(r.content_type || "")}</td><td style="text-align:right"><b>${fmt(r.views)}</b></td></tr>`).join("")}</tbody></table>` : `<p class="dim">No inscription views yet.</p>`}</div>
        <div class="a-card"><h3>Referrers</h3>${bars(a.referrers, { cls: "red", empty: "No referrals yet. Visitors arriving from other sites show up here." })}</div>
        <div class="a-card"><h3>Countries</h3>${bars(a.countries, { label: (r) => esc(COUNTRY(r.key)), empty: "Country needs a host or proxy that sets a country header (for example Cloudflare's CF-IPCountry)." })}</div>
        <div class="a-card"><h3>Sections</h3>${bars(a.top_kinds, { label: (r) => esc(r.key) })}</div>
        <div class="a-card"><h3>Entry pages</h3>${bars(a.entry_pages, { label: (r) => esc(r.key) })}</div>
      </div>
      <div class="a-grid-3" style="margin-top:16px">
        <div class="a-card"><h3>Devices</h3>${bars(a.devices)}</div>
        <div class="a-card"><h3>Browsers</h3>${bars(a.browsers)}</div>
        <div class="a-card"><h3>Operating systems</h3>${bars(a.os)}</div>
      </div>
      <div class="a-grid" style="margin-top:16px">
        <div class="a-card"><h3>Busiest hours <small>UTC</small></h3>${(() => {
          const h = Array(24).fill(0);
          a.hours.forEach((r) => (h[r.hour] = r.views));
          const max = Math.max(1, ...h);
          return `<div class="hours">${h.map((v, i) => `<div style="height:${((v / max) * 100).toFixed(0)}%" title="${i}:00 UTC: ${v} pageviews"></div>`).join("")}</div><div class="hours-labels">${h.map((_, i) => `<span>${i % 3 === 0 ? i : ""}</span>`).join("")}</div>`;
        })()}</div>
        <div class="a-card"><h3>What people search for</h3>${bars(a.searches, { label: (r) => esc(r.key), empty: "No searches yet." })}</div>
        <div class="a-card"><h3>Languages</h3>${bars(a.languages, { label: (r) => esc(r.key) })}</div>
      </div>`;
    $("#ranges").addEventListener("click", (e) => {
      const b = e.target.closest("[data-r]");
      if (!b) return;
      sessionStorage.setItem("bsty_range", b.dataset.r);
      pages.dashboard();
    });
  };

  pages.live = async () => {
    async function draw() {
      const a = await api("/api/admin/analytics?range=24h");
      view.innerHTML = `<div class="a-head"><div><h1>Live visitors</h1><p>Visitors in the last 5 minutes. Updates every 10 seconds.</p></div></div>
        <div class="a-grid"><div class="a-card" style="text-align:center;padding:40px"><div class="l dim" style="text-transform:uppercase;letter-spacing:.1em;font-size:12px;font-weight:700"><span class="live-dot"></span>On the site now</div><div class="big-number" style="margin-top:12px">${fmt(a.live.visitors)}</div></div>
        <div class="a-card"><h3>What they're looking at</h3>${bars(a.live.pages, { label: (r) => pathLink(r.path), value: (r) => r.visitors, empty: "Nobody right now." })}</div></div>
        <div class="a-card" style="margin-top:16px"><h3>Last 24 hours</h3>${lineChart(a.series, a.bucket, Date.now() / 1000 - 86400)}</div>`;
    }
    await draw();
    timers.push(setInterval(() => draw().catch(() => {}), 10000));
  };

  pages.content = async () => {
    const range = sessionStorage.getItem("bsty_range") || "30d";
    const a = await api(`/api/admin/analytics?range=${range}`);
    view.innerHTML = `<div class="a-head"><div><h1>Popular content</h1><p>The most viewed inscriptions (${esc(range)}). Feature one to pin it in the homepage showcase, or hide it from the site.</p></div></div>
      <div class="a-card"><table class="a-table"><thead><tr><th>Inscription</th><th>Type</th><th style="text-align:right">Views</th><th style="text-align:right">Visitors</th><th></th></tr></thead><tbody>
      ${a.top_inscriptions.map((r) => `<tr><td><div class="row-flex">${thumb(r)}${insLink(r, true)}</div></td><td class="dim">${esc(r.content_type || "")}</td><td style="text-align:right">${fmt(r.views)}</td><td style="text-align:right">${fmt(r.visitors)}</td>
        <td style="text-align:right;white-space:nowrap"><button class="btn btn-sm" data-feature="${esc(r.id)}">★ Feature</button> <button class="btn btn-sm" data-hide="${esc(r.id)}">⊘ Hide</button></td></tr>`).join("") || `<tr><td colspan="5" class="dim">No inscription views yet.</td></tr>`}
      </tbody></table></div>`;
  };

  pages.showcase = async () => {
    const [featured, show] = await Promise.all([api("/api/admin/featured"), fetch("/api/showcase", { cache: "no-store" }).then((r) => r.json())]);
    view.innerHTML = `<div class="a-head"><div><h1>Showcase</h1><p>The homepage carousel shows your featured picks first, then the most viewed artwork, then striking recent inscriptions.</p></div></div>
      <div class="a-card" style="margin-bottom:16px"><h3>Feature an inscription</h3>
        <form class="row-flex" id="feat-form" style="flex-wrap:wrap"><input class="input" name="id" placeholder="Inscription number or ID" required style="flex:1;min-width:220px"><input class="input" name="note" placeholder="Note (optional, admin only)" style="flex:1;min-width:200px"><button class="btn btn-brand">★ Feature</button></form></div>
      <div class="a-card" style="margin-bottom:16px"><h3>Featured <small>${featured.length} pinned, in carousel order</small></h3>
        ${featured.length ? `<table class="a-table"><tbody>${featured.map((f, i) => `<tr><td><div class="row-flex">${thumb(f)}${insLink(f, true)}<span class="dim">${esc(f.note || "")}</span></div></td>
          <td style="text-align:right;white-space:nowrap">${i ? `<button class="btn btn-sm" data-move="${i}" data-dir="-1">↑</button>` : ""} ${i < featured.length - 1 ? `<button class="btn btn-sm" data-move="${i}" data-dir="1">↓</button>` : ""} <button class="btn btn-sm" data-unfeature="${esc(f.id)}">Remove</button></td></tr>`).join("")}</tbody></table>` : `<p class="dim">Nothing pinned yet. The carousel fills itself from popular and recent artwork.</p>`}</div>
      <div class="a-card"><h3>Showcase right now</h3><div class="mod-grid">${show.items.map((s) => modItem(s, `<span class="badge ${s.reason === "featured" ? "gold" : s.reason === "popular" ? "red" : ""}">${s.reason}</span>`)).join("")}</div></div>`;
    $("#feat-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/admin/featured", { id: e.target.id.value, note: e.target.note.value });
        toast("Featured");
        pages.showcase();
      } catch (err) {
        toast(err.message);
      }
    });
    view.onclick = async (e) => {
      const m = e.target.closest("[data-move]");
      if (m) {
        const ids = featured.map((f) => f.id);
        const i = Number(m.dataset.move), j = i + Number(m.dataset.dir);
        [ids[i], ids[j]] = [ids[j], ids[i]];
        await api("/api/admin/featured/order", { ids });
        pages.showcase();
      }
    };
  };

  const modItem = (r, extra = "") => {
    const media = r.kind === "image" || r.kind === "svg" ? `<img src="/content/${r.id}" alt="Inscription ${fmt(r.number)}" loading="lazy">` : r.kind === "html" ? `<iframe src="/preview/${r.id}" sandbox="allow-scripts" loading="lazy" tabindex="-1" title="Inscription ${fmt(r.number)}"></iframe>` : `<div class="txt">${esc((r.snippet || r.content_type || "").slice(0, 200))}</div>`;
    return `<div class="mod-item${r.hidden ? " is-hidden" : ""}"><a class="thumb" href="/inscription/${r.number}" target="_blank" rel="noopener">${media}</a>
      <div class="acts"><b>#${fmt(r.number)}</b>${extra}</div>
      <div class="acts">${r.hidden ? `<button class="btn btn-sm" data-unhide="${esc(r.id)}">Unhide</button>` : `<button class="btn btn-sm" data-hide="${esc(r.id)}">⊘ Hide</button>`}<button class="btn btn-sm" data-feature="${esc(r.id)}">★</button></div></div>`;
  };

  pages.moderation = async () => {
    const kind = sessionStorage.getItem("bsty_modkind") || "visual";
    const page = Number(sessionStorage.getItem("bsty_modpage") || 0);
    const [hidden, latest] = await Promise.all([api("/api/admin/hidden"), fetch(`/api/inscriptions?kind=${kind}&size=60&page=${page}`).then((r) => r.json())]);
    view.innerHTML = `<div class="a-head"><div><h1>Moderation</h1><p>Hide inscriptions you don't want shown on this site, such as illegal or abusive content. They stay on chain; the site shows a placeholder instead.</p></div></div>
      <div class="a-card" style="margin-bottom:16px"><h3>Hide an inscription</h3>
        <form class="row-flex" id="hide-form" style="flex-wrap:wrap"><input class="input" name="id" placeholder="Inscription number or ID" required style="flex:1;min-width:220px"><input class="input" name="reason" placeholder="Reason (admin only)" style="flex:1;min-width:200px"><button class="btn btn-brand">⊘ Hide</button></form></div>
      <div class="a-card" style="margin-bottom:16px"><h3>Hidden <small>${hidden.length}</small></h3>
        ${hidden.length ? `<table class="a-table"><tbody>${hidden.map((h) => `<tr><td><div class="row-flex">${thumb(h)}${insLink(h, true)}</div></td><td class="dim">${esc(h.reason || "")}</td><td class="dim">${ago(h.added)}</td><td style="text-align:right"><button class="btn btn-sm" data-unhide="${esc(h.id)}">Unhide</button></td></tr>`).join("")}</tbody></table>` : `<p class="dim">Nothing hidden.</p>`}</div>
      <div class="a-card"><h3>Review inscriptions <span class="row-flex"><span class="chips" id="modkinds">${[["visual", "Art & images"], ["text", "Text"], ["html", "HTML"], ["video", "Video"], ["", "All"]].map(([k, l]) => `<button class="chip${k === kind ? " on" : ""}" data-k="${k}">${l}</button>`).join("")}</span></span></h3>
        <div class="mod-grid">${latest.items.map((r) => modItem(r)).join("")}</div>
        <div class="row-flex" style="justify-content:center;margin-top:16px">${page ? `<button class="btn" data-modpage="${page - 1}">← Newer</button>` : ""}<span class="dim">Page ${page + 1} of ${Math.ceil(latest.total / 60)}</span>${latest.more ? `<button class="btn" data-modpage="${page + 1}">Older →</button>` : ""}</div></div>`;
    $("#hide-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/admin/hidden", { id: e.target.id.value, reason: e.target.reason.value });
        toast("Hidden from the site");
        pages.moderation();
      } catch (err) {
        toast(err.message);
      }
    });
    $("#modkinds").addEventListener("click", (e) => {
      const b = e.target.closest("[data-k]");
      if (!b) return;
      sessionStorage.setItem("bsty_modkind", b.dataset.k);
      sessionStorage.setItem("bsty_modpage", "0");
      pages.moderation();
    });
  };

  // Shared actions: feature / hide / unhide buttons anywhere.
  view.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-feature],[data-hide],[data-unhide],[data-unfeature],[data-modpage]");
    if (!b) return;
    e.preventDefault();
    try {
      if (b.dataset.modpage) {
        sessionStorage.setItem("bsty_modpage", b.dataset.modpage);
        return pages.moderation();
      }
      if (b.dataset.feature) await api("/api/admin/featured", { id: b.dataset.feature }), toast("Added to the showcase");
      if (b.dataset.hide) {
        const reason = prompt("Reason for hiding (optional, only admins see this):", "") ?? null;
        if (reason === null) return;
        await api("/api/admin/hidden", { id: b.dataset.hide, reason });
        toast("Hidden from the site");
      }
      if (b.dataset.unhide) await api("/api/admin/hidden/remove", { id: b.dataset.unhide }), toast("Visible again");
      if (b.dataset.unfeature) await api("/api/admin/featured/remove", { id: b.dataset.unfeature }), toast("Removed from the showcase");
      route();
    } catch (err) {
      toast(err.message);
    }
  });

  pages.kb = async () => {
    const list = await api("/api/admin/kb");
    const cats = [...new Set(list.map((a) => a.category))];
    view.innerHTML = `<div class="a-head"><div><h1>Knowledge base</h1><p>${list.filter((a) => !a.deleted).length} published articles. Edit any article; your changes are kept even when the built-in articles are updated.</p></div><button class="btn btn-brand" data-edit="">+ New article</button></div>
      ${cats.map((c) => `<div class="a-card" style="margin-bottom:14px"><h3>${esc(c)}</h3><table class="a-table"><tbody>${list.filter((a) => a.category === c).map((a) => `<tr style="${a.deleted ? "opacity:.5" : ""}"><td><b>${esc(a.title)}</b><br><small class="dim">/learn/${esc(a.slug)} · ${a.source === "admin" ? "edited by admin" : "built-in"} · ${ago(a.updated)}</small></td>
        <td style="text-align:right;white-space:nowrap"><a class="btn btn-sm" href="/learn/${esc(a.slug)}" target="_blank" rel="noopener">View</a> <button class="btn btn-sm" data-edit="${esc(a.slug)}">Edit</button> ${a.deleted ? `<button class="btn btn-sm" data-restore="${esc(a.slug)}">Restore</button>` : `<button class="btn btn-sm" data-del="${esc(a.slug)}">Unpublish</button>`}</td></tr>`).join("")}</tbody></table></div>`).join("")}`;
    view.onclick = async (e) => {
      const ed = e.target.closest("[data-edit]");
      if (ed) return (location.hash = ed.dataset.edit ? `#kb/${ed.dataset.edit}` : "#kb/new");
      const d = e.target.closest("[data-del]");
      if (d && confirm("Unpublish this article? You can restore it later.")) {
        await api("/api/admin/kb/delete", { slug: d.dataset.del });
        toast("Unpublished");
        pages.kb();
      }
      const r = e.target.closest("[data-restore]");
      if (r) {
        await api("/api/admin/kb/restore", { slug: r.dataset.restore });
        toast("Published again");
        pages.kb();
      }
    };
  };

  async function editArticle(slug) {
    view.onclick = null;
    const a = slug ? await api(`/api/admin/kb/${slug}`) : { slug: "", title: "", category: "Guides", summary: "", body: "# New article\n\nWrite in Markdown.", position: 100 };
    view.innerHTML = `<div class="a-head"><div><h1>${slug ? "Edit article" : "New article"}</h1><p>Markdown: <code>## Heading</code>, <code>**bold**</code>, <code>[link](https://…)</code>, lists, tables, <code>&gt; **Note:** …</code> callouts and code blocks.</p></div>
      <div class="row-flex"><a class="btn" href="#kb">Cancel</a><button class="btn btn-brand" id="save">Save and publish</button></div></div>
      <div class="form-grid" style="margin-bottom:16px">
        <div class="field"><label for="f-title">Title</label><input class="input" id="f-title" value="${esc(a.title)}"></div>
        <div class="field"><label for="f-slug">Address</label><input class="input" id="f-slug" value="${esc(a.slug)}" ${slug ? "readonly" : ""} placeholder="my-article"><small>/learn/<span id="slug-preview">${esc(a.slug)}</span></small></div>
        <div class="field"><label for="f-cat">Category</label><input class="input" id="f-cat" value="${esc(a.category)}" list="cats"><datalist id="cats">${["Start here", "BSTY", "Inscriptions", "Tokens", "Runes", "Guides", "Developers", "Reference"].map((c) => `<option value="${c}">`).join("")}</datalist></div>
        <div class="field"><label for="f-pos">Order</label><input class="input" id="f-pos" type="number" value="${esc(a.position)}"><small>Lower numbers come first.</small></div>
        <div class="field" style="grid-column:1/-1"><label for="f-sum">Summary</label><input class="input" id="f-sum" value="${esc(a.summary)}"></div>
      </div>
      <div class="editor"><textarea class="md" id="f-body" spellcheck="true" aria-label="Article text (Markdown)">${esc(a.body)}</textarea><div class="preview prose" id="preview"></div></div>`;
    const preview = async () => {
      const r = await api("/api/admin/kb/preview", { body: $("#f-body").value });
      $("#preview").innerHTML = r.html;
    };
    let t;
    let dirty = false;
    const warn = (e) => {
      if (dirty) (e.preventDefault(), (e.returnValue = ""));
    };
    window.addEventListener("beforeunload", warn);
    unsaved = () => dirty;
    onRouteLeave = () => window.removeEventListener("beforeunload", warn);
    view.addEventListener("input", () => (dirty = true));
    $("#f-body").addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(preview, 400);
    });
    $("#f-title").addEventListener("input", (e) => {
      if (!slug) {
        const s = e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        $("#f-slug").value = s;
        $("#slug-preview").textContent = s;
      }
    });
    $("#save").addEventListener("click", async () => {
      try {
        const r = await api("/api/admin/kb", { slug: $("#f-slug").value, title: $("#f-title").value, category: $("#f-cat").value, summary: $("#f-sum").value, body: $("#f-body").value, position: Number($("#f-pos").value) || 100 });
        toast("Saved and published");
        dirty = false;
        location.hash = "#kb";
        if (!slug) window.open(`/learn/${r.slug}`, "_blank");
      } catch (err) {
        toast(err.message);
      }
    });
    preview();
  }

  pages.settings = async () => {
    const s = await api("/api/admin/settings");
    const f = (k, label, help = "", type = "text") => `<div class="field"><label for="s-${k}">${label}</label>${type === "textarea" ? `<textarea class="input" id="s-${k}" rows="3">${esc(s[k])}</textarea>` : `<input class="input" id="s-${k}" type="${type}" value="${esc(s[k])}">`}${help ? `<small>${help}</small>` : ""}</div>`;
    view.innerHTML = `<div class="a-head"><div><h1>Site settings</h1><p>Changes go live immediately.</p></div><button class="btn btn-brand" id="save">Save settings</button></div>
      <div class="a-card" style="margin-bottom:16px"><h3>Announcement banner</h3><div class="form-grid">
        ${f("banner", "Banner text", "Shown across the top of every page. Leave empty to hide it.")}
        ${f("banner_link", "Banner link", "Optional. Where the banner goes when clicked.")}
        <div class="field"><label for="s-banner_level">Style</label><select id="s-banner_level">${["info", "warning", "alert"].map((l) => `<option ${s.banner_level === l ? "selected" : ""}>${l}</option>`).join("")}</select></div></div></div>
      <div class="a-card" style="margin-bottom:16px"><h3>Homepage</h3><div class="form-grid">
        ${f("hero_title", "Hero headline")}${f("site_title", "Site name")}
        ${f("hero_subtitle", "Hero text", "", "textarea")}${f("tagline", "Tagline", "Used in search results and share cards.", "textarea")}
        ${f("showcase_size", "Showcase size", "How many inscriptions the homepage carousel shows.", "number")}</div></div>
      <div class="a-card" style="margin-bottom:16px"><h3>Token names</h3><div class="form-grid">
        <div class="field" style="grid-column:1/-1"><label for="s-labels">Display names for BRC-20 tickers</label><input class="input" id="s-labels" value="${esc(Object.entries(s.ticker_labels || {}).map(([k, v]) => `${k}=${v}`).join(", "))}"><small>For example <code>bst=BSTY</code>. The site shows the name; mints and transfers still use the ticker written on chain.</small></div></div></div>
      <div class="a-card"><h3>Analytics</h3><div class="form-grid">${f("analytics_retention_days", "Keep visit data for (days)", "Older visit records are deleted automatically.", "number")}</div></div>`;
    $("#save").addEventListener("click", async () => {
      const out = {};
      for (const k of ["banner", "banner_link", "banner_level", "hero_title", "site_title", "hero_subtitle", "tagline", "showcase_size", "analytics_retention_days"]) {
        const el = $(`#s-${k}`);
        out[k] = el.type === "number" ? Number(el.value) : el.value;
      }
      out.ticker_labels = Object.fromEntries(
        $("#s-labels").value.split(",").map((x) => x.split("=").map((y) => y.trim())).filter((x) => x.length === 2 && x[0] && x[1]).map(([k, v]) => [k.toLowerCase(), v])
      );
      try {
        await api("/api/admin/settings", out);
        toast("Settings saved");
      } catch (err) {
        toast(err.message);
      }
    });
  };

  pages.system = async () => {
    const s = await api("/api/admin/system");
    const ix = s.indexer || {};
    view.innerHTML = `<div class="a-head"><div><h1>System</h1><p>Health of the indexer, the inscription catalog and this site.</p></div><button class="btn" id="resync">Check for new inscriptions now</button></div>
      ${s.indexer ? "" : `<div class="notice">The indexer at <code>${esc(s.ord_url)}</code> isn't answering. The site keeps serving what it has.</div>`}
      <div class="a-kpis">
        <div class="a-kpi"><div class="l">Indexed height</div><div class="v">${fmt(ix.height)}</div></div>
        <div class="a-kpi"><div class="l">Inscriptions</div><div class="v">${fmt(ix.inscriptions)}</div></div>
        <div class="a-kpi"><div class="l">Catalog</div><div class="v">${fmt(s.catalog.synced)}</div><span class="delta flat">${s.catalog.running ? "syncing…" : s.catalog.last ? `checked ${ago(s.catalog.last)}` : ""}</span></div>
        <div class="a-kpi"><div class="l">Runes</div><div class="v">${fmt(ix.runes)}</div></div>
        <div class="a-kpi"><div class="l">Visit records</div><div class="v">${fmt(s.hits)}</div></div>
        <div class="a-kpi"><div class="l">Database</div><div class="v">${(s.db_bytes / 1048576).toFixed(1)} MB</div></div>
      </div>
      <div class="a-grid"><div class="a-card"><h3>Details</h3><table class="a-table"><tbody>
        <tr><td class="dim">Site version</td><td>${esc(s.version)}</td></tr><tr><td class="dim">Uptime</td><td>${dur(s.uptime)}</td></tr>
        <tr><td class="dim">Indexer</td><td><code>${esc(s.ord_url)}</code></td></tr><tr><td class="dim">Chain</td><td>${esc(ix.chain || "–")}</td></tr>
        <tr><td class="dim">Indexes</td><td>${["inscription_index", "rune_index", "address_index", "sat_index", "transaction_index"].filter((k) => ix[k]).map((k) => k.replace("_index", "")).join(", ") || "–"}</td></tr>
        <tr><td class="dim">Indexer started</td><td>${esc(ix.started || "–")}</td></tr>
        ${s.catalog.error ? `<tr><td class="dim">Catalog error</td><td>${esc(s.catalog.error)}</td></tr>` : ""}
      </tbody></table></div>
      <div class="a-card"><h3>Recent admin activity</h3><table class="a-table"><tbody>${s.audit.map((r) => `<tr><td>${esc(r.action)}</td><td class="dim">${esc(r.detail)}</td><td class="dim" style="white-space:nowrap">${ago(r.ts)}</td></tr>`).join("") || `<tr><td class="dim">Nothing yet.</td></tr>`}</tbody></table></div></div>`;
    $("#resync").addEventListener("click", async () => {
      await api("/api/admin/resync", {});
      toast("Checking the indexer for new inscriptions");
    });
  };

  // ------------------------------------------------------------------ routing
  let unsaved = null;
  let onRouteLeave = null;
  let lastHash = location.hash;
  async function route() {
    if (unsaved && unsaved() && location.hash !== lastHash && !confirm("Leave without saving your changes?")) {
      history.replaceState(null, "", lastHash || "#kb");
      return;
    }
    unsaved = null;
    if (onRouteLeave) onRouteLeave();
    onRouteLeave = null;
    lastHash = location.hash;
    clearTimers();
    view.onclick = null;
    const [page, arg] = (location.hash || "#dashboard").slice(1).split("/");
    $$("#admin-nav a[data-page]").forEach((a) => a.classList.toggle("on", a.dataset.page === page));
    if (page === "kb" && arg) {
      view.innerHTML = `<div class="spinner"></div>`;
      try {
        return await editArticle(arg === "new" ? "" : arg);
      } catch (err) {
        return (view.innerHTML = `<div class="notice">Couldn't load this article: ${esc(err.message)}</div>`);
      }
    }
    view.innerHTML = `<div class="spinner"></div>`;
    try {
      await (pages[page] || pages.dashboard)();
    } catch (err) {
      if (err.message !== "login required") view.innerHTML = `<div class="notice">Couldn't load this page: ${esc(err.message)}</div>`;
    }
  }
  window.addEventListener("hashchange", route);

  async function start() {
    const res = await fetch("/api/admin/me");
    if (res.status === 401) {
      const d = await res.json().catch(() => ({}));
      return showLogin(d.enabled === false ? "Admin is turned off. Set ADMIN_PASSWORD on the server to turn it on." : undefined);
    }
    $("#login").hidden = true;
    $("#app").hidden = false;
    route();
  }
  start();
})();
