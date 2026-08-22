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
let userLocation = null;
let selectedMuseumId = null;

// Initialize Lucide icons & map on load
document.addEventListener('DOMContentLoaded', () => {
  lucide.createIcons();
  initMap();
  loadData();
  setupEventListeners();
});

// Initialize Leaflet Map
function initMap() {
  map = L.map('map', {
    zoomControl: false
  }).setView([39.8283, -98.5795], 4);

  L.control.zoom({ position: 'topright' }).addTo(map);

  // CartoDB Voyager Map Tiles
  L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: 'abcd',
    maxZoom: 20
  }).addTo(map);

  // Marker Cluster Group
  markerClusterGroup = L.markerClusterGroup({
    maxClusterRadius: 45,
    spiderfyOnMaxZoom: true,
    showCoverageOnHover: false,
    zoomToBoundsOnClick: true,
    iconCreateFunction: function (cluster) {
      const count = cluster.getChildCount();
      let sizeClass = 'small';
      if (count > 25) sizeClass = 'medium';
      if (count > 75) sizeClass = 'large';
      
      return L.divIcon({
        html: `<div class="custom-cluster ${sizeClass}"><span>${count}</span></div>`,
        className: 'marker-cluster-custom',
        iconSize: L.point(40, 40)
      });
    }
  });

  // Plain Feature Group for unclustered individual pins
  plainMarkerGroup = L.featureGroup();

  if (clusterPinsEnabled) {
    map.addLayer(markerClusterGroup);
  } else {
    map.addLayer(plainMarkerGroup);
  }
}

// Load parsed museum data
async function loadData() {
  try {
    const res = await fetch('museums.json');
    if (!res.ok) {
      throw new Error(`HTTP error! status: ${res.status}`);
    }
    allMuseums = await res.json();
    console.log(`Loaded ${allMuseums.length} museums.`);
    
    updateProgramCounts(allMuseums);
    populateStateFilter(allMuseums);
    applyFilters();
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

// Apply Filters (Network, Search, State, Restrictions, Near Me)
function applyFilters() {
  const searchTerm = document.getElementById('searchInput').value.trim().toLowerCase();
  const selectedState = document.getElementById('stateFilter').value;
  const maxRadius = userLocation ? parseFloat(document.getElementById('radiusRange').value) : null;

  filteredMuseums = allMuseums.filter(m => {
    // Reciprocal Program Filter
    if (activeProgramFilter === 'narm') {
      if (!m.is_narm) return false;
    } else if (activeProgramFilter === 'roam') {
      if (!m.is_roam) return false;
    } else if (activeProgramFilter === 'dual') {
      if (!m.is_roam || !m.is_narm) return false;
    }

    // Search query match
    if (searchTerm) {
      const match = 
        (m.museum && m.museum.toLowerCase().includes(searchTerm)) ||
        (m.city && m.city.toLowerCase().includes(searchTerm)) ||
        (m.state && m.state.toLowerCase().includes(searchTerm)) ||
        (m.country && m.country.toLowerCase().includes(searchTerm)) ||
        (m.phone && m.phone.includes(searchTerm)) ||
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

    // Near Me distance filter
    if (userLocation && maxRadius && m.lat && m.lon) {
      const dist = getDistanceMiles(userLocation.lat, userLocation.lon, m.lat, m.lon);
      m.distance = dist;
      if (dist > maxRadius) return false;
    } else if (userLocation && (!m.lat || !m.lon)) {
      return false;
    }

    return true;
  });

  // If near me is active, sort by distance
  if (userLocation) {
    filteredMuseums.sort((a, b) => (a.distance || 99999) - (b.distance || 99999));
  }

  updateMapMarkers();
  renderMuseumList();
  updateStats();
}

// Update Markers on Leaflet Map
function updateMapMarkers() {
  if (markerClusterGroup) markerClusterGroup.clearLayers();
  if (plainMarkerGroup) plainMarkerGroup.clearLayers();
  markersById = {};

  const currentLayerGroup = clusterPinsEnabled ? markerClusterGroup : plainMarkerGroup;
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

      if (currentLayerGroup) {
        currentLayerGroup.addLayer(marker);
      }
      markersById[m.id] = marker;
      validBounds.push([m.lat, m.lon]);
    }
  });

  // Fit bounds if results exist and not empty
  if (validBounds.length > 0 && !selectedMuseumId) {
    if (validBounds.length === 1) {
      map.setView(validBounds[0], 12);
    } else if (validBounds.length < allMuseums.length) {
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

  let locationText = `📍 ${m.city ? m.city + ', ' : ''}${m.state}`;
  if (m.country && m.country !== 'United States' && m.country !== m.state) {
    locationText += ` (${m.country})`;
  }

  return `
    <div class="popup-container">
      <div class="popup-title">${m.museum}</div>
      <div class="popup-location">${locationText}</div>
      ${phoneHtml}
      <div class="card-badges">${programBadges} ${restrictionBadges}</div>
      ${notesHtml}
      <div class="popup-actions">
        <a href="${gmapsSearchUrl}" target="_blank" rel="noopener" class="popup-btn primary">
          🗺️ Google Maps
        </a>
        ${m.phone ? `<a href="tel:${m.phone.replace(/[^0-9+]/g, '')}" class="popup-btn phone">📞 Call</a>` : ''}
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
      <div class="card-badges">${programBadges} ${restrictionBadges}</div>
      ${notesHtml}
    `;

    card.addEventListener('click', () => {
      selectMuseum(m.id, true);
    });

    fragment.appendChild(card);
  });

  listContainer.appendChild(fragment);
}

