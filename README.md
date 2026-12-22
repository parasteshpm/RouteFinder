# RouteFinder — Interactive Shortest-Path City Map

RouteFinder is an interactive city-map application that finds the fastest route between
two locations using **Dijkstra's shortest-path algorithm**. Every location and one-way
road is drawn as SVG; pick a start and a destination and the app highlights the optimal
route and reports the total travel time in minutes.

**Live:** <https://parasteshpm.github.io/RouteFinder/>

## Features

- Interactive SVG city map — every location and road is rendered and clickable
- **20 locations** (School, Library, Park … Pier, Lighthouse) and **31 directed roads**
- Start and destination selection via two dropdowns
- Shortest-route calculation with **Dijkstra's algorithm**
- Total travel time displayed in **minutes**
- The route is **highlighted on the map**, leg by leg
- **One-way road direction indicators** (arrows on each road)
- Route breakdown listing each road and its cost
- Responsive interface, works on desktop and mobile
- Automated graph tests (`node --test`, zero dependencies)

## How the algorithm works

The city is stored in `graph.json` as a **weighted, directed graph**:

- **Nodes** are the 20 locations, each with an id, a name and map coordinates.
- **Edges** are the 31 roads, each with a start (`from`), an end (`to`) and a
  `weight` — the travel time for that road.

At runtime the app turns that data into an **adjacency list**: a map from each
location to a list of the roads leaving it. This gives fast, direct access to a
node's neighbours while searching.

**Dijkstra's algorithm** then finds the fastest route:

1. Start at the origin with a total time of 0; every other location starts at "unknown".
2. Repeatedly visit the nearest unvisited location and relax its outgoing roads —
   if going there via the current route is faster than the best known time, update it.
3. Stop when the destination is visited; the chain of "previous" pointers is the route.

Because the roads are **directed edges**, a road from A to B does not imply one from
B to A — one-way streets are modelled exactly as they are. If the destination cannot
be reached from the start (for example, the Lighthouse has no outgoing roads), the
app says so instead of guessing. The **total travel time** is the sum of the weights
along the chosen route, shown in minutes.

## Technologies

- **HTML5** — single-page interface
- **CSS3** — styling, layout and responsive behaviour
- **JavaScript (ES modules)** — application logic, no frameworks or libraries
- **SVG** — the map, drawn dynamically from `graph.json`
- **Dijkstra's algorithm** — route calculation over the weighted directed graph

## Running locally

The app fetches `graph.json` at runtime, so it needs to be served over HTTP rather
than opened straight from disk. From this folder:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000> in your browser.

## Testing

Two layers of tests are included — see [TESTING.md](TESTING.md) for the full guide.

**Automated graph tests** (Node's built-in runner, nothing to install):

```bash
node --test
```

They verify the adjacency list, the mandated routes and totals, directed-edge
handling, unreachable/same/unknown-node cases, and cross-check Dijkstra's totals
against a brute-force enumeration of all simple paths.

**Browser diagnostic**: with the app open, paste `browser-test.js` into the DevTools
console — it drives the interface end to end and prints a PASS/FAIL report.

## Deployment

The site publishes to **GitHub Pages** automatically on every push to `main` via
[`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml).
