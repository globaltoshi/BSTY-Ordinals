// Runs before the page paints, so a saved light theme doesn't flash dark.
try { document.documentElement.dataset.theme = localStorage.getItem("theme") || "dark"; } catch (_) { document.documentElement.dataset.theme = "dark"; }
