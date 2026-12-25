/* ============================================================
   CafeFinder — script.js (installable PWA version)
   Free services only (no API keys, no payment):
   • Map tiles ..... OpenStreetMap via Leaflet
   • Place search .. Nominatim (OpenStreetMap geocoder)
   • Café search ... Overpass API (OpenStreetMap data)
   • Directions .... OpenStreetMap routing (walking)
   Café details (hours / phone / website / Wi-Fi / outdoor /
   step-free) are shown ONLY when OpenStreetMap lists them —
   nothing is invented. Favourites live in localStorage on
   this device. Edit CONFIG below to change the defaults.
   ============================================================ */

const CONFIG = {
  // Place loaded when the app first opens. Change to your city!
  defaultPlace: "Connaught Place, New Delhi",
  // Most café cards to show at once (nearest ones win).
  maxResults: 60,
  // Overpass mirrors, tried in order if one is busy.
  overpassEndpoints: [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass-api.de/api/interpreter",
  ],
  nominatimEndpoint: "https://nominatim.openstreetmap.org/search",
};

const FAVOURITES_KEY = "cafefinder:favourites:v1";
const INSTALL_DISMISSED_KEY = "cafefinder:install-dismissed:v1";

/* ---------------- State ---------------- */
const state = {
  map: null,
  markersLayer: null,
  youMarker: null,
  cafes: [],               // all cafés from the last search
  markersById: new Map(),  // café id -> Leaflet marker
  origin: null,            // { lat, lon, label } the search centre
  userLocation: null,      // { lat, lon } once "Near me" succeeds
  activeId: null,
  filters: new Set(),      // favourites | openNow | wifi | outdoor | wheelchair
  favourites: loadFavourites(), // id -> { cafe, status, rating, note, savedAt }
};

/* ---------------- Elements ---------------- */
const els = {
  form: document.getElementById("search-form"),
  input: document.getElementById("search-input"),
  radius: document.getElementById("radius-select"),
  searchBtn: document.getElementById("search-btn"),
  nearMeBtn: document.getElementById("near-me-btn"),
  title: document.getElementById("results-title"),
  status: document.getElementById("status"),
  list: document.getElementById("cafe-list"),
  empty: document.getElementById("empty-state"),
  emptyBody: document.getElementById("empty-state-body"),
  filter: document.getElementById("filter-input"),
  sort: document.getElementById("sort-select"),
  filterChips: [...document.querySelectorAll(".filter-chip")],
  toast: document.getElementById("toast"),
  installBtn: document.getElementById("install-btn"),
  installBanner: document.getElementById("install-banner"),
  installBannerBody: document.getElementById("install-banner-body"),
  installBannerAction: document.getElementById("install-banner-action"),
  installBannerClose: document.getElementById("install-banner-close"),
  offlineBanner: document.getElementById("offline-banner"),
};

/* ---------------- Favourites (localStorage) ---------------- */
function loadFavourites() {
  try {
    const raw = localStorage.getItem(FAVOURITES_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveFavourites() {
  try {
    localStorage.setItem(FAVOURITES_KEY, JSON.stringify(state.favourites));
  } catch {
    /* storage full/blocked — favourites just won't persist */
  }
}

function isFavourite(id) {
  return Object.prototype.hasOwnProperty.call(state.favourites, id);
}

function toggleFavourite(cafe) {
  if (isFavourite(cafe.id)) {
    delete state.favourites[cafe.id];
    showToast(`Removed ${cafe.name} from favourites`);
  } else {
    state.favourites[cafe.id] = {
      cafe: snapshotCafe(cafe),
      status: "want", // "want" = want to try, "been" = been here
      rating: 0,
      note: "",
      savedAt: Date.now(),
    };
    showToast(`♥ Saved ${cafe.name} to favourites`);
  }
  saveFavourites();
  render({ fitMap: false });
}

// Keep only what a card needs, so saved cafés render even when
// they aren't in the current search results.
function snapshotCafe(cafe) {
  const { id, osmId, type, name, lat, lon, address, openingHours,
          phone, website, wifi, outdoor, wheelchair, distanceKm } = cafe;
  return { id, osmId, type, name, lat, lon, address, openingHours,
           phone, website, wifi, outdoor, wheelchair, distanceKm };
}

/* ---------------- Toast ---------------- */
let toastTimer = null;
function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2600);
}

/* ---------------- Map setup ---------------- */
function initMap() {
  state.map = L.map("map", { scrollWheelZoom: true }).setView([20.5937, 78.9629], 5);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  }).addTo(state.map);

  state.markersLayer = L.layerGroup().addTo(state.map);
}

