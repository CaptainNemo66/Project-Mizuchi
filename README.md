<div align="center">

# Project Mizuchi

### Aerial Wildfire Suppression Operations Console

A single-page, zero-dependency mock of an operations dashboard for planning
firefighting drone retardant runs on an active wildfire.

[![Status](https://img.shields.io/badge/status-prototype-orange)]()
[![License](https://img.shields.io/badge/license-MIT-blue)]()
[![Build](https://img.shields.io/badge/build-none%20%28static%29-success)]()
[![Stack](https://img.shields.io/badge/stack-vanilla%20JS%20%2B%20Leaflet-5ee0ff)]()

> _Mizuchi_ - a Japanese water dragon. Fitting for fire suppression ops.

<br>

<img src="docs/screenshot-overview.png" alt="Project Mizuchi ops console - overview" width="900">

</div>

---

> [!IMPORTANT]
> **This is a mock / demo, not an operational tool.** The fire-behavior model,
> weather data, and drone telemetry are all synthetic. Do not use this software
> to make decisions about real wildfires, real aircraft, or real lives.
> See [Disclaimer](#disclaimer).

---

## Table of contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Quick start](#quick-start)
- [How to use](#how-to-use)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Configuration](#configuration)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Disclaimer](#disclaimer)
- [License](#license)

---

## Features

- **GIS map** with switchable street / satellite base layers (OpenStreetMap +
  Esri World Imagery).
- **Animated wind particle field** rendered on a custom Leaflet canvas
  overlay - direction is spatially coherent and time-varying.
- **Live weather sampling** of wind speed/direction, humidity, temperature,
  and visibility at the cursor or fire location.
- **Fire placement** with a wind-biased elliptical spread projection and
  dashed +15 / +30 / +60 minute frontline polygons driven by a timeline
  scrubber.
- **Pre-attack risk zones** (CRITICAL / HIGH / MODERATE / LOW) painted as
  filled wind-biased annuli to help operators pick where containment should go
  *before* committing aircraft.
- **Editable containment lines** (leaflet-draw) with vertex drag handles and a
  one-click "Suggest Line" auto-tangent to the projected fire flank.
- **Drone mission planner** - place a helipad, auto-route base &rarr; approach
  &rarr; drop waypoints along the selected containment line &rarr; return,
  with draggable waypoints and live recompute of distance, ETA, and retardant
  required.
- **GO / NO-GO panel** - eight reactive criteria (wind threshold, visibility,
  battery, retardant, line standoff, waypoint safety, etc.). The big pill turns
  green only when *all* criteria pass.
- **Animated drone simulation** along the planned path with depleting battery
  and retardant gauges.
- **Mission event log** + scenario timeline scrubber (T+0 to T+60 min).
- **Dark "ops console" theme** with a coherent design language.
- **Zero build step.** No bundler, no npm, no transpiler. Just open the file.

## Screenshots

<table>
  <tr>
    <td align="center" width="33%">
      <a href="docs/screenshot-overview.png">
        <img src="docs/screenshot-overview.png" alt="Full dashboard with map, weather panels, GO/NO-GO" width="100%">
      </a>
      <br><sub><b>Full dashboard</b><br>tool palette, GIS map with wind particles, telemetry panels, GO/NO-GO</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshot-risk-zones.png">
        <img src="docs/screenshot-risk-zones.png" alt="Risk zones around an ignition point" width="100%">
      </a>
      <br><sub><b>Pre-attack risk zones</b><br>CRITICAL / HIGH / MODERATE / LOW bands biased by wind</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshot-drone-run.png">
        <img src="docs/screenshot-drone-run.png" alt="Drone simulation along a planned retardant run" width="100%">
      </a>
      <br><sub><b>Drone retardant run</b><br>cyan transit, red drop segments, live battery and retardant drain</sub>
    </td>
  </tr>
</table>

## Quick start

```bash
# 1. Clone
git clone https://github.com/<you>/project-mizuchi.git
cd project-mizuchi
```

Then serve the folder over HTTP using **any** static server. Pick whichever you
have installed:

<details>
<summary><b>Windows / PowerShell (no dependencies)</b></summary>

```powershell
powershell -ExecutionPolicy Bypass -File _serve.ps1
# Visit the URL it prints (defaults to http://localhost:8765/, slides up if busy)
```

</details>

<details>
<summary><b>Python 3</b></summary>

```bash
python -m http.server 8080
# http://localhost:8080
```

</details>

<details>
<summary><b>Node.js</b></summary>

```bash
npx http-server -p 8080
# http://localhost:8080
```

</details>

<details>
<summary><b>VS Code</b></summary>

Install the **Live Server** extension, right-click `index.html` &rarr;
"Open with Live Server".

</details>

You can also just **double-click `index.html`** to open it via `file://`. Most
features work that way; a real HTTP server is only recommended so map tiles
cache cleanly.

> [!NOTE]
> First load needs internet to fetch Leaflet, leaflet-draw, and map tiles
> from CDNs. After that, the loaded region is cached for offline review.

## How to use

```mermaid
flowchart LR
    A[Place Fire] --> B[Inspect Risk Zones]
    B --> C[Draw or Suggest Containment Line]
    C --> D[Set Drone Base]
    D --> E[Plan Drone Path]
    E --> F{GO / NO-GO}
    F -->|all green| G[Click GO -> simulate retardant run]
    F -->|red| C
```

### Tool palette (left side)

| Tool                       | What it does                                                                |
| -------------------------- | --------------------------------------------------------------------------- |
| **Place Fire**             | Click, then click the map to drop an ignition point.                        |
| **Draw Containment Line**  | Click, then click vertices on the map; double-click to finish.              |
| **Suggest Line**           | Auto-place a polyline tangent to the projected fire flank.                  |
| **Set Drone Base**         | Click, then click map to place a draggable helipad.                         |
| **Plan Drone Path**        | Auto-route base &rarr; approach &rarr; drop along line &rarr; base.         |
| **Clear Scenario**         | Reset everything.                                                           |
| **STREET / SATELLITE**     | Switch base map.                                                            |
| **Animate wind field**     | Toggle the canvas particle overlay.                                         |
| **Show pre-attack risk**   | Toggle the CRITICAL / HIGH / MODERATE / LOW risk bands around the fire.     |

### Risk-zone color key

| Band         | Tint       | Fire arrival time |
| ------------ | ---------- | ----------------- |
| CRITICAL     | red        | within 10 min     |
| HIGH         | orange     | 10 - 25 min       |
| MODERATE     | yellow     | 25 - 55 min       |
| LOW          | green      | 55 - 90 min       |

Aim to **stage assets in green**, **draw containment along the green/yellow
boundary**, and treat anything in red as a no-fly evacuation zone.

### Suggested demo flow

1. Toggle **SATELLITE** for nicer terrain context.
2. **Place Fire** somewhere with topography. Watch the weather snap to the
   ignition point and the wind-biased risk bands appear.
3. Drag the **timeline scrubber** to T+30 to see the fire grow.
4. **Suggest Line** for an initial polyline downwind, then drag a vertex to
   refine.
5. **Set Drone Base** upwind a few km away (in the green zone).
6. **Plan Drone Path** - cyan transit + red drop segments appear with full
   telemetry.
7. Inspect **GO / NO-GO**. If green, click **GO** to launch the simulation.

## Architecture

```mermaid
flowchart TB
    subgraph Browser
        UI[index.html / styles.css\ndashboard shell]
        APP[app.js\nsingle script, no build]
        UI <--> APP

        subgraph Modules [Logical modules inside app.js]
            STATE[state singleton]
            WF[WindField\ndeterministic vector field]
            WL[WindLayer\ncustom Leaflet canvas overlay]
            FIRE[Fire scenario\nellipse spread + risk bands]
            LINES[Containment lines\nleaflet-draw]
            DRONE[Drone mission planner\n+ animated sim]
            GO[GO / NO-GO evaluator]
            TL[Timeline + event log]
        end

        APP --- STATE
        STATE --- WF
        STATE --- FIRE
        STATE --- LINES
        STATE --- DRONE
        STATE --- GO
        WF --- WL
        FIRE --- GO
        LINES --- GO
        DRONE --- GO
        TL --- FIRE
    end

    Browser -->|tiles| OSM[OpenStreetMap / Esri\nraster tiles]
    Browser -->|libs| CDN[unpkg.com\nLeaflet + leaflet-draw]
```

### Key data structures (sketch)

```js
state = {
  fire: { latlng, startedAt, marker, perimeterLayer, frontLayers, riskLayers, currentProjection },
  containmentLines: [{ id, layer, laneWidth }],
  selectedLineId,
  drone: { base, path, pathLayers, waypointMarkers, simMarker, battery, retardant, capacity, cruiseKt, altFt },
  clockMin, clockPlaying, activeTool, baseLayer,
  windParticlesEnabled, riskZonesEnabled,
  cursorWx, fireWx,
}
```

## Tech stack

| Layer       | Choice                                                                 | Why                                              |
| ----------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| Map         | [Leaflet](https://leafletjs.com/) 1.9                                  | Lightweight, well-known, easy custom layers.     |
| Drawing     | [leaflet-draw](https://github.com/Leaflet/Leaflet.draw) 1.0.4          | Built-in editable polylines.                     |
| Tiles       | OpenStreetMap (street) + Esri World Imagery (satellite)                | Free, no API token needed for demo use.          |
| Wind        | Custom `WindField` (layered trig noise) + canvas particle overlay      | No external weather dependency, offline-capable. |
| Build       | None                                                                   | Static `.html` / `.css` / `.js`.                 |

## Project structure

```
.
+-- index.html        # markup + dashboard shell
+-- styles.css        # dark "ops console" theme
+-- app.js            # all interactive logic (~1.3k LOC, no modules)
+-- _serve.ps1        # tiny PowerShell static server (Windows)
+-- assets/
|   +-- fire.svg
|   +-- drone.svg
|   +-- base.svg
|   +-- waypoint.svg
|   +-- favicon.svg
+-- README.md
+-- LICENSE
```

## Configuration

Most knobs live near the top of [`app.js`](app.js) in the `cfg` and `state`
objects. Common tweaks:

```js
const cfg = {
  defaultCenter: [37.748, -119.45],   // Sierra Nevada-ish
  defaultZoom: 12,
  particleCount: 1200,                // wind particles drawn per frame
  ellipseSegments: 96,                // fire-perimeter polygon resolution
  windSpeedThresholdMph: 35,          // GO/NO-GO wind cap
  visibilityMinMi: 3,                 // GO/NO-GO visibility floor
  safeStandoffM: 80,                  // min line distance from fire head
};

state.drone = {
  capacity: 800,                      // gallons of retardant
  cruiseKt: 65,
  altFt: 250,
  consumptionGalPerKm: 18,
  burnPctPerKm: 1.4,
  // ...
};

const RISK_BANDS = [
  { id: 'critical', tMin: 10, color: '#ff3b3b', fillOpacity: 0.32 },
  { id: 'high',     tMin: 25, color: '#ff7a3a', fillOpacity: 0.24 },
  { id: 'moderate', tMin: 55, color: '#ffd24a', fillOpacity: 0.18 },
  { id: 'low',      tMin: 90, color: '#5ef0a4', fillOpacity: 0.12 },
];
```

## Roadmap

Possible directions if this evolves past a mock:

- [ ] Real weather data via a free API (e.g. Open-Meteo) for the clicked area.
- [ ] Calibrated fire behavior (e.g. Rothermel or FlamMap interface) instead of
      a generic ellipse.
- [ ] Persisted scenarios (save/load JSON, share via URL hash).
- [ ] Multi-aircraft coordination + temporal deconfliction.
- [ ] Real drone telemetry over MAVLink/MQTT.
- [ ] Slope and fuel-model overlays on the GIS layer.
- [ ] Export a flight plan as KML / Mission Planner / QGroundControl format.
- [ ] Mobile / tablet responsive layout for ground-team use.

PRs welcome.

## Contributing

This is a small static project, so contribution is straightforward:

1. Fork and clone.
2. Make changes - no build, just edit the `.html` / `.css` / `.js`.
3. Reload the page (or use Live Server for hot reload).
4. Open a PR with a screenshot or short clip of the change.

Please keep the project **dependency-free** and **build-step-free** unless
there's a strong reason - the "open it and it works" property is a feature.

Style guidelines:

- Vanilla ES6+, no frameworks.
- Avoid comments that just restate code; comment intent and trade-offs.
- Keep colors / spacing tokens in CSS variables (see top of `styles.css`).
- Prefer adding to the existing single-file `app.js` over splitting into
  modules unless a feature is genuinely large and self-contained.

## Disclaimer

This software is a **visual prototype** intended for demonstration, design
review, and educational purposes only. It must **never** be used to plan,
direct, or assist real wildland-fire suppression operations or the operation
of real aircraft.

In particular:

- The fire-spread model is a simplified Anderson-style elliptical
  approximation, **not** a calibrated rate-of-spread model.
- Wind, humidity, temperature, and visibility are **synthetic** values
  produced by a deterministic noise function, not real weather observations.
- The drone telemetry, battery model, retardant capacity, and flight
  envelope are **fictional**.
- The GO / NO-GO checklist is illustrative and **not** an aviation
  airworthiness or regulatory standard.

Use this code at your own risk. The authors and contributors disclaim any
liability for damages arising from its use.

## License

[MIT](LICENSE) - see the LICENSE file for details.
