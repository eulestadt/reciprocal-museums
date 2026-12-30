import html
import json
import os
import re
import sys
import unicodedata
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PORT = int(os.environ.get("PORT", 8000))
DIRECTORY = os.path.dirname(os.path.abspath(__file__))
SITE_ORIGIN = "https://reciprocal.phoenix.boston"

_MUSEUMS_BY_ID = {}
_INDEX_HTML = ""


def slugify(text):
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text.lower()).strip("-")
    return (text[:80] or "museum")


def museum_slug(museum):
    base = slugify(museum.get("museum"))
    loc = slugify(museum.get("city") or museum.get("state") or "")
    mid = museum.get("id")
    return f"{mid}-{base}-{loc}" if loc else f"{mid}-{base}"


def load_site_data():
    global _INDEX_HTML, _MUSEUMS_BY_ID
    with open(os.path.join(DIRECTORY, "index.html"), encoding="utf-8") as fh:
        _INDEX_HTML = fh.read()
    with open(os.path.join(DIRECTORY, "museums.json"), encoding="utf-8") as fh:
        museums = json.load(fh)
    _MUSEUMS_BY_ID = {m["id"]: m for m in museums if m.get("id") is not None}


def museum_title(museum):
    return f"{museum.get('museum') or 'Museum'} | NARM & ROAM Reciprocal Museums Map"


def museum_description(museum):
    loc_parts = [museum.get("city"), museum.get("state")]
    loc = ", ".join(p for p in loc_parts if p)
    programs = museum.get("programs") or []
    if museum.get("is_narm") and museum.get("is_roam"):
        network = "NARM and ROAM"
    elif museum.get("is_narm"):
        network = "NARM"
    elif museum.get("is_roam"):
        network = "ROAM"
    else:
        network = "reciprocal"
    phone = museum.get("phone") or "not listed"
    where = loc or "North America"
    return (
        f"{museum.get('museum')} in {where} — {network} reciprocal museum. "
        f"Phone {phone}. "
        + (" ".join(programs) if programs else "")
    ).strip()


def museum_json_ld(museum, url):
    address = {
        "@type": "PostalAddress",
        "addressLocality": museum.get("city") or None,
        "addressRegion": museum.get("state") or None,
        "addressCountry": museum.get("country") or None,
    }
    address = {k: v for k, v in address.items() if v}
    data = {
        "@context": "https://schema.org",
        "@type": "Museum",
        "name": museum.get("museum"),
        "url": url,
        "isAccessibleForFree": True,
    }
    if museum.get("phone"):
        data["telephone"] = museum["phone"]
    if museum.get("website"):
        data["sameAs"] = museum["website"]
    if len(address) > 1:
        data["address"] = address
    if museum.get("lat") and museum.get("lon"):
        data["geo"] = {
            "@type": "GeoCoordinates",
            "latitude": museum["lat"],
            "longitude": museum["lon"],
        }
    return json.dumps(data, ensure_ascii=False, indent=2)


def inject_museum_seo(page_html, museum, slug):
    url = f"{SITE_ORIGIN}/m/{slug}"
    title = museum_title(museum)
    desc = museum_description(museum)
    esc_title = html.escape(title, quote=True)
    esc_desc = html.escape(desc, quote=True)
    esc_url = html.escape(url, quote=True)

    page_html = re.sub(r"<title>.*?</title>", f"<title>{esc_title}</title>", page_html, count=1, flags=re.S)
    page_html = re.sub(
        r'(<meta name="description" content=")[^"]*(")',
        rf"\1{esc_desc}\2",
        page_html,
        count=1,
    )
    page_html = re.sub(
        r'(<link rel="canonical" href=")[^"]+(")',
        rf"\1{esc_url}\2",
        page_html,
        count=1,
    )
    page_html = re.sub(
        r'(<meta property="og:url" content=")[^"]+(")',
        rf"\1{esc_url}\2",
        page_html,
        count=1,
    )
    page_html = re.sub(
        r'(<meta property="og:title" content=")[^"]*(")',
        rf"\1{esc_title}\2",
        page_html,
        count=1,
    )
    page_html = re.sub(
        r'(<meta property="og:description" content=")[^"]*(")',
        rf"\1{esc_desc}\2",
        page_html,
        count=1,
    )
    page_html = re.sub(
        r'(<meta name="twitter:title" content=")[^"]*(")',
        rf"\1{esc_title}\2",
        page_html,
        count=1,
    )
    page_html = re.sub(
        r'(<meta name="twitter:description" content=")[^"]*(")',
        rf"\1{esc_desc}\2",
        page_html,
        count=1,
    )
    page_html = re.sub(
        r'<script type="application/ld\+json">[\s\S]*?</script>',
        f'<script type="application/ld+json">\n{museum_json_ld(museum, url)}\n  </script>',
        page_html,
        count=1,
    )
    return page_html


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        path = urlparse(self.path).path
        if path.endswith(".json"):
            self.send_header("X-Robots-Tag", "noindex")
        super().end_headers()

    def do_HEAD(self):
        path = urlparse(self.path).path
        if path == "/sitemap.xml" or path.startswith("/m/"):
            self._omit_body = True
            try:
                self.do_GET()
            finally:
                self._omit_body = False
            return
        super().do_HEAD()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/sitemap.xml":
            self._serve_sitemap()
            return
        match = re.match(r"^/m/(\d+)(?:-.*)?$", path)
        if match:
            self._serve_museum_page(int(match.group(1)), path)
            return
        if path.startswith("/m/"):
            self.send_error(404, "Museum not found")
            return
        super().do_GET()

    def _serve_bytes(self, body, content_type, status=200):
        data = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if getattr(self, "_omit_body", False):
            return
        self.wfile.write(data)

    def _serve_sitemap(self):
        lines = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
            "  <url>",
            f"    <loc>{SITE_ORIGIN}/</loc>",
            "    <changefreq>weekly</changefreq>",
            "    <priority>1.0</priority>",
            "  </url>",
        ]
        for museum in _MUSEUMS_BY_ID.values():
            loc = f"{SITE_ORIGIN}/m/{museum_slug(museum)}"
            lines.append("  <url>")
            lines.append(f"    <loc>{html.escape(loc)}</loc>")
            lines.append("    <changefreq>monthly</changefreq>")
            lines.append("    <priority>0.7</priority>")
            lines.append("  </url>")
        lines.append("</urlset>")
        self._serve_bytes("\n".join(lines) + "\n", "application/xml; charset=utf-8")

    def _serve_museum_page(self, museum_id, path):
        museum = _MUSEUMS_BY_ID.get(museum_id)
        if not museum:
            self.send_error(404, "Museum not found")
            return
        slug = museum_slug(museum)
        canonical_path = f"/m/{slug}"
        if path.rstrip("/") != canonical_path:
            self.send_response(301)
            self.send_header("Location", canonical_path)
            self.end_headers()
            return
        page = inject_museum_seo(_INDEX_HTML, museum, slug)
        self._serve_bytes(page, "text/html; charset=utf-8")


if __name__ == "__main__":
    load_site_data()
    port = int(sys.argv[1]) if len(sys.argv) > 1 else PORT
    ThreadingHTTPServer.allow_reuse_address = True
    with ThreadingHTTPServer(("", port), Handler) as httpd:
        print(f"🏛️ Reciprocal Museums Map Server running at: http://0.0.0.0:{port}")
        print("Press Ctrl+C to stop the server.")
        httpd.serve_forever()
