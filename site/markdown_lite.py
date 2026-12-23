"""A small, safe Markdown renderer for the knowledge base (standard library only).

Supports headings (with anchors and a table of contents), paragraphs, emphasis, inline
code, links, images, fenced code blocks, block quotes and callouts (> **Note:** …),
nested lists, tables and rules. All text is HTML-escaped; raw HTML is not passed through.
"""

import html
import re

__all__ = ["render"]


def _slug(text, used):
    base = re.sub(r"[^a-z0-9]+", "-", re.sub(r"<[^>]+>", "", text).lower()).strip("-") or "section"
    slug, n = base, 2
    while slug in used:
        slug, n = f"{base}-{n}", n + 1
    used.add(slug)
    return slug


def _safe_url(url):
    url = url.strip()
    if re.match(r"^(https?:|mailto:|/|#|\./|\.\./)", url) or not re.match(r"^[a-z][a-z0-9+.-]*:", url, re.I):
        return html.escape(url, quote=True)
    return "#"


def _inline(text):
    codes = []

    def keep_code(m):
        codes.append(f"<code>{html.escape(m.group(1))}</code>")
        return f"\x00{len(codes) - 1}\x00"

    text = re.sub(r"`([^`]+)`", keep_code, text)
    # Escape quotes too: link text, image alt and auto-links all end up inside attributes.
    text = html.escape(text, quote=True)
    text = re.sub(
        r"!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;.*?&quot;)?\)",
        lambda m: f'<img src="{_safe_url(html.unescape(m.group(2)))}" alt="{m.group(1)}" loading="lazy">',
        text,
    )

    def link(m):
        href = html.unescape(m.group(2))
        external = href.startswith("http")
        attrs = ' target="_blank" rel="noopener"' if external else ""
        return f'<a href="{_safe_url(href)}"{attrs}>{m.group(1)}</a>'

    text = re.sub(r"\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)", link, text)
    text = re.sub(r"(?<![\"'=/;])\b(https?://[^\s<&]+[^\s<&.,:;)])", r'<a href="\1" target="_blank" rel="noopener">\1</a>', text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"__([^_]+)__", r"<strong>\1</strong>", text)
    text = re.sub(r"(?<![\w*])\*([^*\n]+)\*(?!\w)", r"<em>\1</em>", text)
    text = re.sub(r"(?<![\w_])_([^_\n]+)_(?![\w])", r"<em>\1</em>", text)
    text = re.sub(r"\x00(\d+)\x00", lambda m: codes[int(m.group(1))], text)
    return text


def _table(lines):
    def cells(line):
        line = line.strip().strip("|")
        return [c.strip() for c in re.split(r"(?<!\\)\|", line)]

    head = cells(lines[0])
    aligns = []
    for c in cells(lines[1]):
        aligns.append("right" if c.endswith(":") and not c.startswith(":") else "center" if c.startswith(":") and c.endswith(":") else "")
    out = ['<div class="table-wrap"><table><thead><tr>']
    for i, c in enumerate(head):
        style = f' style="text-align:{aligns[i]}"' if i < len(aligns) and aligns[i] else ""
        out.append(f"<th{style}>{_inline(c)}</th>")
    out.append("</tr></thead><tbody>")
    for line in lines[2:]:
        out.append("<tr>" + "".join(f"<td>{_inline(c)}</td>" for c in cells(line)) + "</tr>")
    out.append("</tbody></table></div>")
    return "".join(out)


def _list(lines):
    """Render a list block; nesting by indentation."""
    out, stack = [], []
    item_re = re.compile(r"^(\s*)([-*+]|\d+[.)])\s+(.*)$")
    for line in lines:
        m = item_re.match(line)
        if not m:
            if out and line.strip():
                out[-1] = out[-1].replace("</li>", "") + " " + _inline(line.strip()) + "</li>"
            continue
        indent = len(m.group(1).replace("\t", "    "))
        tag = "ol" if m.group(2)[0].isdigit() else "ul"
        while stack and indent < stack[-1][0]:
            out.append(f"</{stack.pop()[1]}>")
        if not stack or indent > stack[-1][0]:
            if stack and out and out[-1].endswith("</li>"):
                out[-1] = out[-1][: -len("</li>")]
            stack.append((indent, tag))
            out.append(f"<{tag}>")
        text = m.group(3)
        task = re.match(r"^\[( |x)\]\s+(.*)$", text)
        if task:
            text = ("☑ " if task.group(1) == "x" else "☐ ") + task.group(2)
        out.append(f"<li>{_inline(text)}</li>")
    while stack:
        out.append(f"</{stack.pop()[1]}>")
    # Close <li> elements left open around nested lists.
    html_out = "".join(out)
    return re.sub(r"(<li>(?:(?!</li>).)*?)(<[ou]l>)", r"\1\2", html_out)


