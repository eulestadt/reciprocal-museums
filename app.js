// Reciprocal Museums Interactive Explorer (NARM & ROAM)
let allMuseums = [];
let filteredMuseums = [];
let map = null;
let markerClusterGroup = null;
let plainMarkerGroup = null;
let clusterPinsEnabled = localStorage.getItem('cluster_pins') !== 'false';
let markersById = {};
let activeProgramFilter = 'all';
let activeChipFilter = 'all';
let userLocation = null; // { lat, lon, label }
let activeZipLocation = null;
let selectedMuseumId = null;
let locationDot = null;
let radiusCircle = null;
let zipMarker = null;
const zipCache = {};
let searchDebounceTimeout = null;
const DEFAULT_DOCUMENT_TITLE = 'NARM & ROAM Reciprocal Museums Map | 1,772 Institutions';
const MOBILE_SHEET_MQ = '(max-width: 768px)';

function isMobileLayout() {
  return window.matchMedia(MOBILE_SHEET_MQ).matches;
}

function milesToMeters(miles) {
  return Number(miles) * 1609.344;
}

function getRadiusMiles() {
  const el = document.getElementById('radiusRange');
  return el ? Number(el.value) : 50;
}

function setMobileSheetExpanded(expanded) {
  const sidebar = document.getElementById('sidebar');
  const handle = document.getElementById('sheetHandle');
  if (!sidebar) return;
  sidebar.classList.toggle('sheet-expanded', expanded);
  if (handle) {
    handle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    const label = handle.querySelector('.sheet-handle-label');
    if (label) label.textContent = expanded ? 'Close search' : 'Search museums';
  }
}

function clearLocationOverlays() {
  if (!map) return;
  if (locationDot) {
    map.removeLayer(locationDot);
    locationDot = null;
  }
  if (radiusCircle) {
    map.removeLayer(radiusCircle);
    radiusCircle = null;
  }
  if (zipMarker) {
    map.removeLayer(zipMarker);
    zipMarker = null;
  }
}

function syncLocationCircle() {
  if (!map || !userLocation) {
    if (map && radiusCircle) {
      map.removeLayer(radiusCircle);
      radiusCircle = null;
    }
    return;
  }
  const latlng = L.latLng(userLocation.lat, userLocation.lon);
  const meters = milesToMeters(getRadiusMiles());
  if (radiusCircle) {
    radiusCircle.setLatLng(latlng);
    radiusCircle.setRadius(meters);
  } else {
    radiusCircle = L.circle(latlng, {
      radius: meters,
      color: '#38bdf8',
      weight: 2,
      opacity: 0.9,
      fillColor: '#38bdf8',
      fillOpacity: 0.12,
      interactive: false
    }).addTo(map);
  }
}

function fitMapToRadius() {
  if (!map || !radiusCircle) return;
  map.fitBounds(radiusCircle.getBounds(), {
    paddingTopLeft: [28, 28],
    paddingBottomRight: isMobileLayout() ? [28, 180] : [40, 40],
    maxZoom: 11
  });
}

function slugifyMuseumText(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'museum';
}

function museumSlug(m) {
  const base = slugifyMuseumText(m.museum);
  const loc = slugifyMuseumText(m.city || m.state || '');
  return loc ? `${m.id}-${base}-${loc}` : `${m.id}-${base}`;
}

function museumPermalinkPath(m) {
  return `/m/${museumSlug(m)}`;
}

function museumPermalinkLabel(m) {
  return `${location.host}${museumPermalinkPath(m)}`;
}

function museumIdFromPath() {
  const match = location.pathname.match(/^\/m\/(\d+)/);
  return match ? Number(match[1]) : null;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function websiteRowHtml(m) {
  if (!m.website) return '';
  let href = String(m.website).trim();
  if (!/^https?:\/\//i.test(href)) href = `https://${href}`;
  const label = href.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');
  return `<div class="card-url">🔗 <a href="${escapeHtml(href)}" class="museum-website" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a></div>`;
}

function syncMuseumUrl(museum, replace = false) {
  const path = museumPermalinkPath(museum);
  const state = { museumId: museum.id };
  if (location.pathname === path) {
    history.replaceState(state, '', path);
    return;
  }
  if (replace) history.replaceState(state, '', path);
  else history.pushState(state, '', path);
}

// Initialize Lucide icons & map on load
document.addEventListener('DOMContentLoaded', () => {
  lucide.createIcons();
  initMap();
  loadData();
  setupEventListeners();

  // Load Google Maps SDK if API key is stored
  const savedGmapsKey = localStorage.getItem('google_maps_api_key');
  if (savedGmapsKey) {
    loadGoogleMapsSdk(savedGmapsKey);
  }
});

// Initialize Leaflet Map
function initMap() {
  map = L.map('map', {
    zoomControl: false
  }).setView([39.8283, -98.5795], 4);

  L.control.zoom({ position: 'topright' }).addTo(map);

  // CARTO public Voyager tiles now serve blank placeholders. OSM first;
  // Esri World Street Map if OSM rejects the request (Referer / usage policy).
  const osmTiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
    referrerPolicy: 'strict-origin-when-cross-origin'
  });
  const esriTiles = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    {
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, USGS, Intermap, iPC, NRCAN, Esri Japan, METI, Esri China (Hong Kong), Esri (Thailand), TomTom',
      maxZoom: 19
    }
  );
  osmTiles.addTo(map);
  let usingEsriFallback = false;
  osmTiles.on('tileerror', () => {
    if (usingEsriFallback) return;
    usingEsriFallback = true;
    map.removeLayer(osmTiles);
    esriTiles.addTo(map);
  });

  markerClusterGroup = createMarkerClusterGroup();

  // Plain Feature Group for unclustered individual pins
  plainMarkerGroup = L.featureGroup();

  if (clusterPinsEnabled) {
    map.addLayer(markerClusterGroup);
  } else {
    map.addLayer(plainMarkerGroup);
  }
}

