/* ======================================================================
   PROJECT MIZUCHI - Aerial Wildfire Suppression Console
   Single-module ES6 app. No build step. Depends on global L (Leaflet)
   and L.Control.Draw / L.Draw (leaflet-draw), loaded via <script> in
   index.html.
====================================================================== */

/* -------------------- 0.  Global state -------------------- */

const state = {
  fire: null,            // { latlng, startedAt, marker, perimeterLayer, frontLayers: {15,30,60} }
  containmentLines: [],  // [{ id, layer (L.Polyline), laneWidth }]
  selectedLineId: null,
  drone: {
    base: null,          // { latlng, marker }
    path: null,          // { layers: [{ from, to, type: 'transit'|'drop' }], waypoints: [...], totalKm, etaMin }
    pathLayers: [],      // L.Polyline references
    waypointMarkers: [],
    simMarker: null,
    simHandle: null,
    battery: 100,        // %
    retardant: 800,      // gal current
    capacity: 800,       // gal max
    cruiseKt: 65,        // knots
    altFt: 250,          // ft AGL
    consumptionGalPerKm: 18, // along drop segments
    burnPctPerKm: 1.4,   // battery drain per km
  },
  clockMin: 0,
  clockPlaying: false,
  activeTool: null,
  baseLayer: 'street',
  windParticlesEnabled: true,
  riskZonesEnabled: true,
  startedAtRealMs: Date.now(),
  cursorWx: null,
  fireWx: null,
};

// Risk zone bands - bounded by "time-to-reach" ellipses from the fire.
// Innermost (critical) = fire will arrive within the first band minutes.
// Each band covers the annulus between [prev, this] minute mark.
const RISK_BANDS = [
  { id: 'critical', label: 'CRITICAL',  tMin: 10, color: '#ff3b3b', fillOpacity: 0.32 },
  { id: 'high',     label: 'HIGH',      tMin: 25, color: '#ff7a3a', fillOpacity: 0.24 },
  { id: 'moderate', label: 'MODERATE',  tMin: 55, color: '#ffd24a', fillOpacity: 0.18 },
  { id: 'low',      label: 'LOW',       tMin: 90, color: '#5ef0a4', fillOpacity: 0.12 },
];

const cfg = {
  defaultCenter: [37.748, -119.45],   // Sierra Nevada-ish
  defaultZoom: 12,
  windPxPerSec: 28,                   // particle motion factor
  particleCount: 1200,
  particleMaxAge: 80,                 // frames
  ellipseSegments: 96,
  windSpeedThresholdMph: 35,
  visibilityMinMi: 3,
  safeStandoffM: 80,                  // containment line must be at least this far from current head
};

/* -------------------- 1.  Tiny helpers -------------------- */