def render(md):
    """Return (html, toc) where toc is a list of {level, text, id}."""
    lines = md.replace("\r\n", "\n").split("\n")
    out, toc, used = [], [], set()
    i = 0
    para = []

    def flush():
        if para:
            out.append(f"<p>{_inline(' '.join(s.strip() for s in para))}</p>")
            para.clear()

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        fence = re.match(r"^(```|~~~)\s*([\w+-]*)", stripped)
        if fence:
            flush()
            lang = fence.group(2)
            body = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith(fence.group(1)):
                body.append(lines[i])
                i += 1
            cls = f' class="lang-{html.escape(lang)}"' if lang else ""
            out.append(f"<pre><code{cls}>{html.escape(chr(10).join(body))}</code></pre>")
            i += 1
            continue
        if not stripped:
            flush()
            i += 1
            continue
        h = re.match(r"^(#{1,6})\s+(.*?)\s*#*$", stripped)
        if h:
            flush()
            level = len(h.group(1))
            text = _inline(h.group(2))
            anchor = _slug(h.group(2), used)
            if level in (2, 3):
                toc.append({"level": level, "text": html.unescape(re.sub(r"<[^>]+>", "", text)), "id": anchor})
            out.append(f'<h{level} id="{anchor}">{text}</h{level}>')
            i += 1
            continue
        if i + 1 < len(lines) and re.match(r"^(=+|-+)\s*$", lines[i + 1].strip()) and not stripped.startswith(("-", "*", "|")):
            flush()
            level = 1 if lines[i + 1].strip()[0] == "=" else 2
            anchor = _slug(stripped, used)
            if level == 2:
                toc.append({"level": 2, "text": stripped, "id": anchor})
            out.append(f'<h{level} id="{anchor}">{_inline(stripped)}</h{level}>')
            i += 2
            continue
        if re.match(r"^(\*\s*\*\s*\*|-\s*-\s*-|_\s*_\s*_)[\s*_-]*$", stripped):
            flush()
            out.append("<hr>")
            i += 1
            continue
        if stripped.startswith("|") and i + 1 < len(lines) and re.match(r"^\|?\s*:?-{2,}", lines[i + 1].strip()):
            flush()
            block = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                block.append(lines[i])
                i += 1
            out.append(_table(block))
            continue
        if stripped.startswith(">"):
            flush()
            block = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                block.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            inner, _ = render("\n".join(block))
            kind = ""
            m = re.match(r"^<p><strong>(Note|Tip|Warning|Important|Caution|BSTY)[:.]?</strong>", inner)
            if m:
                kind = f' class="callout callout-{m.group(1).lower()}"'
            out.append(f"<blockquote{kind}>{inner}</blockquote>")
            continue
        if re.match(r"^\s*([-*+]|\d+[.)])\s+", line):
            flush()
            block = []
            while i < len(lines) and (
                re.match(r"^\s*([-*+]|\d+[.)])\s+", lines[i])
                or (lines[i].startswith(("  ", "\t")) and lines[i].strip())
            ):
                block.append(lines[i])
                i += 1
            out.append(_list(block))
            continue
        if line.startswith("    ") and not para:
            body = []
            while i < len(lines) and (lines[i].startswith("    ") or not lines[i].strip()):
                body.append(lines[i][4:])
                i += 1
            out.append(f"<pre><code>{html.escape(chr(10).join(body).rstrip())}</code></pre>")
            continue
        if re.match(r"^<[a-z/!]", stripped):
            # Raw HTML is not rendered; show it as text so nothing unsafe gets through.
            para.append(stripped)
            i += 1
            continue
        para.append(line)
        i += 1
    flush()
    return "\n".join(out), toc