// Pin glyph is 28×38. Cluster while those glyphs would overlap, including
// pins stacked on the same spot. Wider radius at overview zooms so nearby
// cities clump instead of scattering unreadably small counts.
const PIN_ICON_WIDTH = 28;

function clusterRadiusForZoom(zoom) {
  // Pixel radius from cluster center. At overview zooms this is a bit
  // larger than the old fixed 45px so nearby cities clump; from street
  // zoom down it tracks the 28×38 pin so only overlapping glyphs merge,
  // including pins stacked on the same coordinates.
  if (zoom <= 3) return 72;
  if (zoom <= 4) return 60;
  if (zoom <= 5) return 50;
  if (zoom <= 6) return 44;
  if (zoom <= 8) return 36;
  if (zoom <= 10) return 28;
  if (zoom <= 12) return 16;
  if (zoom <= 14) return 12;
  return 8;
}

function createClusterIcon(cluster) {
  const count = cluster.getChildCount();
  let sizeClass = 'small';
  let size = 36;
  if (count >= 200) {
    sizeClass = 'xlarge';
    size = 56;
  } else if (count >= 75) {
    sizeClass = 'large';
    size = 48;
  } else if (count >= 25) {
    sizeClass = 'medium';
    size = 42;
  }

  return L.divIcon({
    html: `<div class="custom-cluster ${sizeClass}"><span>${count}</span></div>`,
    className: 'marker-cluster-custom',
    iconSize: L.point(size, size),
    iconAnchor: [size / 2, size / 2]
  });
}

function createMarkerClusterGroup() {
  return L.markerClusterGroup({
    maxClusterRadius: clusterRadiusForZoom,
    spiderfyOnMaxZoom: true,
    showCoverageOnHover: false,
    zoomToBoundsOnClick: true,
    removeOutsideVisibleBounds: true,
    animate: false,
    animateAddingMarkers: false,
    chunkedLoading: true,
    chunkInterval: 200,
    chunkDelay: 50,
    iconCreateFunction: createClusterIcon
  });
}

// Load parsed museum data
async function loadData() {
  try {
    const res = await fetch('/museums.json');
    if (!res.ok) {
      throw new Error(`HTTP error! status: ${res.status}`);
    }
    allMuseums = await res.json();
    console.log(`Loaded ${allMuseums.length} museums.`);
    
    updateProgramCounts(allMuseums);
    populateStateFilter(allMuseums);
    const pathMuseumId = museumIdFromPath();
    if (pathMuseumId) selectedMuseumId = pathMuseumId;
    applyFilters();
    if (pathMuseumId) {
      selectMuseum(pathMuseumId, true, { replace: true });
    }
  } catch (err) {
    console.error('Error loading museums:', err);
    document.getElementById('resultsCount').innerText = 'Loading data... (please refresh when geocoding completes)';
  }
}

// Update Program Count Badges
function updateProgramCounts(museums) {
  const allCount = museums.length;
  const narmCount = museums.filter(m => m.is_narm).length;
  const roamCount = museums.filter(m => m.is_roam).length;
  const dualCount = museums.filter(m => m.is_roam && m.is_narm).length;

  const elAll = document.getElementById('allNetworkCount');
  const elNarm = document.getElementById('narmCount');
  const elRoam = document.getElementById('roamCount');
  const elDual = document.getElementById('dualCount');

  if (elAll) elAll.textContent = allCount.toLocaleString();
  if (elNarm) elNarm.textContent = narmCount.toLocaleString();
  if (elRoam) elRoam.textContent = roamCount.toLocaleString();
  if (elDual) elDual.textContent = dualCount.toLocaleString();
}

// Populate State / Region Filter dropdown
function populateStateFilter(museums) {
  const stateSelect = document.getElementById('stateFilter');
  stateSelect.innerHTML = '<option value="">All Regions</option>';

  const regions = new Set();
  museums.forEach(m => {
    if (m.state && m.state !== 'Online') {
      if (m.country && m.country !== 'United States' && m.country !== m.state) {
        regions.add(`${m.state}, ${m.country}`);
      } else {
        regions.add(m.state);
      }
    } else if (m.country && m.country !== 'United States') {
      regions.add(m.country);
    }
  });

  const sortedRegions = Array.from(regions).sort();
  sortedRegions.forEach(reg => {
    const opt = document.createElement('option');
    opt.value = reg;
    opt.textContent = reg;
    stateSelect.appendChild(opt);
  });
}

