#!/usr/bin/env python3
"""Attach official museum websites from Wikidata / Wikipedia."""
import json
import math
import re
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MUSEUMS_PATH = ROOT / "museums.json"
CACHE_PATH = ROOT / "website_cache.json"
UA = "ReciprocalMuseumsBot/1.0 (https://phoenix.boston; museum website lookup)"
WD_JSON = [
    "/tmp/wd-museums.json",
    "/tmp/wd-zoos.json",
    "/tmp/wd-houses.json",
    "/tmp/wd-gardens.json",
    "/tmp/wd-centers.json",
    "/tmp/wd-galleries.json",
]
SKIP_HOSTS = {
    "wikipedia.org",
    "wikimedia.org",
    "wikidata.org",
    "facebook.com",
    "instagram.com",
    "twitter.com",
    "x.com",
    "youtube.com",
    "tripadvisor.com",
    "yelp.com",
    "google.com",
    "goo.gl",
    "nps.gov",
    "archive.org",
    "web.archive.org",
    "narmassociation.org",
    "engeniusweb.com",
    "joom.ag",
    "westmuse.org",
}

def http_json(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))

def norm(s):
    s = (s or "").lower().replace("&", " and ")
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    stop = {"the", "of", "and", "a", "an", "for", "at", "in"}
    return " ".join(t for t in s.split() if t not in stop)

def haversine(lat1, lon1, lat2, lon2):
    r = 3958.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dlat = p2 - p1
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlon / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))

def clean_url(url):
    if not url:
        return None
    url = url.strip().strip("[]{}<>.,;")
    url = re.sub(r"\s+", "", url)
    if url.startswith("//"):
        url = "https:" + url
    if not re.match(r"^https?://", url, re.I):
        if re.match(r"^[\w.-]+\.[a-z]{2,}", url, re.I):
            url = "https://" + url
        else:
            return None
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return None
    host = (parts.hostname or "").lower()
    if not host or any(host == s or host.endswith("." + s) for s in SKIP_HOSTS):
        return None
    if parts.scheme not in ("http", "https"):
        return None
    return urllib.parse.urlunsplit(("https" if parts.scheme == "http" else parts.scheme, parts.netloc, parts.path, "", ""))

def search_names(museum):
    names = [museum["museum"]]
    if "|" in museum["museum"]:
        names.extend(p.strip() for p in museum["museum"].split("|") if p.strip())
    if "/" in museum["museum"]:
        names.extend(p.strip() for p in museum["museum"].split("/") if p.strip())
    city = museum.get("city") or ""
    if city:
        names.append(f"{names[-1]} {city}")
        names.append(f"{museum['museum']} {city}")
    out, seen = [], set()
    for n in names:
        key = n.strip().lower()
        if key and key not in seen:
            seen.add(key)
            out.append(n.strip())
    return out

def load_wikidata_dump():
    rows = []
    for fn in WD_JSON:
        p = Path(fn)
        if not p.exists():
            continue
        data = json.loads(p.read_text())
        for b in data.get("results", {}).get("bindings", []):
            website = clean_url(b["website"]["value"])
            if not website:
                continue
            rows.append(
                {
                    "label": b["itemLabel"]["value"],
                    "website": website,
                    "lat": float(b["lat"]["value"]) if "lat" in b else None,
                    "lon": float(b["lon"]["value"]) if "lon" in b else None,
                    "n": norm(b["itemLabel"]["value"]),
                }
            )
    return rows

def match_dump(museum, dump, by_n):
    keys = [norm(n) for n in search_names(museum)]
    for key in keys:
        opts = by_n.get(key)
        if not opts:
            continue
        if museum.get("lat") and museum.get("lon"):
            geo = [o for o in opts if o["lat"] is not None]
            if geo:
                geo.sort(key=lambda o: haversine(museum["lat"], museum["lon"], o["lat"], o["lon"]))
                if haversine(museum["lat"], museum["lon"], geo[0]["lat"], geo[0]["lon"]) < 50:
                    return geo[0]["website"]
        return opts[0]["website"]
    best, bests = None, 0
    key0 = keys[0] if keys else ""
    for row in dump:
        if museum.get("lat") and row["lat"] is not None:
            if abs(museum["lat"] - row["lat"]) > 1.2 or abs((museum.get("lon") or 0) - row["lon"]) > 1.2:
                continue
        ratio = SequenceMatcher(None, key0, row["n"]).ratio()
        if ratio > bests:
            bests, best = ratio, row
    if best and bests >= 0.9:
        return best["website"]
    return None