// Select a Museum (Fly to marker and open popup)
function selectMuseum(id, zoomMap = true) {
  selectedMuseumId = id;
  const museum = allMuseums.find(m => m.id === id);
  if (!museum) return;

  document.querySelectorAll('.museum-card').forEach(c => c.classList.remove('selected'));
  const card = document.getElementById(`museum-card-${id}`);
  if (card) {
    card.classList.add('selected');
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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

// Toggle pin clustering mode
function setClusteringEnabled(enabled) {
  clusterPinsEnabled = enabled;
  localStorage.setItem('cluster_pins', enabled ? 'true' : 'false');

  const descEl = document.getElementById('clusterSettingDesc');
  if (descEl) {
    descEl.textContent = enabled
      ? 'Group crowded pins into cluster bubbles'
      : 'All individual pins visible (no disappearing)';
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

  updateMapMarkers();
}

// Update Stats counter
function updateStats() {
  const countEl = document.getElementById('resultsCount');
  countEl.textContent = `Showing ${filteredMuseums.length.toLocaleString()} of ${allMuseums.length.toLocaleString()} institutions`;
}

// Event Listeners setup
function setupEventListeners() {
  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');

  searchInput.addEventListener('input', () => {
    clearSearchBtn.style.display = searchInput.value ? 'block' : 'none';
    selectedMuseumId = null;
    applyFilters();
  });

  clearSearchBtn.addEventListener('click', () => {
    searchInput.value = '';
    clearSearchBtn.style.display = 'none';
    selectedMuseumId = null;
    applyFilters();
  });

  // Program / Network Chips
  document.querySelectorAll('.prog-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.prog-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      activeProgramFilter = chip.getAttribute('data-program');
      selectedMuseumId = null;
      applyFilters();
    });
  });

  // State dropdown
  document.getElementById('stateFilter').addEventListener('change', () => {
    selectedMuseumId = null;
    applyFilters();
  });

  // Restriction Chips
  document.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      activeChipFilter = chip.getAttribute('data-filter');
      selectedMuseumId = null;
      applyFilters();
    });
  });

  // Pin clustering toggle setting
  const clusterToggle = document.getElementById('clusterToggle');
  const clusterSettingDesc = document.getElementById('clusterSettingDesc');
  if (clusterToggle) {
    clusterToggle.checked = clusterPinsEnabled;
    if (clusterSettingDesc) {
      clusterSettingDesc.textContent = clusterPinsEnabled
        ? 'Group crowded pins into cluster bubbles'
        : 'All individual pins visible (no disappearing)';
    }
    clusterToggle.addEventListener('change', (e) => {
      setClusteringEnabled(e.target.checked);
    });
  }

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
  const radiusContainer = document.getElementById('radiusFilterContainer');
  const radiusRange = document.getElementById('radiusRange');
  const radiusValueText = document.getElementById('radiusValueText');
  const clearLocationBtn = document.getElementById('clearLocationBtn');

  nearMeBtn.addEventListener('click', () => {
    if (!navigator.geolocation) {
      alert('Geolocation is not supported by your browser.');
      return;
    }

    nearMeBtn.innerHTML = `<span>Locating...</span>`;

    navigator.geolocation.getCurrentPosition(
      pos => {
        userLocation = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude
        };

        nearMeBtn.innerHTML = `<i data-lucide="crosshair"></i><span>Near Me (Active)</span>`;
        lucide.createIcons();
        radiusContainer.style.display = 'flex';

        if (window.userCircle) map.removeLayer(window.userCircle);
        window.userCircle = L.circleMarker([userLocation.lat, userLocation.lon], {
          radius: 8,
          fillColor: '#38bdf8',
          color: '#ffffff',
          weight: 2,
          opacity: 1,
          fillOpacity: 0.9
        }).bindPopup('📍 Your Location').addTo(map);

        map.setView([userLocation.lat, userLocation.lon], 9);
        applyFilters();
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
    applyFilters();
  });

  clearLocationBtn.addEventListener('click', () => {
    userLocation = null;
    radiusContainer.style.display = 'none';
    if (window.userCircle) map.removeLayer(window.userCircle);
    nearMeBtn.innerHTML = `<i data-lucide="map-pin"></i><span>Near Me</span>`;
    lucide.createIcons();
    applyFilters();
  });

  // CSV Export
  document.getElementById('exportCsvBtn').addEventListener('click', exportToCsv);

  // Google Maps Modal
  const gmapsModal = document.getElementById('gmapsModal');
  document.getElementById('gmapsToggleBtn').addEventListener('click', () => {
    gmapsModal.classList.add('active');
  });

  document.getElementById('closeModalBtn').addEventListener('click', () => {
    gmapsModal.classList.remove('active');
  });

  document.getElementById('cancelModalBtn').addEventListener('click', () => {
    gmapsModal.classList.remove('active');
  });

  document.getElementById('saveGmapsKeyBtn').addEventListener('click', () => {
    const key = document.getElementById('gmapsKeyInput').value.trim();
    if (key) {
      localStorage.setItem('google_maps_api_key', key);
      alert('Google Maps API key saved! Loading Google Maps JavaScript SDK...');
      loadGoogleMapsSdk(key);
    }
    gmapsModal.classList.remove('active');
  });
}

// Export filtered museums to CSV
function exportToCsv() {
  if (filteredMuseums.length === 0) {
    alert('No museums to export.');
    return;
  }

  const headers = [
    'ID', 'Museum', 'City', 'State', 'Country', 'Phone', 'Programs',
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
