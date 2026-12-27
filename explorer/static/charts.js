// Small SVG charts: line, area-free lines, and stacked bars, each with a crosshair, a tooltip and a table view.
"use strict";
window.Charts = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const el = (n, a = {}, p) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); if (p) p.append(e); return e; };
  const tip = () => document.getElementById("tip");
  function showTip(x, y, head, rows) {
    const t = tip(); t.replaceChildren();
    const h = document.createElement("div"); h.className = "h"; h.textContent = head; t.append(h);
    for (const [color, value, name] of rows) {
      const d = document.createElement("div");
      if (color) { const i = document.createElement("i"); i.style.setProperty("--c", color); d.append(i); }
      const b = document.createElement("b"); b.textContent = value; d.append(b, name || ""); t.append(d);
    }
    t.hidden = false;
    const w = t.offsetWidth, hh = t.offsetHeight;
    t.style.left = Math.max(8, Math.min(innerWidth - w - 8, x + 16 + w > innerWidth ? x - w - 16 : x + 16)) + "px";
    t.style.top = Math.max(8, Math.min(innerHeight - hh - 8, y - hh - 12)) + "px";
  }
  const hideTip = () => { tip().hidden = true; };
  addEventListener("scroll", hideTip, { passive: true });

  function ticks(max, n = 4) {
    if (!(max > 0)) return [0, 1];
    const raw = max / n, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag, out = [];
    for (let v = 0; ; v += step) { out.push(v); if (v >= max) break; }
    return out;
  }
  // opts: {type: "line"|"stack", series: [{key, name, color}], points: [{t, …}], fmt, axis, date, height, zero}
  function draw(box, o) {
    const table = box.dataset.table === "1";
    box.classList.add("chart"); box.replaceChildren();
    const pts = o.points;
    const usable = pts.filter((p) => o.series.some((s) => p[s.key] != null));
    if (usable.length < 2) { const e = document.createElement("div"); e.className = "empty"; e.textContent = "Not enough data for this range yet."; box.append(e); return; }
    if (table) drawTable(box, o); else drawSvg(box, o);
    const b = document.createElement("button"); b.type = "button"; b.className = "astable"; b.textContent = table ? "Show as chart" : "Show as table";
    b.onclick = () => { box.dataset.table = table ? "" : "1"; draw(box, o); box.querySelector(".astable").focus(); };
    box.append(b);
  }
  function drawTable(box, o) {
    const s = document.createElement("div"); s.className = "scroll"; s.style.maxHeight = (o.height || 230) + "px"; s.style.overflowY = "auto"; s.tabIndex = 0;
    const t = document.createElement("table"), hr = t.createTHead().insertRow();
    for (const n of ["Date", ...o.series.map((x) => x.name)]) { const th = document.createElement("th"); th.textContent = n; if (n !== "Date") th.className = "r"; hr.append(th); }
    const body = t.createTBody();
    for (const p of [...o.points].reverse()) { const r = body.insertRow(); r.insertCell().textContent = o.date(p.t); for (const x of o.series) { const c = r.insertCell(); c.className = "r"; c.textContent = p[x.key] == null ? "none" : o.fmt(p[x.key]); } }
    s.append(t); box.append(s);
  }
  function drawSvg(box, o) {
    const W = Math.max(260, box.clientWidth), H = o.height || 230, pts = o.points, n = pts.length;
    let max = 0, min = Infinity;
    for (const p of pts) { let sum = 0; for (const s of o.series) { const v = p[s.key]; if (v == null) continue; if (o.type === "stack") sum += v; else { max = Math.max(max, v); min = Math.min(min, v); } } if (o.type === "stack") max = Math.max(max, sum); }
    const tk = ticks(max), top = tk[tk.length - 1], axis = o.axis || o.fmt;
    const L = Math.max(...tk.map((v) => axis(v).length)) * 7 + 12, R = 10, T = 10, B = 26, iw = W - L - R, ih = H - T - B;
    const svg = el("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": o.label || "Chart", tabindex: 0 }, null);
    const y = (v) => T + ih - (v / top) * ih, bw = iw / n;
    const x = (i) => o.type === "stack" ? L + bw * (i + .5) : L + (n < 2 ? 0 : (iw * i) / (n - 1));
    for (const v of tk) { el("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }, svg); el("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = axis(v); }
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 78))));
    for (let i = 0; i < n; i += every) { const e = el("text", { x: x(i), y: H - 6, "text-anchor": i === 0 && o.type !== "stack" ? "start" : x(i) > W - 40 ? "end" : "middle" }, svg); e.textContent = o.tick(pts[i].t); }
    if (o.type === "stack") {
      const w = Math.min(24, Math.max(1, bw - 2));
      pts.forEach((p, i) => {
        const on = o.series.filter((s) => p[s.key] > 0); let acc = 0;
        on.forEach((s, j) => {
          const y1 = y(acc), y0 = y(acc += p[s.key]), gap = j && y1 - y0 > 4 ? 2 : 0, h = Math.max(1, y1 - y0 - gap), last = j === on.length - 1, r = last ? Math.min(4, w / 2, h) : 0, X = x(i) - w / 2;
          el("path", { d: `M${X},${y0 + h}V${y0 + r}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}V${y0 + h}Z`, fill: s.color, opacity: p.partial ? .6 : 1 }, svg);
        });
      });
    } else for (const s of o.series) {
      let d = "", pen = false;
      pts.forEach((p, i) => { if (p[s.key] == null || (p.partial && o.dropPartial)) { pen = false; return; } d += (pen ? "L" : "M") + x(i).toFixed(1) + "," + y(p[s.key]).toFixed(1); pen = true; });
      el("path", { d, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, svg);
    }
    const cross = el("line", { y1: T, y2: T + ih, class: "cross", visibility: "hidden" }, svg);
    const dots = o.type === "stack" ? [] : o.series.map((s) => el("circle", { r: 4.5, fill: s.color, stroke: "var(--panel)", "stroke-width": 2, visibility: "hidden" }, svg));
    let cur = -1;
    const at = (i, cx, cy) => {
      cur = i; const p = pts[i];
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      dots.forEach((d, j) => { const v = p[o.series[j].key]; if (v == null) return d.setAttribute("visibility", "hidden"); d.setAttribute("cx", x(i)); d.setAttribute("cy", y(v)); d.setAttribute("visibility", "visible"); });
      showTip(cx, cy, o.date(p.t) + (p.partial ? ", so far" : ""), o.series.map((s) => [s.color, p[s.key] == null ? "none" : o.fmt(p[s.key]), s.name]));
    };
    const off = () => { cross.setAttribute("visibility", "hidden"); dots.forEach((d) => d.setAttribute("visibility", "hidden")); hideTip(); };
    const move = (e) => { const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width; at(Math.max(0, Math.min(n - 1, o.type === "stack" ? Math.floor((px - L) / bw) : Math.round((px - L) / iw * (n - 1)))), e.clientX, e.clientY); };
    svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move); svg.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") off(); }); svg.addEventListener("blur", off);
    svg.addEventListener("keydown", (e) => { if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return; e.preventDefault(); const i = Math.max(0, Math.min(n - 1, (cur < 0 ? n : cur) + (e.key === "ArrowLeft" ? -1 : 1))), r = svg.getBoundingClientRect(); at(i, r.left + x(i) * r.width / W, r.top + r.height / 2); });
    box.append(svg);
  }

  // Squarified treemap: [{size, …}] -> [{item, x, y, w, h}] in a W x H box.
  function treemap(items, W, H) {
    const total = items.reduce((a, i) => a + i.size, 0); if (!total) return [];
    const list = items.map((item) => ({ item, area: item.size / total * W * H })), out = [];
    let x = 0, y = 0, w = W, h = H, i = 0;
    while (i < list.length) {
      const side = Math.min(w, h); let row = [], sum = 0, best = Infinity;
      while (i < list.length) {
        const s = sum + list[i].area, mx = Math.max(...row.map((r) => r.area), list[i].area), mn = Math.min(...row.map((r) => r.area), list[i].area);
        const worst = Math.max(side * side * mx / (s * s), s * s / (side * side * mn));
        if (worst > best) break;
        best = worst; row.push(list[i++]); sum = s;
      }
      const thick = sum / side; let pos = 0;
      for (const r of row) { const len = r.area / thick; out.push(w >= h ? { item: r.item, x, y: y + pos, w: thick, h: len } : { item: r.item, x: x + pos, y, w: len, h: thick }); pos += len; }
      if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
    }
    return out;
  }
  return { draw, treemap, showTip, hideTip };
})();