function cafeIcon(active = false) {
  return L.divIcon({
    className: "", // stop Leaflet's default white box
    html: `<div class="cafe-pin${active ? " active" : ""}"><span>☕</span></div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 32],
    popupAnchor: [0, -30],
  });
}

function youIcon() {
  return L.divIcon({
    className: "",
    html: '<div class="you-pin"></div>',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}

/* ---------------- Helpers ---------------- */
function setStatus(message, isError = false) {
  els.status.textContent = message;
  els.status.classList.toggle("error", isError);
}

function setBusy(busy) {
  els.searchBtn.disabled = busy;
  els.nearMeBtn.disabled = busy;
  els.searchBtn.textContent = busy ? "Searching…" : "Search cafés";
}

function distanceKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) *
      Math.cos((b.lat * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function formatDistance(km) {
  if (typeof km !== "number" || Number.isNaN(km)) return "";
  if (km < 1) return `${Math.round(km * 1000)} m away`;
  return `${km.toFixed(1)} km away`;
}

// Build a readable address from OpenStreetMap tags (often partial).
function buildAddress(tags, fallbackArea) {
  if (tags["addr:full"]) return tags["addr:full"];
  const parts = [
    [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" "),
    tags["addr:suburb"] || tags["addr:neighbourhood"],
    tags["addr:city"] || tags["addr:town"] || tags["addr:village"],
    tags["addr:postcode"],
  ].filter(Boolean);
  if (parts.length) return parts.join(", ");
  return fallbackArea
    ? `Near ${fallbackArea} · exact address not listed on OpenStreetMap`
    : "Address not listed on OpenStreetMap";
}

// Free walking directions. This Google Maps URL opens the Maps
// app on Android (and Apple/Google Maps elsewhere) — no API key.
function directionsUrl(cafe) {
  const params = new URLSearchParams({
    api: "1",
    destination: `${cafe.lat},${cafe.lon}`,
    travelmode: "walking",
  });
  const start = state.userLocation || state.origin;
  if (start) params.set("origin", `${start.lat},${start.lon}`);
  return `https://www.google.com/maps/dir/?${params}`;
}

function osmUrl(cafe) {
  return `https://www.openstreetmap.org/${cafe.type}/${cafe.osmId}`;
}

function websiteUrl(cafe) {
  if (!cafe.website) return "";
  return cafe.website.startsWith("http") ? cafe.website : `https://${cafe.website}`;
}

function websiteLabel(cafe) {
  try {
    return new URL(websiteUrl(cafe)).hostname.replace(/^www\./, "");
  } catch {
    return cafe.website;
  }
}

/* ---------------- Opening hours ("Open now") ----------------
   Parses the common OpenStreetMap opening_hours shapes:
   "24/7", "Mo-Su 08:00-22:00", "Mo-Fr 09:00-18:00; Sa 10:00-14:00",
   "08:00-22:00", comma-separated ranges, overnight "18:00-02:00",
   "off"/"closed" days. Returns true / false, or null when the
   format is too unusual to judge reliably (then we show the raw
   hours text and never claim open/closed).                   */
const DAY_CODES = { mo: 1, tu: 2, we: 3, th: 4, fr: 5, sa: 6, su: 0 };

function parseDaySpec(spec) {
  const days = new Set();
  for (const part of spec.toLowerCase().split(",")) {
    const range = part.trim().match(/^(mo|tu|we|th|fr|sa|su)\s*-\s*(mo|tu|we|th|fr|sa|su)$/);
    const single = part.trim().match(/^(mo|tu|we|th|fr|sa|su)$/);
    if (range) {
      let d = DAY_CODES[range[1]];
      const end = DAY_CODES[range[2]];
      for (let i = 0; i < 7; i++) {
        days.add(d);
        if (d === end) break;
        d = (d + 1) % 7;
      }
    } else if (single) {
      days.add(DAY_CODES[single[1]]);
    } else {
      return null;
    }
  }
  return days;
}

function openNow(openingHours, now = new Date()) {
  if (!openingHours) return null;
  const text = openingHours.trim();
  if (/^24\/7$/i.test(text)) return true;

  const today = now.getDay();
  const yesterday = (today + 6) % 7;
  const minutes = now.getHours() * 60 + now.getMinutes();
  let sawRuleForToday = false;

  for (const rawRule of text.split(";")) {
    const rule = rawRule.trim();
    if (!rule) continue;

    const match = rule.match(
      /^((?:mo|tu|we|th|fr|sa|su)(?:\s*[-,]\s*(?:mo|tu|we|th|fr|sa|su))*)\s+(.+)$/i
    );

    let days = null; // null = every day
    let rest = rule;
    if (match) {
      days = parseDaySpec(match[1]);
      if (!days) return null;
      rest = match[2].trim();
    }

    if (/^(off|closed)$/i.test(rest)) {
      if (!days || days.has(today)) sawRuleForToday = true;
      continue;
    }

    const ranges = rest.split(",").map((r) => r.trim());
    for (const range of ranges) {
      const rm = range.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
      if (!rm) return null; // unusual format — don't guess
      const start = Number(rm[1]) * 60 + Number(rm[2]);
      let end = Number(rm[3]) * 60 + Number(rm[4]);
      if (end === 0) end = 24 * 60; // "08:00-00:00" means midnight
      const overnight = end <= start;

      const appliesToday = !days || days.has(today);
      const appliesYesterday = !days || days.has(yesterday);
      if (appliesToday) sawRuleForToday = true;

      if (!overnight) {
        if (appliesToday && minutes >= start && minutes < end) return true;
      } else {
        // e.g. 18:00-02:00: open late today, and after midnight
        // from yesterday's session.
        if (appliesToday && minutes >= start) return true;
        if (appliesYesterday && minutes < end) return true;
      }
    }
  }
  // Only claim "closed" if a rule actually covered today.
  return sawRuleForToday ? false : null;
}

/* ---------------- Free OpenStreetMap APIs ---------------- */

// Turn "Connaught Place, New Delhi" into coordinates (Nominatim, free).
async function geocodePlace(query) {
  const params = new URLSearchParams({
    q: query,
    format: "jsonv2",
    limit: "1",
    addressdetails: "1",
  });
  const res = await fetch(`${CONFIG.nominatimEndpoint}?${params}`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error("Place search is unavailable right now. Please try again in a moment.");
  const results = await res.json();
  if (!results.length) {
    throw new Error(`We couldn't find “${query}”. Try adding the city, like “Connaught Place, New Delhi”.`);
  }
  const place = results[0];
  return {
    lat: parseFloat(place.lat),
    lon: parseFloat(place.lon),
    // Short label: first two parts of the full display name.
    label: place.display_name.split(",").slice(0, 2).join(",").trim(),
  };
}

// Find real cafés around a point (Overpass API, free).
async function fetchCafes(lat, lon, radiusMeters) {
  const query = `
    [out:json][timeout:25];
    (
      node["amenity"="cafe"](around:${radiusMeters},${lat},${lon});
      way["amenity"="cafe"](around:${radiusMeters},${lat},${lon});
      relation["amenity"="cafe"](around:${radiusMeters},${lat},${lon});
    );
    out center tags;`;

  // Try every mirror, then one more round after a short pause —
  // the free Overpass servers get overloaded in bursts.
  for (let round = 0; round < 2; round++) {
    if (round > 0) await new Promise((r) => setTimeout(r, 2000));
    for (const endpoint of CONFIG.overpassEndpoints) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 40000);
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body: "data=" + encodeURIComponent(query),
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));
        if (!res.ok) throw new Error(`Overpass responded ${res.status}`);
        const data = await res.json();
        return parseCafes(data.elements || [], { lat, lon });
      } catch (err) {
        // try the next mirror
      }
    }
  }
  throw new Error(
    "The café database is busy right now. Please wait a few seconds and search again."
  );
}

