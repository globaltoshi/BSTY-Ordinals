// The explorer's own visuals: the coin in the hero, the whole-chain ribbon, the block clock,
// the transaction flow and the supply curve. All of them draw real chain data.
"use strict";
window.FX = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const el = (n, a = {}, p) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); if (p) p.append(e); return e; };
  const div = (cls, p) => { const e = document.createElement("div"); e.className = cls; if (p) p.append(e); return e; };
  const nf = (v) => v.toLocaleString("en-US");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const color = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  // ---------------------------------------------------------------- the coin
  // A silver coin with thickness, a ring that shows how far this reward period has run, and the
  // newest blocks travelling around it. Each cube is a block and links to it.
  function coin(box, open) {
    box.replaceChildren();
    const back = document.createElement("canvas"), front = document.createElement("canvas"), hold = div("coin-hold"), body = div("coin", hold);
    const small = matchMedia("(max-width: 760px)").matches, layers = small ? 6 : 14;
    for (let i = 0; i < layers; i++) div("rim", body).style.setProperty("--i", (i / (layers - 1) - .5).toFixed(3));
    for (const side of ["face", "face rear"]) { const f = div(side, body), img = new Image(); img.src = "/assets/img/globalboost-g.svg"; img.alt = ""; div("well", f).append(img); div("shine", f); }
    const label = document.createElement("a"); label.className = "orbit-label"; label.hidden = true;
    box.append(back, hold, front, label);
    let W = 0, H = 0, R = 0, blocks = [], halving = null, shown = 0, spin = 0, spinV = 0, px = 0, py = 0, hot = -1, spots = [], running = false, seen = true, last = 0, clock = 0;
    const size = () => {
      const d = Math.min(2, devicePixelRatio || 1); W = box.clientWidth; H = box.clientHeight; R = Math.min(W * (small ? .285 : .262), H * .335);
      for (const c of [back, front]) { c.width = W * d; c.height = H * d; c.style.width = W + "px"; c.style.height = H + "px"; c.getContext("2d").setTransform(d, 0, 0, d, 0, 0); }
      hold.style.width = hold.style.height = R * 2 + "px"; body.style.setProperty("--t", R * .17 + "px");
    };
    const wire = (g, x, y, s, turn, line, fill, alpha) => {
      // An isometric cube turning around its vertical axis.
      const c = [], k = s / 2;
      for (const yy of [-k, k]) for (let i = 0; i < 4; i++) { const a = turn + i * Math.PI / 2 + Math.PI / 4, X = Math.cos(a) * k * 1.414, Z = Math.sin(a) * k * 1.414; c.push([x + X, y + yy + Z * .42]); }
      g.globalAlpha = alpha; g.strokeStyle = line; g.lineWidth = 1.4; g.lineJoin = "round";
      const poly = (ix) => { g.beginPath(); ix.forEach((i, n) => n ? g.lineTo(...c[i]) : g.moveTo(...c[i])); g.closePath(); };
      g.fillStyle = fill; for (const f of [[4, 5, 6, 7], [0, 1, 2, 3]]) { poly(f); g.fill(); }
      for (let i = 0; i < 4; i++) { poly([i, (i + 1) % 4, 4 + (i + 1) % 4, 4 + i]); g.fill(); g.stroke(); }
      poly([0, 1, 2, 3]); g.stroke(); g.globalAlpha = 1;
    };
    function draw(t) {
      const b = back.getContext("2d"), f = front.getContext("2d"), cx = W / 2, cy = H / 2; b.clearRect(0, 0, W, H); f.clearRect(0, 0, W, H);
      // Halving ring: 240 ticks, one per 1,000 blocks.
      if (halving) {
        const lit = Math.floor(halving.done / 1000 * Math.min(1, shown));
        for (let i = 0; i < 240; i++) {
          const a = i / 240 * Math.PI * 2 - Math.PI / 2, major = i % 60 === 0, r0 = R * 1.17, r1 = R * (major ? 1.29 : 1.245);
          b.strokeStyle = i < lit ? (i === lit - 1 ? "#ff4958" : "#8fbcff") : "rgba(143,176,230,.24)"; b.lineWidth = i === lit - 1 ? 3 : Math.max(1, R / 90);
          b.beginPath(); b.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); b.lineTo(cx + Math.cos(a) * (i === lit - 1 ? R * 1.33 : r1), cy + Math.sin(a) * (i === lit - 1 ? R * 1.33 : r1)); b.stroke();
        }
      }
      // The orbit, tilted, with the coin between its far and near halves.
      const A = Math.min(W / 2 - 18, R * 1.78), B = A * .3, tilt = -.3, at = (a) => { const x = Math.cos(a) * A, y = Math.sin(a) * B; return [cx + x * Math.cos(tilt) - y * Math.sin(tilt), cy + x * Math.sin(tilt) + y * Math.cos(tilt), Math.sin(a)]; };
      for (const [g, from] of [[b, Math.PI], [f, 0]]) for (let i = 0; i < 48; i++) {
        const p = at(from + i / 48 * Math.PI), q = at(from + (i + 1.05) / 48 * Math.PI); g.strokeStyle = `rgba(101,159,247,${g === b ? .3 : .62})`; g.lineWidth = g === b ? 1 : 1.5; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke();
      }
      spots = [];
      const n = blocks.length, turn = t * .00007;
      blocks.map((bl, i) => ({ bl, i, a: turn + .55 - i / Math.max(1, n) * Math.PI * 2 })).map((o) => ({ ...o, p: at(o.a) })).sort((m, k) => m.p[2] - k.p[2]).forEach(({ bl, i, p }) => {
        const near = (p[2] + 1) / 2, s = (R * .1 + Math.min(1, Math.sqrt(bl.txs) / 6) * R * .12) * (.62 + near * .55) * (hot === i ? 1.35 : 1), g = p[2] > 0 ? f : b;
        wire(g, p[0], p[1], s, t * .0005 + i, i === 0 ? "#ff6470" : "#8fbcff", i === 0 ? "rgba(225,5,29,.34)" : "rgba(23,74,153,.42)", .35 + near * .65);
        spots.push({ x: p[0], y: p[1], r: Math.max(20, s), i, front: p[2] > 0 });
      });
      const s = spots.find((q) => q.i === (hot >= 0 ? hot : 0));
      if (s && blocks[s.i] && (!small || hot >= 0)) {
        label.hidden = !s.front && hot < 0; label.href = "/block/" + blocks[s.i].height; label.textContent = (hot > 0 ? "Block " : "Newest block ") + nf(blocks[s.i].height);
        const w = label.offsetWidth; label.style.transform = `translate(${Math.max(0, Math.min(W - w, s.x - w / 2)).toFixed(1)}px,${Math.min(H - 24, s.y + R * .2).toFixed(1)}px)`;
      } else label.hidden = true;
      const sway = calm.matches ? 16 : 15 + Math.sin(t * .00055) * 17, ry = sway + spin + px * 16, rx = -7 - py * 12 + (calm.matches ? 0 : Math.sin(t * .0004) * 3);
      body.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
      body.style.setProperty("--shine", (50 + Math.sin(ry * Math.PI / 180) * 90).toFixed(1) + "%");
    }
    function frame(now) {
      if (!running) return; const dt = Math.min(50, now - last); last = now; clock += dt;
      shown = Math.min(1, shown + dt / 1100); spin += spinV * dt; spinV *= Math.pow(.9978, dt);
      if (Math.abs(spinV) < .05 && spinV) { // settle on a whole turn, face forward
        const goal = Math.round(spin / 360 + .35) * 360; spin += (goal - spin) * Math.min(1, dt / 260); if (Math.abs(goal - spin) < .3) { spin = 0; spinV = 0; } else spinV = .0001;
      }
      draw(clock); requestAnimationFrame(frame);
    }
    const play = () => { const go = seen && !document.hidden && !calm.matches && box.isConnected && box.clientWidth > 0; if (go && !running) { running = true; last = performance.now(); requestAnimationFrame(frame); } else if (!go) { running = false; if (box.isConnected && W) { shown = 1; draw(clock); } } };
    new IntersectionObserver(([e]) => { seen = e.isIntersecting; play(); }).observe(box);
    new ResizeObserver(() => { if (box.clientWidth) { size(); draw(clock); } }).observe(box);
    document.addEventListener("visibilitychange", play); calm.addEventListener("change", play);
    const near = (e) => { const r = box.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return spots.filter((s) => (s.front || Math.hypot(x - W / 2, y - H / 2) > R) && Math.hypot(s.x - x, s.y - y) < s.r).sort((p, q) => Math.hypot(p.x - x, p.y - y) - Math.hypot(q.x - x, q.y - y))[0]; };
    box.onpointermove = (e) => { if (e.pointerType === "touch") return; const r = box.getBoundingClientRect(), s = near(e); px = (e.clientX - r.left) / W - .5; py = (e.clientY - r.top) / H - .5; hot = s ? s.i : -1; box.style.cursor = s ? "pointer" : ""; };
    box.onpointerleave = () => { px = py = 0; hot = -1; };
    box.onclick = (e) => { if (e.target === label) return; const s = near(e); if (s) return open("/block/" + blocks[s.i].height); if (!calm.matches) spinV = Math.max(spinV, .9); };
    size();
    return { set(d) { const fresh = blocks.length && d.blocks[0].hash !== blocks[0].hash; blocks = d.blocks.slice(0, 12); halving = { done: 240000 - (d.network.next_halving - d.network.height) }; if (fresh && !calm.matches) spinV = 1.1; if (!running && W) { shown = 1; draw(clock); } play(); }, play };
  }

  // ---------------------------------------------------------------- the whole chain, one cell per 30 days
  function ribbon(box, pts, o) {
    const metric = o.metric, vals = pts.map((p) => p[metric] || 0), pos = vals.filter((v) => v > 0), lo = Math.log(Math.max(1, Math.min(...pos))), hi = Math.log(Math.max(2, ...pos)), step = (v) => v <= 0 ? 0 : 1 + Math.min(4, Math.floor((Math.log(v) - lo) / Math.max(.0001, hi - lo) * 5));
    box.replaceChildren(); box.className = "ribbon";
    const firstIns = pts.findIndex((p) => p.inscriptions > 0), marks = new Map();
    pts.forEach((p, i) => { for (const [h, t] of [[240000, "Reward halves to 25"], [480000, "Reward halves to 12.5"]]) if (p.from <= h && p.to >= h) marks.set(i, t); });
    if (firstIns >= 0) marks.set(firstIns, "First inscriptions");
    const read = div("ribbon-read", box), grid = div("ribbon-grid", box), years = div("ribbon-years", box);
    grid.style.setProperty("--n", pts.length); let cur = -1;
    const when = (t) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
    const cells = pts.map((p, i) => {
      const a = document.createElement("a"); a.href = `/blocks?before=${p.to + 1}`; a.className = `v${step(vals[i])}${p.partial ? " now" : ""}${marks.has(i) ? " mark" : ""}`; a.style.setProperty("--d", i);
      a.tabIndex = i === pts.length - 1 ? 0 : -1; a.setAttribute("aria-label", `${when(p.t)}: ${nf(vals[i])} ${o.name}, blocks ${nf(p.from)} to ${nf(p.to)}${marks.has(i) ? ". " + marks.get(i) : ""}`); grid.append(a); return a;
    });
    const show = (i) => {
      if (cur === i) return; cells[cur]?.classList.remove("cur"); cur = i; const p = pts[i]; cells[i].classList.add("cur"); read.replaceChildren();
      const b = document.createElement("b"), s = document.createElement("span"), l = document.createElement("a"); b.textContent = `${when(p.t)}${p.partial ? ", so far" : ""}`; s.textContent = `${nf(vals[i])} ${o.name} in ${nf(p.blocks)} blocks${marks.has(i) ? ". " + marks.get(i) + "." : ""}`; l.href = cells[i].href; l.textContent = "Open these blocks"; read.append(b, s, l);
    };
    let year = 0, at = -99; pts.forEach((p, i) => { const y = new Date((p.t + 15 * 86400) * 1000).getUTCFullYear(); if (y !== year) { year = y; if (i < pts.length - 4 && i - at > 6) { at = i; const s = document.createElement("span"); s.textContent = y; s.style.left = i / pts.length * 100 + "%"; years.append(s); } } });
    const hit = (e) => { const c = document.elementFromPoint(e.clientX, e.clientY)?.closest(".ribbon-grid a"); if (c) show(cells.indexOf(c)); };
    grid.onpointermove = hit; grid.onpointerdown = hit; grid.onfocusin = (e) => { const i = cells.indexOf(e.target); if (i >= 0) show(i); };
    // On a touch screen the first tap reads a cell; the link beside the reading opens it.
    grid.onclick = (e) => { if (matchMedia("(hover: none)").matches) { e.preventDefault(); e.stopPropagation(); } };
    grid.onkeydown = (e) => { const d = { ArrowLeft: -1, ArrowRight: 1, Home: -1e6, End: 1e6 }[e.key]; if (!d) return; e.preventDefault(); const i = Math.max(0, Math.min(pts.length - 1, cur + d)); cells.forEach((c, j) => { c.tabIndex = j === i ? 0 : -1; }); cells[i].focus(); };
    const key = div("ribbon-key", box); key.append("Fewer"); for (let i = 1; i < 6; i++) div("v" + i, key); key.append(`More ${o.name}, on a log scale from ${nf(Math.min(...pos))} to ${nf(Math.max(...pos))}`);
    show(pts.length - 1);
  }

  // ---------------------------------------------------------------- the last 24 hours on a clock face
  function clock(box, blocks, o) {
    box.replaceChildren(); const S = 280, C = S / 2, svg = el("svg", { viewBox: `-18 0 ${S + 36} ${S}`, role: "img", "aria-label": `${blocks.length} blocks in the last 24 hours, placed by the time they were mined` }, box);
    const ang = (t) => { const d = new Date(t * 1000); return (d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60) / 1440 * Math.PI * 2 - Math.PI / 2; };
    el("circle", { cx: C, cy: C, r: 78, class: "dial" }, svg);
    for (let h = 0; h < 24; h++) { const a = h / 24 * Math.PI * 2 - Math.PI / 2, big = h % 6 === 0; el("line", { x1: C + Math.cos(a) * 72, y1: C + Math.sin(a) * 72, x2: C + Math.cos(a) * (big ? 64 : 69), y2: C + Math.sin(a) * (big ? 64 : 69), class: "dial" }, svg); }
    for (const [h, t] of [[0, "12 AM"], [6, "6 AM"], [12, "12 PM"], [18, "6 PM"]]) { const a = h / 24 * Math.PI * 2 - Math.PI / 2; el("text", { x: C + Math.cos(a) * 135, y: C + Math.sin(a) * 131 + 4, "text-anchor": "middle" }, svg).textContent = t; }
    const ticks = blocks.map((b) => { const a = ang(b.time), len = 9 + Math.min(27, Math.sqrt(b.txs) * 5), l = el("line", { x1: C + Math.cos(a) * 82, y1: C + Math.sin(a) * 82, x2: C + Math.cos(a) * (82 + len), y2: C + Math.sin(a) * (82 + len), stroke: o.color(b), "stroke-width": 2.4, "stroke-linecap": "round" }, svg); return { a, l, b }; });
    const na = ang(Date.now() / 1000); el("line", { x1: C + Math.cos(na) * 58, y1: C + Math.sin(na) * 58, x2: C + Math.cos(na) * 122, y2: C + Math.sin(na) * 122, class: "hand" }, svg);
    const n = el("text", { x: C, y: C + 4, class: "big", "text-anchor": "middle" }, svg), s = el("text", { x: C, y: C + 24, "text-anchor": "middle" }, svg); n.textContent = nf(blocks.length); s.textContent = "blocks";
    let cur = null; const reset = () => { if (cur) cur.l.setAttribute("stroke-width", 2.4); cur = null; Charts.hideTip(); };
    const move = (e) => { const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * (S + 36) - 18 - C, y = (e.clientY - r.top) / r.height * S - C, d = Math.hypot(x, y); if (d < 60 || d > 128 || !ticks.length) return reset(); const a = Math.atan2(y, x), gap = (t) => Math.abs(Math.atan2(Math.sin(t.a - a), Math.cos(t.a - a))), t = ticks.reduce((m, k) => gap(k) < gap(m) ? k : m); if (gap(t) > .12) return reset(); if (cur !== t) { reset(); cur = t; t.l.setAttribute("stroke-width", 5); } Charts.showTip(e.clientX, e.clientY, `Block ${nf(t.b.height)}`, [[o.color(t.b), o.miner(t.b), ""], [null, nf(t.b.txs), "transactions"], [null, new Date(t.b.time * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }), ""]]); svg.style.cursor = "pointer"; };
    svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move); svg.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") reset(); svg.style.cursor = ""; });
    svg.addEventListener("click", () => { if (cur && !matchMedia("(hover: none)").matches) { const h = cur.b.height; reset(); o.open("/block/" + h); } });
  }

  // ---------------------------------------------------------------- where a transaction's coins go
  function flow(box, t, o) {
    box.replaceChildren(); const W = Math.max(280, box.clientWidth), H = W < 620 ? 170 : 230, P = 14, svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": "Coins entering and leaving this transaction, with bands as wide as their amounts" }, box);
    const top = (rows, name) => { const r = rows.slice().sort((a, b) => b.v - a.v); return r.length <= 10 ? r : [...r.slice(0, 9), { v: r.slice(9).reduce((a, x) => a + x.v, 0), name: `${nf(r.length - 9)} more ${name}`, c: "--kr" }]; };
    const ins = t.coinbase ? [{ v: t.value, name: "New coins and fees", c: "--k1" }] : top(t.vin.map((x, i) => ({ v: x.value || 0, name: x.address || "No address", c: "--k0", row: `#vin li:nth-child(${i + 1})` })), "inputs");
    const outs = top(t.vout.filter((x) => x.value > 0).map((x) => ({ v: x.value, name: x.address || o.type(x), c: x.spent ? "--kr" : "--k8", row: `#vout li:nth-child(${x.n + 1})`, note: x.spent == null ? "" : x.spent ? "spent since" : "unspent" })), "outputs");
    if (t.fee > 0) outs.push({ v: t.fee, name: "Miner's fee", c: "--k1" });
    const total = Math.max(ins.reduce((a, x) => a + x.v, 0), outs.reduce((a, x) => a + x.v, 0)); if (!total) { box.hidden = true; return; }
    const lay = (rows) => { const gap = Math.min(12, (H - 2 * P) * .4 / Math.max(1, rows.length)), room = H - 2 * P - gap * (rows.length - 1), hs = rows.map((r) => Math.max(1.5, r.v / total * room * .86)), used = hs.reduce((a, x) => a + x, 0) + gap * (rows.length - 1); let y = (H - used) / 2; return rows.map((r, i) => { const q = { ...r, y, h: hs[i] }; y += hs[i] + gap; return q; }); };
    const L = lay(ins), R = lay(outs), mid = W / 2, core = Math.max(L.reduce((a, x) => a + x.h, 0), R.reduce((a, x) => a + x.h, 0)), cy = (H - core) / 2;
    const band = (x0, y0, h0, x1, y1, h1, it, k) => {
      const m = (x0 + x1) / 2, p = el("path", { d: `M${x0},${y0}C${m},${y0} ${m},${y1} ${x1},${y1}V${y1 + h1}C${m},${y1 + h1} ${m},${y0 + h0} ${x0},${y0 + h0}Z`, class: "band", style: `fill:var(${it.c});--k:${k}` }, svg);
      const row = () => it.row && document.querySelector(it.row), on = (e) => { p.classList.add("on"); row()?.classList.add("hl"); Charts.showTip(e.clientX, e.clientY, it.name.length > 30 ? it.name.slice(0, 14) + "…" + it.name.slice(-8) : it.name, [[`var(${it.c})`, o.coins(it.v) + " BSTY", it.note || ""]]); }, off = () => { p.classList.remove("on"); row()?.classList.remove("hl"); Charts.hideTip(); };
      p.addEventListener("pointermove", on); p.addEventListener("pointerdown", on); p.addEventListener("pointerleave", off);
    };
    let y = cy; L.forEach((it, i) => { const h = it.h; band(0, it.y, it.h, mid - 5, y, h, it, i); y += h; }); y = cy; R.forEach((it, i) => { band(mid + 5, y, it.h, W, it.y, it.h, it, i + 2); y += it.h; });
    el("rect", { x: mid - 5, y: cy - 4, width: 10, height: core + 8, rx: 3, class: "gate" }, svg);
    if (W >= 620) for (const [rows, x, a] of [[L, 14, "start"], [R, W - 14, "end"]]) for (const it of rows) if (it.h > 17) el("text", { x, y: it.y + it.h / 2 + 4.5, "text-anchor": a, class: "bandt" }, svg).textContent = `${o.coins(it.v)} BSTY`;
  }

  // ---------------------------------------------------------------- every coin that will be mined
  function supply(box, schedule, net) {
    box.replaceChildren(); const W = Math.max(280, box.clientWidth), H = W < 620 ? 210 : 270, L = 44, R = 14, T = 16, B = 28, last = schedule[schedule.length - 1], maxH = last.to, maxS = 30e6, x = (h) => L + h / maxH * (W - L - R), y = (s) => T + (1 - s / maxS) * (H - T - B);
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": `Supply by block height. ${nf(Math.floor(net.supply / 1e8))} BSTY exist at block ${nf(net.height)}.` }, box); box.classList.add("chart");
    for (const v of [0, 10e6, 20e6, 30e6]) { el("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }, svg); el("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = v ? v / 1e6 + "M" : "0"; }
    const pts = [[0, 0], ...schedule.map((s) => [s.to, s.supply / 1e8])], now = [net.height, net.supply / 1e8], past = pts.filter((p) => p[0] < now[0]), next = pts.filter((p) => p[0] > now[0]), path = (a) => a.map((p, i) => (i ? "L" : "M") + x(p[0]).toFixed(1) + "," + y(p[1]).toFixed(1)).join("");
    el("path", { d: path([...past, now]) + `L${x(now[0])},${y(0)}L${x(0)},${y(0)}Z`, class: "mined" }, svg);
    schedule.slice(1).forEach((s, i) => { if (i && x(s.from) < W - 30) { el("line", { x1: x(s.from), x2: x(s.from), y1: T, y2: y(0), class: "grid", "stroke-dasharray": "2 4" }, svg); if (W > 620 || i % 2) el("text", { x: x(s.from), y: H - 8, "text-anchor": "middle" }, svg).textContent = nf(s.from); } });
    el("path", { d: path([now, ...next]), fill: "none", stroke: color("--dim"), "stroke-width": 2, "stroke-dasharray": "5 5" }, svg); el("path", { d: path([...past, now]), fill: "none", stroke: color("--k0"), "stroke-width": 2.5 }, svg);
    el("circle", { cx: x(now[0]), cy: y(now[1]), r: 6, fill: "#e1051d", stroke: color("--panel"), "stroke-width": 2 }, svg); const t = el("text", { x: x(now[0]) + 12, y: y(now[1]) + 22, class: "nowt" }, svg); t.textContent = `Now: ${(now[1] / 1e6).toFixed(1)}M, ${(net.supply / net.max_supply * 100).toFixed(0)}% mined`;
  }
  return { coin, ribbon, clock, flow, supply };
})();
