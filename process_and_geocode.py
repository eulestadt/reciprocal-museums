import pypdf
import requests
import json
import time
import os
import re
from difflib import SequenceMatcher
from concurrent.futures import ThreadPoolExecutor, as_completed
import threading

ROAM_PDF = 'ROAM Museums - August 2026 Listing.pdf'
NARM_PDF = 'NARM Institutions - Summer 2026 Listing.pdf'
OUTPUT_JSON = 'museums.json'
OUTPUT_GEOJSON = 'museums.geojson'
CACHE_FILE = 'geocode_cache.json'

cache_lock = threading.Lock()

STATE_LIST = [
    'Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
    'District of Columbia', 'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa',
    'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota',
    'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey',
    'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon',
    'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah',
    'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'
]

COUNTRIES = ['Bermuda', 'Canada', 'Cayman Islands', 'Puerto Rico', 'United States', 'Colombia', 'Mexico']

CANADA_PROVINCES = {
    'AB': 'Alberta', 'BC': 'British Columbia', 'MB': 'Manitoba', 'NB': 'New Brunswick',
    'NL': 'Newfoundland and Labrador', 'NS': 'Nova Scotia', 'NT': 'Northwest Territories',
    'NU': 'Nunavut', 'ON': 'Ontario', 'PE': 'Prince Edward Island', 'QC': 'Quebec',
    'SK': 'Saskatchewan', 'YT': 'Yukon'
}

NARM_RESTRICTION_MAP = {
    '*': 'Privileges may be restricted for concerts/lectures/special exhibitions and ticketed events.',
    '**': 'Privileges do not extend to members with a home institution within a 15-mile radius.',
    '***': 'Privileges do not extend within a 15-mile radius and may be restricted for concerts/lectures/special exhibitions/events.',
    '#': 'Privileges do not extend to members with a home institution within a 50-mile radius.',
    '##': 'Privileges do not apply to the Pacific Film Archive.',
    '^': 'Privileges are not extended to members of institutions that restrict to this institution.'
}

def parse_roam_pdf():
    print(f"Reading ROAM PDF: {ROAM_PDF}")
    reader = pypdf.PdfReader(ROAM_PDF)
    museums = []

    for page_idx, page in enumerate(reader.pages):
        chunks = []
        def visitor(text, cm, tm, font_dict, font_size):
            if text.strip():
                chunks.append({
                    'text': text.strip(),
                    'x': round(tm[4], 1),
                    'y': round(tm[5], 1)
                })
        page.extract_text(visitor_text=visitor)
        
        in_table = False
        current_entry = None
        
        for c in chunks:
            t, x = c['text'], c['x']
            if 'Restriction Details' in t:
                in_table = True
                continue
            if not in_table or (x > 750 and t.isdigit()):
                continue
                
            if x == 89.0:
                if current_entry:
                    museums.append(current_entry)
                current_entry = {
                    'page': page_idx + 1,
                    'state': t,
                    'city': '',
                    'museum': '',
                    'restrictions': '',
                    'restriction_details': ''
                }
            elif current_entry:
                if x == 169.0:
                    current_entry['city'] = t
                elif x in [704.0, 714.4] or (t in ['*', '+', '‡', '* +', '* ‡', '+ ‡', '* + ‡'] and not current_entry['restrictions']):
                    current_entry['restrictions'] = (current_entry['restrictions'] + ' ' + t).strip()
                elif x >= 780.0:
                    current_entry['restriction_details'] = (current_entry['restriction_details'] + ' ' + t).strip()
                else:
                    if t in ['*', '+', '‡', '* +', '* ‡', '+ ‡', '* + ‡']:
                        current_entry['restrictions'] = (current_entry['restrictions'] + ' ' + t).strip()
                    elif current_entry['restrictions'] or current_entry['restriction_details']:
                        current_entry['restriction_details'] = (current_entry['restriction_details'] + ' ' + t).strip()
                    elif not current_entry['city'] and current_entry['state'] != 'Online':
                        current_entry['city'] = t
                    else:
                        if current_entry['museum']:
                            current_entry['museum'] += ' ' + t
                        else:
                            current_entry['museum'] = t

        if current_entry:
            museums.append(current_entry)
            current_entry = None

    for m in museums:
        r = m['restrictions']
        m['has_event_restriction'] = '*' in r
        m['has_radius_restriction'] = '+' in r
        m['has_exhibition_restriction'] = '‡' in r
        
    print(f"Extracted {len(museums)} ROAM museums.")
    return museums