function parseCafes(elements, origin) {
  const seen = new Set();
  const cafes = [];

  for (const el of elements) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;

    const tags = el.tags || {};
    const name = tags.name || "Unnamed café";

    // Drop duplicates (same name in almost the same spot).
    const key = `${name.toLowerCase()}|${lat.toFixed(4)}|${lon.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    cafes.push({
      id: `${el.type}-${el.id}`,
      osmId: el.id,
      type: el.type,
      name,
      lat,
      lon,
      address: buildAddress(tags, state.origin?.label),
      openingHours: tags.opening_hours || "",
      phone: tags.phone || tags["contact:phone"] || "",
      website: tags.website || tags["contact:website"] || "",
      // Amenities ONLY from real OpenStreetMap tags.
      wifi: ["wlan", "yes"].includes((tags.internet_access || "").toLowerCase()) ||
            (tags.wifi || "").toLowerCase() === "yes",
      outdoor: (tags.outdoor_seating || "").toLowerCase() === "yes",
      wheelchair: ["yes", "designated"].includes((tags.wheelchair || "").toLowerCase()),
      distanceKm: distanceKm(origin, { lat, lon }),
    });
  }

  cafes.sort((a, b) => a.distanceKm - b.distanceKm);
  return cafes.slice(0, CONFIG.maxResults);
}

/* ---------------- Filtering ---------------- */
function baseCafes() {
  if (state.filters.has("favourites")) {
    // Saved cafés, even if they're outside the current search.
    return Object.values(state.favourites).map((entry) => {
      const cafe = { ...entry.cafe };
      if (state.origin) cafe.distanceKm = distanceKm(state.origin, cafe);
      return cafe;
    });
  }
  return [...state.cafes];
}

function visibleCafes() {
  const term = els.filter.value.trim().toLowerCase();
  let cafes = baseCafes();

  if (term) {
    cafes = cafes.filter(
      (c) =>
        c.name.toLowerCase().includes(term) ||
        c.address.toLowerCase().includes(term)
    );
  }
  if (state.filters.has("openNow")) {
    cafes = cafes.filter((c) => openNow(c.openingHours) === true);
  }
  if (state.filters.has("wifi")) cafes = cafes.filter((c) => c.wifi);
  if (state.filters.has("outdoor")) cafes = cafes.filter((c) => c.outdoor);
  if (state.filters.has("wheelchair")) cafes = cafes.filter((c) => c.wheelchair);

  if (els.sort.value === "name") {
    cafes.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    cafes.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
  }
  return cafes;
}

function render({ fitMap = true } = {}) {
  const cafes = visibleCafes();
  renderCards(cafes);
  renderMarkers(cafes, fitMap);
  els.empty.hidden = cafes.length > 0;
  if (!cafes.length) {
    els.emptyBody.textContent = state.filters.has("favourites")
      ? "No favourites match yet. Tap the ♥ on any café to save it here — favourites are stored on this device."
      : state.filters.size
        ? "No cafés here match those filters. Remember, filters only match cafés that list that detail on OpenStreetMap — try removing one."
        : "OpenStreetMap may not have cafés mapped in this exact spot. Try a wider radius or a nearby area.";
  }
}

/* ---------------- Rendering ---------------- */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function actionLink(className, href, text) {
  const a = el("a", className, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

async function shareCafe(cafe) {
  const url = directionsUrl(cafe);
  const text = `${cafe.name} — ${cafe.address}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: cafe.name, text, url });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return; // user cancelled
      // fall through to clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(`${text}\nDirections: ${url}`);
    showToast("Café details copied — paste anywhere to share ☕");
  } catch {
    showToast("Couldn't copy — long-press the Directions link to share it.");
  }
}