def wd_search(query):
    url = "https://www.wikidata.org/w/api.php?" + urllib.parse.urlencode(
        {
            "action": "wbsearchentities",
            "search": query,
            "language": "en",
            "format": "json",
            "limit": 5,
        }
    )
    data = http_json(url)
    return data.get("search") or []

def wd_entity(qid):
    url = "https://www.wikidata.org/w/api.php?" + urllib.parse.urlencode(
        {"action": "wbgetentities", "ids": qid, "props": "claims|sitelinks", "format": "json"}
    )
    data = http_json(url)
    return data.get("entities", {}).get(qid) or {}

def official_from_claims(entity):
    claims = entity.get("claims") or {}
    for snak in claims.get("P856") or []:
        val = snak.get("mainsnak", {}).get("datavalue", {}).get("value")
        url = clean_url(val)
        if url:
            return url
    return None

def wiki_title(entity):
    return (entity.get("sitelinks") or {}).get("enwiki", {}).get("title")

def website_from_wikitext(text):
    patterns = [
        r"\{\{\s*Official(?:\s+website)?\s*\|\s*(?:1=)?\s*(https?://[^}\|\s]+)",
        r"\{\{\s*official(?:\s+website)?\s*\|\s*(?:1=)?\s*(https?://[^}\|\s]+)",
        r"\|\s*website\s*=\s*\{\{\s*URL\s*\|\s*([^}]+)\}",
        r"\|\s*website\s*=\s*\[?(https?://[^\]\|\s<{]+)",
        r"\|\s*homepage\s*=\s*\[?(https?://[^\]\|\s<{]+)",
        r"\|\s*website\s*=\s*\{\{\s*official(?:\s+website)?\s*\|([^}]+)\}",
    ]
    for pat in patterns:
        m = re.search(pat, text, re.I)
        if m:
            url = clean_url(m.group(1))
            if url:
                return url
    return None

def wiki_extract_website(title):
    url = "https://en.wikipedia.org/w/api.php?" + urllib.parse.urlencode(
        {
            "action": "query",
            "prop": "revisions|extlinks",
            "rvprop": "content",
            "rvslots": "main",
            "ellimit": 40,
            "titles": title,
            "format": "json",
        }
    )
    data = http_json(url)
    page = next(iter(data.get("query", {}).get("pages", {}).values()), {})
    revs = page.get("revisions") or []
    if revs:
        text = revs[0].get("slots", {}).get("main", {}).get("*") or ""
        found = website_from_wikitext(text[:12000])
        if found:
            return found
    links = [clean_url(item.get("*")) for item in page.get("extlinks") or []]
    links = [u for u in links if u]
    scored = []
    title_tokens = {t for t in set(norm(title).split()) if len(t) > 2}
    for link in links:
        parts = urllib.parse.urlsplit(link)
        host = parts.hostname or ""
        path = (parts.path or "").lower()
        host_tokens = set(re.split(r"[.-]", host))
        path_tokens = set(re.split(r"[^a-z0-9]+", path))
        score = len(title_tokens & host_tokens) + len(title_tokens & path_tokens)
        if "/place/" in link or "/visit/" in link or "/museum" in path:
            score += 1
        scored.append((score, -len(link), link))
    scored.sort(reverse=True)
    if scored and scored[0][0] >= 1:
        return scored[0][2]
    return None

def wiki_search_titles(query):
    url = "https://en.wikipedia.org/w/api.php?" + urllib.parse.urlencode(
        {
            "action": "query",
            "list": "search",
            "srsearch": query,
            "srlimit": 3,
            "format": "json",
        }
    )
    data = http_json(url)
    return [hit.get("title") for hit in (data.get("query") or {}).get("search") or [] if hit.get("title")]