// Pin marker colors and SVG icons
function getMarkerIcon(museum) {
  let color = '#3b82f6'; // Blue = NARM
  let symbol = '🏛️';

  if (museum.is_roam && museum.is_narm) {
    color = '#f59e0b'; // Gold = Dual
    symbol = '⭐';
  } else if (museum.is_roam) {
    color = '#10b981'; // Green = ROAM
    symbol = '🌲';
  }

  // Override symbol if radius or event restricted for quick identification
  if (museum.has_radius_restriction) {
    symbol = '+';
  } else if (museum.has_event_restriction) {
    symbol = '*';
  }

  const svgPin = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 42" width="28" height="38">
      <defs>
        <filter id="shadow-${museum.id}" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#000" flood-opacity="0.45"/>
        </filter>
      </defs>
      <path d="M16 0 C7.16 0 0 7.16 0 16 C0 26 16 42 16 42 C16 42 32 26 32 16 C32 7.16 24.84 0 16 0 Z" fill="${color}" filter="url(#shadow-${museum.id})"/>
      <circle cx="16" cy="15" r="10" fill="#ffffff" />
      <text x="16" y="19" font-size="11" font-weight="bold" font-family="sans-serif" fill="${color}" text-anchor="middle">${symbol}</text>
    </svg>
  `;

  return L.divIcon({
    html: svgPin,
    className: 'custom-map-pin',
    iconSize: [28, 38],
    iconAnchor: [14, 38],
    popupAnchor: [0, -34]
  });
}

// Calculate Haversine distance in miles
function getDistanceMiles(lat1, lon1, lat2, lon2) {
  const R = 3958.8;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = 
    Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * 
    Math.sin(dLon/2) * Math.sin(dLon/2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

// Lookup US 5-digit zip or Canadian postal code
async function lookupZipCode(inputStr) {
  const clean = inputStr.trim().toUpperCase();
  if (zipCache[clean]) return zipCache[clean];

  // 1. US 5-digit zip (e.g. 90210 or 90210-1234)
  const usZipMatch = clean.match(/^(\d{5})(?:-\d{4})?$/);
  if (usZipMatch) {
    const zip5 = usZipMatch[1];
    try {
      const res = await fetch(`https://api.zippopotam.us/us/${zip5}`);
      if (res.ok) {
        const data = await res.json();
        if (data.places && data.places.length > 0) {
          const p = data.places[0];
          const result = {
            zip: zip5,
            lat: parseFloat(p.latitude),
            lon: parseFloat(p.longitude),
            city: p['place name'],
            state: p['state abbreviation'] || p['state'],
            name: `${p['place name']}, ${p['state abbreviation'] || p['state']}`
          };
          zipCache[clean] = result;
          zipCache[zip5] = result;
          return result;
        }
      }
    } catch (e) {
      console.warn('Zippopotam US lookup failed, trying fallback:', e);
    }
  }

  // 2. Canadian postal code (e.g. M5S 2C6 or M5S)
  const caMatch = clean.match(/^([A-Z]\d[A-Z])(?:\s*(\d[A-Z]\d))?$/);
  if (caMatch) {
    const fsa = caMatch[1];
    try {
      const res = await fetch(`https://api.zippopotam.us/ca/${fsa}`);
      if (res.ok) {
        const data = await res.json();
        if (data.places && data.places.length > 0) {
          const p = data.places[0];
          const result = {
            zip: clean,
            lat: parseFloat(p.latitude),
            lon: parseFloat(p.longitude),
            city: p['place name'],
            state: p['state abbreviation'] || p['state'],
            name: `${p['place name']}, ${p['state abbreviation'] || p['state']}`
          };
          zipCache[clean] = result;
          return result;
        }
      }
    } catch (e) {
      console.warn('Zippopotam CA lookup failed:', e);
    }
  }

  // 3. Fallback OpenStreetMap Nominatim postal code search
  try {
    const nomUrl = `https://nominatim.openstreetmap.org/search?postalcode=${encodeURIComponent(clean)}&format=json&limit=1`;
    const res = await fetch(nomUrl, {
      headers: { 'Accept': 'application/json' }
    });
    if (res.ok) {
      const items = await res.json();
      if (items && items.length > 0) {
        const it = items[0];
        const parts = (it.display_name || '').split(',');
        const shortName = parts.slice(0, 2).join(', ').trim();
        const result = {
          zip: clean,
          lat: parseFloat(it.lat),
          lon: parseFloat(it.lon),
          city: parts[0] || '',
          state: parts[1] || '',
          name: shortName || clean
        };
        zipCache[clean] = result;
        return result;
      }
    }
  } catch (e) {
    console.warn('Nominatim fallback error:', e);
  }

  return null;
}