function favouritePanel(cafe) {
  const entry = state.favourites[cafe.id];
  const panel = el("div", "fav-panel");

  // Want to try / Been here
  const statusRow = el("div", "fav-status");
  statusRow.append(el("span", "fav-status-label", "My list"));
  for (const [value, label] of [["want", "Want to try"], ["been", "Been here"]]) {
    const chip = el("button", "status-chip", label);
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(entry.status === value));
    chip.addEventListener("click", () => {
      entry.status = entry.status === value ? null : value;
      saveFavourites();
      render({ fitMap: false });
    });
    statusRow.append(chip);
  }
  panel.append(statusRow);

  // Personal rating
  const ratingRow = el("div", "fav-rating");
  ratingRow.append(el("span", "fav-status-label", "My rating"));
  for (let stars = 1; stars <= 5; stars++) {
    const star = el("button", "star-btn", stars <= entry.rating ? "★" : "☆");
    star.type = "button";
    star.setAttribute("aria-label", `Rate ${stars} star${stars === 1 ? "" : "s"}`);
    star.setAttribute("aria-pressed", String(entry.rating === stars));
    star.addEventListener("click", () => {
      entry.rating = entry.rating === stars ? 0 : stars;
      saveFavourites();
      render({ fitMap: false });
    });
    ratingRow.append(star);
  }
  panel.append(ratingRow);

  // Personal note (saved as you type)
  const note = el("textarea", "fav-note");
  note.placeholder = "Add a note — best table, go-to order, who to bring…";
  note.value = entry.note || "";
  note.rows = 1;
  note.setAttribute("aria-label", `Your note for ${cafe.name}`);
  note.addEventListener("input", () => {
    entry.note = note.value;
    saveFavourites();
  });
  panel.append(note);

  return panel;
}