def parse_narm_pdf():
    print(f"Reading NARM PDF: {NARM_PDF}")
    reader = pypdf.PdfReader(NARM_PDF)
    raw_lines = []
    
    for pno, page in enumerate(reader.pages):
        chunks = []
        def visitor(text, cm, tm, font_dict, font_size):
            if text.strip():
                chunks.append({'text': text.strip(), 'x': round(tm[4], 1), 'y': round(tm[5], 1), 'size': round(font_size, 1)})
        page.extract_text(visitor_text=visitor)
        
        # 3 columns layout
        cols = [
            [c for c in chunks if c['x'] < 260],
            [c for c in chunks if 260 <= c['x'] < 515],
            [c for c in chunks if c['x'] >= 515]
        ]
        
        for cidx, col in enumerate(cols):
            col = sorted(col, key=lambda c: (-c['y'], c['x']))
            lines = []
            curr_line = []
            curr_y = None
            for c in col:
                if curr_y is None or abs(c['y'] - curr_y) <= 3.0:
                    curr_line.append(c)
                    curr_y = c['y']
                else:
                    curr_line.sort(key=lambda x: x['x'])
                    lines.append((curr_y, curr_line))
                    curr_line = [c]
                    curr_y = c['y']
            if curr_line:
                curr_line.sort(key=lambda x: x['x'])
                lines.append((curr_y, curr_line))
                
            for y, line_chunks in lines:
                raw_text = ''
                for item in line_chunks:
                    txt = item['text']
                    if not raw_text:
                        raw_text = txt
                    elif raw_text.endswith('-') or txt.startswith('-') or txt in [',', '.', '®', '*', '**', '***', '#', '##', '^'] or raw_text.endswith(('/', '(')):
                        raw_text += txt
                    elif txt.startswith((')', '/', ',')):
                        raw_text += txt
                    else:
                        raw_text += ' ' + txt
                raw_text = raw_text.strip()
                if not raw_text:
                    continue
                if y < 100 and (cidx < 2 or 'Restrictions' in raw_text or 'Preferred' in raw_text or '©' in raw_text or 'https://' in raw_text or 'radius' in raw_text):
                    continue
                if pno == 0 and cidx == 0 and y > 390:
                    continue
                if 'Preferred Service' in raw_text or 'All rights reserved' in raw_text or 'https://narmassociation.org' in raw_text:
                    continue
                if re.match(r'^\d+\s+Restrictions', raw_text):
                    continue
                if raw_text.startswith(('*NARM', '**NARM', '***NARM', '#NARM', '##NARM', '^NARM', '-mile radius')):
                    continue
                raw_lines.append({
                    'page': pno + 1,
                    'col': cidx + 1,
                    'y': y,
                    'text': raw_text
                })

    institutions = []
    current_country = 'United States'
    current_state = ''
    current_entry = None
    
    for l in raw_lines:
        t = l['text']
        cleaned_header = t.replace('®', '').strip()
        
        if cleaned_header in COUNTRIES:
            current_country = cleaned_header
            if current_country in ['Bermuda', 'Cayman Islands', 'Puerto Rico', 'Canada']:
                current_state = current_country
            elif current_country == 'United States':
                current_state = ''
            continue
            
        if cleaned_header in STATE_LIST:
            current_state = cleaned_header
            current_country = 'United States'
            continue
            
        if cleaned_header.startswith('District of Columbia'):
            current_state = 'District of Columbia'
            current_country = 'United States'
            if cleaned_header == 'District of Columbia, Washington':
                continue
                
        is_continuation = False
        if re.match(r'^\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}', t):
            is_continuation = True
        elif not re.search(r'^[A-Z][a-zA-Z\s.\'-]+,', t) and not re.match(r'^(AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT),', t):
            is_continuation = True
            
        if is_continuation and current_entry:
            current_entry['raw'] += ' ' + t
        else:
            if current_entry:
                institutions.append(current_entry)
            current_entry = {
                'country': current_country,
                'state': current_state,
                'raw': t
            }
            
    if current_entry:
        institutions.append(current_entry)
        
    cleaned_narm = []
    for item in institutions:
        country = item['country']
        state = item['state']
        raw = item['raw'].strip()
        
        can_match = re.match(r'^(AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT),\s*(.*?)$', raw)
        if can_match:
            prov_code = can_match.group(1)
            state = CANADA_PROVINCES.get(prov_code, prov_code)
            country = 'Canada'
            raw = can_match.group(2)
            
        phone = ''
        phone_match = re.search(r',?\s*(\+?1?[-.\s]?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}|\d{3}[-.\s]?\d{3}[-.\s]?\w{4}|\d{3}[-.\s]?\d{3}[-.\s]?\d{3}[-.\s]?\d{4}|\d{3}[-.\s]?\d{4}|\d{3}\.\d{3}\.\d{4})$', raw)
        if phone_match:
            phone = phone_match.group(1).strip()
            raw = raw[:phone_match.start()].strip()
            
        parts = raw.split(',', 1)
        if len(parts) >= 2:
            city = parts[0].strip()
            museum = parts[1].strip()
        else:
            city = ''
            museum = raw.strip()
            
        restr_symbols = []
        for sym in ['***', '**', '##', '#', '*', '^']:
            if sym in museum:
                restr_symbols.append(sym)
                museum = museum.replace(sym, '').strip()
                
        restrictions = ' '.join(restr_symbols).strip()
        museum = re.sub(r'\s+', ' ', museum).strip(' ,')
        
        restr_details = []
        for sym in restr_symbols:
            if sym in NARM_RESTRICTION_MAP:
                restr_details.append(f'{sym}: {NARM_RESTRICTION_MAP[sym]}')
                
        cleaned_narm.append({
            'country': country,
            'state': state,
            'city': city,
            'museum': museum,
            'phone': phone,
            'narm_restrictions': restrictions,
            'narm_restriction_details': ' | '.join(restr_details),
            'has_event_restriction': ('*' in restrictions or '***' in restrictions),
            'has_radius_restriction': ('**' in restrictions or '***' in restrictions or '#' in restrictions),
            'has_exhibition_restriction': ('*' in restrictions or '***' in restrictions)
        })
        
    print(f"Extracted {len(cleaned_narm)} NARM institutions.")
    return cleaned_narm