const $  = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const fmt = {
  pct:  (v) => `${Math.max(0, Math.min(100, v)).toFixed(0)}%`,
  km:   (v) => `${v.toFixed(2)} km`,
  m:    (v) => `${Math.round(v)} m`,
  min:  (v) => {
    const m = Math.floor(v);
    const s = Math.round((v - m) * 60);
    return `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  },
  deg: (rad) => (((rad * 180 / Math.PI) % 360 + 360) % 360).toFixed(0),
  bearingFromVec: (vx, vy) => {
    // wind vector points "to"; meteorological "from" bearing is opposite.
    // toBearing in degrees clockwise from north: atan2(east, north).
    const toBearing = Math.atan2(vx, vy) * 180 / Math.PI;
    return ((toBearing + 180) % 360 + 360) % 360;
  },
  cardinal: (deg) => {
    const dirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
    return dirs[Math.round(deg / 22.5) % 16];
  }
};

// Haversine in meters
function distM(a, b) {
  const R = 6371000;
  const toRad = (d) => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat), lat2 = toRad(b.lat);
  const x = Math.sin(dLat/2)**2 + Math.sin(dLng/2)**2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.sqrt(x));
}

// Move latlng by (eastM, northM) in meters - flat-earth approximation
function offsetLatLng(latlng, eastM, northM) {
  const R = 6371000;
  const dLat = (northM / R) * (180 / Math.PI);
  const dLng = (eastM / (R * Math.cos(latlng.lat * Math.PI / 180))) * (180 / Math.PI);
  return L.latLng(latlng.lat + dLat, latlng.lng + dLng);
}

// distance from point P to segment AB in meters (approx by projecting in local east/north)
function distToSegmentM(p, a, b) {
  const toEN = (q, ref) => ({
    e: distM(L.latLng(ref.lat, ref.lng), L.latLng(ref.lat, q.lng)) * (q.lng < ref.lng ? -1 : 1),
    n: distM(L.latLng(ref.lat, ref.lng), L.latLng(q.lat, ref.lng)) * (q.lat < ref.lat ? -1 : 1)
  });
  const ref = a;
  const A = { e: 0, n: 0 };
  const B = toEN(b, ref);
  const P = toEN(p, ref);
  const ABx = B.e - A.e, ABy = B.n - A.n;
  const APx = P.e - A.e, APy = P.n - A.n;
  const len2 = ABx*ABx + ABy*ABy;
  let t = len2 > 0 ? (APx*ABx + APy*ABy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = A.e + ABx * t, cy = A.n + ABy * t;
  const dx = P.e - cx, dy = P.n - cy;
  return Math.sqrt(dx*dx + dy*dy);
}

function distToPolylineM(p, latlngs) {
  let min = Infinity;
  for (let i = 0; i < latlngs.length - 1; i++) {
    const d = distToSegmentM(p, latlngs[i], latlngs[i+1]);
    if (d < min) min = d;
  }
  return min;
}

function polylineLengthM(latlngs) {
  let s = 0;
  for (let i = 0; i < latlngs.length - 1; i++) s += distM(latlngs[i], latlngs[i+1]);
  return s;
}

/* -------------------- 2.  WindField (deterministic) -------------------- */

// Spatially-coherent vector field using layered trigonometric noise.
// Output: vector pointing TOWARD where wind is going, magnitude ~ windSpeed in m/s.
// Also exposes humidity, temp, visibility samples.
const WindField = {
  seed: 42 + Math.random() * 1000,
  baseHeading: 75,    // base wind direction "from" in deg (will vary spatially)
  baseSpeedMph: 14,

  // returns { vx, vy } in m/s where +x = east, +y = north
  vector(lat, lng, tSec = 0) {
    const s = this.seed;
    const a = Math.sin((lat * 7.3 + s) * 0.9 + tSec * 0.05) * 0.6
            + Math.cos((lng * 5.7 - s) * 1.1 + tSec * 0.03) * 0.5;
    const b = Math.cos((lat * 4.2 + lng * 3.1 + s) * 0.7 + tSec * 0.04) * 0.8;
    // base direction in radians (meteorological "from" -> convert to "to")
    const baseTo = ((this.baseHeading + 180) % 360) * Math.PI / 180;
    const angle = baseTo + a * 0.6;
    const speedMph = this.baseSpeedMph + b * 6 + Math.sin((lat+lng)*30 + s) * 2;
    const speedMs = Math.max(0.5, speedMph) * 0.44704;
    // map angle: 0=east, pi/2=north - here "to" bearing means 0=N, increasing clockwise
    // convert "to" bearing -> dx, dy
    const dx = Math.sin(angle) * speedMs;
    const dy = Math.cos(angle) * speedMs;
    return { vx: dx, vy: dy };
  },

  speedMph(lat, lng, t) {
    const v = this.vector(lat, lng, t);
    return Math.sqrt(v.vx*v.vx + v.vy*v.vy) / 0.44704;
  },

  // bearing wind is FROM (degrees, 0 = N)
  bearingFrom(lat, lng, t) {
    const v = this.vector(lat, lng, t);
    return fmt.bearingFromVec(v.vx, v.vy);
  },

  // Other sampled atmospherics
  humidity(lat, lng, t) {
    const n = Math.sin(lat*11 + lng*7 + this.seed) * 0.5 + 0.5;
    return 18 + n * 32; // 18-50%
  },
  tempF(lat, lng) {
    const n = Math.sin(lat*4 - lng*3 + this.seed) * 0.5 + 0.5;
    return 78 + n * 22; // 78-100 F
  },
  visibilityMi(lat, lng) {
    const n = Math.cos(lat*8 + lng*9 + this.seed) * 0.5 + 0.5;
    return 4 + n * 8; // 4-12 mi
  }
};

/* -------------------- 3.  Wind particle Canvas overlay -------------------- */

const WindLayer = L.Layer.extend({
  initialize(opts = {}) { this.opts = opts; this._particles = []; },

  onAdd(map) {
    this._map = map;
    const canvas = (this._canvas = L.DomUtil.create('canvas', 'mz-wind-canvas leaflet-zoom-hide'));
    canvas.style.pointerEvents = 'none';
    canvas.style.position = 'absolute';
    map.getPanes().overlayPane.appendChild(canvas);
    this._ctx = canvas.getContext('2d');
    this._resize();
    map.on('resize moveend zoomend', this._resize, this);
    map.on('move zoom', this._reposition, this);
    this._spawnAll();
    this._loop();
  },

  onRemove(map) {
    cancelAnimationFrame(this._raf);
    L.DomUtil.remove(this._canvas);
    map.off('resize moveend zoomend', this._resize, this);
    map.off('move zoom', this._reposition, this);
  },

  enable(on) { this._enabled = on; if (!on) this._clear(); },

  _resize() {
    const size = this._map.getSize();
    const c = this._canvas;
    c.width  = size.x;
    c.height = size.y;
    this._reposition();
  },

  _reposition() {
    const tl = this._map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(this._canvas, tl);
  },

  _spawnAll() {
    const n = cfg.particleCount;
    this._particles.length = 0;
    for (let i = 0; i < n; i++) this._particles.push(this._spawn());
  },

  _spawn() {
    const s = this._map.getSize();
    return {
      x: Math.random() * s.x,
      y: Math.random() * s.y,
      age: Math.random() * cfg.particleMaxAge,
    };
  },

  _clear() {
    this._ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
  },

  _loop() {
    this._raf = requestAnimationFrame(() => this._loop());
    if (!this._enabled) { this._clear(); return; }
    this._step();
  },

  _step() {
    const ctx = this._ctx;
    const w = this._canvas.width, h = this._canvas.height;
    const map = this._map;

    // fade prior frame for trails
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = 'rgba(0,0,0,0.92)';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';

    const t = (Date.now() - state.startedAtRealMs) / 1000;
    const dt = 1 / 60;

    ctx.lineWidth = 1;

    for (const p of this._particles) {
      const ll = map.containerPointToLatLng([p.x, p.y]);
      const v = WindField.vector(ll.lat, ll.lng, t);
      // m/s -> deg/s -> px/s via crude scale; easier: convert vector to a small east/north offset
      // and project two points to get pixel velocity.
      const ll2 = offsetLatLng(ll, v.vx * dt * 80, v.vy * dt * 80);
      const p2  = map.latLngToContainerPoint(ll2);
      const dx = p2.x - p.x, dy = p2.y - p.y;

      // color by speed
      const sp = Math.sqrt(v.vx*v.vx + v.vy*v.vy) / 0.44704;
      const alpha = Math.min(1, 0.25 + sp / 35);
      const hue = 190 - Math.min(120, sp * 2.5); // cyan->orange-ish for high winds
      ctx.strokeStyle = `hsla(${hue}, 95%, 65%, ${alpha})`;

      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      p.x = p2.x;
      p.y = p2.y;
      p.age += 1;

      if (p.age > cfg.particleMaxAge || p.x < 0 || p.x > w || p.y < 0 || p.y > h) {
        const np = this._spawn();
        p.x = np.x; p.y = np.y; p.age = 0;
      }
    }
  }
});

/* -------------------- 4.  Map initialization -------------------- */

let map, windLayer, baseLayers;

function initMap() {
  map = L.map('map', {
    center: cfg.defaultCenter,
    zoom: cfg.defaultZoom,
    zoomControl: true,
    attributionControl: true,
  });

  baseLayers = {
    street: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
      className: 'mz-tile-dim',
    }),
    sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: '&copy; Esri World Imagery',
    })
  };
  baseLayers.street.addTo(map);

  windLayer = new WindLayer();
  windLayer._enabled = state.windParticlesEnabled;
  windLayer.addTo(map);

  // cursor readout + per-cursor weather sampling
  map.on('mousemove', (e) => {
    $('#cursorLatLng').textContent =
      `${e.latlng.lat.toFixed(4)} N, ${e.latlng.lng.toFixed(4)} E`;
    state.cursorWx = sampleWeather(e.latlng);
    if (!state.fire) renderWeather(state.cursorWx, 'cursor');
  });

  // tool click handlers (placement modes use this)
  map.on('click', (e) => onMapClick(e));
}

/* -------------------- 5.  Weather rendering -------------------- */

function sampleWeather(latlng) {
  const t = (Date.now() - state.startedAtRealMs) / 1000;
  const v = WindField.vector(latlng.lat, latlng.lng, t);
  const speedMph = WindField.speedMph(latlng.lat, latlng.lng, t);
  const fromDeg  = WindField.bearingFrom(latlng.lat, latlng.lng, t);
  return {
    latlng,
    windMph: speedMph,
    windFromDeg: fromDeg,
    vector: v,
    humidity: WindField.humidity(latlng.lat, latlng.lng, t),
    tempF: WindField.tempF(latlng.lat, latlng.lng),
    visMi: WindField.visibilityMi(latlng.lat, latlng.lng)
  };
}

function renderWeather(wx, label) {
  if (!wx) return;
  $('#wxTarget').textContent = label;
  $('#wxWind').textContent   = `${wx.windMph.toFixed(1)} mph`;
  $('#wxWindDir').textContent = `${fmt.cardinal(wx.windFromDeg)} (${wx.windFromDeg.toFixed(0)}deg)`;
  $('#wxHum').textContent  = `${wx.humidity.toFixed(0)} %`;
  $('#wxTemp').textContent = `${wx.tempF.toFixed(0)} F`;
  $('#wxTempC').textContent = `${((wx.tempF - 32) * 5/9).toFixed(0)} C`;
  $('#wxVis').textContent  = `${wx.visMi.toFixed(1)} mi`;
  // wind arrow (rotation = direction wind is going TO)
  const toDeg = (wx.windFromDeg + 180) % 360;
  $('#windArrow').setAttribute('transform', `rotate(${toDeg})`);
}

/* -------------------- 6.  Fire scenario -------------------- */

function placeFire(latlng) {
  clearFire();

  const fireIcon = L.icon({
    iconUrl: 'assets/fire.svg',
    iconSize: [32, 40],
    iconAnchor: [16, 36],
    className: 'mz-fire-marker'
  });

  const marker = L.marker(latlng, { icon: fireIcon, interactive: true })
    .addTo(map)
    .bindTooltip('IGNITION', { direction: 'top', offset: [0, -32] });

  state.fire = {
    latlng,
    startedAt: Date.now(),
    marker,
    perimeterLayer: null,
    frontLayers: { 15: null, 30: null, 60: null },
    riskLayers: []
  };

  state.fireWx = sampleWeather(latlng);
  renderWeather(state.fireWx, `fire (${latlng.lat.toFixed(3)}, ${latlng.lng.toFixed(3)})`);
  $('#fireTag').textContent = 'IGNITION';
  $('#fireTag').className = 'card-tag bad';

  rebuildFireProjection();
  log('warn', `Fire ignited at ${latlng.lat.toFixed(4)}, ${latlng.lng.toFixed(4)}`);
  recompute();
}

function clearFire() {
  if (!state.fire) return;
  if (state.fire.marker) map.removeLayer(state.fire.marker);
  if (state.fire.perimeterLayer) map.removeLayer(state.fire.perimeterLayer);
  for (const k of [15, 30, 60]) {
    if (state.fire.frontLayers[k]) map.removeLayer(state.fire.frontLayers[k]);
  }
  clearRiskZones();
  state.fire = null;
  state.fireWx = null;
  $('#fireTag').textContent = 'NO IGNITION';
  $('#fireTag').className = 'card-tag';
}

function clearRiskZones() {
  if (!state.fire) return;
  for (const layer of state.fire.riskLayers) map.removeLayer(layer);
  state.fire.riskLayers = [];
}

// Build wind-biased ellipse perimeter at elapsed t (minutes).
// Returns array of L.LatLng vertices.
function fireEllipseAt(tMin) {
  if (!state.fire || !state.fireWx) return [];
  const wx = state.fireWx;
  const wMph = wx.windMph;

  // Rate of spread (m/min) - simple model: linear in wind, decays with humidity
  const rosMpm = (1.3 + 0.55 * wMph) * (1 - Math.min(0.6, wx.humidity / 120));

  // semi-major (head-to-back) length in meters
  const L_m = rosMpm * tMin;

  // length-to-breadth ratio from wind speed (Anderson-ish)
  const lb = 1 + 0.5 * Math.max(0, wMph - 2);    // 1 at calm wind, ~9 at 15mph
  const W_m = L_m / lb;                           // total width
  const a = L_m / 2;                              // semi-major axis
  const b = W_m / 2;                              // semi-minor axis
  // ellipse origin offset from ignition along wind direction (back of fire stays near origin)
  const offset = a * 0.55;

  // wind "to" direction in radians (0 = N, increasing clockwise)
  const toBearing = ((wx.windFromDeg + 180) % 360) * Math.PI / 180;
  const sinT = Math.sin(toBearing), cosT = Math.cos(toBearing);

  const pts = [];
  for (let i = 0; i < cfg.ellipseSegments; i++) {
    const th = (i / cfg.ellipseSegments) * 2 * Math.PI;
    // local ellipse coords: x along major (toward head), y across
    const lx = a * Math.cos(th) + offset;
    const ly = b * Math.sin(th);
    // rotate into wind bearing (lx -> along wind, ly -> across)
    const east  = lx * sinT + ly * cosT;
    const north = lx * cosT - ly * sinT;
    pts.push(offsetLatLng(state.fire.latlng, east, north));
  }
  return { vertices: pts, ros: rosMpm, length: L_m, width: W_m, headLatLng: pts[0] };
}

function rebuildFireProjection() {
  if (!state.fire) return;

  // remove old layers
  if (state.fire.perimeterLayer) map.removeLayer(state.fire.perimeterLayer);
  for (const k of [15, 30, 60]) {
    if (state.fire.frontLayers[k]) map.removeLayer(state.fire.frontLayers[k]);
  }

  // current perimeter (using clock + 1 min minimum)
  const tNow = Math.max(0.1, state.clockMin);
  const cur = fireEllipseAt(tNow);
  state.fire.perimeterLayer = L.polygon(cur.vertices, {
    color: '#c41a1a',
    weight: 2,
    fillColor: '#ff5530',
    fillOpacity: 0.18,
    interactive: false
  }).addTo(map);

  // 15/30/60 min projected fronts (dashed)
  const colors = { 15: '#ffb020', 30: '#ff7a3a', 60: '#c41a1a' };
  for (const k of [15, 30, 60]) {
    const proj = fireEllipseAt(k);
    state.fire.frontLayers[k] = L.polygon(proj.vertices, {
      color: colors[k],
      weight: 1.5,
      dashArray: '4,5',
      fill: false,
      interactive: false
    }).addTo(map).bindTooltip(`+${k} min projection`, { sticky: true });
  }

  // update fire-behavior card
  $('#fbRos').textContent = `${(cur.ros / 20.117).toFixed(1)} ch/h`; // m/min -> ch/h: 1 ch = 20.117m, *60
  $('#fbFlame').textContent = `${(2 + cur.ros * 0.6).toFixed(0)} ft`;
  $('#fbHead').textContent  = `${cur.length.toFixed(0)} m`;

  state.fire.currentProjection = cur;

  rebuildRiskZones();
}

/**
 * Pre-attack risk overlay: concentric wind-biased annuli shaded by
 * "time-to-fire" arrival. Drawn from outside in (LOW first), so the
 * CRITICAL ring ends up visually on top nearest the ignition.
 * Rendered as polygons-with-holes so each band only tints its own annulus.
 */
function rebuildRiskZones() {
  if (!state.fire) return;
  clearRiskZones();
  if (!state.riskZonesEnabled) return;

  // outer ring of each band, in descending order so we can carve the hole
  // with the NEXT smaller band's outer ring
  const bands = RISK_BANDS.slice().sort((a, b) => b.tMin - a.tMin);

  for (let i = 0; i < bands.length; i++) {
    const band = bands[i];
    const outer = fireEllipseAt(band.tMin).vertices;
    if (!outer.length) continue;

    // Find the next-smaller band to use as a hole (so this ring doesn't
    // over-paint the hotter zones nested inside it).
    let holeTmin = null;
    for (let j = i + 1; j < bands.length; j++) {
      if (bands[j].tMin < band.tMin) { holeTmin = bands[j].tMin; break; }
    }
    const rings = holeTmin
      ? [outer, fireEllipseAt(holeTmin).vertices]
      : [outer];

    const poly = L.polygon(rings, {
      color: band.color,
      weight: 1,
      opacity: 0.7,
      fillColor: band.color,
      fillOpacity: band.fillOpacity,
      interactive: true,
      dashArray: '2,4'
    })
      .addTo(map)
      .bindTooltip(`${band.label} risk - fire arrival within ${band.tMin} min`,
                   { sticky: true });

    state.fire.riskLayers.push(poly);
  }

  // Make sure the current perimeter + projection rings paint on top of
  // the risk fill so the fire outline is never obscured.
  if (state.fire.perimeterLayer) state.fire.perimeterLayer.bringToFront();
  for (const k of [15, 30, 60]) {
    if (state.fire.frontLayers[k]) state.fire.frontLayers[k].bringToFront();
  }
  if (state.fire.marker) state.fire.marker.setZIndexOffset(1000);
}

/* -------------------- 7.  Containment lines (leaflet-draw) -------------------- */

let drawnItems, drawHandler;

function initDraw() {
  drawnItems = new L.FeatureGroup().addTo(map);

  // We don't add a Leaflet.draw toolbar - we drive it from our own buttons
  drawHandler = new L.Draw.Polyline(map, {
    shapeOptions: {
      color: '#ffd24a',
      weight: 4,
      opacity: 0.95,
      dashArray: '1,0'
    },
    showLength: true,
    metric: true
  });

  map.on(L.Draw.Event.CREATED, (e) => {
    const layer = e.layer;
    drawnItems.addLayer(layer);
    addContainmentLine(layer);
    setActiveTool(null);
  });
}

function addContainmentLine(layer) {
  const id = 'L' + Date.now().toString(36);
  const entry = { id, layer, laneWidth: 6 };
  state.containmentLines.push(entry);
  if (!state.selectedLineId) state.selectedLineId = id;

  // enable vertex editing (leaflet-draw adds layer.editing via addInitHook)
  if (layer.editing && typeof layer.editing.enable === 'function') {
    try { layer.editing.enable(); } catch (_) { /* ignore */ }
  }

  layer.on('click', () => {
    state.selectedLineId = id;
    refreshLineStyles();
    log('ok', `Selected ${id}`);
    recompute();
  });

  layer.on('edit', () => recompute());
  layer.on('editend editvertex', () => recompute());

  // length tooltip
  const lengthM = polylineLengthM(layer.getLatLngs());
  layer.bindTooltip(`${id} - ${(lengthM/1000).toFixed(2)} km`, { sticky: true });

  refreshLineStyles();
  log('ok', `Containment line ${id} added (${(lengthM/1000).toFixed(2)} km)`);
  recompute();
}

function refreshLineStyles() {
  for (const c of state.containmentLines) {
    const isSel = (c.id === state.selectedLineId);
    c.layer.setStyle({
      color: isSel ? '#ffd24a' : '#9e8a3a',
      weight: isSel ? 4 : 2.5,
      opacity: isSel ? 1 : 0.7
    });
  }
}

function suggestLine() {
  if (!state.fire || !state.fire.currentProjection) {
    log('danger', 'Cannot suggest line: place a fire first');
    return;
  }
  // Place a tangent line ~150% of head distance ahead of fire,
  // perpendicular to wind, length = 1.6 x fire width
  const proj = fireEllipseAt(45);
  const wx = state.fireWx;
  const toBearing = ((wx.windFromDeg + 180) % 360) * Math.PI / 180;
  const sinT = Math.sin(toBearing), cosT = Math.cos(toBearing);

  // along-wind offset
  const ahead = proj.length * 1.05;
  const center = offsetLatLng(state.fire.latlng,
                              ahead * sinT,
                              ahead * cosT);
  // perpendicular (cross-wind) offsets
  const halfW = proj.width * 0.85;
  const pA = offsetLatLng(center,  halfW * cosT, -halfW * sinT);
  const pB = offsetLatLng(center, -halfW * cosT,  halfW * sinT);

  // create a 5-point polyline so vertices are easy to drag
  const a1 = L.latLng((pA.lat * 2 + pB.lat) / 3, (pA.lng * 2 + pB.lng) / 3);
  const a2 = L.latLng((pA.lat + pB.lat) / 2, (pA.lng + pB.lng) / 2);
  const a3 = L.latLng((pA.lat + pB.lat * 2) / 3, (pA.lng + pB.lng * 2) / 3);

  const layer = L.polyline([pA, a1, a2, a3, pB], {
    color: '#ffd24a',
    weight: 4
  });
  drawnItems.addLayer(layer);
  addContainmentLine(layer);
}

/* -------------------- 8.  Drone base + path planning -------------------- */

function placeBase(latlng) {
  if (state.drone.base) {
    map.removeLayer(state.drone.base.marker);
  }
  const baseIcon = L.icon({
    iconUrl: 'assets/base.svg',
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    className: 'mz-base-marker'
  });
  const marker = L.marker(latlng, {
    icon: baseIcon,
    draggable: true,
  }).addTo(map).bindTooltip('DRONE BASE', { direction: 'top', offset: [0, -16] });

  marker.on('dragend', (e) => {
    state.drone.base.latlng = e.target.getLatLng();
    log('', `Base relocated`);
    recompute();
  });

  state.drone.base = { latlng, marker };
  log('ok', `Drone base set at ${latlng.lat.toFixed(4)}, ${latlng.lng.toFixed(4)}`);
  recompute();
}

function clearDronePath() {
  for (const layer of state.drone.pathLayers) map.removeLayer(layer);
  for (const m of state.drone.waypointMarkers) map.removeLayer(m);
  if (state.drone.simMarker) map.removeLayer(state.drone.simMarker);
  if (state.drone.simHandle) cancelAnimationFrame(state.drone.simHandle);
  state.drone.pathLayers = [];
  state.drone.waypointMarkers = [];
  state.drone.simMarker = null;
  state.drone.simHandle = null;
  state.drone.path = null;
  $('#pathStats').textContent = 'No path planned';
  $('#droneTag').textContent = 'STANDBY';
  $('#droneTag').className = 'card-tag';
}

function planDronePath() {
  if (!state.drone.base) {
    log('danger', 'Plan failed: no drone base set');
    return;
  }
  const line = getSelectedLine();
  if (!line) {
    log('danger', 'Plan failed: no containment line selected');
    return;
  }

  clearDronePath();

  const linePts = line.layer.getLatLngs();
  if (linePts.length < 2) return;

  // Determine which end of the line is closer to the base for entry
  const dStart = distM(state.drone.base.latlng, linePts[0]);
  const dEnd   = distM(state.drone.base.latlng, linePts[linePts.length - 1]);
  const ordered = (dStart <= dEnd) ? linePts.slice() : linePts.slice().reverse();

  // build approach waypoint - 200m upwind of the entry point
  const wxRef = state.fireWx || sampleWeather(ordered[0]);
  const fromBearing = wxRef.windFromDeg * Math.PI / 180; // wind comes from this bearing
  const sinF = Math.sin(fromBearing), cosF = Math.cos(fromBearing);
  const approach = offsetLatLng(ordered[0], sinF * 220, cosF * 220);

  const waypoints = [
    { latlng: state.drone.base.latlng, kind: 'base' },
    { latlng: approach,                kind: 'approach' },
    ...ordered.map((ll, i, arr) => ({
      latlng: ll,
      kind: 'drop',
      isFirst: i === 0,
      isLast:  i === arr.length - 1
    })),
    { latlng: state.drone.base.latlng, kind: 'rtb' }
  ];

  // segments
  const segs = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const from = waypoints[i].latlng, to = waypoints[i+1].latlng;
    const isDrop = (waypoints[i].kind === 'drop' || waypoints[i].kind === 'approach')
                && waypoints[i+1].kind === 'drop';
    segs.push({ from, to, type: isDrop ? 'drop' : 'transit' });
  }

  // Render
  const pathLayers = [];
  for (const s of segs) {
    const opt = s.type === 'drop'
      ? { color: '#ff5577', weight: 5, opacity: 0.9 }
      : { color: '#5ee0ff', weight: 2.5, dashArray: '6,6', opacity: 0.85 };
    const ll = L.polyline([s.from, s.to], opt).addTo(map);
    pathLayers.push(ll);
  }

  // waypoint markers
  const wpIcon = L.icon({
    iconUrl: 'assets/waypoint.svg',
    iconSize: [16, 16], iconAnchor: [8, 8]
  });
  const waypointMarkers = [];
  waypoints.forEach((wp, idx) => {
    if (wp.kind === 'base' || wp.kind === 'rtb') return;
    const m = L.marker(wp.latlng, { icon: wpIcon, draggable: true })
      .addTo(map)
      .bindTooltip(`WP${idx} - ${wp.kind.toUpperCase()}`, { direction: 'top', offset: [0,-8] });
    m.on('drag dragend', () => {
      wp.latlng = m.getLatLng();
      // rebuild segment polylines
      for (let i = 0; i < state.drone.path.segments.length; i++) {
        state.drone.path.segments[i].from = waypoints[i].latlng;
        state.drone.path.segments[i].to   = waypoints[i+1].latlng;
        state.drone.path.layers[i].setLatLngs([waypoints[i].latlng, waypoints[i+1].latlng]);
      }
      recompute();
    });
    waypointMarkers.push(m);
  });

  // totals
  let totalKm = 0, dropKm = 0;
  for (const s of segs) {
    const km = distM(s.from, s.to) / 1000;
    totalKm += km;
    if (s.type === 'drop') dropKm += km;
  }
  const cruiseKmH = state.drone.cruiseKt * 1.852;
  const etaMin = (totalKm / cruiseKmH) * 60;
  const retardantNeeded = dropKm * state.drone.consumptionGalPerKm;

  state.drone.path = {
    waypoints, segments: segs, layers: pathLayers,
    totalKm, dropKm, etaMin, retardantNeeded
  };
  state.drone.pathLayers = pathLayers;
  state.drone.waypointMarkers = waypointMarkers;

  // refill drone for the planned mission
  state.drone.battery   = 100;
  state.drone.retardant = state.drone.capacity;

  $('#pathStats').innerHTML =
    `Path: <b>${totalKm.toFixed(2)} km</b> &middot; ` +
    `Drops: <b>${dropKm.toFixed(2)} km</b><br>` +
    `ETA: <b>${etaMin.toFixed(1)} min</b> &middot; ` +
    `Retardant req: <b>${retardantNeeded.toFixed(0)} gal</b>`;
  $('#droneTag').textContent = 'PLANNED';
  $('#droneTag').className = 'card-tag ok';

  log('ok', `Path planned: ${totalKm.toFixed(2)} km, ETA ${etaMin.toFixed(1)} min, ${retardantNeeded.toFixed(0)} gal needed`);
  recompute();
}

function getSelectedLine() {
  if (state.selectedLineId) {
    const f = state.containmentLines.find(c => c.id === state.selectedLineId);
    if (f) return f;
  }
  return state.containmentLines[0] || null;
}

/* -------------------- 9.  Drone simulation animation -------------------- */

function simulateMission() {
  if (!state.drone.path) {
    log('danger', 'No path to simulate');
    return;
  }
  // remove prior sim marker
  if (state.drone.simMarker) map.removeLayer(state.drone.simMarker);
  if (state.drone.simHandle) cancelAnimationFrame(state.drone.simHandle);

  const droneIcon = L.icon({
    iconUrl: 'assets/drone.svg',
    iconSize: [36, 36], iconAnchor: [18, 18],
    className: 'mz-drone-marker'
  });
  const segs = state.drone.path.segments;
  state.drone.simMarker = L.marker(segs[0].from, { icon: droneIcon }).addTo(map);

  state.drone.battery = 100;
  state.drone.retardant = state.drone.capacity;
  $('#droneTag').textContent = 'IN FLIGHT';
  $('#droneTag').className = 'card-tag warn';
  log('ok', 'Mission launched');

  let segIdx = 0;
  let segProgress = 0;        // 0..1 along current segment
  const speedMs = state.drone.cruiseKt * 0.514444; // knots -> m/s
  const speedMul = 8;         // simulation speed multiplier (compress real time)
  let lastT = performance.now();

  const step = (now) => {
    const dt = (now - lastT) / 1000;
    lastT = now;
    if (segIdx >= segs.length) {
      log('ok', 'Mission complete - drone returned to base');
      $('#droneTag').textContent = 'COMPLETE';
      $('#droneTag').className = 'card-tag ok';
      return;
    }
    const s = segs[segIdx];
    const segM = distM(s.from, s.to);
    if (segM < 0.5) { segIdx++; segProgress = 0; state.drone.simHandle = requestAnimationFrame(step); return; }

    const advanceM = speedMs * dt * speedMul;
    segProgress += advanceM / segM;

    if (segProgress >= 1) {
      // consume only the leftover portion of this segment, not the whole thing
      const overshoot = (segProgress - 1) * segM;
      const consumedThisFrame = advanceM - overshoot;
      consumeForSegment(s, consumedThisFrame, false);
      segIdx++;
      segProgress = 0;
      if (segIdx < segs.length) {
        state.drone.simMarker.setLatLng(segs[segIdx].from);
      } else {
        state.drone.simMarker.setLatLng(s.to);
      }
    } else {
      const lat = s.from.lat + (s.to.lat - s.from.lat) * segProgress;
      const lng = s.from.lng + (s.to.lng - s.from.lng) * segProgress;
      state.drone.simMarker.setLatLng([lat, lng]);
      consumeForSegment(s, advanceM, true);
    }
    renderDroneTelemetry();
    state.drone.simHandle = requestAnimationFrame(step);
  };
  state.drone.simHandle = requestAnimationFrame(step);
}

function consumeForSegment(seg, meters, partial = false) {
  const km = meters / 1000;
  state.drone.battery = Math.max(0, state.drone.battery - state.drone.burnPctPerKm * km);
  if (seg.type === 'drop') {
    state.drone.retardant = Math.max(
      0, state.drone.retardant - state.drone.consumptionGalPerKm * km
    );
  }
  if (!partial && seg.type === 'drop') {
    log('', `Drop segment complete (${km.toFixed(2)} km)`);
  }
}

function renderDroneTelemetry() {
  const d = state.drone;
  $('#dtBat').textContent  = `${d.battery.toFixed(0)}%`;
  $('#dtRet').textContent  = `${d.retardant.toFixed(0)} gal`;
  $('#dtSpd').textContent  = `${d.cruiseKt} kt`;
  $('#dtAlt').textContent  = `${d.altFt} ft`;
  $('#dtBatBar').style.width = `${d.battery}%`;
  $('#dtRetBar').style.width = `${(d.retardant / d.capacity) * 100}%`;
}

/* -------------------- 10.  GO / NO-GO -------------------- */

function evaluateGoNoGo() {
  const crits = [];

  // 1. Wind speed at fire under threshold
  if (state.fireWx) {
    const ok = state.fireWx.windMph < cfg.windSpeedThresholdMph;
    crits.push({ id: 'wind', name: 'Wind under limit', ok,
      val: `${state.fireWx.windMph.toFixed(1)} / ${cfg.windSpeedThresholdMph} mph` });
  } else {
    crits.push({ id: 'wind', name: 'Wind data', ok: false, val: 'no fire' });
  }

  // 2. Visibility
  if (state.fireWx) {
    const ok = state.fireWx.visMi >= cfg.visibilityMinMi;
    crits.push({ id: 'vis', name: 'Visibility OK', ok,
      val: `${state.fireWx.visMi.toFixed(1)} mi` });
  } else {
    crits.push({ id: 'vis', name: 'Visibility data', ok: false, val: '--' });
  }

  // 3. Drone base set
  crits.push({ id: 'base', name: 'Drone base set', ok: !!state.drone.base, val: state.drone.base ? 'OK' : 'missing' });

  // 4. Containment line exists
  const haveLine = state.containmentLines.length > 0;
  crits.push({ id: 'line', name: 'Containment line', ok: haveLine, val: haveLine ? `${state.containmentLines.length} line(s)` : 'none' });

  // 5. Path planned
  const havePath = !!state.drone.path;
  crits.push({ id: 'path', name: 'Path planned', ok: havePath, val: havePath ? `${state.drone.path.totalKm.toFixed(2)} km` : 'none' });

  // 6. Battery + retardant adequate for path
  if (havePath) {
    const battOk = state.drone.battery >= state.drone.path.totalKm * state.drone.burnPctPerKm + 5;
    crits.push({ id: 'batt', name: 'Battery sufficient', ok: battOk,
      val: `${state.drone.battery.toFixed(0)}% / need ~${(state.drone.path.totalKm * state.drone.burnPctPerKm + 5).toFixed(0)}%` });
    const retOk = state.drone.retardant >= state.drone.path.retardantNeeded;
    crits.push({ id: 'ret', name: 'Retardant sufficient', ok: retOk,
      val: `${state.drone.retardant.toFixed(0)} / ${state.drone.path.retardantNeeded.toFixed(0)} gal` });
  } else {
    crits.push({ id: 'batt', name: 'Battery sufficient', ok: false, val: 'no path' });
    crits.push({ id: 'ret', name: 'Retardant sufficient', ok: false, val: 'no path' });
  }

  // 7. Containment line at safe standoff from fire head
  if (state.fire && haveLine && state.fire.currentProjection) {
    const head = state.fire.currentProjection.headLatLng;
    const sel = getSelectedLine();
    const d = distToPolylineM(head, sel.layer.getLatLngs());
    const ok = d >= cfg.safeStandoffM;
    crits.push({ id: 'standoff', name: 'Line standoff', ok,
      val: `${d.toFixed(0)} / ${cfg.safeStandoffM} m` });
  } else {
    crits.push({ id: 'standoff', name: 'Line standoff', ok: false, val: '--' });
  }

  // 8. No waypoint inside projected fire perimeter (60-min)
  if (havePath && state.fire) {
    const peri = fireEllipseAt(60).vertices;
    const inside = state.drone.path.waypoints.some(w =>
      pointInPolygon(w.latlng, peri) && w.kind !== 'base' && w.kind !== 'rtb');
    crits.push({ id: 'clear', name: 'Waypoints clear of 60-min front', ok: !inside,
      val: inside ? 'INTRUSION' : 'clear' });
  } else {
    crits.push({ id: 'clear', name: 'Waypoint safety', ok: false, val: '--' });
  }

  return crits;
}

function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].lng, yi = poly[i].lat;
    const xj = poly[j].lng, yj = poly[j].lat;
    const intersect = ((yi > p.lat) !== (yj > p.lat)) &&
                      (p.lng < (xj - xi) * (p.lat - yi) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function renderGoNoGo(crits) {
  const list = $('#ggList');
  list.innerHTML = '';
  let pass = 0;
  for (const c of crits) {
    if (c.ok) pass++;
    const row = document.createElement('div');
    row.className = `crit ${c.ok ? 'pass' : 'fail'}`;
    row.innerHTML = `
      <div class="ic">${c.ok ? 'OK' : 'X'}</div>
      <div class="nm">${c.name}</div>
      <div class="vl">${c.val}</div>
    `;
    list.appendChild(row);
  }
  $('#ggCount').textContent = `${pass}/${crits.length}`;

  const allOk = pass === crits.length;
  const btn = $('#goBtn');
  if (allOk) {
    btn.textContent = 'GO';
    btn.className = 'big-pill go';
    btn.disabled = false;
    $('#goSub').textContent = 'All criteria met. Cleared for retardant run.';
  } else {
    btn.textContent = 'NO-GO';
    btn.className = 'big-pill nogo';
    btn.disabled = true;
    const failing = crits.filter(c => !c.ok).map(c => c.name);
    $('#goSub').textContent = `Blocked: ${failing.slice(0, 2).join(', ')}${failing.length > 2 ? '...' : ''}`;
  }
}

/* -------------------- 11.  Tool palette + map clicks -------------------- */

function setActiveTool(tool) {
  state.activeTool = tool;
  $$('.tool-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));

  if (tool === 'drawLine') {
    drawHandler.enable();
    showMode('DRAW LINE - click vertices, double-click to finish');
  } else {
    if (drawHandler && drawHandler._enabled) drawHandler.disable();
    if (tool === 'placeFire') showMode('PLACE FIRE - click map to drop ignition');
    else if (tool === 'placeBase') showMode('SET BASE - click map to place helipad');
    else hideMode();
  }
}

function showMode(text) {
  const b = $('#modeBanner');
  b.hidden = false;
  b.textContent = text;
}
function hideMode() { $('#modeBanner').hidden = true; }

function onMapClick(e) {
  if (state.activeTool === 'placeFire') {
    placeFire(e.latlng);
    setActiveTool(null);
  } else if (state.activeTool === 'placeBase') {
    placeBase(e.latlng);
    setActiveTool(null);
  }
}

function clearScenario() {
  clearFire();
  clearDronePath();
  for (const c of state.containmentLines) drawnItems.removeLayer(c.layer);
  state.containmentLines = [];
  state.selectedLineId = null;
  if (state.drone.base) {
    map.removeLayer(state.drone.base.marker);
    state.drone.base = null;
  }
  state.clockMin = 0;
  $('#tlScrub').value = 0;
  updateClockDisplay();
  log('warn', 'Scenario cleared');
  recompute();
}

/* -------------------- 12.  Event log -------------------- */

function log(level, msg) {
  const ul = $('#logList');
  const li = document.createElement('li');
  if (level) li.className = level;
  const t = new Date();
  li.innerHTML = `<span class="t">${t.toTimeString().slice(0,8)}</span>${msg}`;
  ul.insertBefore(li, ul.firstChild);
  while (ul.children.length > 60) ul.removeChild(ul.lastChild);
}

/* -------------------- 13.  Timeline -------------------- */

function updateClockDisplay() {
  const m = Math.floor(state.clockMin);
  const s = Math.round((state.clockMin - m) * 60);
  const txt = `T+${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  $('#hudClock').textContent = txt;
  $('#tlClock').textContent = txt;
}

let tlInterval = null;
function setupTimeline() {
  const scrub = $('#tlScrub');
  scrub.addEventListener('input', () => {
    state.clockMin = parseFloat(scrub.value);
    updateClockDisplay();
    if (state.fire) rebuildFireProjection();
    recompute();
  });
  $('#tlPlay').addEventListener('click', () => {
    if (state.clockPlaying) {
      state.clockPlaying = false;
      clearInterval(tlInterval);
      $('#tlPlay').textContent = 'PLAY';
    } else {
      state.clockPlaying = true;
      $('#tlPlay').textContent = 'PAUSE';
      tlInterval = setInterval(() => {
        state.clockMin = Math.min(60, state.clockMin + 0.5);
        scrub.value = state.clockMin;
        updateClockDisplay();
        if (state.fire) rebuildFireProjection();
        recompute();
        if (state.clockMin >= 60) {
          clearInterval(tlInterval);
          state.clockPlaying = false;
          $('#tlPlay').textContent = 'PLAY';
        }
      }, 250);
    }
  });
  $('#tlReset').addEventListener('click', () => {
    state.clockMin = 0;
    scrub.value = 0;
    updateClockDisplay();
    if (state.fire) rebuildFireProjection();
    recompute();
  });
}

/* -------------------- 14.  Recompute / wiring -------------------- */

function recompute() {
  // Refresh fire weather sample (wind shifts subtly with time)
  if (state.fire) state.fireWx = sampleWeather(state.fire.latlng);
  if (state.fireWx) renderWeather(state.fireWx, `fire`);

  renderDroneTelemetry();

  // ETA to nearest line
  if (state.fire && state.containmentLines.length > 0 && state.fire.currentProjection) {
    const head = state.fire.currentProjection.headLatLng;
    let nearest = Infinity;
    for (const c of state.containmentLines) {
      const d = distToPolylineM(head, c.layer.getLatLngs());
      if (d < nearest) nearest = d;
    }
    const ros = state.fire.currentProjection.ros;
    const etaMin = ros > 0 ? nearest / ros : Infinity;
    $('#fbEta').textContent = isFinite(etaMin)
      ? `${etaMin.toFixed(1)} min`
      : '--';
  } else {
    $('#fbEta').textContent = '--';
  }

  // GO/NO-GO
  const crits = evaluateGoNoGo();
  renderGoNoGo(crits);
}

function wireToolbar() {
  $$('.tool-btn[data-tool]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.tool;
      setActiveTool(state.activeTool === t ? null : t);
    });
  });

  $$('.tool-btn[data-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      const a = btn.dataset.action;
      if (a === 'clear')       clearScenario();
      else if (a === 'planPath')   planDronePath();
      else if (a === 'suggestLine') suggestLine();
    });
  });

  // layer toggles
  $$('.seg-btn[data-layer]').forEach(btn => {
    btn.addEventListener('click', () => {
      const layer = btn.dataset.layer;
      if (layer === state.baseLayer) return;
      $$('.seg-btn[data-layer]').forEach(b => b.classList.toggle('active', b.dataset.layer === layer));
      map.removeLayer(baseLayers[state.baseLayer]);
      baseLayers[layer].addTo(map);
      // ensure overlays remain on top
      if (state.fire) {
        if (state.fire.perimeterLayer) state.fire.perimeterLayer.bringToFront();
        for (const k of [15,30,60]) {
          if (state.fire.frontLayers[k]) state.fire.frontLayers[k].bringToFront();
        }
      }
      state.baseLayer = layer;
    });
  });

  $('#windToggle').addEventListener('change', (e) => {
    state.windParticlesEnabled = e.target.checked;
    windLayer.enable(state.windParticlesEnabled);
  });

  $('#riskToggle').addEventListener('change', (e) => {
    state.riskZonesEnabled = e.target.checked;
    if (state.fire) {
      if (state.riskZonesEnabled) rebuildRiskZones();
      else clearRiskZones();
    }
  });

  // GO button -> simulate
  $('#goBtn').addEventListener('click', () => {
    if ($('#goBtn').disabled) return;
    log('ok', 'GO issued - launching drone');
    simulateMission();
  });
}

/* -------------------- 15.  UTC clock -------------------- */

function tickUtc() {
  const u = new Date();
  $('#hudUtc').textContent = u.toISOString().slice(11, 19) + 'Z';
}

/* -------------------- 16.  Boot -------------------- */

function boot() {
  initMap();
  initDraw();
  setupTimeline();
  wireToolbar();
  updateClockDisplay();
  renderDroneTelemetry();
  recompute();

  tickUtc();
  setInterval(tickUtc, 1000);

  // refresh GO/NO-GO + weather periodically (wind drifts over time)
  setInterval(() => {
    if (state.fire) {
      state.fireWx = sampleWeather(state.fire.latlng);
      rebuildFireProjection();
    }
    recompute();
  }, 2000);

  log('', 'Console initialized. Awaiting scenario input.');
}

window.addEventListener('DOMContentLoaded', boot);