// Apply Filters (Network, Search, State, Restrictions, Location/Zip)
function applyFilters(options = {}) {
  const { autoFit = true, targetLocation = null } = options;
  const searchTerm = document.getElementById('searchInput').value.trim().toLowerCase();
  const selectedState = document.getElementById('stateFilter').value;
  filteredMuseums = allMuseums.filter(m => {
    // Reciprocal Program Filter
    if (activeProgramFilter === 'narm') {
      if (!m.is_narm) return false;
    } else if (activeProgramFilter === 'roam') {
      if (!m.is_roam) return false;
    } else if (activeProgramFilter === 'dual') {
      if (!m.is_roam || !m.is_narm) return false;
    }

    // Search query match (when not actively filtered by resolved zip location)
    if (searchTerm && !activeZipLocation) {
      const match = 
        (m.museum && m.museum.toLowerCase().includes(searchTerm)) ||
        (m.city && m.city.toLowerCase().includes(searchTerm)) ||
        (m.state && m.state.toLowerCase().includes(searchTerm)) ||
        (m.country && m.country.toLowerCase().includes(searchTerm)) ||
        (m.phone && m.phone.includes(searchTerm)) ||
        (m.website && m.website.toLowerCase().includes(searchTerm)) ||
        (m.roam_restriction_details && m.roam_restriction_details.toLowerCase().includes(searchTerm)) ||
        (m.narm_restriction_details && m.narm_restriction_details.toLowerCase().includes(searchTerm));
      if (!match) return false;
    }

    // State / Region match
    if (selectedState) {
      const stateMatch = m.state === selectedState || `${m.state}, ${m.country}` === selectedState || m.country === selectedState;
      if (!stateMatch) return false;
    }

    // Restriction chip match
    if (activeChipFilter === 'unrestricted') {
      const hasRestrictions = (m.roam_restrictions && m.roam_restrictions.trim() !== '') || 
                              (m.narm_restrictions && m.narm_restrictions.trim() !== '');
      if (hasRestrictions) return false;
    } else if (activeChipFilter === 'radius') {
      if (!m.has_radius_restriction) return false;
    } else if (activeChipFilter === 'exhibition') {
      if (!m.has_exhibition_restriction) return false;
    } else if (activeChipFilter === 'event') {
      if (!m.has_event_restriction) return false;
    }

    if (userLocation && m.lat && m.lon) {
      m.distance = getDistanceMiles(userLocation.lat, userLocation.lon, m.lat, m.lon);
    } else {
      delete m.distance;
    }

    return true;
  });

  // If location/zip is active, sort by distance
  if (userLocation) {
    filteredMuseums.sort((a, b) => (a.distance || 99999) - (b.distance || 99999));
  }

  updateMapMarkers({ autoFit, targetLocation });
  renderMuseumList();
  updateStats();
}

// Update Markers on Leaflet Map
function updateMapMarkers(options = {}) {
  const { autoFit = true, targetLocation = null } = options;
  if (markerClusterGroup) markerClusterGroup.clearLayers();
  if (plainMarkerGroup) plainMarkerGroup.clearLayers();
  markersById = {};

  const markers = [];
  const validBounds = [];

  filteredMuseums.forEach(m => {
    if (m.lat && m.lon) {
      const marker = L.marker([m.lat, m.lon], {
        icon: getMarkerIcon(m),
        title: m.museum,
        riseOnHover: true
      });

      marker.bindPopup(createPopupHtml(m), {
        maxWidth: 340,
        className: 'custom-leaflet-popup'
      });

      marker.on('click', () => {
        selectMuseum(m.id, false);
      });

      markers.push(marker);
      markersById[m.id] = marker;
      validBounds.push([m.lat, m.lon]);
    }
  });

  // addLayers rebuilds the cluster grid once; per-marker addLayer does it n times.
  if (clusterPinsEnabled && markerClusterGroup) {
    markerClusterGroup.addLayers(markers);
  } else if (plainMarkerGroup) {
    markers.forEach((marker) => plainMarkerGroup.addLayer(marker));
  }

  // Fit bounds or center map ONLY when autoFit is explicitly true
  if (autoFit && !selectedMuseumId) {
    if (targetLocation && targetLocation.lat && targetLocation.lon) {
      map.setView([targetLocation.lat, targetLocation.lon], 9);
    } else if (validBounds.length === 1) {
      map.setView(validBounds[0], 12);
    } else if (validBounds.length > 0 && validBounds.length < allMuseums.length) {
      map.fitBounds(validBounds, { padding: [40, 40], maxZoom: 14 });
    }
  }
}

// Generate Rich Popup HTML
function createPopupHtml(m) {
  const gmapsSearchUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(m.museum + ', ' + (m.city ? m.city + ', ' : '') + m.state + ' ' + (m.country || ''))}`;
  const googleSearchUrl = `https://www.google.com/search?q=${encodeURIComponent(m.museum + ' ' + (m.city || '') + ' ' + m.state)}`;

  let programBadges = '';
  if (m.is_roam && m.is_narm) {
    programBadges += `<span class="badge dual">⭐ Both NARM &amp; ROAM</span>`;
  } else if (m.is_narm) {
    programBadges += `<span class="badge narm">🏛️ NARM Member</span>`;
  } else if (m.is_roam) {
    programBadges += `<span class="badge roam">🌲 ROAM Member</span>`;
  }

  let restrictionBadges = '';
  if ((!m.roam_restrictions || m.roam_restrictions.trim() === '') && 
      (!m.narm_restrictions || m.narm_restrictions.trim() === '')) {
    restrictionBadges += `<span class="badge free">✨ 100% Free Admission</span>`;
  }
  if (m.has_radius_restriction) {
    restrictionBadges += `<span class="badge radius">📍 Radius Rule Applies</span>`;
  }
  if (m.has_exhibition_restriction) {
    restrictionBadges += `<span class="badge exhibition">‡ Exhibition Excl.</span>`;
  }
  if (m.has_event_restriction) {
    restrictionBadges += `<span class="badge event">* Events Restr.</span>`;
  }

  let notesHtml = '';
  if (m.narm_restriction_details || m.roam_restriction_details) {
    notesHtml += `<div class="card-details-note">`;
    if (m.narm_restriction_details) {
      notesHtml += `<span class="note-line"><strong>NARM Note:</strong> ${m.narm_restriction_details}</span>`;
    }
    if (m.roam_restriction_details) {
      notesHtml += `<span class="note-line"><strong>ROAM Note:</strong> ${m.roam_restriction_details}</span>`;
    }
    notesHtml += `</div>`;
  }

  let phoneHtml = '';
  if (m.phone) {
    phoneHtml = `<div class="card-phone">📞 <a href="tel:${m.phone.replace(/[^0-9+]/g, '')}">${m.phone}</a></div>`;
  }
  const urlHtml = websiteRowHtml(m);

  let locationText = `📍 ${m.city ? m.city + ', ' : ''}${m.state}`;
  if (m.country && m.country !== 'United States' && m.country !== m.state) {
    locationText += ` (${m.country})`;
  }

  return `
    <div class="popup-container">
      <div class="popup-title">${m.museum}</div>
      <div class="popup-location">${locationText}</div>
      ${phoneHtml}
      ${urlHtml}
      <div class="card-badges">${programBadges} ${restrictionBadges}</div>
      ${notesHtml}
      <div class="popup-actions">
        <a href="${gmapsSearchUrl}" target="_blank" rel="noopener" class="popup-btn primary">
          🗺️ Google Maps
        </a>
        ${m.phone ? `<a href="tel:${m.phone.replace(/[^0-9+]/g, '')}" class="popup-btn phone">📞 Call</a>` : ''}
        ${m.website ? `<a href="${escapeHtml(/^https?:\/\//i.test(m.website) ? m.website : 'https://' + m.website)}" target="_blank" rel="noopener noreferrer" class="popup-btn secondary">🌐 Website</a>` : ''}
        <a href="${googleSearchUrl}" target="_blank" rel="noopener" class="popup-btn secondary">
          🔍 Search
        </a>
      </div>
    </div>
  `;
}

