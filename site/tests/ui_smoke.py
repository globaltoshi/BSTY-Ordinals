"""Browser smoke test for the BSTY Ordinals website (Playwright + Chromium).

Starts the site against the stand-in indexer from test_site.py, then visits every page at
phone and desktop sizes and fails on: JavaScript errors, the error/404 state where a page
should load, horizontal scrolling, missing page titles, images without alt text and
broken internal links.

Run: pip install playwright && playwright install chromium
     python3 site/tests/ui_smoke.py
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_site import IDS, SiteTest  # noqa: E402

from playwright.sync_api import sync_playwright  # noqa: E402

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
PAGES = [
    "/", "/inscriptions", "/inscriptions?kind=brc20", "/inscription/0", "/inscription/1", "/inscription/3",
    "/inscription/5", "/tokens", "/token/bst", "/runes", "/blocks", "/block/480000", "/address/gb1ptest",
    "/live", "/popular", "/saved", "/search?q=globalboost", "/learn", "/learn/bsty-brc-20", "/learn/recursion",
    "/developers", "/about",
]
VIEWPORTS = [(320, 640), (390, 844), (1024, 768), (1440, 900)]


class UISmoke(SiteTest):
    def test_pages(self):
        problems = []
        base = f"http://127.0.0.1:{self.port}"
        with sync_playwright() as p:
            browser = p.chromium.launch()
            for w, h in VIEWPORTS:
                ctx = browser.new_context(viewport={"width": w, "height": h}, user_agent=UA)
                page = ctx.new_page()
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on(
                    "console",
                    lambda m: errors.append(m.text)
                    if m.type == "error" and "Content Security Policy" not in m.text and "Failed to load resource" not in m.text
                    else None,
                )
                for path in PAGES:
                    errors.clear()
                    page.goto(base + path, wait_until="load")
                    page.wait_for_timeout(600)
                    where = f"{path} @{w}px"
                    if errors:
                        problems.append(f"{where}: JS errors {errors[:2]}")
                    text = page.inner_text("#view")
                    if "Nothing here" in text or "Can't load this right now" in text:
                        problems.append(f"{where}: shows an error state")
                    if page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth + 1"):
                        problems.append(f"{where}: scrolls sideways")
                    if not page.title().strip():
                        problems.append(f"{where}: no page title")
                    missing_alt = page.evaluate("[...document.querySelectorAll('img')].filter(i => !i.hasAttribute('alt')).length")
                    if missing_alt:
                        problems.append(f"{where}: {missing_alt} images without alt")
                ctx.close()

            # Every internal link in the header and footer leads to a real page.
            # These visits aren't counted: test_tracking_and_analytics reads the view counts of the
            # same server, which takes at most 120 beacons per address (the pages above use 88).
            ctx = browser.new_context(user_agent=UA)
            ctx.route("**/api/t", lambda r: r.fulfill(status=204))
            page = ctx.new_page()
            page.goto(base + "/", wait_until="load")
            links = sorted(set(page.eval_on_selector_all("header a[href^='/'], footer a[href^='/']", "els => els.map(e => e.getAttribute('href'))")))
            for href in links:
                page.goto(base + href.split("#")[0], wait_until="load")
                page.wait_for_timeout(400)
                if "Nothing here" in page.inner_text("#view"):
                    problems.append(f"link {href}: leads to the 404 state")

            # Keyboard: "/" focuses search; Escape closes the quick-view lightbox.
            page.goto(base + "/inscriptions", wait_until="load")
            page.wait_for_timeout(500)
            page.keyboard.press("/")
            if page.evaluate("document.activeElement.name") != "q":
                problems.append("'/' shortcut doesn't focus search")
            page.click(".ins-grid .ins >> nth=0")
            page.wait_for_timeout(400)
            if page.is_hidden("#lightbox"):
                problems.append("quick view didn't open")
            page.keyboard.press("Escape")
            if not page.is_hidden("#lightbox"):
                problems.append("Escape didn't close quick view")

            # The bst token is shown as BSTY, and /token/bsty finds it.
            page.goto(base + "/tokens", wait_until="load")
            page.wait_for_timeout(500)
            if "BSTY" not in page.inner_text("#view"):
                problems.append("tokens page doesn't show the BSTY label")
            page.goto(base + "/token/bsty", wait_until="load")
            page.wait_for_timeout(800)
            if not page.url.endswith("/token/bst") or "BSTY" not in page.inner_text("h1"):
                problems.append(f"/token/bsty didn't open the BSTY token ({page.url})")

            # Search suggestions: arrows pick one, Enter opens it, Escape closes the list.
            page.goto(base + "/", wait_until="load")
            page.wait_for_selector("#hero-search .suggest", state="attached")
            page.type("#hero-search input", "bst")
            page.wait_for_selector("#hero-search .suggest [role=option]")
            page.keyboard.press("Escape")
            if page.is_visible("#hero-search .suggest"):
                problems.append("Escape didn't close the suggestions")
            page.type("#hero-search input", "y")
            page.wait_for_selector("#hero-search .suggest [role=option]")
            page.keyboard.press("ArrowDown")
            page.keyboard.press("Enter")
            page.wait_for_timeout(500)
            if not page.url.endswith("/token/bst"):
                problems.append(f"picking a suggestion went to {page.url}")

            # Saving an inscription lists it on /saved, and saving again removes it.
            page.goto(base + "/inscription/3", wait_until="load")
            page.click(".viewer-tools [data-save]")
            page.goto(base + "/saved", wait_until="load")
            page.wait_for_timeout(500)
            if page.locator("#saved-grid .ins").count() != 1 or page.inner_text(".saved-n") != "1":
                problems.append("saved inscription isn't on /saved")
            page.click("#saved-grid .ins")
            page.click("#lightbox [data-save]")
            page.keyboard.press("Escape")
            page.reload(wait_until="load")
            page.wait_for_timeout(500)
            if "Nothing saved yet" not in page.inner_text("#view"):
                problems.append("inscription wasn't removed from /saved")

            # "Surprise me" opens an inscription.
            page.goto(base + "/inscriptions", wait_until="load")
            page.click("[data-random]")
            page.wait_for_timeout(700)
            if "/inscription/" not in page.url:
                problems.append("the random button didn't open an inscription")

            # Gallery filters end up in the address, and the traits link back to them.
            page.goto(base + "/inscription/3", wait_until="load")
            page.click(".traits a")
            page.wait_for_timeout(500)
            if "below=100" not in page.url or page.locator("#grid .ins").count() != len(IDS):
                problems.append(f"the early-inscription trait link went to {page.url}")
            page.select_option("#gdays", "1")
            page.wait_for_timeout(500)
            if "days=1" not in page.url or "No inscriptions match" not in page.inner_text("#grid"):
                problems.append("the date filter didn't apply")

            # Tokens: the filter and the sortable headers.
            page.goto(base + "/tokens", wait_until="load")
            page.fill("#tok-q", "bsty")
            if page.locator("#tok-body tr.row").count() != 1:
                problems.append("the token filter doesn't find BSTY")
            page.fill("#tok-q", "zzz")
            if "No tokens match" not in page.inner_text("#tok-body"):
                problems.append("the token filter has no empty state")
            page.click("[data-sort=tick]")
            if page.get_attribute("th[data-col=tick]", "aria-sort") != "ascending":
                problems.append("token sorting doesn't mark the sorted column")

            # Menus: Escape closes an open menu and returns focus to its button.
            page.goto(base + "/", wait_until="load")
            page.focus(".nav-item[data-menu=learn] .nav-btn")
            page.keyboard.press("Enter")
            page.wait_for_timeout(200)
            if not page.is_visible(".nav-item[data-menu=learn] .mega"):
                problems.append("menu didn't open from the keyboard")
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            if page.is_visible(".nav-item[data-menu=learn] .mega") or page.evaluate("document.activeElement.textContent.trim()").split()[0] != "Learn":
                problems.append("Escape didn't close the menu and return focus")

            # Quick view is a dialog that keeps focus inside it.
            page.goto(base + "/inscriptions", wait_until="load")
            page.wait_for_timeout(500)
            page.click(".ins-grid .ins >> nth=0")
            page.wait_for_timeout(500)
            if page.get_attribute("#lightbox", "role") != "dialog":
                problems.append("quick view isn't marked as a dialog")
            for _ in range(8):
                page.keyboard.press("Tab")
            if not page.evaluate("document.getElementById('lightbox').contains(document.activeElement)"):
                problems.append("Tab escapes the quick view")
            page.keyboard.press("Escape")

            # With reduced motion the showcase doesn't move by itself.
            rctx = browser.new_context(user_agent=UA, reduced_motion="reduce")
            rpage = rctx.new_page()
            rpage.goto(base + "/", wait_until="load")
            rpage.wait_for_timeout(500)
            first = rpage.get_attribute(".sc-card.center", "data-i")
            rpage.wait_for_timeout(5000)
            if rpage.get_attribute(".sc-card.center", "data-i") != first:
                problems.append("showcase auto-advances with reduced motion")
            rctx.close()

            # Admin login and dashboard render.
            page.goto(base + "/admin", wait_until="load")
            page.fill("input[name=password]", "s3cret-pass")
            page.click("#login-form button")
            page.wait_for_timeout(1200)
            if "Dashboard" not in page.inner_text("#admin-view"):
                problems.append("admin dashboard didn't render after login")
            browser.close()
        self.assertEqual(problems, [], "\n".join(problems))


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0], "UISmoke", "-v"])
