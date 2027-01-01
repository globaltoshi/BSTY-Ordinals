/* BSTY Ordinals — public site. Plain JavaScript, no dependencies. */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const view = $("#view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const fmt = (n) => (n == null ? "–" : Number(n).toLocaleString("en-US"));
  const short = (s, a = 8, b = 6) => (s && s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s || "");
  const bytes = (n) => (n == null ? "–" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
  const ago = (ts) => {
    if (!ts) return "";
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
    return new Date(ts * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  };
  const date = (ts) => (ts ? new Date(ts * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "–");
  const bsty = (sats) => (sats == null ? "–" : `${(sats / 1e8).toLocaleString("en-US", { maximumFractionDigits: 8 })} BSTY`);
  const ID_RE = /^[0-9a-f]{64}i\d+$/;
  const KIND_LABEL = { image: "Image", text: "Text", brc20: "BRC-20", html: "HTML", svg: "SVG", video: "Video", audio: "Audio", pdf: "PDF", model: "3D", other: "Other" };

  let SITE = { hidden: [], labels: {} };
  // Display name for a BRC-20 ticker. The on-chain ticker stays what was inscribed (for
  // example bst); the label is what people see (BSTY).
  const L = (tick, fallback) => (SITE.labels || {})[String(tick || "").toLowerCase()] || fallback || tick || "";
  const onChainNote = (tick) => (L(tick) !== tick && (SITE.labels || {})[String(tick).toLowerCase()] ? ` <span class="badge" style="text-transform:none" title="The ticker written on chain">on chain: ${esc(tick)}</span>` : "");
  let STATS = null;
  const hiddenSet = () => new Set(SITE.hidden || []);

  // ------------------------------------------------------------------ data
  const cache = new Map();
  async function api(path, { ttl = 15000, fresh = false } = {}) {
    const hit = cache.get(path);
    if (!fresh && hit && hit.t > Date.now()) return hit.v;
    const res = await fetch(path, { headers: { Accept: "application/json" } });
    if (!res.ok) {
      const err = new Error(`${res.status}`);
      err.status = res.status;
      throw err;
    }
    const v = await res.json();
    cache.set(path, { t: Date.now() + ttl, v });
    return v;
  }
  const ord = (p, opts) => api(`/api/ord${p}`, opts);

  // ------------------------------------------------------------------ analytics beacon
  const SID_KEY = "bsty_sid";
  let sid = sessionStorage.getItem(SID_KEY);
  if (!sid) {
    sid = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem(SID_KEY, sid);
  }
  let firstHit = true;
  function beacon(data) {
    const body = JSON.stringify({ s: sid, ...data });
    try {
      if (!navigator.sendBeacon || !navigator.sendBeacon("/api/t", new Blob([body], { type: "application/json" }))) {
        fetch("/api/t", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true });
      }
    } catch (_) {}
  }
  function track(kind, item) {
    let isNew = false;
    try {
      isNew = !localStorage.getItem("bsty_seen");
      localStorage.setItem("bsty_seen", "1");
    } catch (_) {}
    beacon({ p: location.pathname, k: kind, i: item || "", r: firstHit ? document.referrer : "", n: firstHit && isNew ? 1 : 0 });
    firstHit = false;
  }

  // ------------------------------------------------------------------ ui helpers
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.hidden = true), 2200);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    } catch (_) {
      toast("Copy failed");
    }
  }
  document.addEventListener("click", (e) => {
    const c = e.target.closest("[data-copy]");
    if (c) {
      e.preventDefault();
      copy(c.dataset.copy);
    }
  });
  const icon = (name) => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const copyBtn = (text) => `<button class="copy" data-copy="${esc(text)}" title="Copy" aria-label="Copy">${icon("copy")}</button>`;
  const spinner = () => `<div class="spinner" role="status" aria-label="Loading"></div>`;
  const errorBox = (msg = "Something went wrong loading this page.") =>
    `<div class="wrap"><div class="empty"><b>Can't load this right now</b>${esc(msg)}<br><br><a class="btn" href="${esc(location.pathname)}" data-link>Try again</a></div></div>`;

  // Lazy iframes and videos: only load when on screen.
  const lazyObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const el = en.target;
        if (el.dataset.src) {
          el.src = el.dataset.src;
          delete el.dataset.src;
        }
        lazyObserver.unobserve(el);
      }
    },
    { rootMargin: "200px" }
  );
  const hydrate = (root = view) => $$("[data-src]", root).forEach((el) => lazyObserver.observe(el));

  // Pixel art: keep it crisp when small images are shown large.
  document.addEventListener(
    "load",
    (e) => {
      const img = e.target;
      if (img.tagName === "IMG" && img.closest(".thumb,.viewer,.sc-card,.lb-stage") && img.naturalWidth && img.naturalWidth <= 128) img.classList.add("pixel");
    },
    true
  );

  // ------------------------------------------------------------------ inscription rendering
  function brcCard(ins) {
    let amt = "";
    try {
      const j = JSON.parse(ins.snippet || "{}");
      amt = j.amt || j.max || "";
    } catch (_) {}
    const op = ins.brc20?.op || "brc-20";
    return `<div class="brc"><span class="op ${esc(op)}">${esc(op)}</span><span class="tick">${esc(L(ins.brc20?.tick))}</span>${amt ? `<span class="amt">${esc(fmt(amt))}</span>` : ""}</div>`;
  }
  function thumbInner(ins, { live = false } = {}) {
    if (ins.hidden || hiddenSet().has(ins.id)) return `<div class="icon">${icon("hide")}<small>Hidden by moderators</small></div>`;
    const src = `/content/${ins.id}`;
    switch (ins.kind) {
      case "image":
      case "svg":
        return `<img src="${src}" alt="Inscription ${esc(ins.number)}" loading="lazy" decoding="async">`;
      case "html":
        return `<iframe data-src="/preview/${ins.id}" sandbox="allow-scripts" loading="lazy" title="Inscription ${esc(ins.number)}" tabindex="-1"></iframe>`;
      case "video":
        return `<video ${live ? "autoplay loop" : ""} muted playsinline preload="metadata" data-src="${src}"></video>`;
      case "brc20":
        return brcCard(ins);
      case "text":
        return `<div class="txt">${esc((ins.snippet || "").slice(0, 400))}</div>`;
      case "audio":
        return `<div class="icon">${icon("music")}<small>${esc(ins.content_type)}</small></div>`;
      case "pdf":
        return `<div class="icon">${icon("book")}<small>PDF</small></div>`;
      case "model":
        return `<div class="icon">${icon("blocks")}<small>3D model</small></div>`;
      default:
        return `<div class="icon">${icon("gem")}<small>${esc(ins.content_type || "unknown")}</small></div>`;
    }
  }
  function insCard(ins, { views = false } = {}) {
    const hidden = ins.hidden || hiddenSet().has(ins.id);
    return `<a class="ins${isSaved(ins.id) ? " is-saved" : ""}" href="/inscription/${ins.number}" data-link data-ins="${esc(ins.id)}">
      ${views && ins.views ? `<span class="views">${icon("eye")} ${fmt(ins.views)}</span>` : ""}
      ${ins.reason === "featured" ? `<span class="feat badge gold">Featured</span>` : ""}
      <div class="thumb${hidden ? " hidden-ins" : ""}">${thumbInner(ins)}</div>
      <div class="meta"><b>#${fmt(ins.number)}<i class="saved-mark" title="Saved">${icon("bookmark")}</i></b><span>${esc(KIND_LABEL[ins.kind] || ins.kind)} · ${bytes(ins.content_length)}</span></div>
    </a>`;
  }
  async function fullViewer(ins) {
    if (ins.hidden || hiddenSet().has(ins.id)) return `<div class="thumb hidden-ins" style="width:100%;min-height:420px"><div class="icon">${icon("hide")}<small>This inscription is hidden on this site by its moderators. It still exists on chain.</small></div></div>`;
    const src = `/content/${ins.id}`;
    switch (ins.kind) {
      case "image":
      case "svg":
        return `<img src="${src}" alt="Inscription ${esc(ins.number)}">`;
      case "html":
        return `<iframe src="/preview/${ins.id}" sandbox="allow-scripts" title="Inscription ${esc(ins.number)}"></iframe>`;
      case "video":
        return `<video src="${src}" controls playsinline loop></video>`;
      case "audio":
        return `<div style="padding:40px;width:100%"><div class="icon" style="font-size:60px;text-align:center">${icon("music")}</div><audio src="${src}" controls></audio></div>`;
      case "pdf":
        return `<div style="width:100%;text-align:center"><p style="padding:16px 16px 0"><a class="btn btn-brand" href="${src}" target="_blank" rel="noopener">Open the PDF ↗</a></p><iframe src="${src}" title="PDF document" style="background:#fff"></iframe></div>`;
      case "brc20":
      case "text": {
        let text = ins.snippet || "";
        if ((ins.content_length || 0) < 200000) {
          try {
            text = await (await fetch(src)).text();
          } catch (_) {}
        }
        if (ins.kind === "brc20") {
          try {
            text = JSON.stringify(JSON.parse(text), null, 2);
          } catch (_) {}
          return `<div style="width:100%">${brcCard(ins)}<pre class="json" style="margin:0 20px 20px">${esc(text)}</pre></div>`;
        }
        return `<pre>${esc(text)}</pre>`;
      }
      default:
        return `<div class="icon" style="padding:60px">${icon("gem")}<small>${esc(ins.content_type)}</small><br><a class="btn btn-sm" href="${src}" target="_blank" rel="noopener">Open raw content</a></div>`;
    }
  }

  // ------------------------------------------------------------------ saved inscriptions
  // Kept in this browser only; nothing is sent to the server except the ids when /saved loads them.
  const SAVED_KEY = "bsty_saved";
  const SAVED_MAX = 200; // the most ids /api/inscriptions?ids= accepts
  let savedIds = [];
  function readSaved() {
    try {
      const v = JSON.parse(localStorage.getItem(SAVED_KEY) || "[]");
      savedIds = Array.isArray(v) ? v.filter((x) => typeof x === "string" && ID_RE.test(x)).slice(0, SAVED_MAX) : [];
    } catch (_) {
      savedIds = [];
    }
  }
  readSaved();
  function isSaved(id) {
    return savedIds.includes(id);
  }
  const saveBtn = (ins) => `<button class="btn btn-sm save-btn" data-save="${esc(ins.id)}" aria-pressed="${isSaved(ins.id)}">${icon("bookmark")}<span>${isSaved(ins.id) ? "Saved" : "Save"}</span></button>`;
  function syncSaved() {
    const n = $(".saved-n");
    n.textContent = savedIds.length;
    n.hidden = !savedIds.length;
    $(".savedlink").setAttribute("aria-label", `Saved inscriptions (${savedIds.length})`);
    $$("[data-save]").forEach((b) => {
      const on = isSaved(b.dataset.save);
      b.setAttribute("aria-pressed", String(on));
      $("span", b).textContent = on ? "Saved" : "Save";
    });
    $$(".ins[data-ins]").forEach((c) => c.classList.toggle("is-saved", isSaved(c.dataset.ins)));
  }
  function toggleSaved(id) {
    readSaved(); // another tab may have changed the list
    const on = !isSaved(id);
    if (on && savedIds.length >= SAVED_MAX) return toast(`You can save up to ${SAVED_MAX} inscriptions`);
    const next = on ? [id, ...savedIds] : savedIds.filter((x) => x !== id);
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(next));
    } catch (_) {
      return toast("This browser is blocking saved items");
    }
    savedIds = next;
    syncSaved();
    toast(on ? "Saved on this device" : "Removed from saved");
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-save]");
    if (b) toggleSaved(b.dataset.save);
    const r = e.target.closest("[data-random]");
    if (r) openRandom(r);
  });
  window.addEventListener("storage", (e) => {
    if (e.key !== SAVED_KEY && e.key !== null) return;
    readSaved();
    syncSaved();
  });

  // Open a random piece of art. Inscriptions hidden by moderators are skipped.
  async function openRandom(btn) {
    btn.disabled = true;
    try {
      const { total } = await api("/api/inscriptions?kind=visual&size=1", { ttl: 60000 });
      for (let i = 0; total && i < 6; i++) {
        const page = Math.floor(Math.random() * total);
        const ins = (await api(`/api/inscriptions?kind=visual&size=1&page=${page}`)).items[0];
        if (!ins || ins.hidden || hiddenSet().has(ins.id) || location.pathname === `/inscription/${ins.number}`) continue;
        return go(`/inscription/${ins.number}`);
      }
      toast("Nothing to show yet");
    } catch (_) {
      toast("Couldn't pick one. Try again.");
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------------ lightbox (quick view)
  const lb = { list: [], i: 0, opener: null };
  async function openLightbox(list, i) {
    lb.list = list;
    lb.i = i;
    lb.opener = document.activeElement;
    const box = $("#lightbox");
    box.hidden = false;
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    document.body.style.overflow = "hidden";
    await renderLightbox();
    $("[data-lb=close]", box)?.focus();
  }
  async function renderLightbox() {
    const ins = lb.list[lb.i];
    const box = $("#lightbox");
    box.setAttribute("aria-label", `Inscription ${ins.number}`);
    const keep = box.contains(document.activeElement) ? document.activeElement.dataset.lb : null;
    box.innerHTML = `<div class="lb-top"><b>Inscription #${fmt(ins.number)}</b><span class="muted lb-meta">${esc(ins.content_type)} · ${bytes(ins.content_length)} · block ${fmt(ins.height)}</span><button class="btn btn-sm" data-lb="close">Close ✕</button></div>
      <div class="lb-stage">${spinner()}</div>
      <div class="lb-bottom"><a class="btn btn-brand btn-sm" href="/inscription/${ins.number}" data-link data-lb="close">Open details</a>${saveBtn(ins)}<button class="btn btn-sm" data-copy="${location.origin}/inscription/${ins.number}">Copy link</button></div>
      <button class="lb-arrow prev" data-lb="prev" aria-label="Previous">‹</button><button class="lb-arrow next" data-lb="next" aria-label="Next">›</button>`;
    if (keep) $(`[data-lb=${keep}]`, box)?.focus();
    const stage = $(".lb-stage", box);
    stage.innerHTML = await fullViewer(ins);
    let x0 = null;
    stage.addEventListener("touchstart", (e) => (x0 = e.touches[0].clientX), { passive: true });
    stage.addEventListener("touchend", (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0;
      if (Math.abs(dx) > 50) $(`[data-lb=${dx < 0 ? "next" : "prev"}]`)?.click();
      x0 = null;
    });
  }
  function closeLightbox() {
    const box = $("#lightbox");
    if (box.hidden) return;
    box.hidden = true;
    box.innerHTML = "";
    document.body.style.overflow = "";
    if (lb.opener && document.contains(lb.opener)) lb.opener.focus();
    lb.opener = null;
  }
  $("#lightbox").addEventListener("click", (e) => {
    const a = e.target.closest("[data-lb]");
    if (a) {
      const act = a.dataset.lb;
      if (act === "close") return closeLightbox();
      lb.i = (lb.i + (act === "next" ? 1 : -1) + lb.list.length) % lb.list.length;
      return renderLightbox();
    }
    if (e.target.id === "lightbox" || e.target.classList.contains("lb-stage")) closeLightbox();
  });
  document.addEventListener("keydown", (e) => {
    if (!$("#lightbox").hidden) {
      if (e.key === "Escape") closeLightbox();
      if (e.key === "ArrowRight") $("[data-lb=next]")?.click();
      if (e.key === "ArrowLeft") $("[data-lb=prev]")?.click();
      if (e.key === "Tab") {
        // Keep focus inside the dialog.
        const f = $$("#lightbox button, #lightbox a[href]");
        if (f.length) {
          const i = f.indexOf(document.activeElement);
          if (e.shiftKey && i <= 0) (e.preventDefault(), f[f.length - 1].focus());
          else if (!e.shiftKey && (i === f.length - 1 || i < 0)) (e.preventDefault(), f[0].focus());
        }
      }
      return;
    }
    if (e.key === "Escape") {
      const open = $(".nav-item.open", nav);
      if (open) {
        setMenu(open, false);
        $(".nav-btn", open).focus();
        return;
      }
      if (nav.classList.contains("open")) {
        closeMobileNav();
        $("#hamburger").focus();
        return;
      }
    }
    if (e.key === "/" && !/input|textarea|select/i.test(document.activeElement.tagName)) {
      e.preventDefault();
      ($(".hero-search input") || $("#topsearch input")).focus();
    }
  });

  // ------------------------------------------------------------------ search
  async function resolveSearch(q) {
    q = q.trim().replace(/^#(?=\d+$)/, "");
    const out = [];
    if (!q) return out;
    const lower = q.toLowerCase();
    if (ID_RE.test(lower)) out.push({ href: `/inscription/${lower}`, label: `Inscription ${short(lower, 10, 6)}`, kind: "Inscription" });
    if (/^[0-9a-f]{64}$/.test(lower)) out.push({ href: `/inscription/${lower}i0`, label: `First inscription in transaction ${short(lower)}`, kind: "Transaction" });
    if (/^\d+$/.test(q)) {
      const n = Number(q);
      out.push({ href: `/inscription/${n}`, label: `Inscription #${fmt(n)}`, kind: "Inscription" });
      if (!STATS || n <= STATS.height) out.push({ href: `/block/${n}`, label: `Block ${fmt(n)}`, kind: "Block" });
    }
    if (/^(gb1[02-9ac-hj-np-z]{8,90}|[XYxy][1-9A-HJ-NP-Za-km-z]{25,40})$/.test(q)) out.push({ href: `/address/${q}`, label: `Address ${short(q, 10, 8)}`, kind: "Address" });
    try {
      const toks = await api("/api/ord/brc20/tickers", { ttl: 60000 });
      toks.filter((t) => t.tick.includes(lower) || L(t.tick, "").toLowerCase().includes(lower)).slice(0, 5).forEach((t) => out.push({ href: `/token/${t.tick}`, label: `${L(t.tick, t.display)} token · ${fmt(t.holders)} holders`, kind: "BRC-20" }));
    } catch (_) {}
    if (q.length >= 2) {
      try {
        const kb = await api(`/api/kb/search?q=${encodeURIComponent(q)}`, { ttl: 60000 });
        kb.slice(0, 4).forEach((a) => out.push({ href: `/learn/${a.slug}`, label: a.title, kind: "Learn" }));
      } catch (_) {}
    }
    return out;
  }
  async function submitSearch(q) {
    q = q.trim().replace(/^#(?=\d+$)/, "");
    if (!q) return;
    beacon({ e: "search", v: q });
    const results = await resolveSearch(q);
    const exact = results.find((r) => r.kind !== "Learn" && r.kind !== "BRC-20") || (results.length === 1 ? results[0] : null);
    if (exact && (ID_RE.test(q.toLowerCase()) || /^\d+$/.test(q) === false || results.length === 1) && exact.kind !== "Block") return go(exact.href);
    go(`/search?q=${encodeURIComponent(q)}`);
  }
  // Suggestions under a search box while typing (an ARIA combobox with a listbox).
  const SUGGEST_ICON = { Inscription: "gem", Transaction: "link", Block: "blocks", Address: "wallet", "BRC-20": "coins", Learn: "book" };
  let suggestSeq = 0;
  function suggest(form) {
    const input = form.q;
    const box = document.createElement("div");
    const id = `sg-${++suggestSeq}`;
    box.className = "suggest";
    box.id = id;
    box.hidden = true;
    box.setAttribute("role", "listbox");
    box.setAttribute("aria-label", "Suggestions");
    form.append(box);
    for (const [k, v] of Object.entries({ role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": id })) input.setAttribute(k, v);
    let timer, seq = 0, active = -1;
    const options = () => $$("[role=option]", box);
    const mark = (i) => {
      active = i;
      options().forEach((o, n) => o.setAttribute("aria-selected", String(n === i)));
      if (i >= 0) input.setAttribute("aria-activedescendant", `${id}-${i}`);
      else input.removeAttribute("aria-activedescendant");
    };
    const close = () => {
      clearTimeout(timer);
      seq++;
      box.hidden = true;
      mark(-1);
      input.setAttribute("aria-expanded", "false");
    };
    const update = async () => {
      const q = input.value.trim();
      const my = ++seq;
      if (!q) return close();
      const list = (await resolveSearch(q)).filter((r) => !(r.kind === "Inscription" && STATS && /^#?\d+$/.test(q) && Number(q.replace("#", "")) >= STATS.inscriptions)).slice(0, 7);
      if (my !== seq || document.activeElement !== input) return;
      if (!list.length) return close();
      box.innerHTML = list.map((r, i) => `<a role="option" id="${id}-${i}" aria-selected="false" tabindex="-1" href="${esc(r.href)}" data-link>${icon(SUGGEST_ICON[r.kind] || "search")}<span>${esc(r.label)}</span><small>${esc(r.kind)}</small></a>`).join("");
      box.hidden = false;
      mark(-1);
      input.setAttribute("aria-expanded", "true");
    };
    input.addEventListener("input", () => {
      clearTimeout(timer);
      seq++;
      if (!input.value.trim()) return close();
      timer = setTimeout(update, 180);
    });
    input.addEventListener("keydown", (e) => {
      if (box.hidden) return;
      const n = options().length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        mark(e.key === "ArrowDown" ? (active + 1) % n : active <= 0 ? n - 1 : active - 1);
      } else if (e.key === "Enter" && active >= 0) {
        e.preventDefault();
        options()[active].click();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    });
    box.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the input until the click lands
    box.addEventListener("click", () => {
      close();
      input.value = "";
      input.blur();
    });
    input.addEventListener("blur", close);
    form.addEventListener("submit", close);
  }
  suggest($("#topsearch"));
  suggest($("#mobile-search"));
  $("#topsearch").addEventListener("submit", (e) => {
    e.preventDefault();
    submitSearch(e.target.q.value);
    e.target.q.value = "";
    e.target.q.blur();
  });

  // ------------------------------------------------------------------ navigation chrome
  const nav = $("#mainnav");
  const hoverable = () => matchMedia("(min-width: 1021px) and (hover: hover)").matches;
  function setMenu(item, open) {
    item.classList.toggle("open", open);
    $(".nav-btn", item).setAttribute("aria-expanded", String(open));
    if (!open) delete item.dataset.hover;
  }
  const closeMenus = (except) => $$(".nav-item.open", nav).forEach((x) => x !== except && setMenu(x, false));
  $$(".nav-item", nav).forEach((item) => {
    const btn = $(".nav-btn", item);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (item.classList.contains("open") && item.dataset.hover) {
        // Opened by hovering: a click confirms it rather than closing it.
        delete item.dataset.hover;
        return;
      }
      const open = !item.classList.contains("open");
      closeMenus(item);
      setMenu(item, open);
    });
    item.addEventListener("mouseenter", () => {
      if (!hoverable()) return;
      closeMenus(item);
      if (!item.classList.contains("open")) {
        setMenu(item, true);
        item.dataset.hover = "1";
      }
    });
    item.addEventListener("mouseleave", () => hoverable() && setMenu(item, false));
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".nav-item")) closeMenus();
  });
  function setHamburger(open) {
    nav.classList.toggle("open", open);
    $("#hamburger").setAttribute("aria-expanded", String(open));
    $("#hamburger").classList.toggle("x", open);
    document.body.style.overflow = open ? "hidden" : "";
  }
  $("#hamburger").addEventListener("click", () => setHamburger(!nav.classList.contains("open")));
  $("#mobile-search")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = e.target.q.value;
    e.target.q.value = "";
    closeMobileNav();
    submitSearch(q);
  });
  function closeMobileNav() {
    closeMenus();
    setHamburger(false);
  }

  // ------------------------------------------------------------------ router
  const routes = [];
  const route = (re, fn) => routes.push([re, fn]);
  let cleanup = [];
  const onLeave = (fn) => cleanup.push(fn);

  function go(href, { replace = false } = {}) {
    if (replace) history.replaceState({}, "", href);
    else history.pushState({}, "", href);
    render();
  }
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target === "_blank") return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || url.pathname.startsWith("/content/") || url.pathname.startsWith("/admin") || url.pathname.startsWith("/feed")) return;
    if (a.closest(".ins") && e.target.closest(".ins") && a.dataset.ins && a.closest(".ins-grid[data-quick]")) {
      // Quick view on gallery pages.
      e.preventDefault();
      const grid = a.closest(".ins-grid");
      const list = grid._items || [];
      const i = list.findIndex((x) => x.id === a.dataset.ins);
      if (i >= 0) return openLightbox(list, i);
    }
    e.preventDefault();
    closeMobileNav();
    if (url.pathname + url.search === location.pathname + location.search && url.hash) {
      document.getElementById(url.hash.slice(1))?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    go(url.pathname + url.search + url.hash);
  });
  window.addEventListener("popstate", render);

  let firstRender = true;
  async function render() {
    cleanup.forEach((fn) => {
      try {
        fn();
      } catch (_) {}
    });
    cleanup = [];
    closeLightbox();
    const path = decodeURIComponent(location.pathname).replace(/\/+$/, "") || "/";
    const params = new URLSearchParams(location.search);
    for (const [re, fn] of routes) {
      const m = path.match(re);
      if (m) {
        view.innerHTML = spinner();
        window.scrollTo({ top: 0, behavior: "instant" });
        try {
          await fn(m, params);
        } catch (err) {
          console.error(err);
          view.innerHTML = err.status === 404 ? notFound() : errorBox();
        }
        hydrate();
        if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
        else if (!firstRender) view.focus({ preventScroll: true });
        firstRender = false;
        return;
      }
    }
    view.innerHTML = notFound();
    track("404", path);
  }
  const notFound = () => (setTitle("Not found"), `<div class="wrap"><div class="empty" style="padding:100px 20px"><h1 style="font-size:22px;margin:0 0 6px">Nothing here</h1>That page doesn't exist, or the inscription hasn't been indexed yet.<br><br><a class="btn btn-brand" href="/" data-link>Back to the home page</a></div></div>`);
  const setTitle = (t) => (document.title = t ? `${t} · BSTY Ordinals` : "BSTY Ordinals · Inscriptions, BRC-20 and Runes on GlobalBoost-Y");

  // ------------------------------------------------------------------ pages: home
  route(/^\/$/, async () => {
    setTitle("");
    track("home");
    const [stats, show, latest, tokens, kb] = await Promise.all([
      api("/api/stats").catch(() => null),
      api("/api/showcase").catch(() => ({ items: [] })),
      api("/api/inscriptions?kind=visual&size=12").catch(() => ({ items: [] })),
      api("/api/ord/brc20/tickers", { ttl: 60000 }).catch(() => []),
      api("/api/kb", { ttl: 60000 }).catch(() => []),
    ]);
    STATS = stats;
    const s = stats || {};
    const items = show.items || [];
    const pick = (slugs) => slugs.map((sl) => kb.find((a) => a.slug === sl)).filter(Boolean);
    const learn = pick(["what-is-bsty-ordinals", "history-of-ordinals", "bsty-brc-20", "keeping-inscriptions-safe"]);
    view.innerHTML = `
    <section class="hero"><div class="stars"></div><div class="wrap">
      <div class="hero-grid">
        <div>
          <span class="eyebrow"><span class="dot"></span> Live on GlobalBoost-Y · block ${fmt(s.height)}</span>
          <h1><span class="grad">${esc(SITE.hero_title || "Digital artifacts on a blockchain built in 2014.")}</span></h1>
          <p class="lead">${esc(SITE.hero_subtitle || "")}</p>
          <form class="hero-search" id="hero-search" role="search">
            <input name="q" type="search" placeholder="Inscription number, ID, address, ticker or keyword" aria-label="Search inscriptions" autocomplete="off" enterkeyhint="search">
            <button class="btn btn-brand">Search</button>
          </form>
          <div class="hero-ctas">
            <a class="btn btn-blue" href="/inscriptions" data-link>Browse ${fmt(s.inscriptions)} inscriptions</a>
            <a class="btn" href="/tokens" data-link>BRC-20 tokens</a>
            <button class="btn" data-random>${icon("shuffle")}Surprise me</button>
          </div>
          <a class="hero-more" href="/learn/what-is-bsty-ordinals" data-link>New here? Start with the basics →</a>
        </div>
        <div class="showcase" id="showcase" aria-roledescription="carousel" aria-label="Most popular inscriptions">
          <div class="sc-glow"></div><div class="sc-stage"></div>
          <div class="sc-nav"><button class="sc-arrow" data-sc="-1" aria-label="Previous">‹</button><div class="sc-dots"></div><button class="sc-arrow" data-sc="1" aria-label="Next">›</button></div>
        </div>
      </div>
      <div class="statbar">
        <div class="stat"><div class="v">${fmt(s.inscriptions)}</div><div class="l">Inscriptions</div></div>
        <div class="stat"><div class="v">${fmt(s.tokens)}</div><div class="l">BRC-20 tokens</div></div>
        <div class="stat"><div class="v">${fmt(s.height)}</div><div class="l">Block height</div></div>
        <div class="stat"><div class="v">${s.runes_activation ? fmt(s.runes_activation.blocks_left) : "–"}</div><div class="l">Blocks until Runes</div></div>
      </div>
    </div></section>

    <section class="section"><div class="wrap">
      <div class="section-head"><div><h2>Latest inscriptions</h2><p>Freshly inscribed images, art and pages on BSTY.</p></div><a class="btn" href="/inscriptions" data-link>View all →</a></div>
      <div class="ins-grid six" data-quick id="latest-grid">${(latest.items || []).map((i) => insCard(i)).join("")}</div>
    </div></section>

    <section class="section"><div class="wrap split">
      <div class="panel tok-panel">
        <div class="section-head" style="margin-bottom:8px"><div><h2 style="font-size:20px">BRC-20 tokens</h2><p>Fungible tokens written as inscriptions.</p></div><a class="btn btn-sm" href="/tokens" data-link>All tokens</a></div>
        ${tokens.length ? tokens.slice(0, 5).map((t) => `<a class="list-row" href="/token/${esc(t.tick)}" data-link style="color:inherit;text-decoration:none">
          <span class="tick-badge"><span class="ava">${esc(L(t.tick, t.display).slice(0, 4))}</span>${esc(L(t.tick, t.display))}</span>
          <span class="row-progress"><span class="progress"><i style="width:${Math.min(100, t.progress * 100).toFixed(1)}%"></i></span><small class="muted">${(t.progress * 100).toFixed(1)}% minted</small></span>
          <span class="muted" style="text-align:right">${fmt(t.holders)} holders</span></a>`).join("") : `<div class="empty">No tokens yet.</div>`}
      </div>
      <div class="panel" id="daily-panel"><h2 style="font-size:20px;margin:0 0 4px">Inscription of the day</h2><p class="muted" style="margin:0 0 14px">A new pick from the chain every day.</p>
        ${show.daily ? `<a href="/inscription/${show.daily.number}" data-link class="ins daily-ins">${`<div class="thumb">${thumbInner(show.daily)}</div><div class="meta"><b>#${fmt(show.daily.number)}</b><span>${esc(show.daily.content_type)}</span></div>`}</a>` : `<div class="empty">Nothing yet.</div>`}
      </div>
    </div></section>

    <section class="section"><div class="wrap">
      <div class="panel runes-cta" style="display:grid;grid-template-columns:1fr auto;gap:24px;align-items:center;background:radial-gradient(500px 200px at 90% 0%, rgba(167,139,250,.18), transparent 70%), var(--panel)">
        <div><span class="badge purple">Coming to BSTY</span><h2 style="margin:10px 0 6px;font-size:24px">BSTY Runes activate at block ${fmt(625000)}</h2>
        <p class="muted" style="margin:0">Runes are a lighter way to make tokens. About ${s.runes_activation?.eta ? fmt(Math.max(0, Math.round((s.runes_activation.eta - Date.now() / 1000) / 86400))) + " days" : "a little while"} to go: ${s.runes_activation?.eta ? new Date(s.runes_activation.eta * 1000).toLocaleDateString("en-US", { dateStyle: "long" }) : ""}, estimated.</p></div>
        <a class="btn" href="/runes" data-link>Countdown and details →</a>
      </div>
    </div></section>

    <section class="section"><div class="wrap">
      <div class="section-head"><div><h2>Learn</h2><p>Everything about inscriptions, tokens and runes, in plain language.</p></div><a class="btn" href="/learn" data-link>Knowledge base →</a></div>
      <div class="eco-grid">${learn.map((a) => `<a class="eco" href="/learn/${a.slug}" data-link><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-book"/></svg></span><b>${esc(a.title)}</b><small>${esc(a.summary)}</small></a>`).join("")}</div>
    </div></section>

    <section class="section"><div class="wrap">
      <div class="section-head"><div><h2>The GlobalBoost ecosystem</h2><p>One blockchain. An ecosystem of utility.</p></div><a class="btn" href="https://globalboo.st/" target="_blank" rel="noopener">globalboo.st ↗</a></div>
      <div class="eco-grid">
        <a class="eco" href="https://scan.globalboo.st/" target="_blank" rel="noopener"><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-search"/></svg></span><b>BSTY Scan</b><small>Search every block, transaction, address and token.</small></a>
        <a class="eco" href="/wallet" data-link><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-wallet"/></svg></span><b>GlobalBoost Wallet</b><small>Send BSTY and inscribe on Windows, Android or in your browser.</small></a>
        <a class="eco" href="https://globalboo.st/inscribe/" target="_blank" rel="noopener"><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-pen"/></svg></span><b>Inscribe</b><small>Write your own art and files to the chain.</small></a>
        <a class="eco" href="https://globalboo.st/how-to-mine-globalboost-bsty/" target="_blank" rel="noopener"><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-pick"/></svg></span><b>Mine BSTY</b><small>Point your CPU at a pool. The guide shows each step.</small></a>
        <a class="eco" href="https://boostr.live/" target="_blank" rel="noopener"><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-video"/></svg></span><b>boostr.live</b><small>Video calls from a link. No download or account.</small></a>
        <a class="eco" href="https://fsnn.net/" target="_blank" rel="noopener"><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-play"/></svg></span><b>FSNN</b><small>Independent publishing and media.</small></a>
        <a class="eco" href="https://globalboo.st/network/" target="_blank" rel="noopener"><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-activity"/></svg></span><b>Live network</b><small>Price, hash rate, supply and history.</small></a>
        <a class="eco" href="https://globalboo.st/explorers/" target="_blank" rel="noopener"><span class="mi"><svg class="ic" aria-hidden="true"><use href="#i-list"/></svg></span><b>All explorers</b><small>XXplorer, Xplorer and the other public explorers.</small></a>
      </div>
    </div></section>`;
    $("#latest-grid")._items = latest.items || [];
    $("#hero-search").addEventListener("submit", (e) => {
      e.preventDefault();
      submitSearch(e.target.q.value);
    });
    suggest($("#hero-search"));
    mountShowcase($("#showcase"), items);
  });

  function mountShowcase(el, items) {
    const stage = $(".sc-stage", el);
    const dots = $(".sc-dots", el);
    if (!items.length) {
      stage.innerHTML = `<div class="empty" style="padding-top:150px">The showcase fills up as inscriptions get indexed.</div>`;
      $(".sc-nav", el).hidden = true;
      return;
    }
    stage.innerHTML = items
      .map(
        (ins, i) => `<div class="sc-card" data-i="${i}" role="link" tabindex="${i ? -1 : 0}" aria-label="Inscription ${ins.number}, ${esc(KIND_LABEL[ins.kind] || ins.kind)}">
        <div class="media">${thumbInner(ins, { live: true })}</div>
        <div class="cap"><div><b>#${fmt(ins.number)}</b><small>${esc(KIND_LABEL[ins.kind] || ins.kind)} · block ${fmt(ins.height)}</small></div>
        ${ins.reason === "featured" ? `<span class="badge gold">Featured</span>` : ins.reason === "popular" ? `<span class="badge red">Popular</span>` : `<span class="badge">New</span>`}</div></div>`
      )
      .join("");
    dots.innerHTML = items.map((_, i) => `<button aria-label="Show ${i + 1} of ${items.length}" data-dot="${i}" tabindex="-1"></button>`).join("");
    $(".sc-nav", el).insertAdjacentHTML("beforeend", `<button class="sc-arrow sc-pause" data-pause aria-label="Pause the showcase" aria-pressed="false">❚❚</button>`);
    $$("img", stage).forEach((img, i) => {
      img.loading = "eager";
      if (i < 3) img.fetchPriority = "high";
    });
    const cards = $$(".sc-card", stage);
    let cur = 0;
    const n = items.length;
    function layout() {
      cards.forEach((c, i) => {
        let d = i - cur;
        if (d > n / 2) d -= n;
        if (d < -n / 2) d += n;
        const ad = Math.abs(d);
        const x = d * 150;
        const z = -ad * 190;
        const ry = d * -28;
        c.style.transform = `translateX(${x}px) translateZ(${z}px) rotateY(${ry}deg)`;
        c.style.opacity = ad > 3 ? 0 : 1 - ad * 0.18;
        c.style.zIndex = 100 - ad;
        c.style.filter = ad ? `brightness(${1 - ad * 0.2})` : "none";
        c.style.pointerEvents = ad > 3 ? "none" : "auto";
        c.classList.toggle("center", d === 0);
        c.tabIndex = d === 0 ? 0 : -1;
        c.setAttribute("aria-hidden", String(ad > 0));
        const media = $("[data-src]", c);
        if (media && ad <= 2) {
          media.src = media.dataset.src;
          delete media.dataset.src;
        }
      });
      $$("button", dots).forEach((b, i) => (b.classList.toggle("on", i === cur), b.toggleAttribute("aria-current", i === cur)));
    }
    const step = (k) => {
      cur = (cur + k + n) % n;
      layout();
    };
    // Auto-advance, except for people who asked for less motion, while hovered or focused,
    // or after the pause button.
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let stopped = reduced;
    let timer = null;
    const pause = () => (clearInterval(timer), (timer = null));
    const resume = () => {
      pause();
      if (!stopped) timer = setInterval(() => step(1), 4200);
    };
    const pauseBtn = $("[data-pause]", el);
    const syncPause = () => {
      pauseBtn.textContent = stopped ? "▶" : "❚❚";
      pauseBtn.setAttribute("aria-label", stopped ? "Play the showcase" : "Pause the showcase");
      pauseBtn.setAttribute("aria-pressed", String(stopped));
    };
    syncPause();
    resume();
    el.addEventListener("mouseenter", pause);
    el.addEventListener("mouseleave", resume);
    el.addEventListener("focusin", pause);
    el.addEventListener("focusout", (e) => !el.contains(e.relatedTarget) && resume());
    el.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") (e.preventDefault(), step(e.key === "ArrowRight" ? 1 : -1), $(".sc-card.center", el)?.focus());
      if (e.key === "Enter" && e.target.classList.contains("sc-card")) go(`/inscription/${items[cur].number}`);
    });
    onLeave(pause);
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-pause]")) {
        stopped = !stopped;
        syncPause();
        return stopped ? pause() : null;
      }
      const a = e.target.closest("[data-sc]");
      if (a) return step(Number(a.dataset.sc));
      const d = e.target.closest("[data-dot]");
      if (d) {
        cur = Number(d.dataset.dot);
        return layout();
      }
      const c = e.target.closest(".sc-card");
      if (c) {
        const i = Number(c.dataset.i);
        if (i === cur) go(`/inscription/${items[i].number}`);
        else {
          cur = i;
          layout();
        }
      }
    });
    let x0 = null;
    el.addEventListener("touchstart", (e) => (x0 = e.touches[0].clientX), { passive: true });
    el.addEventListener("touchend", (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0;
      if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
      x0 = null;
    });
    layout();
  }

  // ------------------------------------------------------------------ pages: inscriptions gallery
  route(/^\/inscriptions$/, async (_, params) => {
    setTitle("Inscriptions");
    track("inscriptions");
    const stats = STATS || (await api("/api/stats").catch(() => ({ kinds: {} })));
    const kinds = stats.kinds || {};
    const state = { kind: params.get("kind") || "", sort: params.get("sort") || "newest", q: params.get("q") || "", below: /^\d+$/.test(params.get("below")) ? params.get("below") : "", days: /^\d+$/.test(params.get("days")) ? params.get("days") : "", page: 0, items: [] };
    const all = Object.values(kinds).reduce((a, b) => a + b, 0);
    const chip = (k, label, n) => `<button class="chip${state.kind === k ? " on" : ""}" data-kind="${k}" aria-pressed="${state.kind === k}">${label}${n != null ? `<span class="n">${fmt(n)}</span>` : ""}</button>`;
    view.innerHTML = `<div class="wrap">
      <div class="page-head"><h1>Inscriptions</h1><p>Every digital artifact inscribed on GlobalBoost-Y, newest first. Click one for a quick look.</p></div>
      <div class="toolbar">
        <div class="chips" id="kind-chips">${chip("", "All", all)}${chip("visual", "Art & images", (kinds.image || 0) + (kinds.svg || 0) + (kinds.html || 0) + (kinds.video || 0))}${chip("image", "Images", kinds.image)}${chip("text", "Text", kinds.text)}${chip("brc20", "BRC-20", kinds.brc20)}${chip("html", "HTML", kinds.html)}${chip("video", "Video", kinds.video)}${chip("svg", "SVG", kinds.svg)}${kinds.audio ? chip("audio", "Audio", kinds.audio) : ""}${chip("pdf", "PDF", kinds.pdf)}${chip("other", "Other", kinds.other)}</div>
        <div class="right">
          <button class="btn btn-sm" data-random>${icon("shuffle")}Surprise me</button>
          <input class="input" id="gq" type="search" aria-label="Filter inscriptions by text" placeholder="Filter by text…" value="${esc(state.q)}" style="width:180px">
          <select id="gbelow" aria-label="Inscription number"><option value="">Any number</option>${[100, 1000, 10000, 100000].filter((n) => n < all || String(n) === state.below).map((n) => `<option value="${n}">First ${fmt(n)}</option>`).join("")}</select>
          <select id="gdays" aria-label="Inscribed"><option value="">Any time</option><option value="1">Last 24 hours</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="365">Last year</option></select>
          <select id="gsort" aria-label="Sort"><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="largest">Largest</option><option value="smallest">Smallest</option></select>
        </div>
      </div>
      <p class="count" id="gcount"></p>
      <div class="ins-grid" id="grid" data-quick></div>
      <div class="loadmore"><button class="btn" id="more" hidden>Load more</button></div>
    </div>`;
    $("#gsort").value = state.sort;
    for (const k of ["below", "days"]) {
      const sel = $(`#g${k}`);
      sel.value = state[k];
      if (sel.selectedIndex < 0) sel.value = state[k] = "";
      sel.addEventListener("change", () => {
        state[k] = sel.value;
        sync();
        load(true);
      });
    }
    const grid = $("#grid");
    async function load(reset) {
      if (reset) {
        state.page = 0;
        state.items = [];
        grid.innerHTML = "";
      }
      $("#more").hidden = true;
      const qs = new URLSearchParams({ kind: state.kind, sort: state.sort, q: state.q, below: state.below, days: state.days, page: state.page, size: 48 });
      const data = await api(`/api/inscriptions?${qs}`);
      state.items.push(...data.items);
      grid._items = state.items;
      grid.insertAdjacentHTML("beforeend", data.items.map((i) => insCard(i)).join(""));
      hydrate(grid);
      $("#gcount").textContent = `${fmt(data.total)} inscriptions`;
      $("#more").hidden = !data.more;
      if (!data.total) grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><b>No inscriptions match</b>Try another filter.</div>`;
    }
    const sync = () => {
      const qs = new URLSearchParams();
      if (state.kind) qs.set("kind", state.kind);
      if (state.sort !== "newest") qs.set("sort", state.sort);
      if (state.q) qs.set("q", state.q);
      if (state.below) qs.set("below", state.below);
      if (state.days) qs.set("days", state.days);
      history.replaceState({}, "", `/inscriptions${qs.toString() ? "?" + qs : ""}`);
    };
    $("#kind-chips").addEventListener("click", (e) => {
      const c = e.target.closest("[data-kind]");
      if (!c) return;
      state.kind = c.dataset.kind;
      $$(".chip", $("#kind-chips")).forEach((x) => (x.classList.toggle("on", x === c), x.setAttribute("aria-pressed", String(x === c))));
      sync();
      load(true);
    });
    $("#gsort").addEventListener("change", (e) => {
      state.sort = e.target.value;
      sync();
      load(true);
    });
    let t;
    $("#gq").addEventListener("input", (e) => {
      clearTimeout(t);
      t = setTimeout(() => {
        state.q = e.target.value.trim();
        sync();
        load(true);
      }, 300);
    });
    $("#more").addEventListener("click", () => {
      state.page++;
      load(false);
    });
    const io = new IntersectionObserver((en) => en[0].isIntersecting && !$("#more").hidden && $("#more").click(), { rootMargin: "600px" });
    io.observe($("#more"));
    onLeave(() => io.disconnect());
    await load(true);
  });

  // ------------------------------------------------------------------ pages: inscription detail
  // What sets an inscription apart: how early it is, its family, and the charms the indexer gives it.
  const CHARMS = {
    coin: "Sits on the first sat of a whole coin", uncommon: "Sits on the first sat of a block", rare: "Sits on the first sat of a difficulty period",
    epic: "Sits on the first sat of a halving epoch", legendary: "Sits on the first sat of a cycle", mythic: "Sits on the very first sat",
    nineball: "Sits on a sat mined in block 9", palindrome: "Its sat number reads the same both ways", reinscription: "Made on a sat that already held an inscription",
    cursed: "Made in a way early indexers didn't count", vindicated: "Would have been cursed, but is now counted normally",
    unbound: "Isn't attached to any sat", lost: "Its sat was lost to fees", burned: "Sent to an output nobody can spend",
  };
  function traits(ins, detail) {
    const out = [];
    const club = [100, 1000, 10000].find((n) => ins.number >= 0 && ins.number < n);
    if (club) out.push([`First ${fmt(club)}`, `One of the first ${fmt(club)} inscriptions on BSTY`, "gold", `/inscriptions?below=${club}&sort=oldest`]);
    if (detail.parents?.length) out.push(["Has a parent", "Made by the owner of its parent inscription, which proves where it comes from", "green"]);
    if (detail.child_count) out.push(["Parent", `${fmt(detail.child_count)} inscriptions were made from this one`, "green"]);
    (detail.charms || []).forEach((c) => out.push([c[0].toUpperCase() + c.slice(1), CHARMS[c] || "A charm given by the indexer", "purple"]));
    if (!out.length) return "";
    return `<h2 class="side-h">Traits</h2><ul class="traits">${out.map(([l, why, cls, href]) => `<li><span class="badge ${cls}">${esc(l)}</span><span>${esc(why)}${href ? ` · <a href="${href}" data-link>See them</a>` : ""}</span></li>`).join("")}</ul>`;
  }
  route(/^\/inscription\/([^/]+)$/, async (m) => {
    const key = m[1];
    const [ins, detail] = await Promise.all([api(`/api/inscription?id=${encodeURIComponent(key)}`), ord(`/inscription/${encodeURIComponent(key)}`, { ttl: 60000 })]);
    setTitle(`Inscription #${fmt(ins.number)}`);
    track("inscription", ins.id);
    const txid = ins.id.slice(0, 64);
    const [output] = (detail.satpoint || "").split(":").length ? [detail.satpoint.split(":").slice(0, 2).join(":")] : [""];
    const tokenLink = ins.brc20 ? `<a href="/token/${esc(ins.brc20.tick)}" data-link>${esc(L(ins.brc20.tick))}</a>` : "";
    const shareText = encodeURIComponent(`Inscription #${ins.number} on BSTY Ordinals`);
    const shareUrl = encodeURIComponent(`${location.origin}/inscription/${ins.number}`);
    view.innerHTML = `<div class="wrap">
      <div class="page-head" style="padding-bottom:16px">
        <div class="crumbs"><a href="/inscriptions" data-link>Inscriptions</a> / #${fmt(ins.number)}</div>
        <div class="detail-title"><h1>Inscription #${fmt(ins.number)}</h1><span class="badge">${esc(KIND_LABEL[ins.kind] || ins.kind)}</span>${ins.brc20 ? `<span class="badge gold">BRC-20 ${esc(ins.brc20.op)}</span>` : ""}</div>
        <p class="muted">Inscribed ${date(ins.timestamp)}${Date.now() / 1000 - ins.timestamp < 2592000 ? ` (${ago(ins.timestamp)})` : ""} at block <a href="/block/${ins.height}" data-link>${fmt(ins.height)}</a>${ins.views ? ` · ${fmt(ins.views)} views` : ""}</p>
      </div>
      <div class="detail">
        <div>
          <div class="viewer" id="viewer">${spinner()}</div>
          <div class="viewer-tools">
            ${saveBtn(ins)}
            <a class="btn btn-sm" href="/content/${ins.id}" target="_blank" rel="noopener">Raw content ↗</a>
            ${ins.kind === "html" ? `<a class="btn btn-sm" href="/preview/${ins.id}" target="_blank" rel="noopener">Full screen ↗</a>` : ""}
            <button class="btn btn-sm" data-copy="${location.origin}/inscription/${ins.number}">Copy link</button>
            <a class="btn btn-sm" href="https://x.com/intent/post?text=${shareText}&url=${shareUrl}" target="_blank" rel="noopener">Share on X</a>
          </div>
          <div class="pager">
            ${detail.previous ? `<a class="btn" href="/inscription/${detail.number - 1}" data-link>← #${fmt(detail.number - 1)}</a>` : ""}
            ${detail.next ? `<a class="btn" href="/inscription/${detail.number + 1}" data-link>#${fmt(detail.number + 1)} →</a>` : ""}
          </div>
        </div>
        <aside>
          ${ins.brc20 ? `<div class="callout-box gold"><b>BRC-20 ${esc(ins.brc20.op)}</b> for the ${tokenLink} token. <a href="/token/${esc(ins.brc20.tick)}" data-link>See the token's supply, holders and activity →</a></div>` : ""}
          <div class="panel" style="padding:6px 20px">
          <dl class="facts">
            <dt>Number</dt><dd>${fmt(ins.number)}</dd>
            <dt>ID</dt><dd class="mono">${short(ins.id, 14, 10)} ${copyBtn(ins.id)}</dd>
            <dt>Owner</dt><dd class="mono">${detail.address ? `<a href="/address/${esc(detail.address)}" data-link>${short(detail.address, 12, 8)}</a> ${copyBtn(detail.address)}` : "Unknown"}</dd>
            <dt>Content</dt><dd>${esc(ins.content_type)}</dd>
            <dt>Size</dt><dd>${bytes(ins.content_length)}</dd>
            <dt>Block</dt><dd><a href="/block/${ins.height}" data-link>${fmt(ins.height)}</a></dd>
            <dt>Time</dt><dd>${date(ins.timestamp)}</dd>
            <dt>Fee</dt><dd>${fmt(detail.fee)} sats</dd>
            <dt>Value</dt><dd>${bsty(detail.value)}</dd>
            <dt>Reveal tx</dt><dd class="mono">${short(txid, 12, 8)} ${copyBtn(txid)}</dd>
            <dt>Location</dt><dd class="mono">${short(output, 12, 10)} ${copyBtn(detail.satpoint || "")}</dd>
            ${detail.parents?.length ? `<dt>Parents</dt><dd>${detail.parents.map((p) => `<a href="/inscription/${p}" data-link class="mono">${short(p, 8, 6)}</a>`).join(" ")}</dd>` : ""}
            ${detail.child_count ? `<dt>Children</dt><dd>${fmt(detail.child_count)}</dd>` : ""}
            ${detail.metaprotocol ? `<dt>Metaprotocol</dt><dd>${esc(detail.metaprotocol)}</dd>` : ""}
          </dl></div>
          ${traits(ins, detail)}
          ${detail.children?.length ? `<h3 style="margin:22px 0 10px;font-size:16px">Children</h3><div class="ins-grid" id="children"></div>` : ""}
          <p class="dim" style="font-size:13px;margin-top:16px">Inscriptions live on individual BSTY sats. To keep this one, don't spend the output it sits in by accident. <a href="/learn/keeping-inscriptions-safe" data-link>How to keep inscriptions safe →</a></p>
        </aside>
      </div>
      <section class="section" id="same-block" style="padding-top:24px" hidden><div class="section-head"><h2>More from block ${fmt(ins.height)}</h2><a class="btn" href="/block/${ins.height}" data-link>View block →</a></div><div class="ins-grid six"></div></section></div>`;
    api(`/api/inscriptions?height=${ins.height}&size=13`).then((d) => {
      const box = $("#same-block");
      const more = d.items.filter((x) => x.id !== ins.id && !x.hidden).slice(0, 6);
      if (!box || !more.length || !location.pathname.endsWith(`/${key}`)) return;
      $(".ins-grid", box).innerHTML = more.map((x) => insCard(x)).join("");
      box.hidden = false;
      hydrate(box);
    }).catch(() => {});
    $("#viewer").innerHTML = await fullViewer(ins);
    if (detail.children?.length) {
      const kids = await api(`/api/inscriptions?ids=${detail.children.slice(0, 24).join(",")}&size=24`);
      $("#children").innerHTML = kids.items.map((k) => insCard(k)).join("");
      hydrate($("#children"));
    }
  });

  // ------------------------------------------------------------------ pages: saved
  route(/^\/saved$/, async () => {
    setTitle("Saved inscriptions");
    track("saved");
    readSaved();
    const ids = [...savedIds];
    const data = ids.length ? await api(`/api/inscriptions?ids=${ids.join(",")}&size=${SAVED_MAX}`) : { items: [] };
    const items = data.items.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>Saved inscriptions</h1><p>Your bookmarks, newest first. They stay in this browser, so they won't show on your other devices.</p></div>
      ${items.length ? `<p class="count">${fmt(items.length)} saved</p><div class="ins-grid" id="saved-grid" data-quick>${items.map((i) => insCard(i)).join("")}</div>` : `<div class="empty card">${icon("bookmark")}<b>Nothing saved yet</b>Open any inscription and choose Save to keep it here.<br><br><a class="btn btn-brand" href="/inscriptions" data-link>Browse inscriptions</a></div>`}</div>`;
    if ($("#saved-grid")) $("#saved-grid")._items = items;
  });

  // ------------------------------------------------------------------ pages: popular
  route(/^\/popular$/, async (_, params) => {
    setTitle("Most viewed");
    track("popular");
    const days = params.get("days") || "7";
    const data = await api(`/api/popular?days=${days}&limit=48`);
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>Most viewed</h1><p>The inscriptions visitors look at most on this site.</p></div>
      <div class="toolbar"><div class="chips">${[["1", "24 hours"], ["7", "7 days"], ["30", "30 days"], ["365", "Year"]].map(([d, l]) => `<a class="chip${d === days ? " on" : ""}" href="/popular?days=${d}" data-link>${l}</a>`).join("")}</div></div>
      ${data.items.length ? `<div class="ins-grid lg" id="pop" data-quick>${data.items.map((i) => insCard(i, { views: true })).join("")}</div>` : `<div class="empty"><b>No views counted yet</b>As people browse, the most viewed inscriptions show up here. Meanwhile, <a href="/inscriptions" data-link>browse all inscriptions</a>.</div>`}</div>`;
    if ($("#pop")) $("#pop")._items = data.items;
  });

  // ------------------------------------------------------------------ pages: live
  route(/^\/live$/, async () => {
    setTitle("Live feed");
    track("live");
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>Live feed <span class="livepill" style="vertical-align:middle;margin-left:8px">Live</span></h1><p>New inscriptions and token activity appear here as blocks arrive. This page refreshes itself.</p></div>
      <div class="split"><div><div class="section-head"><h2 style="font-size:20px">Newest inscriptions</h2><span class="muted" id="live-h"></span></div><div class="ins-grid" id="live-grid" data-quick></div></div>
      <div class="panel"><h2 style="font-size:20px;margin:0 0 10px">BRC-20 activity</h2><div class="event-list" id="live-ev"></div></div></div></div>`;
    let lastTop = null;
    async function tick() {
      const [list, ev, stats] = await Promise.all([api("/api/inscriptions?size=24", { fresh: true }), api("/api/ord/brc20/events?limit=25", { fresh: true }).catch(() => []), api("/api/stats", { fresh: true }).catch(() => null)]);
      if (stats) $("#live-h").textContent = `Block ${fmt(stats.height)}`;
      const top = list.items[0]?.id;
      if (top !== lastTop) {
        if (lastTop) toast("New inscriptions arrived");
        lastTop = top;
        $("#live-grid").innerHTML = list.items.map((i) => insCard(i)).join("");
        $("#live-grid")._items = list.items;
        hydrate($("#live-grid"));
      }
      $("#live-ev").innerHTML = ev.length ? ev.map(eventRow).join("") : `<div class="empty">No token activity yet.</div>`;
    }
    await tick();
    const t = setInterval(() => tick().catch(() => {}), 20000);
    onLeave(() => clearInterval(t));
  });

  // ------------------------------------------------------------------ pages: tokens
  route(/^\/tokens$/, async () => {
    setTitle("BRC-20 tokens");
    track("tokens");
    const toks = await api("/api/ord/brc20/tickers", { ttl: 30000 });
    const COLS = [["tick", "Token", ""], ["progress", "Minted", ""], ["max", "Supply", "num"], ["limit", "Mint limit", "num hide-sm"], ["holders", "Holders", "num"], ["mints", "Mints", "num hide-sm"], ["deploy_height", "Deployed", "num hide-sm"]];
    const state = { q: "", show: "", sort: "holders", dir: -1 };
    const inState = (t, k) => !k || (k === "done") === t.progress >= 1;
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>BRC-20 tokens</h1><p>Fungible tokens deployed and minted as inscriptions on BSTY. BSTY accepts tickers of 1 to 4 characters and the <code>amt</code> supply field used by the first BSTY tokens. <a href="/learn/bsty-brc-20" data-link>Read the rules →</a></p></div>
      <div class="kpis" style="margin-bottom:24px">
        <div class="kpi"><div class="v">${fmt(toks.length)}</div><div class="l">Tokens</div></div>
        <div class="kpi"><div class="v">${fmt(toks.reduce((a, t) => a + t.mints, 0))}</div><div class="l">Mints</div></div>
        <div class="kpi"><div class="v">${fmt(toks.reduce((a, t) => a + t.holders, 0))}</div><div class="l">Holder balances</div></div>
      </div>
      <div class="toolbar">
        <div class="chips" id="tok-chips">${[["", "All"], ["minting", "Minting"], ["done", "Fully minted"]].map(([k, l]) => `<button class="chip${k ? "" : " on"}" data-state="${k}" aria-pressed="${!k}">${l}<span class="n">${fmt(toks.filter((t) => inState(t, k)).length)}</span></button>`).join("")}</div>
        <div class="right"><input class="input" id="tok-q" type="search" aria-label="Find a token by ticker" placeholder="Find a ticker…" autocomplete="off"></div>
      </div>
      <div class="card" style="overflow-x:auto"><table class="tok-table"><thead><tr>${COLS.map(([k, l, cls]) => `<th class="${cls}" data-col="${k}"><button class="th-sort" data-sort="${k}">${l}<i></i></button></th>`).join("")}</tr></thead><tbody id="tok-body"></tbody></table></div>
      <p class="sr-only" id="tok-status" role="status"></p></div>`;
    const draw = () => {
      const q = state.q.toLowerCase();
      const val = (t) => (state.sort === "tick" ? L(t.tick, t.display).toLowerCase() : Number(t[state.sort]));
      const list = toks
        .filter((t) => inState(t, state.show) && (!q || t.tick.toLowerCase().includes(q) || L(t.tick, t.display).toLowerCase().includes(q)))
        .sort((a, b) => {
          const x = val(a), y = val(b);
          return (x < y ? -1 : x > y ? 1 : 0) * state.dir || b.mints - a.mints;
        });
      $("#tok-body").innerHTML = list.map((t) => `<tr class="row" data-href="/token/${esc(t.tick)}">
        <td><a class="tick-badge" href="/token/${esc(t.tick)}" data-link><span class="ava">${esc(L(t.tick, t.display).slice(0, 4))}</span>${esc(L(t.tick, t.display))}</a>${onChainNote(t.tick)}</td>
        <td><div class="progress"><i style="width:${Math.min(100, t.progress * 100).toFixed(2)}%"></i></div><small class="muted">${(t.progress * 100).toFixed(2)}%</small></td>
        <td class="num">${fmt(t.max)}</td><td class="num hide-sm">${fmt(t.limit)}</td><td class="num">${fmt(t.holders)}</td><td class="num hide-sm">${fmt(t.mints)}</td>
        <td class="num hide-sm"><a href="/block/${t.deploy_height}" data-link>${fmt(t.deploy_height)}</a></td></tr>`).join("") || `<tr><td colspan="7"><div class="empty">${toks.length ? "No tokens match." : "No tokens yet."}</div></td></tr>`;
      $$("th[data-col]", view).forEach((th) => {
        if (th.dataset.col === state.sort) th.setAttribute("aria-sort", state.dir > 0 ? "ascending" : "descending");
        else th.removeAttribute("aria-sort");
      });
      $("#tok-status").textContent = `${list.length} tokens shown`;
    };
    draw();
    $("#tok-q").addEventListener("input", (e) => {
      state.q = e.target.value.trim();
      draw();
    });
    $("#tok-chips").addEventListener("click", (e) => {
      const c = e.target.closest("[data-state]");
      if (!c) return;
      state.show = c.dataset.state;
      $$(".chip", $("#tok-chips")).forEach((x) => (x.classList.toggle("on", x === c), x.setAttribute("aria-pressed", String(x === c))));
      draw();
    });
    $(".tok-table thead", view).addEventListener("click", (e) => {
      const b = e.target.closest("[data-sort]");
      if (!b) return;
      // Names start A to Z, figures start with the largest; a second click reverses.
      state.dir = state.sort === b.dataset.sort ? -state.dir : b.dataset.sort === "tick" ? 1 : -1;
      state.sort = b.dataset.sort;
      draw();
    });
    $("#tok-body").addEventListener("click", (e) => {
      const tr = e.target.closest("tr.row");
      if (tr && !e.target.closest("a")) go(tr.dataset.href);
    });
  });

  const eventRow = (e) => {
    const label = { deploy: "Deploy", mint: "Mint", "inscribe-transfer": "Inscribe transfer", transfer: "Transfer", burn: "Burn", return: "Returned" }[e.kind] || e.kind;
    const cls = { deploy: "gold", mint: "", transfer: "purple", "inscribe-transfer": "purple", burn: "red", return: "green" }[e.kind] || "";
    const who = e.kind === "transfer" ? `${short(e.from, 8, 6)} → ${short(e.to, 8, 6)}` : short(e.to || e.from, 10, 8);
    return `<div class="event"><span><span class="badge ${cls}">${esc(label)}</span></span>
      <span><a href="/token/${esc(e.tick)}" data-link><b>${esc(L(e.tick))}</b></a> · <a class="who" href="/inscription/${esc(e.inscription)}" data-link>${esc(who)}</a></span>
      <span class="muted"><a href="/block/${e.height}" data-link>block ${fmt(e.height)}</a></span></div>`;
  };

  route(/^\/token\/([^/]+)$/, async (m, params) => {
    let tick = m[1].toLowerCase();
    let t;
    try {
      t = await ord(`/brc20/ticker/${encodeURIComponent(tick)}`, { ttl: 30000 });
    } catch (err) {
      // /token/bsty: find the on-chain ticker whose label matches.
      const real = Object.entries(SITE.labels || {}).find(([, label]) => label.toLowerCase() === tick);
      if (!real) throw err;
      return go(`/token/${real[0]}${location.search}`, { replace: true });
    }
    const name = L(t.tick, t.display);
    setTitle(`${name} token`);
    track("token", t.tick);
    const tab = params.get("tab") || "holders";
    const pct = (t.progress * 100).toFixed(2);
    const mintJson = JSON.stringify({ p: "brc-20", op: "mint", tick: t.display, amt: t.limit });
    view.innerHTML = `<div class="wrap">
      <div class="page-head">
        <div class="crumbs"><a href="/tokens" data-link>BRC-20 tokens</a> / ${esc(name)}</div>
        <div class="detail-title"><span class="tick-badge"><span class="ava" style="width:52px;height:52px;font-size:16px;border-radius:14px">${esc(name.slice(0, 4))}</span></span><h1>${esc(name)}</h1><span class="badge">BRC-20</span>${onChainNote(t.tick)}${t.progress >= 1 ? `<span class="badge green">Fully minted</span>` : `<span class="badge red">Minting</span>`}</div>
        <p>Deployed at block <a href="/block/${t.deploy_height}" data-link>${fmt(t.deploy_height)}</a> on ${date(t.deploy_timestamp)} by <a class="mono" href="/address/${esc(t.deployer)}" data-link>${short(t.deployer, 10, 8)}</a>.</p>
      </div>
      <div class="panel" style="margin-bottom:18px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px"><b>${fmt(t.minted)} of ${fmt(t.max)} minted</b><b>${pct}%</b></div><div class="progress progress-lg"><i style="width:${Math.min(100, pct)}%"></i></div></div>
      <div class="kpis">
        <div class="kpi"><div class="v">${fmt(t.max)}</div><div class="l">Max supply</div></div>
        <div class="kpi"><div class="v">${fmt(t.limit)}</div><div class="l">Limit per mint</div></div>
        <div class="kpi"><div class="v">${fmt(t.holders)}</div><div class="l">Holders</div></div>
        <div class="kpi"><div class="v">${fmt(t.mints)}</div><div class="l">Mints</div></div>
        <div class="kpi"><div class="v">${t.decimals}</div><div class="l">Decimals</div></div>
        <div class="kpi"><div class="v">${fmt(t.burned)}</div><div class="l">Burned</div></div>
      </div>
      <div class="tabs" role="tablist" aria-label="Token details">${[["holders", "Holders"], ["activity", "Activity"], ["inscriptions", "Inscriptions"], ["mint", "How to mint"]].map(([k, l]) => `<button class="tab${k === tab ? " on" : ""}" data-tab="${k}" role="tab" id="tab-${k}" aria-controls="tabbody" aria-selected="${k === tab}" tabindex="${k === tab ? 0 : -1}">${l}</button>`).join("")}</div>
      <div id="tabbody" role="tabpanel" tabindex="0">${spinner()}</div></div>`;
    let seq = 0;
    async function show(k) {
      const my = ++seq;
      $$(".tab", view).forEach((b) => {
        const on = b.dataset.tab === k;
        b.classList.toggle("on", on);
        b.setAttribute("aria-selected", String(on));
        b.tabIndex = on ? 0 : -1;
      });
      $("#tabbody").setAttribute("aria-labelledby", `tab-${k}`);
      try {
        await showTab(k, my);
      } catch (_) {
        if (my === seq) $("#tabbody").innerHTML = `<div class="empty">Couldn't load this tab. <button class="btn btn-sm" data-tab="${k}">Try again</button></div>`;
      }
    }
    async function showTab(k, my) {
      const stale = () => my !== seq;
      history.replaceState({}, "", `/token/${t.tick}${k === "holders" ? "" : "?tab=" + k}`);
      const body = $("#tabbody");
      body.innerHTML = spinner();
      if (k === "holders") {
        const hs = await ord(`/brc20/ticker/${encodeURIComponent(t.tick)}/holders`, { ttl: 30000 });
        if (stale()) return;
        const max = Number(t.minted) || 1;
        let shown = 0;
        const row = (h, i) => `<tr><td class="dim">${i + 1}</td><td><a class="addr" href="/address/${esc(h.owner)}" data-link>${esc(short(h.owner, 14, 10))}</a></td><td class="num">${fmt(h.total)}</td><td class="num hide-sm">${fmt(h.transferable)}</td><td class="num">${((Number(h.total) / max) * 100).toFixed(2)}%</td></tr>`;
        body.innerHTML = `<div class="card" style="overflow-x:auto"><table class="tok-table"><thead><tr><th>#</th><th>Address</th><th class="num">Balance</th><th class="num hide-sm">Transferable</th><th class="num">Share</th></tr></thead><tbody id="holders-body">
          ${hs.length ? "" : `<tr><td colspan="5"><div class="empty">No holders.</div></td></tr>`}
          </tbody></table></div><div class="loadmore"><button class="btn" id="more-holders" hidden></button></div>`;
        const more = () => {
          const next = hs.slice(shown, shown + 50);
          $("#holders-body").insertAdjacentHTML("beforeend", next.map((h, i) => row(h, shown + i)).join(""));
          shown += next.length;
          const btn = $("#more-holders");
          btn.hidden = shown >= hs.length;
          btn.textContent = `Show more (${fmt(hs.length - shown)} left)`;
        };
        $("#more-holders").addEventListener("click", more);
        more();
      } else if (k === "activity") {
        const ev = await ord(`/brc20/events?tick=${encodeURIComponent(t.tick)}&limit=200`, { ttl: 20000 });
        if (stale()) return;
        body.innerHTML = `<div class="panel"><div class="event-list">${ev.map(eventRow).join("") || `<div class="empty">No activity yet.</div>`}</div></div>`;
      } else if (k === "inscriptions") {
        const list = await api(`/api/inscriptions?tick=${encodeURIComponent(t.tick)}&size=96`);
        if (stale()) return;
        body.innerHTML = `<p class="count">${fmt(list.total)} inscriptions mention ${esc(name)}${name !== t.display ? ` (ticker <code>${esc(t.display)}</code> on chain)` : ""} (deploys, mints and transfers, valid or not).</p><div class="ins-grid" data-quick id="tok-grid">${list.items.map((i) => insCard(i)).join("")}</div>`;
        $("#tok-grid")._items = list.items;
      } else {
        body.innerHTML = `<div class="grid-2"><div class="panel prose" style="max-width:none">
          <h3 style="margin-top:0">Mint ${esc(name)}</h3>${name !== t.display ? `<p class="muted">On chain, ${esc(name)} is the BRC-20 ticker <code>${esc(t.display)}</code>, so mints and transfers must use <code>"tick":"${esc(t.display)}"</code>.</p>` : ""}
          ${t.progress >= 1 ? `<p><b>${esc(name)} is fully minted.</b> New mints are no longer valid. You can still receive it from holders.</p>` : `<p>A mint is a text inscription with this exact content. Inscribe it to a BSTY taproot address you control; the tokens go to whoever receives the inscription.</p>`}
          <pre><code>${esc(mintJson)}</code></pre>
          <p><button class="btn btn-sm" data-copy='${esc(mintJson)}'>Copy mint text</button></p>
          <ul><li>Each mint may be up to <b>${fmt(t.limit)}</b> ${esc(name)}.</li><li>Use content type <code>text/plain;charset=utf-8</code>.</li><li>Mints after the supply runs out are invalid; the last one is cut to what's left.</li></ul>
        </div><div class="panel prose" style="max-width:none"><h3 style="margin-top:0">Transfer ${esc(name)}</h3>
          <p>Transfers take two steps. First inscribe a transfer to your own address. That locks the amount. Then send that inscription to the recipient. The amount moves on its first send only.</p>
          <pre><code>${esc(JSON.stringify({ p: "brc-20", op: "transfer", tick: t.display, amt: "1000" }))}</code></pre>
          <p>Inscribing straight from this site is coming. Until then, use any tool that can inscribe on BSTY. <a href="/learn/bsty-brc-20" data-link>Full BSTY BRC-20 rules →</a></p></div></div>`;
      }
      hydrate(body);
    }
    const tabClick = (e) => {
      const b = e.target.closest("[data-tab]");
      if (b) show(b.dataset.tab);
    };
    view.addEventListener("click", tabClick);
    onLeave(() => view.removeEventListener("click", tabClick));
    $(".tabs", view).addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      const tabs = $$(".tab", view);
      const i = tabs.indexOf(document.activeElement);
      const j = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      e.preventDefault();
      tabs[j].focus();
      show(tabs[j].dataset.tab);
    });
    await show(tab);
  });

  // ------------------------------------------------------------------ pages: runes
  route(/^\/runes?$|^\/rune\/[^/]+$/, async () => {
    setTitle("BSTY Runes");
    track("runes");
    const [stats, runes] = await Promise.all([api("/api/stats", { fresh: true }), ord("/runes").catch(() => ({ entries: [] }))]);
    const ra = stats.runes_activation;
    const active = ra.blocks_left === 0;
    const unlock = [];
    for (let len = 13, h = ra.height; len >= 1; len--, h += 20000) unlock.push([len, h]);
    view.innerHTML = `<div class="rune-hero"><div class="wrap"><div class="page-head" style="padding-bottom:40px">
      <span class="badge purple">${active ? "Active" : "Coming soon"}</span>
      <h1 style="margin-top:12px">BSTY Runes</h1>
      <p>Runes are fungible tokens that live in regular transaction outputs instead of inscriptions. They're lighter on the chain and simpler to send. On BSTY, the protocol switches on at block <b>${fmt(ra.height)}</b>.</p>
      ${active ? "" : `<div class="countdown" id="cd" style="margin-top:26px"><div><b id="cd-d">–</b><span>Days</span></div><div><b id="cd-h">–</b><span>Hours</span></div><div><b id="cd-m">–</b><span>Minutes</span></div><div><b>${fmt(ra.blocks_left)}</b><span>Blocks</span></div></div>
      <p class="dim" style="margin-top:12px;font-size:13px">Estimated from the recent average of ${Math.round(stats.block_seconds / 60 * 10) / 10} minutes per block. The real time depends on miners.</p>`}
    </div></div></div>
    <div class="wrap">
      <section class="section"><div class="section-head"><div><h2>Runes on BSTY</h2><p>${active ? `${fmt(stats.runes)} runes etched so far.` : "The list fills up once runes are etched."}</p></div></div>
      ${runes.entries?.length ? `<div class="card"><table class="tok-table"><thead><tr><th>Rune</th><th class="num">Etched at</th></tr></thead><tbody>${runes.entries.map(([id, r]) => `<tr><td><b>${esc(r.spaced_rune || r.rune || id)}</b> ${esc(r.symbol || "")}</td><td class="num">${esc(id)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty card"><b>No runes yet</b>${active ? "Be the first to etch one." : `Runes can be etched from block ${fmt(ra.height)}.`}</div>`}
      </section>
      <section class="section grid-2">
        <div class="panel prose" style="max-width:none"><h3 style="margin-top:0">How Runes work</h3>
          <ul><li><b>Etching</b> creates a rune with a name, divisibility, symbol, optional premine and open-mint terms.</li><li><b>Minting</b> claims units under those terms, in ordinary BSTY transactions.</li><li><b>Edicts</b> move rune balances between outputs. A malformed runestone burns the runes it touches (a "cenotaph").</li><li>Rune data rides in an <code>OP_RETURN</code> output tagged <code>OP_13</code>, so there's no inscription to manage.</li></ul>
          <p><a href="/learn/runes" data-link>Read the full protocol guide →</a></p></div>
        <div class="panel"><h3 style="margin-top:0">Name unlock schedule</h3><p class="muted">Shorter names unlock over time, so early etchers can't grab every short name at once.</p>
          <div style="max-height:320px;overflow:auto"><table class="tok-table"><thead><tr><th>Name length</th><th class="num">From block</th></tr></thead><tbody>${unlock.map(([l, h]) => `<tr><td>${l}${l === 13 ? "+" : ""} letters</td><td class="num">${fmt(h)}</td></tr>`).join("")}</tbody></table></div></div>
      </section></div>`;
    if (!active && ra.eta) {
      const upd = () => {
        const s = Math.max(0, ra.eta - Date.now() / 1000);
        $("#cd-d").textContent = Math.floor(s / 86400);
        $("#cd-h").textContent = Math.floor((s % 86400) / 3600);
        $("#cd-m").textContent = Math.floor((s % 3600) / 60);
      };
      upd();
      const t = setInterval(upd, 30000);
      onLeave(() => clearInterval(t));
    }
  });

  // ------------------------------------------------------------------ pages: address
  route(/^\/address\/([^/]+)$/, async (m) => {
    const addr = m[1];
    setTitle(`Address ${short(addr)}`);
    track("address");
    const [a, bals] = await Promise.all([ord(`/address/${encodeURIComponent(addr)}`), ord(`/brc20/address/${encodeURIComponent(addr)}`).catch(() => [])]);
    const ids = a.inscriptions || [];
    const list = ids.length ? await api(`/api/inscriptions?ids=${ids.slice(0, 200).join(",")}&size=100`) : { items: [], total: 0 };
    view.innerHTML = `<div class="wrap"><div class="page-head"><div class="crumbs">Address</div><h1 class="addr" style="font-size:24px">${esc(addr)} ${copyBtn(addr)}</h1></div>
      <div class="kpis"><div class="kpi"><div class="v">${bsty(a.sat_balance)}</div><div class="l">Balance</div></div><div class="kpi"><div class="v">${fmt(ids.length)}</div><div class="l">Inscriptions</div></div><div class="kpi"><div class="v">${fmt(bals.length)}</div><div class="l">BRC-20 tokens</div></div><div class="kpi"><div class="v">${fmt((a.runes_balances || []).length)}</div><div class="l">Runes</div></div><div class="kpi"><div class="v">${fmt((a.outputs || []).length)}</div><div class="l">Unspent outputs</div></div></div>
      ${bals.length ? `<section class="section"><h2 style="font-size:20px">BRC-20 balances</h2><div class="card"><table class="tok-table"><thead><tr><th>Token</th><th class="num">Available</th><th class="num">Transferable</th><th class="num">Total</th></tr></thead><tbody>${bals.map((b) => `<tr><td><a class="tick-badge" href="/token/${esc(b.tick)}" data-link><span class="ava">${esc(L(b.tick).slice(0, 4))}</span>${esc(L(b.tick))}</a></td><td class="num">${fmt(b.available)}</td><td class="num">${fmt(b.transferable)}</td><td class="num"><b>${fmt(b.total)}</b></td></tr>`).join("")}</tbody></table></div></section>` : ""}
      <section class="section"><h2 style="font-size:20px">Inscriptions</h2>${list.items.length ? `<div class="ins-grid" data-quick id="addr-grid">${list.items.map((i) => insCard(i)).join("")}</div>` : `<div class="empty card">This address holds no inscriptions.</div>`}</section></div>`;
    if ($("#addr-grid")) $("#addr-grid")._items = list.items;
  });

  // ------------------------------------------------------------------ pages: blocks
  route(/^\/blocks$/, async (_, params) => {
    setTitle("Blocks");
    track("blocks");
    const data = await api(`/api/blocks?size=25${params.get("before") ? "&before=" + params.get("before") : ""}`);
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>Blocks</h1><p>The latest BSTY blocks and the inscriptions in them. For full transaction details, use <a href="https://scan.globalboo.st/" target="_blank" rel="noopener">BSTY Scan ↗</a>.</p></div>
      <div class="card" style="overflow-x:auto"><table class="tok-table blocks-table"><thead><tr><th>Height</th><th>Time</th><th class="num">Transactions</th><th class="num">Inscriptions</th><th class="num hide-sm">Size</th><th class="num hide-sm">Reward</th></tr></thead><tbody>
      ${data.blocks.map((b) => `<tr class="row" data-href="/block/${b.height}"><td><a href="/block/${b.height}" data-link><b>${fmt(b.height)}</b></a></td><td class="muted">${ago(b.timestamp)}</td><td class="num">${fmt(b.transactions)}</td><td class="num">${b.inscriptions ? `<span class="badge">${fmt(b.inscriptions)}</span>` : `<span class="dim">0</span>`}</td><td class="num hide-sm">${bytes(b.size)}</td><td class="num hide-sm">${bsty(b.subsidy)}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="loadmore">${data.next != null ? `<a class="btn" href="/blocks?before=${data.next}" data-link>Older blocks →</a>` : ""}</div></div>`;
    $$("tr.row", view).forEach((tr) => tr.addEventListener("click", (e) => !e.target.closest("a") && go(tr.dataset.href)));
  });

  // ------------------------------------------------------------------ pages: chain info
  const hashFmt = (h) => {
    if (h == null) return "–";
    const u = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s", "EH/s"];
    let i = 0;
    while (h >= 1000 && i < u.length - 1) { h /= 1000; i++; }
    return `${h.toLocaleString("en-US", { maximumFractionDigits: h < 10 ? 2 : h < 100 ? 1 : 0 })} ${u[i]}`;
  };
  const gb = (n) => (n == null ? "–" : n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : bytes(n));
  const since = (ts) => {
    if (!ts) return "–";
    const s = Math.max(0, Date.now() / 1000 - ts);
    return s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`;
  };

  /** Network hash rate over time: one line, crosshair and tooltip on hover, a table under "Show as table".
      The SVG is drawn at the figure's real width so its text stays at reading size on any screen. */
  function hashChart(pts) {
    if (!pts || pts.length < 2) return `<div class="empty">Not enough blocks yet to chart the hash rate.</div>`;
    return `<figure class="hr-chart" data-pts='${esc(JSON.stringify(pts))}'><div class="hr-plot"></div><div class="hr-tip" hidden></div>
      <details class="hr-table"><summary>Show as table</summary><table class="tok-table"><thead><tr><th>Block</th><th class="num">Hash rate</th></tr></thead><tbody>${pts.map((p) => `<tr><td>${fmt(p.height)}</td><td class="num">${hashFmt(p.hashrate)}</td></tr>`).join("")}</tbody></table></details>
    </figure>`;
  }
  function drawHashChart(fig) {
    const pts = JSON.parse(fig.dataset.pts), plot = $(".hr-plot", fig), tip = $(".hr-tip", fig);
    const W = Math.max(280, plot.clientWidth), H = W < 520 ? 190 : 240, L = W < 520 ? 70 : 74, R = 10, T = 12, B = 26;
    const max = Math.max(...pts.map((p) => p.hashrate)) * 1.12 || 1;
    const x = (i) => L + (i / (pts.length - 1)) * (W - L - R);
    const y = (v) => T + (1 - v / max) * (H - T - B);
    const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.hashrate).toFixed(1)}`).join("");
    const ticks = (W < 520 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((f) => (max * f) / 1.12);
    plot.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Network hash rate over the last ${pts.length} samples, from ${hashFmt(pts[0].hashrate)} to ${hashFmt(pts.at(-1).hashrate)}">
        ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${hashFmt(v)}</text>`).join("")}
        <text class="ax" x="${L}" y="${H - 6}">Block ${fmt(pts[0].height)}</text><text class="ax" x="${W - R}" y="${H - 6}" text-anchor="end">Block ${fmt(pts.at(-1).height)}</text>
        <path class="area" d="${line}L${x(pts.length - 1)},${y(0)}L${x(0)},${y(0)}Z"/><path class="line" d="${line}"/>
        <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/><circle class="dot" r="5" visibility="hidden"/>
        <rect class="hit" x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent"/>
      </svg>`;
    const svg = $("svg", plot), cross = $(".cross", svg), dot = $(".dot", svg), vis = (v) => [cross, dot].forEach((n) => n.setAttribute("visibility", v));
    const show = (e) => {
      const r = svg.getBoundingClientRect();
      const i = Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left - L) / (W - L - R)) * (pts.length - 1))));
      const px = x(i), py = y(pts[i].hashrate);
      cross.setAttribute("x1", px); cross.setAttribute("x2", px); dot.setAttribute("cx", px); dot.setAttribute("cy", py);
      vis("visible"); tip.hidden = false;
      tip.innerHTML = `<b>${hashFmt(pts[i].hashrate)}</b><span>Block ${fmt(pts[i].height)}</span>`;
      tip.style.left = `${Math.min(W - 150, Math.max(0, px - 75))}px`;
      tip.style.top = `${Math.max(0, py - 64)}px`;
    };
    const hit = $(".hit", svg);
    hit.addEventListener("pointermove", show);
    hit.addEventListener("pointerdown", show);
    hit.addEventListener("pointerleave", () => { vis("hidden"); tip.hidden = true; });
  }
  function wireHashChart(root) {
    const fig = $(".hr-chart", root);
    if (!fig) return;
    drawHashChart(fig);
    let w = fig.clientWidth;
    const ro = new ResizeObserver(() => { if (Math.abs(fig.clientWidth - w) > 4) { w = fig.clientWidth; drawHashChart(fig); } });
    ro.observe(fig);
    onLeave(() => ro.disconnect());
  }

  route(/^\/chain$/, async () => {
    setTitle("Chain info");
    track("chain");
    const render = (c) => {
      const behind = c.headers && c.headers > c.height ? c.headers - c.height : 0;
      const peers = c.peers || [];
      view.innerHTML = `<div class="wrap chain"><div class="page-head"><h1>Chain info</h1><p>Live stats from the GlobalBoost node behind this site. Updates every 30 seconds.</p></div>
        <div class="kpis">
          <div class="kpi"><div class="v">${fmt(c.height)}</div><div class="l">Block height</div></div>
          <div class="kpi"><div class="v">${hashFmt(c.hashrate)}</div><div class="l">Network hash rate</div></div>
          <div class="kpi"><div class="v">${c.difficulty?.toLocaleString("en-US", { maximumFractionDigits: 2 }) ?? "–"}</div><div class="l">Difficulty</div></div>
          <div class="kpi"><div class="v">${fmt(c.connections?.total)}</div><div class="l">Peers (${fmt(c.connections?.outbound)} out, ${fmt(c.connections?.inbound)} in)</div></div>
          <div class="kpi"><div class="v">${fmt(c.mempool?.count)}</div><div class="l">Waiting transactions</div></div>
          <div class="kpi"><div class="v">${c.best_time ? ago(c.best_time) : "–"}</div><div class="l">Last block</div></div>
        </div>
        <section class="section"><h2>Network hash rate</h2><div class="panel">${hashChart(c.hashrate_history)}</div></section>
        <section class="section chain-cols">
          <div><h2>Chain</h2><div class="panel" style="padding:6px 20px"><dl class="facts">
            <dt>Network</dt><dd>${c.chain === "main" ? "Mainnet" : esc(c.chain || "–")}</dd>
            <dt>Sync</dt><dd>${behind ? `${fmt(behind)} blocks behind` : "Up to date"} (${((c.sync_progress || 0) * 100).toFixed(3)}%)</dd>
            <dt>Best block</dt><dd class="mono"><a href="/block/${c.height}" data-link>${esc(c.best_hash || "–")}</a></dd>
            <dt>Transactions</dt><dd>${fmt(c.transactions)} in total${c.tx_rate ? `, ${(c.tx_rate * 86400).toLocaleString("en-US", { maximumFractionDigits: 0 })} a day lately` : ""}</dd>
            <dt>Chain size</dt><dd>${gb(c.size_on_disk)}${c.pruned ? " (pruned)" : ""}</dd>
            <dt>Chain work</dt><dd class="mono">${esc((c.chainwork || "–").replace(/^0+/, "") || "0")}</dd>
          </dl></div></div>
          <div><h2>Node</h2><div class="panel" style="padding:6px 20px"><dl class="facts">
            <dt>Software</dt><dd>${esc((c.node?.version || "–").replace(/^\/|\/$/g, ""))}</dd>
            <dt>Protocol</dt><dd>${fmt(c.node?.protocol)}</dd>
            <dt>Reachable on</dt><dd>${esc((c.node?.networks || []).join(", ").replace("ipv4", "IPv4").replace("ipv6", "IPv6").replace("onion", "Tor") || "–")}</dd>
            <dt>Relay fee</dt><dd>${c.node?.relay_fee != null ? `${(c.node.relay_fee * 1e5).toLocaleString("en-US")} sat/vB` : "–"}</dd>
            <dt>Mempool</dt><dd>${fmt(c.mempool?.count)} transactions, ${bytes(c.mempool?.bytes)}</dd>
          </dl></div></div>
        </section>
        <section class="section"><h2>Peers <span class="muted" style="font-weight:500;font-size:15px">${fmt(peers.length)} connected</span></h2>
          <div class="card" style="overflow-x:auto">${peers.length ? `<table class="tok-table peers-table"><thead><tr><th>Address</th><th>Direction</th><th class="hide-sm">Software</th><th class="num">Block</th><th class="num">Ping</th><th class="num hide-sm">Connected for</th></tr></thead><tbody>
          ${peers.map((x) => `<tr><td class="mono">${esc(x.address)}</td><td>${x.inbound ? `<span class="badge">In</span>` : `<span class="badge green">Out</span>`}</td><td class="hide-sm muted">${esc(x.client || "–")}</td><td class="num">${x.height != null && x.height >= 0 ? `${fmt(x.height)}${c.height - x.height > 2 ? ` <span class="dim">(${fmt(c.height - x.height)} behind)</span>` : ""}` : "–"}</td><td class="num">${x.ping_ms != null ? `${fmt(x.ping_ms)} ms` : "–"}</td><td class="num hide-sm muted">${since(x.connected)}</td></tr>`).join("")}
          </tbody></table>` : `<div class="empty">The node has no peers right now.</div>`}</div>
          <p class="dim" style="font-size:13px;margin-top:10px">Inbound addresses are shortened to protect the people running them.</p>
        </section></div>`;
      wireHashChart(view);
    };
    let c;
    try { c = await api("/api/wallet/chain", { fresh: true }); }
    catch (e) { view.innerHTML = `<div class="wrap"><div class="page-head"><h1>Chain info</h1></div><div class="empty card">The node isn\u2019t answering right now. Try again in a minute.</div></div>`; return; }
    render(c);
    const t = setInterval(async () => { try { if (!$(".hr-chart:hover, details[open]", view)) render(await api("/api/wallet/chain", { fresh: true })); } catch { /* keep the last view */ } }, 30000);
    onLeave(() => clearInterval(t));
  });

  route(/^\/block\/(\d+)$/, async (m) => {
    const h = Number(m[1]);
    setTitle(`Block ${fmt(h)}`);
    track("block", String(h));
    const [info, list] = await Promise.all([ord(`/r/blockinfo/${h}`, { ttl: 60000 }), api(`/api/inscriptions?height=${h}&size=100&sort=oldest`)]);
    view.innerHTML = `<div class="wrap"><div class="page-head"><div class="crumbs"><a href="/blocks" data-link>Blocks</a> / ${fmt(h)}</div><h1>Block ${fmt(h)}</h1><p>Mined ${date(info.timestamp)}${Date.now() / 1000 - info.timestamp < 2592000 ? ` (${ago(info.timestamp)})` : ""}</p></div>
      <div class="pager">${h > 0 ? `<a class="btn" href="/block/${h - 1}" data-link>← ${fmt(h - 1)}</a>` : ""}${info.next_block ? `<a class="btn" href="/block/${h + 1}" data-link>${fmt(h + 1)} →</a>` : ""}</div>
      <div class="kpis"><div class="kpi"><div class="v">${fmt(info.transaction_count)}</div><div class="l">Transactions</div></div><div class="kpi"><div class="v">${fmt(list.total)}</div><div class="l">Inscriptions</div></div><div class="kpi"><div class="v">${bytes(info.total_size)}</div><div class="l">Size</div></div><div class="kpi"><div class="v">${bsty(info.subsidy)}</div><div class="l">Block reward</div></div><div class="kpi"><div class="v">${fmt(info.total_fee)}</div><div class="l">Fees (sats)</div></div><div class="kpi"><div class="v">${fmt(info.confirmations)}</div><div class="l">Confirmations</div></div></div>
      <div class="panel" style="margin-top:18px;padding:6px 20px"><dl class="facts"><dt>Hash</dt><dd class="mono">${esc(info.hash)} ${copyBtn(info.hash)}</dd><dt>Previous</dt><dd class="mono">${esc(info.previous_block || "–")}</dd><dt>Merkle root</dt><dd class="mono">${esc(info.merkle_root)}</dd><dt>Difficulty</dt><dd>${info.difficulty?.toLocaleString("en-US", { maximumFractionDigits: 6 })}</dd></dl></div>
      <section class="section"><h2 style="font-size:20px">Inscriptions in this block</h2>${list.items.length ? `<div class="ins-grid" data-quick id="blk-grid">${list.items.map((i) => insCard(i)).join("")}</div>` : `<div class="empty card">No inscriptions in this block.</div>`}</section></div>`;
    if ($("#blk-grid")) $("#blk-grid")._items = list.items;
  });

  // ------------------------------------------------------------------ pages: search
  route(/^\/search$/, async (_, params) => {
    const q = params.get("q") || "";
    setTitle(q ? `Search: ${q}` : "Search");
    track("search");
    const [results, textHits] = await Promise.all([resolveSearch(q), q.length >= 2 ? api(`/api/inscriptions?q=${encodeURIComponent(q)}&size=24`).catch(() => ({ items: [], total: 0 })) : { items: [], total: 0 }]);
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>Search</h1>
      <form class="hero-search" id="search-form" role="search" style="margin-top:14px"><input name="q" type="search" value="${esc(q)}" aria-label="Search" placeholder="Inscription number, ID, address, ticker, block or keyword"><button class="btn btn-brand">Search</button></form></div>
      ${q ? `${results.length ? `<div class="panel" style="padding:6px 20px">${results.map((r) => `<a class="list-row" href="${esc(r.href)}" data-link style="color:inherit"><span>${esc(r.label)}</span><span class="badge">${esc(r.kind)}</span></a>`).join("")}</div>` : ""}
      <section class="section"><h2 style="font-size:20px">Inscriptions containing “${esc(q)}”</h2><p class="count">${fmt(textHits.total)} found</p>${textHits.items.length ? `<div class="ins-grid" data-quick id="sr-grid">${textHits.items.map((i) => insCard(i)).join("")}</div>` : `<div class="empty card">No inscription text matches.</div>`}</section>` : `<p class="muted">Try an inscription number like <a href="/search?q=1" data-link>1</a>, a ticker like <a href="/search?q=bst" data-link>bst</a>, or a word like <a href="/search?q=globalboost" data-link>globalboost</a>.</p>`}</div>`;
    if ($("#sr-grid")) $("#sr-grid")._items = textHits.items;
    suggest($("#search-form"));
    if (!q) $("#search-form input").focus();
    $("#search-form").addEventListener("submit", (e) => {
      e.preventDefault();
      beacon({ e: "search", v: e.target.q.value });
      go(`/search?q=${encodeURIComponent(e.target.q.value.trim())}`);
    });
  });

  // ------------------------------------------------------------------ pages: knowledge base
  route(/^\/learn$/, async (_, params) => {
    setTitle("Knowledge base");
    track("learn");
    const list = await api("/api/kb", { ttl: 60000 });
    const q = params.get("q") || "";
    const cats = {};
    list.forEach((a) => (cats[a.category] = cats[a.category] || []).push(a));
    const order = ["Start here", "BSTY", "Tokens", "Runes", "Inscriptions", "Ordinal theory", "Guides", "Developers", "Reference"];
    const names = Object.keys(cats).sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>Knowledge base</h1><p>${fmt(list.length)} articles on ordinals, inscriptions, BRC-20, Runes and BSTY. Some are adapted from the open ord handbook, and the rest are written for BSTY.</p>
      <form class="hero-search" id="kb-form" role="search" style="margin-top:18px"><input name="q" type="search" value="${esc(q)}" aria-label="Search the knowledge base" placeholder="Search the knowledge base"><button class="btn btn-brand">Search</button></form></div>
      <div id="kb-results"></div>
      <div class="kb-cats">${names.map((c) => `<div class="panel kb-cat"><h2>${esc(c)}</h2><p class="muted" style="margin:0 0 8px;font-size:13.5px">${cats[c].length} articles</p>${cats[c].map((a) => `<a class="art" href="/learn/${a.slug}" data-link>${esc(a.title)}<small>${esc(a.summary)}</small></a>`).join("")}</div>`).join("")}</div></div>`;
    async function search(q) {
      if (!q) return ($("#kb-results").innerHTML = "");
      beacon({ e: "search", v: `kb:${q}` });
      const r = await api(`/api/kb/search?q=${encodeURIComponent(q)}`);
      $("#kb-results").innerHTML = `<div class="panel" style="margin-bottom:24px"><h3 style="margin:0 0 6px">${fmt(r.length)} results for “${esc(q)}”</h3>${r.map((a) => `<a class="list-row" href="/learn/${a.slug}" data-link style="color:inherit;display:block"><b>${esc(a.title)}</b> <span class="badge">${esc(a.category)}</span><br><small class="muted">…${esc(a.excerpt)}…</small></a>`).join("") || `<p class="muted">Nothing found.</p>`}</div>`;
    }
    $("#kb-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = e.target.q.value.trim();
      history.replaceState({}, "", v ? `/learn?q=${encodeURIComponent(v)}` : "/learn");
      search(v);
    });
    if (q) search(q);
  });

  route(/^\/learn\/([a-z0-9-]+)$/, async (m) => {
    const [a, list] = await Promise.all([api(`/api/kb/${m[1]}`, { ttl: 60000 }), api("/api/kb", { ttl: 60000 })]);
    setTitle(a.title);
    track("learn", a.slug);
    const cats = {};
    list.forEach((x) => (cats[x.category] = cats[x.category] || []).push(x));
    view.innerHTML = `<div class="wrap"><div class="kb-layout">
      <nav class="kb-side" aria-label="Knowledge base"><a href="/learn" data-link style="font-weight:600;color:var(--text)">← All articles</a>${Object.entries(cats).map(([c, arts]) => `<h5>${esc(c)}</h5>${arts.map((x) => `<a href="/learn/${x.slug}" data-link class="${x.slug === a.slug ? "on" : ""}">${esc(x.title)}</a>`).join("")}`).join("")}</nav>
      <article class="prose"><div class="crumbs"><a href="/learn" data-link>Knowledge base</a> / ${esc(a.category)}</div>${/^<h1/.test(a.html) ? "" : `<h1>${esc(a.title)}</h1>`}${a.html}
        <p class="dim" style="font-size:13px;margin-top:40px">Last updated ${ago(a.updated)}.</p>
        <div class="kb-nav">${a.prev ? `<a href="/learn/${a.prev.slug}" data-link><small>Previous</small>${esc(a.prev.title)}</a>` : "<span></span>"}${a.next ? `<a class="next" href="/learn/${a.next.slug}" data-link><small>Next</small>${esc(a.next.title)}</a>` : "<span></span>"}</div>
      </article>
      <aside class="kb-toc">${a.toc.length ? `<h5>On this page</h5>${a.toc.map((t) => `<a class="l${t.level}" href="#${t.id}">${esc(t.text)}</a>`).join("")}` : ""}</aside>
    </div></div>`;
    // Handbook links between articles: map "foo.md" style links to /learn/foo.
    $$(".prose a[href]", view).forEach((link) => {
      const href = link.getAttribute("href");
      const mm = href.match(/^(?:\.\.?\/)?(?:[a-z-]+\/)*([a-z0-9-]+)\.md(#.*)?$/);
      if (mm) {
        link.setAttribute("href", `/learn/${mm[1]}${mm[2] || ""}`);
        link.dataset.link = "";
      }
    });
  });

  // ------------------------------------------------------------------ pages: developers + about
  route(/^\/developers$/, async () => {
    setTitle("API");
    track("developers");
    const o = location.origin;
    const ep = (path, desc, example) => `<div class="endpoint"><header><span class="get">GET</span><code>${esc(path)}</code></header><div class="body">${desc}${example ? `<pre class="json"><code>curl ${esc(o + example)}</code></pre>` : ""}</div></div>`;
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>Developer API</h1><p>Everything on this site comes from open JSON endpoints. Use them in your apps, bots and wallets. No key needed; please cache responses and keep request rates reasonable.</p></div>
      <div class="split"><div>
      <h2 style="font-size:20px">Site API</h2>
      ${ep("/api/stats", "Chain height, inscription and token counts, inscriptions by type, Runes activation countdown.", "/api/stats")}
      ${ep("/api/inscriptions?kind=&sort=&q=&tick=&height=&page=&size=", "Filter and page through every inscription. <code>kind</code>: image, text, brc20, html, svg, video, audio, pdf, other or visual. <code>sort</code>: newest, oldest, largest, smallest.", "/api/inscriptions?kind=image&size=5")}
      ${ep("/api/inscription?id=", "One inscription by ID or number, with view count.", "/api/inscription?id=1")}
      ${ep("/api/showcase", "The homepage showcase (featured and most viewed) and the inscription of the day.", "/api/showcase")}
      ${ep("/api/popular?days=7", "Most viewed inscriptions over a period.", "")}
      ${ep("/api/blocks?before=&size=", "Recent blocks with transaction and inscription counts.", "/api/blocks?size=3")}
      ${ep("/api/kb, /api/kb/{slug}, /api/kb/search?q=", "Knowledge base articles as JSON, with rendered HTML.", "/api/kb")}
      ${ep("/feed.json", "JSON Feed of the latest 50 inscriptions, for feed readers and bots.", "/feed.json")}
      <h2 style="font-size:20px;margin-top:30px">Indexer API (BSTY BRC-20 and ord)</h2>
      <p class="muted">Indexer endpoints are proxied under <code>/api/ord</code>. On your own indexer, call them directly with <code>Accept: application/json</code>.</p>
      ${ep("/api/ord/brc20/tickers", "Every BRC-20 token with supply, minted amount, mints and holders.", "/api/ord/brc20/tickers")}
      ${ep("/api/ord/brc20/ticker/{tick}/holders", "Holders of a token and their balances, largest first.", "/api/ord/brc20/ticker/bst/holders")}
      ${ep("/api/ord/brc20/address/{address}", "BRC-20 balances of an address.", "")}
      ${ep("/api/ord/brc20/events?tick=&height=&limit=", "Deploys, mints and transfers, newest first.", "/api/ord/brc20/events?limit=3")}
      ${ep("/api/ord/inscription/{id or number}", "Full inscription details: owner, location, fee, parents, children.", "/api/ord/inscription/1")}
      ${ep("/api/ord/address/{address}", "Outputs, inscriptions, balance and rune balances of an address.", "")}
      ${ep("/content/{id}", "Raw inscription content, with its original content type.", "")}
      ${ep("/r/…", "ord's recursive endpoints, for inscriptions that load other inscriptions: <code>/r/blockheight</code>, <code>/r/blockinfo/{height}</code>, <code>/r/children/{id}</code>, <code>/r/sat/{n}</code> and more.", "/r/blockheight")}
      </div><div>
        <div class="panel" style="position:sticky;top:84px"><h3 style="margin-top:0">Run your own</h3><p class="muted">The indexer and this site are open source. One command starts a BSTY node, the indexer and this website.</p>
        <pre class="json"><code>git clone https://github.com/globaltoshi/BSTY-Ordinals
cd BSTY-Ordinals
cp .env.example .env
docker compose up -d</code></pre>
        <p style="margin-top:14px"><a class="btn btn-brand" href="https://github.com/globaltoshi/BSTY-Ordinals" target="_blank" rel="noopener">GitHub ↗</a> <a class="btn" href="/learn/run-your-own-indexer" data-link>Setup guide</a></p></div>
      </div></div></div>`;
  });

  route(/^\/about$/, async () => {
    setTitle("About");
    track("about");
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>About BSTY Ordinals</h1><p>BSTY Ordinals is the home of inscriptions, BRC-20 tokens and Runes on GlobalBoost-Y. "BSTY Ordinals" and "BSTY Inscriptions" mean the same thing.</p></div>
      <div class="grid-2"><div class="panel prose" style="max-width:none"><h2 style="margin-top:0">How it works</h2>
      <p>A BSTY node feeds every block to <b>bsty-ord</b>, a fork of ord adapted to GlobalBoost-Y. ord is the open-source indexer behind Bitcoin Ordinals. bsty-ord reads every inscription, tracks BRC-20 balances under BSTY's rules and will index Runes from block 625,000. This site reads from the indexer and adds search, a showcase and the knowledge base.</p>
      <p>Everything here can be checked on chain. Anyone can run the same indexer and get the same numbers. <a href="/learn/run-your-own-indexer" data-link>Run your own →</a></p></div>
      <div class="panel prose" style="max-width:none" id="privacy"><h2 style="margin-top:0">Privacy</h2>
      <p>We count visits to see which pages and inscriptions people find useful. We don't use cookies for this, don't store IP addresses and don't track you across sites. Each visit is counted with a code that changes every day and can't be traced back to you. We keep the pages you view, the site you came from, your browser type and your country if our host provides it. Visit data is kept for at most ${fmt(400)} days.</p>
      <p>Inscriptions you save are listed in your own browser, not in an account. Clearing your browser data clears the list.</p>
      <h2>Moderation</h2><p>Inscriptions are permanent and public, and this site can't remove anything from the chain. Its moderators can hide an inscription from this site, for example if it's illegal or abusive. Hidden inscriptions still exist on chain.</p></div></div></div>`;
  });

  // ------------------------------------------------------------------ page: wallet downloads
  route(/^\/wallet$/, async () => {
    setTitle("GlobalBoost Wallet");
    track("wallet");
    const mb = (b) => (b ? `${(b / 1e6).toFixed(1)} MB` : "");
    const card = (id, name, lead, body) => `<section class="panel wallet-card" id="${id}"><h2>${name}</h2><p class="muted">${lead}</p>${body}</section>`;
    view.innerHTML = `<div class="wrap"><div class="page-head"><h1>GlobalBoost Wallet</h1><p>Send, receive and inscribe BSTY from your phone, your PC or your browser. Your keys are made on your device and never leave it.</p></div>
      <div class="grid-2 wallet-grid">
      ${card("android", "Android", "The mobile wallet. Pay with a QR scan, keep contacts, and keep your inscriptions safe in their own vault. You can inscribe right from your phone.",
        `<p class="wallet-ver" id="w-android-ver">Looking up the newest version…</p>
        <p><a class="btn btn-brand wallet-dl" href="/download/android">Download for Android</a></p>
        <ol class="wallet-steps"><li>Open this page on your phone and tap <b>Download for Android</b>.</li>
          <li>Open the downloaded file. If Android asks, allow your browser to install apps.</li>
          <li>Create a new wallet, or restore one with your 12 recovery words.</li></ol>
        <p class="muted small-print">Not on Google Play yet: the app comes straight from GlobalBoost on GitHub. Each release is signed with the same key, so updates install over the app. To check a download, its signing certificate SHA-256 should be <code id="w-cert" class="fp"></code>.</p>`)}
      ${card("windows", "Windows", "The desktop wallet runs a full GlobalBoost node, with an Inscribe wizard, an inscriptions gallery and an optional CPU miner.",
        `<p class="wallet-ver" id="w-win-ver">Looking up the newest version…</p>
        <p><a class="btn btn-brand wallet-dl" href="/download/windows">Download for Windows</a></p>
        <p id="w-win-boot" hidden><a href="/download/windows-bootstrap">Installer with blockchain bootstrap</a>: a larger download that syncs much faster the first time.</p>
        <p class="muted small-print">Windows 10 or 11, 64-bit. Mac and Linux versions are coming.</p>`)}
      ${card("browser", "Chrome and Brave", "A wallet in your browser's toolbar for BSTY, inscriptions, BRC-20 and runes. Inscribe, speed up payments, and sign in to GlobalBoost websites. Use the same 12 words as on your phone.",
        `<p class="wallet-ver" id="w-ext-ver">Looking up the newest version…</p>
        <p><a class="btn btn-brand wallet-dl" href="/download/extension">Download the extension</a></p>
        <ol class="wallet-steps"><li>Unzip the download into a folder you'll keep.</li>
          <li>Open <code>chrome://extensions</code> (in Brave, <code>brave://extensions</code>) and turn on <b>Developer mode</b>.</li>
          <li>Click <b>Load unpacked</b>, choose the folder, then pin GlobalBoost Wallet to your toolbar.</li></ol>
        <p class="muted small-print">Not in the Chrome Web Store yet. Websites can only ask: every connection, payment and signature opens a GlobalBoost window where you approve or reject it. Sites built for UniSat need only small changes.</p>`)}
      </div>
      <div class="panel prose wallet-more"><h2 style="margin-top:0">What the Android wallet does</h2>
        <ul><li><b>Send and receive BSTY</b>, with a QR code for your address and the option to ask for an exact amount.</li>
        <li><b>Scan to pay</b>, or paste a payment link like <code>globalboost:gb1p…?amount=25</code>.</li>
        <li><b>An inscription vault</b>: inscriptions, BRC-20 and runes live in their own vault account, apart from your BSTY, so a payment or a fee can never spend them. Inscriptions you make go straight there.</li>
        <li><b>Inscriptions</b>: a gallery with filters, transfers of one or many at once, spam hiding, and inscribing files or text (up to 389 KB) yourself.</li>
        <li><b>Contacts</b> for the people you pay often, and <b>hide balance</b> for when people can see your screen.</li>
        <li><b>Your keys, your coins</b>: 12 recovery words, encrypted on the phone with your password, and the wallet locks itself after two minutes in the background.</li></ul>
        <p>Every download is listed on <a href="https://github.com/GlobalBoo-st/GlobalBoost-Wallet/releases" target="_blank" rel="noopener">GitHub releases ↗</a>.</p></div></div>`;
    try {
      const d = await api("/api/downloads", { ttl: 300000 });
      const a = d.android, w = d.windows, x = d.extension;
      $("#w-cert").textContent = d.android_cert_sha256 || "";
      $("#w-android-ver").textContent = a ? `Version ${a.version}, ${mb(a.file.size)}` : "See GitHub releases for the newest version.";
      $("#w-win-ver").textContent = w ? `Version ${w.version}, ${mb(w.file.size)}` : "See GitHub releases for the newest version.";
      $("#w-ext-ver").textContent = x ? `Version ${x.version}, ${mb(x.file.size)}` : "Coming soon: see GitHub releases.";
      if (w && w.bootstrap) $("#w-win-boot").hidden = false;
    } catch (_) {
      $("#w-android-ver").textContent = $("#w-win-ver").textContent = $("#w-ext-ver").textContent = "";
    }
  });

  // ------------------------------------------------------------------ boot
  async function boot() {
    syncSaved();
    $("#footer-year").textContent = new Date().getFullYear();
    try {
      SITE = await api("/api/site", { fresh: true });
      if (SITE.banner) {
        const b = $("#banner");
        b.className = SITE.banner_level === "warning" ? "warn" : SITE.banner_level === "alert" ? "alert" : "";
        const safe = /^(https?:\/\/|\/(?!\/))[^\s"'<>]*$/.test(SITE.banner_link || "");
        b.innerHTML = safe ? `<a href="${esc(SITE.banner_link)}">${esc(SITE.banner)}</a>` : esc(SITE.banner);
        b.hidden = false;
      }
    } catch (_) {}
    render();
    try {
      STATS = await api("/api/stats");
      $("#footer-height").textContent = `BSTY block ${fmt(STATS.height)}`;
    } catch (_) {}
  }
  boot();
})();
