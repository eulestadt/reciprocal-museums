# 🏛️ Reciprocal Museums Explorer (NARM & ROAM)

An interactive map application pinning **1,772 reciprocal museums and cultural institutions** across North America from both the **NARM (North American Reciprocal Museum Association, Summer 2026 Listing)** and **ROAM (Reciprocal Organization of Associated Museums, August 2026 Listing)** networks.

---

## 🌟 Key Features

- **🌐 Multi-Network Support (NARM & ROAM)**:
  - **1,554 NARM Institutions**: North American Reciprocal Museum Association members across US, Canada, Bermuda, Cayman Islands, and Puerto Rico.
  - **631 ROAM Museums**: Reciprocal Organization of Associated Museums member institutions.
  - **413 Dual-Member Institutions**: Museums that participate in *both* NARM and ROAM networks.
  - Toggle between **All Networks**, **🏛️ NARM Only**, **🌲 ROAM Only**, or **⭐ Dual Members (Both)** with a single click.

- **🗺️ Interactive Map & Marker Density Controls**:
  - High-resolution interactive vector/tile map powered by Leaflet & CartoDB.
  - **Cluster Nearby Museums Setting Toggle**: Easily toggle between clustered count bubbles and unclustered mode where all individual pins stay visible even when densely crowded together.
  - Hover elevation (`riseOnHover`) so overlapping pins in dense metropolitan areas can be individually selected and inspected.
  - Custom SVG map pins color-coded by network membership and admission restrictions:
    - 🟡 **Gold Pin (`⭐`)**: Dual member of both NARM and ROAM networks.
    - 🔵 **Blue Pin (`🏛️`)**: NARM member institution.
    - 🟢 **Green Pin (`🌲`)**: ROAM member institution.
    - **`+` Pin Badge**: Radius rule applies (15, 25, or 50 miles).
    - **`*` Pin Badge**: Concert, event, or special exhibition restrictions apply.

- **🔍 Search & Deep Filtering**:
  - Instant real-time search across **Museum Name**, **City**, **State / Province**, **Country**, **US Zip Code (e.g. `90210`) / Canadian Postal Code**, **Phone Number**, or **Restriction Keywords**.
  - Dropdown filter by State / Province / Territory (supports 50 US States, Canadian Provinces, Bermuda, Cayman Islands, and Puerto Rico).
  - Restriction toggle chips: *All*, *✨ No Restrictions*, *📍 Radius Rule*, *‡ Exhibition Excl.*, ** Event Restr.*.

- **📍 "Near Me" & Zip Code Geolocation Radius**:
  - Search any **5-digit US Zip Code** or **Canadian Postal Code** or click **"Near Me"** to find all reciprocal museums within an adjustable 10–300 mile radius.
  - Real-time distance calculation in miles with nearest-first sorting and custom location markers.

- **⚙️ Settings Menu & Google Maps Integration**:
  - Dedicated **Settings Modal** accessible from the header.
  - **Cluster Nearby Museums Setting Toggle**: Switch seamlessly between clustered count bubbles and unclustered mode without losing or resetting your current map zoom level and camera position.
  - **Google Maps JavaScript API Integration**: Configure your API key in Settings for satellite and vector layers.
  - Every museum card & popup has a direct **"🗺️ Open in Google Maps"** navigation button with turn-by-turn directions (works with zero API key required).
  - Direct **"📞 Call Museum"** phone links with verified phone numbers.
  - Direct **"🔍 Web Search"** shortcuts to quickly check museum hours and exhibitions.

- **💾 Data Export**:
  - Export filtered museum lists to **CSV** or **GeoJSON** with complete program memberships, restriction details, phone numbers, and coordinates.

---

## 🚀 Quick Start (Running Locally)

To start the local web server:

```bash
cd /Users/phoenixwang/google-maps-app
python3 server.py
```

Then open your browser and go to:
👉 **[http://localhost:8000](http://localhost:8000)**

---

## 📁 Project Structure

```
google-maps-app/
├── NARM Institutions - Summer 2026 Listing.pdf # Official NARM source document (1,554 institutions)
├── ROAM Museums - August 2026 Listing.pdf     # Official ROAM source document (631 museums)
├── process_and_geocode.py                    # Multi-source extraction & concurrent geocoding
├── geocode_cache.json                        # Persistent geocode cache (1,700+ cached locations)
├── museums.json                              # Structured unified JSON dataset (1,772 institutions)
├── museums.geojson                           # Standard GeoJSON FeatureCollection (1,771 pinned points)
├── index.html                                # Web app UI with network filters & responsive layout
├── styles.css                                # Styling, custom pins, and badges
├── app.js                                    # Map rendering, multi-network filtering, and search
├── server.py                                 # Lightweight local Python web server
└── README.md                                 # Documentation
```