function renderCards(cafes) {
  els.list.replaceChildren();

  for (const cafe of cafes) {
    const card = el("article", "cafe-card" + (cafe.id === state.activeId ? " active" : ""));
    card.dataset.id = cafe.id;
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `Show ${cafe.name} on the map`);

    const head = el("div", "cafe-card-head");
    const top = el("div", "cafe-card-top");
    top.append(el("h3", "cafe-name", cafe.name));
    const distance = formatDistance(cafe.distanceKm);
    if (distance) top.append(el("span", "distance-badge", distance));

    const favBtn = el("button", "fav-btn", isFavourite(cafe.id) ? "♥" : "♡");
    favBtn.type = "button";
    favBtn.setAttribute("aria-pressed", String(isFavourite(cafe.id)));
    favBtn.setAttribute(
      "aria-label",
      isFavourite(cafe.id)
        ? `Remove ${cafe.name} from favourites`
        : `Save ${cafe.name} to favourites`
    );
    favBtn.addEventListener("click", () => toggleFavourite(cafe));

    head.append(top, favBtn);
    card.append(head);
    card.append(el("p", "cafe-address", `📍 ${cafe.address}`));

    // Details — only what OpenStreetMap actually lists.
    const details = el("div", "cafe-details");
    if (cafe.openingHours) {
      const line = el("p", "cafe-detail", `🕒 ${cafe.openingHours}`);
      const open = openNow(cafe.openingHours);
      if (open !== null) {
        line.append(el("span", `open-badge ${open ? "open" : "closed"}`, open ? "Open now" : "Closed now"));
      }
      details.append(line);
    }
    if (cafe.phone) {
      const line = el("p", "cafe-detail", "📞 ");
      const call = el("a", "", cafe.phone);
      call.href = `tel:${cafe.phone.replace(/[^\d+]/g, "")}`;
      line.append(call);
      details.append(line);
    }
    if (cafe.website) {
      const line = el("p", "cafe-detail", "🌐 ");
      const site = el("a", "", websiteLabel(cafe));
      site.href = websiteUrl(cafe);
      site.target = "_blank";
      site.rel = "noopener";
      line.append(site);
      details.append(line);
    }
    if (details.childElementCount) card.append(details);

    const tags = [];
    if (cafe.wifi) tags.push("Wi-Fi");
    if (cafe.outdoor) tags.push("Outdoor seating");
    if (cafe.wheelchair) tags.push("Step-free access");
    if (tags.length) {
      const tagRow = el("div", "cafe-tags");
      for (const tag of tags) tagRow.append(el("span", "cafe-tag", tag));
      card.append(tagRow);
    }

    const actions = el("div", "cafe-actions");
    actions.append(actionLink("action-directions", directionsUrl(cafe), "Directions →"));
    if (cafe.phone) {
      const call = el("a", "action-map", "Call");
      call.href = `tel:${cafe.phone.replace(/[^\d+]/g, "")}`;
      actions.append(call);
    }
    if (cafe.website) {
      actions.append(actionLink("action-map", websiteUrl(cafe), "Website"));
    }
    const share = el("button", "action-share", "Share");
    share.type = "button";
    share.addEventListener("click", () => shareCafe(cafe));
    actions.append(share);
    actions.append(actionLink("action-map", osmUrl(cafe), "OpenStreetMap"));
    card.append(actions);

    if (isFavourite(cafe.id)) card.append(favouritePanel(cafe));

    // Clicking the card (but not its controls) centres the café.
    card.addEventListener("click", (event) => {
      if (event.target.closest("a, button, input, select, textarea, label")) return;
      focusCafe(cafe, { scrollMapIntoView: true });
    });
    card.addEventListener("keydown", (event) => {
      if (event.target !== card) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        focusCafe(cafe, { scrollMapIntoView: true });
      }
    });

    els.list.append(card);
  }
}