// Render Sidebar Museum Cards
function renderMuseumList() {
  const listContainer = document.getElementById('museumList');
  listContainer.innerHTML = '';

  if (filteredMuseums.length === 0) {
    listContainer.innerHTML = `
      <div style="text-align:center; padding: 2.5rem 1rem; color: var(--text-muted);">
        <p style="font-size: 1.5rem; margin-bottom: 0.5rem;">🔍</p>
        <p><strong>No institutions found</strong></p>
        <p style="font-size: 0.8rem; margin-top: 0.3rem;">Try selecting All Networks or clearing active filters.</p>
      </div>
    `;
    return;
  }

  const fragment = document.createDocumentFragment();

  filteredMuseums.forEach(m => {
    const card = document.createElement('div');
    card.className = `museum-card ${m.id === selectedMuseumId ? 'selected' : ''}`;
    card.id = `museum-card-${m.id}`;

    let programBadges = '';
    if (m.is_roam && m.is_narm) {
      programBadges += `<span class="badge dual">⭐ Both NARM &amp; ROAM</span>`;
    } else if (m.is_narm) {
      programBadges += `<span class="badge narm">🏛️ NARM</span>`;
    } else if (m.is_roam) {
      programBadges += `<span class="badge roam">🌲 ROAM</span>`;
    }

    let restrictionBadges = '';
    if ((!m.roam_restrictions || m.roam_restrictions.trim() === '') && 
        (!m.narm_restrictions || m.narm_restrictions.trim() === '')) {
      restrictionBadges += `<span class="badge free">Free Admission</span>`;
    }
    if (m.has_radius_restriction) {
      restrictionBadges += `<span class="badge radius">📍 Radius Rule</span>`;
    }
    if (m.has_exhibition_restriction) {
      restrictionBadges += `<span class="badge exhibition">‡ Exhibition Excl.</span>`;
    }
    if (m.has_event_restriction) {
      restrictionBadges += `<span class="badge event">* Events</span>`;
    }

    let notesHtml = '';
    if (m.narm_restriction_details || m.roam_restriction_details) {
      notesHtml += `<div class="card-details-note">`;
      if (m.narm_restriction_details) {
        notesHtml += `<span class="note-line"><strong>NARM:</strong> ${m.narm_restriction_details}</span>`;
      }
      if (m.roam_restriction_details) {
        notesHtml += `<span class="note-line"><strong>ROAM:</strong> ${m.roam_restriction_details}</span>`;
      }
      notesHtml += `</div>`;
    }

    let distanceHtml = '';
    if (m.distance !== undefined) {
      distanceHtml = `<span class="card-distance">${m.distance.toFixed(1)} mi away</span>`;
    }

    let phoneHtml = '';
    if (m.phone) {
      phoneHtml = `<div class="card-phone">📞 <a href="tel:${m.phone.replace(/[^0-9+]/g, '')}">${m.phone}</a></div>`;
    }
    const urlHtml = websiteRowHtml(m);

    let locationText = `📍 ${m.city ? m.city + ', ' : ''}${m.state}`;
    if (m.country && m.country !== 'United States' && m.country !== m.state) {
      locationText += ` (${m.country})`;
    }

    card.innerHTML = `
      <div class="card-header">
        <div class="card-title">${m.museum}</div>
        ${distanceHtml}
      </div>
      <div class="card-location">
        <span>${locationText}</span>
      </div>
      ${phoneHtml}
      ${urlHtml}
      <div class="card-badges">${programBadges} ${restrictionBadges}</div>
      ${notesHtml}
    `;

    card.addEventListener('click', (event) => {
      if (event.target.closest('.museum-website')) {
        event.stopPropagation();
        return;
      }
      selectMuseum(m.id, true);
    });

    fragment.appendChild(card);
  });

  listContainer.appendChild(fragment);
}

