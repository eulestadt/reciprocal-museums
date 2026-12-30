#!/usr/bin/env python3
"""Pull official museum websites from NARM member directory pages."""
import html as htmlmod
import json
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from difflib import SequenceMatcher
from pathlib import Path

from enrich_websites import CACHE_PATH, MUSEUMS_PATH, clean_url, norm

ROOT = Path(__file__).resolve().parent
NARM_CACHE = ROOT / "narm_website_cache.json"
SITEMAP = "https://narmassociation.org/wp-sitemap-posts-narm-member-1.xml"
UA = "ReciprocalMuseumsBot/1.0 (https://phoenix.boston; museum website lookup)"


def slugify(text):
    text = (text or "").lower().replace("&", " and ")
    text = re.sub(r"\([^)]*\)", " ", text)
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    return text[:80]


def http_text(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xml"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def sitemap_urls():
    xml = http_text(SITEMAP)
    return re.findall(r"<loc>([^<]+)</loc>", xml)


def parse_member(url, html):
    m = re.search(r'class="narm-member-website"\s*>\s*<a\s+href="([^"]+)"', html, re.I)
    website = clean_url(htmlmod.unescape(m.group(1))) if m else None
    title = ""
    tm = re.search(r"<title>([^<]+)</title>", html, re.I)
    if tm:
        title = htmlmod.unescape(tm.group(1))
        title = re.split(r"\s+[–\-|]\s+North American Reciprocal", title, maxsplit=1)[0]
        title = title.replace("*", "").strip(" –-|")
    slug = url.rstrip("/").rsplit("/", 1)[-1]
    return {"url": url, "slug": slug, "title": title, "website": website}


def fetch_one(url):
    try:
        html = http_text(url)
        return parse_member(url, html)
    except Exception as exc:
        return {"url": url, "slug": url.rstrip("/").rsplit("/", 1)[-1], "title": "", "website": None, "error": str(exc)}


def name_slugs(museum):
    names = [museum.get("museum") or ""]
    raw = names[0]
    for sep in ("|", "/", "–", "—"):
        if sep in raw:
            names.extend(p.strip() for p in raw.split(sep) if p.strip())
    city = museum.get("city") or ""
    out = []
    seen = set()
    for n in names:
        n = re.sub(r"[*†‡]+", "", n).strip()
        for candidate in (n, f"{n} {city}".strip() if city else n):
            s = slugify(candidate)
            if s and s not in seen:
                seen.add(s)
                out.append(s)
    return out


def significant_tokens(text):
    stop = {"museum", "museums", "art", "arts", "center", "centre", "gallery", "institute", "university", "college", "historic", "historical", "house", "garden", "gardens", "park", "society", "association", "foundation", "library"}
    return {t for t in norm(text).split() if len(t) > 2 and t not in stop}


def score_row(museum, row):
    if not row.get("website"):
        return 0
    name = museum.get("museum") or ""
    title = row.get("title") or ""
    key = norm(name)
    tkey = norm(title)
    ratio = SequenceMatcher(None, key, tkey).ratio()
    city = (museum.get("city") or "").lower()
    if city and (city in title.lower() or city in (row.get("slug") or "")):
        ratio += 0.1
    mt, rt = significant_tokens(name), significant_tokens(title)
    if mt and rt:
        overlap = len(mt & rt) / max(1, min(len(mt), len(rt)))
        ratio += 0.25 * overlap
    mslugs = name_slugs(museum)
    rslug = row.get("slug") or ""
    for s in mslugs:
        if not s or not rslug:
            continue
        if s == rslug:
            ratio += 0.5
        elif len(s) >= 12 and (s in rslug or rslug in s):
            ratio += 0.35
    return ratio


def pick_match(museum, by_slug, leftover):
    slugs = name_slugs(museum)
    for s in slugs:
        hits = by_slug.get(s) or []
        webbed = [h for h in hits if h.get("website")]
        if len(webbed) == 1:
            return webbed[0]["website"]
        if len(hits) == 1 and hits[0].get("website"):
            return hits[0]["website"]
        if len(webbed) > 1:
            city = (museum.get("city") or "").lower()
            if city:
                loc = [h for h in webbed if city in (h.get("title") or "").lower()]
                if len(loc) == 1:
                    return loc[0]["website"]
            return webbed[0]["website"]
    best, bests = None, 0
    for row in leftover:
        s = score_row(museum, row)
        if s > bests:
            bests, best = s, row
    if best and bests >= 0.82:
        return best["website"]
    return None


def main():
    museums = json.loads(MUSEUMS_PATH.read_text())
    cache = json.loads(CACHE_PATH.read_text()) if CACHE_PATH.exists() else {}
    narm_cache = json.loads(NARM_CACHE.read_text()) if NARM_CACHE.exists() else {}

    print("Fetching NARM member sitemap…", flush=True)
    urls = sitemap_urls()
    print(f"  {len(urls)} member pages", flush=True)

    pending = [u for u in urls if u not in narm_cache or (not narm_cache[u].get("website") and "error" in narm_cache[u])]
    print(f"  scraping {len(pending)} uncached/failed pages", flush=True)

    done = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = {pool.submit(fetch_one, u): u for u in pending}
        for fut in as_completed(futs):
            row = fut.result()
            narm_cache[row["url"]] = row
            done += 1
            if done % 50 == 0:
                NARM_CACHE.write_text(json.dumps(narm_cache, indent=2))
                with_web = sum(1 for v in narm_cache.values() if v.get("website"))
                print(f"  {done}/{len(pending)} scraped; {with_web} websites in cache", flush=True)

    NARM_CACHE.write_text(json.dumps(narm_cache, indent=2))
    rows = list(narm_cache.values())
    by_slug = {}
    for row in rows:
        by_slug.setdefault(row.get("slug") or "", []).append(row)

    assigned = 0
    narm_assigned = 0
    for m in museums:
        url = pick_match(m, by_slug, rows) if m.get("is_narm") else None
        if url:
            cache[str(m["id"])] = url
            m["website"] = url
            assigned += 1
            narm_assigned += 1
        elif cache.get(str(m["id"])):
            m["website"] = cache[str(m["id"])]
            assigned += 1
        else:
            m.pop("website", None)

    CACHE_PATH.write_text(json.dumps(cache, indent=2))
    MUSEUMS_PATH.write_text(json.dumps(museums, indent=2) + "\n")
    print(
        f"Wrote websites for {sum(1 for m in museums if m.get('website'))}/{len(museums)} "
        f"(NARM matched this pass: {narm_assigned})",
        flush=True,
    )


if __name__ == "__main__":
    main()