function popupContent(cafe) {
  // Built with DOM nodes (not innerHTML) so café names from
  // OpenStreetMap can never inject markup into the page.
  const wrap = document.createElement("div");

  wrap.append(el("p", "popup-name", cafe.name));
  wrap.append(
    el("p", "popup-address", `${cafe.address} · ${formatDistance(cafe.distanceKm)}`)
  );
  if (cafe.openingHours) {
    wrap.append(el("p", "popup-address", `🕒 ${cafe.openingHours}`));
  }
  wrap.append(actionLink("popup-directions", directionsUrl(cafe), "Directions →"));
  return wrap;
}

function renderMarkers(cafes, fitMap = true) {
  state.markersLayer.clearLayers();
  state.markersById.clear();

  for (const cafe of cafes) {
    const marker = L.marker([cafe.lat, cafe.lon], {
      icon: cafeIcon(cafe.id === state.activeId),
      title: cafe.name,
    })
      .bindPopup(popupContent(cafe))
      .on("click", () => setActive(cafe.id, { scrollCardIntoView: true }));
    marker.addTo(state.markersLayer);
    state.markersById.set(cafe.id, marker);
  }

  if (!fitMap) return; // filtering/sorting shouldn't move the map

  // Frame the search centre + all pins.
  const points = cafes.map((c) => [c.lat, c.lon]);
  if (state.origin) points.push([state.origin.lat, state.origin.lon]);
  if (points.length > 1) {
    state.map.fitBounds(L.latLngBounds(points), { padding: [36, 36] });
  } else if (state.origin) {
    state.map.setView([state.origin.lat, state.origin.lon], 14);
  }
}