// Select a Museum (Fly to marker and open popup)
function selectMuseum(id, zoomMap = true, options = {}) {
  selectedMuseumId = id;
  const museum = allMuseums.find(m => m.id === id);
  if (!museum) return;
  syncMuseumUrl(museum, options.replace === true);
  document.title = `${museum.museum} | NARM & ROAM Reciprocal Museums Map`;

  document.querySelectorAll('.museum-card').forEach(c => c.classList.remove('selected'));
  const card = document.getElementById(`museum-card-${id}`);
  if (card) {
    card.classList.add('selected');
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  if (isMobileLayout() && zoomMap) {
    setMobileSheetExpanded(false);
  }

  const marker = markersById[id];
  if (marker && zoomMap) {
    if (clusterPinsEnabled && markerClusterGroup) {
      markerClusterGroup.zoomToShowLayer(marker, () => {
        marker.openPopup();
      });
    } else {
      map.setView(marker.getLatLng(), Math.max(map.getZoom(), 12));
      marker.openPopup();
    }
  }
}

// Toggle pin clustering mode without altering current map center or zoom level
function setClusteringEnabled(enabled) {
  clusterPinsEnabled = enabled;
  localStorage.setItem('cluster_pins', enabled ? 'true' : 'false');

  const modalDescEl = document.getElementById('modalClusterSettingDesc');
  if (modalDescEl) {
    modalDescEl.textContent = enabled
      ? 'Group crowded pins into cluster bubbles'
      : 'All individual pins visible (no disappearing)';
  }

  const modalToggle = document.getElementById('modalClusterToggle');
  if (modalToggle) {
    modalToggle.checked = enabled;
  }

  if (map) {
    if (clusterPinsEnabled) {
      if (plainMarkerGroup && map.hasLayer(plainMarkerGroup)) map.removeLayer(plainMarkerGroup);
      if (markerClusterGroup && !map.hasLayer(markerClusterGroup)) map.addLayer(markerClusterGroup);
    } else {
      if (markerClusterGroup && map.hasLayer(markerClusterGroup)) map.removeLayer(markerClusterGroup);
      if (plainMarkerGroup && !map.hasLayer(plainMarkerGroup)) map.addLayer(plainMarkerGroup);
    }
  }

  // Preserve user's exact zoom level and camera center (do not auto-fit)
  updateMapMarkers({ autoFit: false });
}

// Update Stats counter
function updateStats() {
  const countEl = document.getElementById('resultsCount');
  countEl.textContent = `Showing ${filteredMuseums.length.toLocaleString()} of ${allMuseums.length.toLocaleString()} institutions`;
}

// Event Listeners setup
function setupEventListeners() {
  window.addEventListener('popstate', () => {
    const pathId = museumIdFromPath();
    if (pathId) {
      selectMuseum(pathId, true, { replace: true });
      return;
    }
    selectedMuseumId = null;
    document.title = DEFAULT_DOCUMENT_TITLE;
    document.querySelectorAll('.museum-card').forEach(c => c.classList.remove('selected'));
  });

  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const radiusContainer = document.getElementById('radiusFilterContainer');
  const radiusRange = document.getElementById('radiusRange');
  const radiusValueText = document.getElementById('radiusValueText');
  const clearLocationBtn = document.getElementById('clearLocationBtn');
  const locationSourceText = document.getElementById('locationSourceText');

  // Search & Zip Code Input Handler
  async function handleSearchChange() {
    const rawVal = searchInput.value;
    const query = rawVal.trim();
    clearSearchBtn.style.display = query ? 'block' : 'none';
    selectedMuseumId = null;

    if (!query) {
      if (activeZipLocation) {
        clearZipLocation(false);
      }
      applyFilters({ autoFit: false });
      return;
    }

    // Check if input is a US 5-digit zip or Canadian postal code
    const isUsZip = /^\d{5}(?:-\d{4})?$/.test(query);
    const isCaPostal = /^[A-Za-z]\d[A-Za-z](?:\s*\d[A-Za-z]\d)?$/.test(query);

    if (isUsZip || isCaPostal) {
      const loc = await lookupZipCode(query);
      if (loc) {
        activeZipLocation = loc;
        userLocation = {
          lat: loc.lat,
          lon: loc.lon,
          label: `Zip ${loc.zip || query} (${loc.name})`
        };

        if (radiusContainer) radiusContainer.style.display = 'flex';
        if (locationSourceText) locationSourceText.textContent = `📍 Zip ${loc.zip || query} (${loc.name})`;

        clearLocationOverlays();
        zipMarker = L.circleMarker([loc.lat, loc.lon], {
          radius: 9,
          fillColor: '#f59e0b',
          color: '#ffffff',
          weight: 2.5,
          opacity: 1,
          fillOpacity: 0.95
        }).bindPopup(`📍 <strong>Zip Code: ${loc.zip || query}</strong><br>${loc.name}`).addTo(map);

        syncLocationCircle();
        applyFilters({ autoFit: false, targetLocation: loc });
        fitMapToRadius();
        if (isMobileLayout()) setMobileSheetExpanded(true);
        return;
      }
    }

    // If active zip was set but user is now typing regular keywords
    if (activeZipLocation) {
      clearZipLocation(false);
    }

    applyFilters({ autoFit: true });
  }

  function clearZipLocation(resetInput = true) {
    activeZipLocation = null;
    if (userLocation && userLocation.label && userLocation.label.startsWith('Zip')) {
      userLocation = null;
      if (radiusContainer) radiusContainer.style.display = 'none';
      clearLocationOverlays();
    }
    if (resetInput && searchInput.value) {
      const isZip = /^\d{5}(?:-\d{4})?$/.test(searchInput.value.trim());
      if (isZip) {
        searchInput.value = '';
        clearSearchBtn.style.display = 'none';
      }
    }
  }

  searchInput.addEventListener('focus', () => {
    if (isMobileLayout()) setMobileSheetExpanded(true);
  });

  searchInput.addEventListener('input', () => {
    clearTimeout(searchDebounceTimeout);
    searchDebounceTimeout = setTimeout(() => {
      handleSearchChange();
    }, 250);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(searchDebounceTimeout);
      handleSearchChange();
    }
  });

  clearSearchBtn.addEventListener('click', () => {
    searchInput.value = '';
    clearSearchBtn.style.display = 'none';
    selectedMuseumId = null;
    clearZipLocation(false);
    applyFilters({ autoFit: false });
  });

  // Program / Network Chips
  document.querySelectorAll('.prog-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.prog-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      activeProgramFilter = chip.getAttribute('data-program');
      selectedMuseumId = null;
      applyFilters({ autoFit: true });
    });
  });

  // State dropdown
  document.getElementById('stateFilter').addEventListener('change', () => {
    selectedMuseumId = null;
    applyFilters({ autoFit: true });
  });

  // Restriction Chips
  document.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      activeChipFilter = chip.getAttribute('data-filter');
      selectedMuseumId = null;
      applyFilters({ autoFit: true });
    });
  });

  // Toggle List button
  const toggleListBtn = document.getElementById('toggleListBtn');
  if (toggleListBtn) {
    toggleListBtn.addEventListener('click', () => {
      const listEl = document.getElementById('museumList');
      if (listEl) {
        listEl.style.display = (listEl.style.display === 'none') ? 'flex' : 'none';
      }
    });
  }

  // Near Me Button
  const nearMeBtn = document.getElementById('nearMeBtn');
  nearMeBtn.addEventListener('click', () => {
    if (!navigator.geolocation) {
      alert('Geolocation is not supported by your browser.');
      return;
    }

    nearMeBtn.innerHTML = `<span>Locating...</span>`;

    navigator.geolocation.getCurrentPosition(
      pos => {
        activeZipLocation = null;
        userLocation = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          label: 'Your Current Location'
        };

        nearMeBtn.innerHTML = `<i data-lucide="crosshair"></i><span>Near Me (Active)</span>`;
        lucide.createIcons();
        if (radiusContainer) radiusContainer.style.display = 'flex';
        if (locationSourceText) locationSourceText.textContent = '📍 Your Location';

        clearLocationOverlays();
        locationDot = L.circleMarker([userLocation.lat, userLocation.lon], {
          radius: 8,
          fillColor: '#38bdf8',
          color: '#ffffff',
          weight: 2,
          opacity: 1,
          fillOpacity: 0.9
        }).bindPopup('📍 Your Location').addTo(map);

        syncLocationCircle();
        applyFilters({ autoFit: false });
        fitMapToRadius();
        if (isMobileLayout()) setMobileSheetExpanded(true);
      },
      err => {
        console.error(err);
        alert('Could not retrieve your location. Please check browser permissions.');
        nearMeBtn.innerHTML = `<i data-lucide="map-pin"></i><span>Near Me</span>`;
        lucide.createIcons();
      }
    );
  });

  radiusRange.addEventListener('input', () => {
    radiusValueText.textContent = `${radiusRange.value} miles`;
    syncLocationCircle();
  });

  clearLocationBtn.addEventListener('click', () => {
    userLocation = null;
    activeZipLocation = null;
    radiusContainer.style.display = 'none';
    clearLocationOverlays();
    nearMeBtn.innerHTML = `<i data-lucide="map-pin"></i><span>Near Me</span>`;
    lucide.createIcons();

    // If search box holds a 5-digit zip, clear it as well
    if (searchInput.value && /^\d{5}(?:-\d{4})?$/.test(searchInput.value.trim())) {
      searchInput.value = '';
      clearSearchBtn.style.display = 'none';
    }

    applyFilters({ autoFit: false });
  });

  const exportCsvBtn = document.getElementById('exportCsvBtn');
  if (exportCsvBtn) exportCsvBtn.addEventListener('click', exportToCsv);

  const sheetHandle = document.getElementById('sheetHandle');
  if (sheetHandle) {
    let dragStartY = null;
    let sheetDragged = false;
    sheetHandle.addEventListener('click', () => {
      if (!isMobileLayout()) return;
      if (sheetDragged) {
        sheetDragged = false;
        return;
      }
      const sidebar = document.getElementById('sidebar');
      setMobileSheetExpanded(!sidebar.classList.contains('sheet-expanded'));
    });
    sheetHandle.addEventListener('pointerdown', (event) => {
      if (!isMobileLayout()) return;
      dragStartY = event.clientY;
      sheetDragged = false;
    });
    sheetHandle.addEventListener('pointerup', (event) => {
      if (dragStartY == null) return;
      const dy = dragStartY - event.clientY;
      dragStartY = null;
      if (Math.abs(dy) < 28) return;
      sheetDragged = true;
      setMobileSheetExpanded(dy > 0);
    });
  }

  // Settings Modal Elements & Handlers
  const settingsModal = document.getElementById('settingsModal');
  const settingsToggleBtn = document.getElementById('settingsToggleBtn');
  const closeSettingsModalBtn = document.getElementById('closeSettingsModalBtn');
  const settingsModalBackdrop = document.getElementById('settingsModalBackdrop');
  const saveSettingsBtn = document.getElementById('saveSettingsBtn');
  const modalClusterToggle = document.getElementById('modalClusterToggle');
  const modalClusterSettingDesc = document.getElementById('modalClusterSettingDesc');
  const gmapsKeyInput = document.getElementById('gmapsKeyInput');
  const toggleKeyVisibilityBtn = document.getElementById('toggleKeyVisibilityBtn');
  const gmapsKeyStatus = document.getElementById('gmapsKeyStatus');
  const clearGmapsKeyBtn = document.getElementById('clearGmapsKeyBtn');

  function openSettingsModal() {
    if (modalClusterToggle) {
      modalClusterToggle.checked = clusterPinsEnabled;
    }
    if (modalClusterSettingDesc) {
      modalClusterSettingDesc.textContent = clusterPinsEnabled
        ? 'Group crowded pins into cluster bubbles'
        : 'All individual pins visible (no disappearing)';
    }

    const savedKey = localStorage.getItem('google_maps_api_key') || '';
    if (gmapsKeyInput) {
      gmapsKeyInput.value = savedKey;
      gmapsKeyInput.type = 'password';
    }
    if (gmapsKeyStatus) {
      if (savedKey) {
        gmapsKeyStatus.style.display = 'block';
        gmapsKeyStatus.textContent = '✓ Google Maps API Key configured & active in this browser';
      } else {
        gmapsKeyStatus.style.display = 'none';
      }
    }
    if (clearGmapsKeyBtn) {
      clearGmapsKeyBtn.style.display = savedKey ? 'inline-flex' : 'none';
    }

    settingsModal.classList.add('active');
    lucide.createIcons();
  }

  function closeSettingsModal() {
    settingsModal.classList.remove('active');
  }

  if (settingsToggleBtn) settingsToggleBtn.addEventListener('click', openSettingsModal);
  if (closeSettingsModalBtn) closeSettingsModalBtn.addEventListener('click', closeSettingsModal);
  if (settingsModalBackdrop) settingsModalBackdrop.addEventListener('click', closeSettingsModal);

  if (modalClusterToggle) {
    modalClusterToggle.addEventListener('change', (e) => {
      setClusteringEnabled(e.target.checked);
    });
  }

  if (toggleKeyVisibilityBtn && gmapsKeyInput) {
    toggleKeyVisibilityBtn.addEventListener('click', () => {
      const isPassword = gmapsKeyInput.type === 'password';
      gmapsKeyInput.type = isPassword ? 'text' : 'password';
      toggleKeyVisibilityBtn.innerHTML = isPassword ? `<i data-lucide="eye-off"></i>` : `<i data-lucide="eye"></i>`;
      lucide.createIcons();
    });
  }

  if (clearGmapsKeyBtn) {
    clearGmapsKeyBtn.addEventListener('click', () => {
      localStorage.removeItem('google_maps_api_key');
      if (gmapsKeyInput) gmapsKeyInput.value = '';
      if (gmapsKeyStatus) gmapsKeyStatus.style.display = 'none';
      clearGmapsKeyBtn.style.display = 'none';
    });
  }

  if (saveSettingsBtn) {
    saveSettingsBtn.addEventListener('click', () => {
      const key = gmapsKeyInput ? gmapsKeyInput.value.trim() : '';
      if (key) {
        localStorage.setItem('google_maps_api_key', key);
        loadGoogleMapsSdk(key);
      }
      closeSettingsModal();
    });
  }
}