def clean_str(s):
    if not s: return ''
    s = s.lower()
    s = re.sub(r'\b(the|at|of|and|&|museum|art|center|history|historical|society|gallery|foundation|institute|inc|llc)\b', '', s)
    s = re.sub(r'[^a-z0-9]', '', s)
    return s

def are_matching(r, n):
    r_state = (r.get('state') or '').lower().strip()
    n_state = (n.get('state') or '').lower().strip()
    if r_state != n_state and r_state not in n_state and n_state not in r_state:
        return False
        
    r_city = (r.get('city') or '').lower().strip()
    n_city = (n.get('city') or '').lower().strip()
    
    r_norm = clean_str(r['museum'])
    n_norm = clean_str(n['museum'])
    
    if r_norm == n_norm and r_norm != '':
        return True
        
    if r_city and n_city and (r_city == n_city or r_city in n_city or n_city in r_city):
        if r_norm in n_norm or n_norm in r_norm:
            return True
        ratio = SequenceMatcher(None, r_norm, n_norm).ratio()
        if ratio > 0.75:
            return True
            
    if r_norm and n_norm and (r_norm in n_norm or n_norm in r_norm) and min(len(r_norm), len(n_norm)) >= 8:
        return True
        
    return False

def merge_roam_and_narm(roam_list, narm_list):
    matched_narm_idx = set()
    merged_list = []

    for r in roam_list:
        match_found = None
        for nidx, n in enumerate(narm_list):
            if nidx not in matched_narm_idx and are_matching(r, n):
                match_found = n
                matched_narm_idx.add(nidx)
                break
                
        if match_found:
            merged_item = {
                'museum': r['museum'],
                'city': r['city'] or match_found['city'],
                'state': r['state'],
                'country': match_found.get('country', 'United States'),
                'phone': match_found.get('phone', ''),
                'programs': ['ROAM', 'NARM'],
                'is_roam': True,
                'is_narm': True,
                'roam_restrictions': r.get('restrictions', ''),
                'roam_restriction_details': r.get('restriction_details', ''),
                'narm_restrictions': match_found.get('narm_restrictions', ''),
                'narm_restriction_details': match_found.get('narm_restriction_details', ''),
                'has_event_restriction': r.get('has_event_restriction', False) or match_found.get('has_event_restriction', False),
                'has_radius_restriction': r.get('has_radius_restriction', False) or match_found.get('has_radius_restriction', False),
                'has_exhibition_restriction': r.get('has_exhibition_restriction', False) or match_found.get('has_exhibition_restriction', False),
                'lat': r.get('lat'),
                'lon': r.get('lon'),
                'matched_address': r.get('matched_address')
            }
            merged_list.append(merged_item)
        else:
            state_val = r.get('state', '')
            country_val = 'United States'
            if state_val in ['Bermuda', 'Canada', 'Cayman Islands', 'Puerto Rico', 'Colombia', 'Mexico', 'Online']:
                country_val = state_val
            merged_item = {
                'museum': r['museum'],
                'city': r['city'],
                'state': state_val,
                'country': country_val,
                'phone': '',
                'programs': ['ROAM'],
                'is_roam': True,
                'is_narm': False,
                'roam_restrictions': r.get('restrictions', ''),
                'roam_restriction_details': r.get('restriction_details', ''),
                'narm_restrictions': '',
                'narm_restriction_details': '',
                'has_event_restriction': r.get('has_event_restriction', False),
                'has_radius_restriction': r.get('has_radius_restriction', False),
                'has_exhibition_restriction': r.get('has_exhibition_restriction', False),
                'lat': r.get('lat'),
                'lon': r.get('lon'),
                'matched_address': r.get('matched_address')
            }
            merged_list.append(merged_item)

    for nidx, n in enumerate(narm_list):
        if nidx not in matched_narm_idx:
            merged_item = {
                'museum': n['museum'],
                'city': n['city'],
                'state': n['state'],
                'country': n['country'],
                'phone': n['phone'],
                'programs': ['NARM'],
                'is_roam': False,
                'is_narm': True,
                'roam_restrictions': '',
                'roam_restriction_details': '',
                'narm_restrictions': n.get('narm_restrictions', ''),
                'narm_restriction_details': n.get('narm_restriction_details', ''),
                'has_event_restriction': n.get('has_event_restriction', False),
                'has_radius_restriction': n.get('has_radius_restriction', False),
                'has_exhibition_restriction': n.get('has_exhibition_restriction', False),
                'lat': None,
                'lon': None,
                'matched_address': None
            }
            merged_list.append(merged_item)

    for idx, m in enumerate(merged_list):
        m['id'] = idx + 1
        
    print(f"Merged total of {len(merged_list)} institutions ({len(matched_narm_idx)} dual members).")
    return merged_list