def lookup_museum(museum):
    city = museum.get("city") or ""
    queries = [museum["museum"]]
    if city:
        queries.insert(0, f"{museum['museum']} {city}")
    if "|" in museum["museum"]:
        queries.append(museum["museum"].split("|")[-1].strip())
    seen_ids = set()
    for q in queries[:2]:
        try:
            hits = wd_search(q)
        except Exception:
            continue
        for hit in hits[:3]:
            qid = hit.get("id")
            if not qid or qid in seen_ids:
                continue
            seen_ids.add(qid)
            label = hit.get("label") or ""
            desc = hit.get("description") or ""
            ratio = SequenceMatcher(None, norm(museum["museum"]), norm(label)).ratio()
            if "|" in museum["museum"]:
                ratio = max(ratio, SequenceMatcher(None, norm(museum["museum"].split("|")[-1]), norm(label)).ratio())
            loc_blob = f"{label} {desc}".lower()
            loc_ok = (not city) or city.lower() in loc_blob or ratio >= 0.93
            if ratio < 0.78 or not loc_ok:
                continue
            try:
                ent = wd_entity(qid)
            except Exception:
                continue
            url = official_from_claims(ent)
            if url:
                return url
            title = wiki_title(ent)
            if title:
                try:
                    url = wiki_extract_website(title)
                except Exception:
                    url = None
                if url:
                    return url
            break
    seen_titles = set()
    for q in queries[:2]:
        try:
            titles = wiki_search_titles(q)
        except Exception:
            continue
        for title in titles:
            if not title or title in seen_titles:
                continue
            seen_titles.add(title)
            ratio = SequenceMatcher(None, norm(museum["museum"]), norm(title)).ratio()
            if "|" in museum["museum"]:
                ratio = max(
                    ratio,
                    SequenceMatcher(None, norm(museum["museum"].split("|")[-1]), norm(title)).ratio(),
                )
            if city and city.lower() in title.lower():
                ratio += 0.1
            if ratio < 0.72:
                continue
            try:
                url = wiki_extract_website(title)
            except Exception:
                url = None
            if url:
                return url
    return None

def main():
    museums = json.loads(MUSEUMS_PATH.read_text())
    cache = {}
    if CACHE_PATH.exists():
        cache = json.loads(CACHE_PATH.read_text())

    dump = load_wikidata_dump()
    by_n = {}
    for row in dump:
        by_n.setdefault(row["n"], []).append(row)

    assigned = 0
    need = []
    for m in museums:
        key = str(m["id"])
        if cache.get(key) or m.get("website"):
            url = m.get("website") or cache.get(key)
            m["website"] = url
            cache[key] = url
            assigned += 1
            continue
        url = match_dump(m, dump, by_n)
        if url:
            m["website"] = url
            cache[key] = url
            assigned += 1
        else:
            need.append(m)

    print(f"Dump/cache matched {assigned}; looking up {len(need)} remaining")

    def job(m):
        url = lookup_museum(m)
        return m["id"], url

    done = 0
    with ThreadPoolExecutor(max_workers=3) as pool:
        futs = [pool.submit(job, m) for m in need]
        for fut in as_completed(futs):
            mid, url = fut.result()
            done += 1
            if url:
                cache[str(mid)] = url
                assigned += 1
            if done % 25 == 0:
                CACHE_PATH.write_text(json.dumps(cache, indent=2))
                print(f"  lookup {done}/{len(need)} total with website {assigned}", flush=True)

    for m in museums:
        url = cache.get(str(m["id"]))
        if url:
            m["website"] = url
        else:
            m.pop("website", None)

    CACHE_PATH.write_text(json.dumps(cache, indent=2))
    MUSEUMS_PATH.write_text(json.dumps(museums, indent=2) + "\n")
    print(f"Wrote websites for {sum(1 for m in museums if m.get('website'))} / {len(museums)}")

if __name__ == "__main__":
    main()