// Export filtered museums to CSV
function exportToCsv() {
  if (filteredMuseums.length === 0) {
    alert('No museums to export.');
    return;
  }

  const headers = [
    'ID', 'Museum', 'City', 'State', 'Country', 'Phone', 'Website', 'Programs',
    'NARM Restrictions', 'NARM Restriction Details',
    'ROAM Restrictions', 'ROAM Restriction Details',
    'Latitude', 'Longitude'
  ];

  const rows = filteredMuseums.map(m => [
    m.id,
    `"${(m.museum || '').replace(/"/g, '""')}"`,
    `"${(m.city || '').replace(/"/g, '""')}"`,
    `"${(m.state || '').replace(/"/g, '""')}"`,
    `"${(m.country || '').replace(/"/g, '""')}"`,
    `"${(m.phone || '').replace(/"/g, '""')}"`,
    `"${(m.website || '').replace(/"/g, '""')}"`,
    `"${(m.programs || []).join('; ')}"`,
    `"${(m.narm_restrictions || '').replace(/"/g, '""')}"`,
    `"${(m.narm_restriction_details || '').replace(/"/g, '""')}"`,
    `"${(m.roam_restrictions || '').replace(/"/g, '""')}"`,
    `"${(m.roam_restriction_details || '').replace(/"/g, '""')}"`,
    m.lat || '',
    m.lon || ''
  ]);

  const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const encodedUri = encodeURI(csvContent);
  const link = document.createElement('a');
  link.setAttribute('href', encodedUri);
  link.setAttribute('download', 'Reciprocal_Museums_Export.csv');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// Optional Google Maps JS SDK Loader
function loadGoogleMapsSdk(apiKey) {
  if (window.google && window.google.maps) return;
  const script = document.createElement('script');
  script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&callback=initGoogleMap`;
  script.async = true;
  document.head.appendChild(script);
}

window.initGoogleMap = function () {
  console.log('Google Maps API loaded.');
};