def load_cache():
    if os.path.exists(CACHE_FILE):
        try:
            with open(CACHE_FILE, 'r', encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            return {}
    return {}

def save_cache(cache):
    with cache_lock:
        with open(CACHE_FILE, 'w', encoding='utf-8') as f:
            json.dump(cache, f, indent=2, ensure_ascii=False)

def geocode_query_arcgis(query, cache, session):
    with cache_lock:
        if query in cache and cache[query] is not None:
            return cache[query]
    
    headers = {'User-Agent': 'ReciprocalMuseumsApp/2.0'}
    url = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates'
    try:
        res = session.get(url, params={'f': 'json', 'singleLine': query, 'maxLocations': 1}, headers=headers, timeout=6)
        if res.status_code == 200:
            data = res.json()
            if data.get('candidates') and len(data['candidates']) > 0:
                cand = data['candidates'][0]
                loc = cand.get('location', {})
                result = {
                    'lat': round(loc.get('y', 0.0), 6),
                    'lon': round(loc.get('x', 0.0), 6),
                    'address': cand.get('address', '')
                }
                with cache_lock:
                    cache[query] = result
                return result
    except Exception:
        pass
        
    with cache_lock:
        cache[query] = None
    return None

def process_single_museum(m, cache, session):
    if m.get('lat') is not None and m.get('lon') is not None:
        return m

    if m.get('state') == 'Online':
        m['lat'] = None
        m['lon'] = None
        m['is_online'] = True
        return m
        
    m['is_online'] = False
    clean_mus = re.sub(r'\(formerly.*?\)', '', m['museum']).strip()
    clean_mus = re.sub(r'\|.*', '', clean_mus).strip()
    
    country = m.get('country', '')
    state = m.get('state', '')
    city = m.get('city', '')
    
    # Try 1: Museum + City + State + Country
    loc_parts = [clean_mus, city, state, country if country not in ['United States', ''] else '']
    q1 = ', '.join([p for p in loc_parts if p])
    geo = geocode_query_arcgis(q1, cache, session)
    
    # Try 2: Museum + City + State
    if not geo and (city or state):
        q2 = f"{clean_mus}, {city}, {state}".strip(' ,')
        geo = geocode_query_arcgis(q2, cache, session)
        
    # Try 3: Museum + State + Country
    if not geo and state:
        q3 = f"{clean_mus}, {state}, {country}".strip(' ,')
        geo = geocode_query_arcgis(q3, cache, session)
        
    # Try 4: City + State fallback
    if not geo and (city or state):
        q4 = f"{city}, {state}, {country}".strip(' ,')
        geo = geocode_query_arcgis(q4, cache, session)
        
    if geo:
        m['lat'] = geo['lat']
        m['lon'] = geo['lon']
        m['matched_address'] = geo.get('address')
    else:
        m['lat'] = None
        m['lon'] = None
        
    return m

def geocode_all_concurrent(museums):
    cache = load_cache()
    print(f"Loaded existing cache with {len(cache)} entries.")
    
    num_workers = 12
    sessions = [requests.Session() for _ in range(num_workers)]
    total = len(museums)
    completed = 0
    
    to_geocode = [m for m in museums if m.get('lat') is None or m.get('lon') is None]
    print(f"{total - len(to_geocode)} museums already have coordinates. Geocoding {len(to_geocode)} new locations...")
    
    with ThreadPoolExecutor(max_workers=num_workers) as executor:
        future_to_m = {}
        for idx, m in enumerate(to_geocode):
            session = sessions[idx % len(sessions)]
            fut = executor.submit(process_single_museum, m, cache, session)
            future_to_m[fut] = m
            
        for fut in as_completed(future_to_m):
            completed += 1
            if completed % 50 == 0 or completed == len(to_geocode):
                print(f"Geocoded {completed}/{len(to_geocode)} locations...")
                save_cache(cache)
                
    save_cache(cache)
    print("All locations geocoded successfully!")
    return museums

def export_data(museums):
    with open(OUTPUT_JSON, 'w', encoding='utf-8') as f:
        json.dump(museums, f, indent=2, ensure_ascii=False)
    print(f"Saved {OUTPUT_JSON} ({len(museums)} total institutions)")
    
    features = []
    for m in museums:
        if m['lat'] is not None and m['lon'] is not None:
            feat = {
                'type': 'Feature',
                'geometry': {
                    'type': 'Point',
                    'coordinates': [m['lon'], m['lat']]
                },
                'properties': {
                    'id': m['id'],
                    'museum': m['museum'],
                    'city': m['city'],
                    'state': m['state'],
                    'country': m.get('country', 'United States'),
                    'phone': m.get('phone', ''),
                    'programs': m.get('programs', []),
                    'is_roam': m.get('is_roam', False),
                    'is_narm': m.get('is_narm', False),
                    'roam_restrictions': m.get('roam_restrictions', ''),
                    'roam_restriction_details': m.get('roam_restriction_details', ''),
                    'narm_restrictions': m.get('narm_restrictions', ''),
                    'narm_restriction_details': m.get('narm_restriction_details', ''),
                    'has_event_restriction': m.get('has_event_restriction', False),
                    'has_radius_restriction': m.get('has_radius_restriction', False),
                    'has_exhibition_restriction': m.get('has_exhibition_restriction', False)
                }
            }
            features.append(feat)
            
    geojson = {
        'type': 'FeatureCollection',
        'features': features
    }
    
    with open(OUTPUT_GEOJSON, 'w', encoding='utf-8') as f:
        json.dump(geojson, f, indent=2, ensure_ascii=False)
    print(f"Saved {OUTPUT_GEOJSON} ({len(features)} points pinned)")

if __name__ == '__main__':
    roam = parse_roam_pdf()
    narm = parse_narm_pdf()
    merged = merge_roam_and_narm(roam, narm)
    merged = geocode_all_concurrent(merged)
    export_data(merged)