function setActive(id, { scrollCardIntoView = false } = {}) {
  state.activeId = id;
  document.querySelectorAll(".cafe-card").forEach((card) => {
    const isActive = card.dataset.id === id;
    card.classList.toggle("active", isActive);
    if (isActive && scrollCardIntoView) {
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
  state.markersById.forEach((marker, markerId) => {
    marker.setIcon(cafeIcon(markerId === id));
  });
}

function focusCafe(cafe, { scrollMapIntoView = false } = {}) {
  setActive(cafe.id);
  state.map.flyTo([cafe.lat, cafe.lon], Math.max(state.map.getZoom(), 16), {
    duration: 0.8,
  });
  const marker = state.markersById.get(cafe.id);
  if (marker) {
    // Open the popup once the map has settled.
    setTimeout(() => marker.openPopup(), 850);
  }
  if (scrollMapIntoView && window.innerWidth <= 900) {
    document.getElementById("map").scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

/* ---------------- Search flows ---------------- */
async function loadCafesAt(origin, heading) {
  state.origin = origin;
  state.activeId = null;
  els.filter.value = "";
  els.title.textContent = heading;

  const radius = parseInt(els.radius.value, 10);
  setStatus(`Looking for cafés within ${radius / 1000} km of ${origin.label}…`);

  state.cafes = await fetchCafes(origin.lat, origin.lon, radius);
  render();

  if (state.cafes.length) {
    setStatus(
      `${state.cafes.length} café${state.cafes.length === 1 ? "" : "s"} near ${origin.label}, nearest first.`
    );
  } else {
    setStatus(`No cafés mapped within ${radius / 1000} km of ${origin.label}. Try a wider radius.`);
  }
}

async function searchByPlace(query) {
  setBusy(true);
  try {
    setStatus(`Finding “${query}”…`);
    const place = await geocodePlace(query);
    await loadCafesAt(place, `Cafés near ${place.label}`);
  } catch (err) {
    setStatus(err.message, true);
    state.cafes = [];
    render();
  } finally {
    setBusy(false);
  }
}

function searchNearMe() {
  if (!("geolocation" in navigator)) {
    setStatus("Your browser doesn't support location. Search by area or city instead.", true);
    return;
  }

  setBusy(true);
  setStatus("Asking your browser for your location…");

  navigator.geolocation.getCurrentPosition(
    async (position) => {
      const { latitude: lat, longitude: lon } = position.coords;
      state.userLocation = { lat, lon };

      if (state.youMarker) state.youMarker.remove();
      state.youMarker = L.marker([lat, lon], { icon: youIcon(), title: "You are here" })
        .bindPopup("You are here")
        .addTo(state.map);

      try {
        await loadCafesAt({ lat, lon, label: "you" }, "Cafés near you");
      } catch (err) {
        setStatus(err.message, true);
      } finally {
        setBusy(false);
      }
    },
    (error) => {
      setBusy(false);
      const messages = {
        1: "Location permission was denied. You can still search by area or city above.",
        2: "Your location couldn't be determined. Try searching by area or city.",
        3: "Finding your location timed out. Please try again.",
      };
      setStatus(messages[error.code] || "Something went wrong finding your location.", true);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
}

/* ---------------- Install prompt ---------------- */
let deferredInstallPrompt = null;

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true // iOS home-screen app
  );
}

function isAndroidChrome() {
  const ua = window.navigator.userAgent;
  return /Android/.test(ua) && /Chrome\//.test(ua) && !/SamsungBrowser|EdgA|OPR\//.test(ua);
}

function isIosNonSafari() {
  const ua = window.navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return isIos && !isIosSafari();
}

function isSamsungInternet() {
  return /SamsungBrowser/.test(window.navigator.userAgent);
}

function isIosSafari() {
  const ua = window.navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return isIos && isSafari;
}

function installDismissed() {
  try {
    return localStorage.getItem(INSTALL_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function updateInstallUi() {
  const standalone = isStandalone();
  els.installBtn.hidden = standalone || !deferredInstallPrompt;

  if (standalone || installDismissed()) {
    els.installBanner.hidden = true;
    return;
  }
  if (deferredInstallPrompt) {
    els.installBannerBody.textContent =
      "Install CafeFinder on your home screen — full-screen, with your favourites saved on this device.";
    els.installBannerAction.hidden = false;
    els.installBanner.hidden = false;
  } else if (isAndroidChrome()) {
    // Prompt hasn't fired (yet) — give the Chrome menu path.
    els.installBannerBody.textContent =
      "On Android: tap Chrome's ⋮ menu, then “Install app” (or “Add to Home screen”). CafeFinder will open full-screen like an app.";
    els.installBannerAction.hidden = true;
    els.installBanner.hidden = false;
  } else if (isSamsungInternet()) {
    els.installBannerBody.textContent =
      "In Samsung Internet: tap the ☰ menu, then “Add page to” → “Home screen”. CafeFinder will open full-screen like an app.";
    els.installBannerAction.hidden = true;
    els.installBanner.hidden = false;
  } else if (isIosNonSafari()) {
    els.installBannerBody.textContent =
      "To install on iPhone, open this link in Safari (not Chrome or an in-app browser), then tap Share → “Add to Home Screen” → Add.";
    els.installBannerAction.hidden = true;
    els.installBanner.hidden = false;
  } else if (isIosSafari()) {
    // iOS has no install prompt; the share sheet is the way in.
    els.installBannerBody.textContent =
      "On iPhone: tap Safari's Share button, then “Add to Home Screen” → Add. CafeFinder will open full-screen like an app.";
    els.installBannerAction.hidden = true;
    els.installBanner.hidden = false;
  } else {
    els.installBanner.hidden = true;
  }
}

async function promptInstall() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice;
  if (choice.outcome === "accepted") {
    showToast("Installing CafeFinder ☕");
  }
  deferredInstallPrompt = null;
  updateInstallUi();
}

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault(); // show our own install button instead
  deferredInstallPrompt = event;
  updateInstallUi();
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  updateInstallUi();
  showToast("CafeFinder installed — find it on your home screen ☕");
});

els.installBtn.addEventListener("click", promptInstall);
els.installBannerAction.addEventListener("click", promptInstall);
els.installBannerClose.addEventListener("click", () => {
  try {
    localStorage.setItem(INSTALL_DISMISSED_KEY, "1");
  } catch { /* ignore */ }
  els.installBanner.hidden = true;
});

/* ---------------- Offline state ---------------- */
function updateOnlineUi() {
  els.offlineBanner.hidden = navigator.onLine;
}
window.addEventListener("online", () => {
  updateOnlineUi();
  showToast("Back online ☕");
});
window.addEventListener("offline", updateOnlineUi);

/* ---------------- Service worker ---------------- */
if (
  "serviceWorker" in navigator &&
  (window.location.protocol === "https:" ||
    ["localhost", "127.0.0.1"].includes(window.location.hostname))
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {
      /* app still works online without the service worker */
    });
  });
}

/* ---------------- Events ---------------- */
els.form.addEventListener("submit", (event) => {
  event.preventDefault();
  const query = els.input.value.trim();
  if (!query) {
    setStatus("Type an area or city first — for example “Connaught Place, New Delhi”.", true);
    els.input.focus();
    return;
  }
  searchByPlace(query);
});

els.nearMeBtn.addEventListener("click", searchNearMe);

document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    els.input.value = chip.dataset.place;
    searchByPlace(chip.dataset.place);
  });
});

els.filter.addEventListener("input", () => render({ fitMap: false }));
els.sort.addEventListener("change", () => render({ fitMap: false }));

els.filterChips.forEach((chip) => {
  chip.addEventListener("click", () => {
    const name = chip.dataset.filter;
    if (state.filters.has(name)) {
      state.filters.delete(name);
      chip.setAttribute("aria-pressed", "false");
    } else {
      state.filters.add(name);
      chip.setAttribute("aria-pressed", "true");
    }
    render({ fitMap: name === "favourites" });
    const shown = visibleCafes().length;
    setStatus(
      state.filters.size
        ? `${shown} café${shown === 1 ? "" : "s"} match your filters.`
        : `${state.cafes.length} cafés near ${state.origin?.label || "you"}, nearest first.`
    );
  });
});

// Changing the radius re-runs the last search.
els.radius.addEventListener("change", async () => {
  if (!state.origin) return;
  setBusy(true);
  try {
    await loadCafesAt(state.origin, els.title.textContent);
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    setBusy(false);
  }
});

/* ---------------- Start ---------------- */
initMap();
updateInstallUi();
updateOnlineUi();
els.input.value = CONFIG.defaultPlace;
searchByPlace(CONFIG.defaultPlace);
