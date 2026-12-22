# Testing Guide — Fastest Route Finder

There are two ways to test this project:

1. **Automated graph tests** — `node --test graph.test.js` (Node's built-in test runner,
   nothing to install). They exercise `graph.js` (`buildAdjacencyList` +
   `findShortestRoute`) against the real `graph.json`. Plain `node --test` also works,
   but Node's default file pattern additionally picks up `browser-test.js`, which
   immediately exits outside a browser — target the file explicitly for a clean run.
2. **Browser-console diagnostic** — `browser-test.js`, a self-contained script you paste
   into the DevTools Console while the app is running. It checks the rendered SVG map,
   the algorithm, the UI synchronization, clearing behavior and the page layout.

## 1. Start the app (required)

The page uses ES modules and `fetch()` for `graph.json`, so it must be served over HTTP —
opening `index.html` straight from disk will not work:

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open <http://127.0.0.1:8000> in your browser and wait for the map to render.

## 2. Run the automated graph tests

In the project folder:

```bash
node --test graph.test.js
```

This runs the graph tests: the adjacency-list shape, the mandatory cases
A→B (5 min), B→A (unreachable), G→G (0 min), A→T (34 min), T→A (unreachable),
unknown-node handling, repeated-call consistency, and invariant/brute-force
cross-checks of every returned route.

## 3. Run the browser-console diagnostic

1. Open the app URL <http://127.0.0.1:8000> and wait until the map is fully rendered.
2. Open DevTools: press **F12** or **Ctrl+Shift+I** (right-click → “Inspect” also works).
3. Select the **Console** tab.
4. Copy the entire script from the block below, paste it into the Console, press **Enter**.
5. Read the report: every test prints `PASS` or `FAIL` (FAIL lines include the reason),
   grouped by area, ending with a summary line such as `PASSED 16/16`.
6. You can paste and run it again at any time — it is safe to re-run and always finishes
   by resetting the app (it clicks the real **Clear** button and empties both dropdowns),
   even when tests fail.

The script reads the page through the read-only diagnostic hook `window.routeFinderDebug`
(defined at the end of `app.js`; development/testing-only, with no setters for app state)
and drives the same controls a real user would (dropdowns, Find Route, Clear). If you see
`FAIL — the diagnostic could not start: window.routeFinderDebug was missing…`, the page is
either not served over HTTP or still running an older `app.js` — restart the server /
hard-reload (Ctrl+Shift+R) and paste the script again.

### What each test group covers

| Group | What it checks |
|---|---|
| **A. Map rendering** | Exactly 20 nodes and 31 directed roads rendered; every road group has a direction arrowhead polygon and a weight label whose number matches the graph data; all 20 graph node IDs are present; node T's bounding box lies inside the SVG client box. |
| **B. Algorithm (calculate)** | Pure `routeFinderDebug.calculate()` calls: A→B (`ok`, route A,F,G,B, total 5 derived from the graph legs), B→A unreachable (total `null`, empty route), G→G (`same`, `[G]`, 0), A→T (`ok`, total equals the graph leg sum — not hardcoded, 11 stops, starts A ends T), T→A unreachable, Z→A `unknown-node`. Every route leg is cross-checked against the directed edges/weights in `graph.json`, and `calculate` must not mutate UI selection state. |
| **C. UI sync (runSearch)** | Drives the real dropdowns + Find Route button for A→B, A→T and E→S: after each search, the edge groups with class `route` must be exactly the route's consecutive-pair roads (count and identity — no unrelated edge highlighted), the route's nodes carry `route-stop` / `is-start` / `is-end`, and the verdict text contains the total. |
| **D. Unreachable UI** | B→A search: the verdict reports that no route exists and zero edge groups have class `route`. |
| **E. Repeated searches + Clear** | A→B then A→T (old highlights fully replaced), then Clear: no `route`/`dim` classes remain on any road or node, no START/END tags, both dropdowns empty, selections reset, verdict back to the idle prompt. |
| **F. Layout diagnostics** | Reports `window.innerWidth`/`innerHeight`, the document's `scrollWidth`/`scrollHeight`, whether horizontal/vertical page scrolling is present, and whether node T's box lies inside the visible SVG. The no-page-scroll assertions pass only when the window is ≥ 880 px wide; below that the vertical-scroll assertion is skipped (the stacked layout may scroll), but the numbers are still reported. |

### Full script (copy everything in the block below)

```js
/* Fastest Route Finder — browser-console diagnostic: paste this whole file into the DevTools Console while the app is open.
 * Requires the app served over HTTP: python3 -m http.server 8000 --bind 127.0.0.1, then open http://127.0.0.1:8000. */
(function () {
  'use strict';

  const WAIT_MS = 5000; // max time waiting for the app + diagnostic hook
  const POLL_MS = 100;  // polling interval while waiting

  const results = [];     // { group, name, pass, detail }
  let weightByKey = null; // "from>to" -> weight, derived from the live graph

  /* ---------- assertion helpers (a thrown Error records the test as FAIL) ---------- */

  function assert(condition, message) {
    if (!condition) throw new Error(message);
  }

  function assertRoute(actual, expected, label) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    assert(a === e, `${label}: expected route ${e}, got ${a}`);
  }

  function assertSameSet(actual, expected, label) {
    const missing = expected.filter((item) => actual.indexOf(item) === -1);
    const extra = actual.filter((item) => expected.indexOf(item) === -1);
    assert(
      actual.length === expected.length && missing.length === 0 && extra.length === 0,
      `${label}: expected exactly [${expected.join(', ')}], got [${actual.join(', ')}]` +
        (missing.length ? ` (missing: ${missing.join(', ')})` : '') +
        (extra.length ? ` (unexpected: ${extra.join(', ')})` : '')
    );
  }

  /* ---------- expectations derived from the graph data (no hardcoded answers) ---------- */

  function buildWeightMap(graphData) {
    const map = new Map();
    for (const edge of graphData.edges) map.set(`${edge.from}>${edge.to}`, edge.weight);
    return map;
  }

  function pairsOf(route) {
    const keys = [];
    for (let i = 0; i + 1 < route.length; i += 1) keys.push(`${route[i]}>${route[i + 1]}`);
    return keys;
  }

  /* Sum of the graph weights of the route's consecutive pairs. Throws when a
     leg is not a real directed edge in the data — that is the cross-check. */
  function legSumFromGraph(route, label) {
    let sum = 0;
    for (let i = 0; i + 1 < route.length; i += 1) {
      const key = `${route[i]}>${route[i + 1]}`;
      const weight = weightByKey.get(key);
      assert(weight !== undefined, `${label}: leg ${key} is not a directed edge in the graph data`);
      sum += weight;
    }
    return sum;
  }

  function legsMatchGraph(result, label) {
    const expectedLegs = Math.max(0, result.route.length - 1);
    assert(Array.isArray(result.legs) && result.legs.length === expectedLegs,
      `${label}: expected ${expectedLegs} legs, got ${result.legs ? result.legs.length : 'none'}`);
    for (const leg of result.legs) {
      const key = `${leg.from}>${leg.to}`;
      assert(weightByKey.get(key) === leg.weight,
        `${label}: leg ${key} has weight ${leg.weight}, which does not match the graph data`);
    }
    const legTotal = result.legs.reduce((acc, leg) => acc + leg.weight, 0);
    assert(legTotal === result.total, `${label}: legs sum to ${legTotal} but total is ${result.total}`);
  }

  /* ---------- SVG/DOM helpers ---------- */

  function routeEdgeKeys(mapState) {
    return Object.keys(mapState.edges)
      .filter((key) => mapState.edges[key].indexOf('route') !== -1)
      .sort();
  }

  function routeNodeIds(mapState) {
    return Object.keys(mapState.nodes)
      .filter((id) => {
        const classes = mapState.nodes[id];
        return classes.indexOf('route-stop') !== -1 ||
               classes.indexOf('is-start') !== -1 ||
               classes.indexOf('is-end') !== -1;
      })
      .sort();
  }

  function fmtRect(rect) {
    return `left=${rect.left.toFixed(1)}, top=${rect.top.toFixed(1)}, right=${rect.right.toFixed(1)}, bottom=${rect.bottom.toFixed(1)}`;
  }

  function nodeTBbox() {
    const svg = document.getElementById('map');
    const circle = document.querySelector('#node-layer g.node[data-id="T"] circle.main');
    if (!svg || !circle) return null;
    const svgRect = svg.getBoundingClientRect();
    const tRect = circle.getBoundingClientRect();
    const inside = tRect.width > 0 && tRect.height > 0 &&
      tRect.left >= svgRect.left - 1 && tRect.right <= svgRect.right + 1 &&
      tRect.top >= svgRect.top - 1 && tRect.bottom <= svgRect.bottom + 1;
    return { svgRect, tRect, inside };
  }

  function verdictText() {
    const verdict = document.getElementById('verdict');
    assert(verdict, '#verdict element is missing');
    return String(verdict.textContent);
  }

  function runUiSearch(dbg, startId, destId) {
    const triggered = dbg.runSearch(startId, destId);
    assert(triggered === true, 'runSearch could not drive the UI (dropdowns or Find Route button missing)');
  }

  function checkUiRouteSync(dbg, startId, destId, label) {
    runUiSearch(dbg, startId, destId);
    const result = dbg.calculate(startId, destId);
    assert(result && result.status === 'ok', `${label}: expected an "ok" route, got ${result && result.status}`);
    assertSameSet(routeEdgeKeys(dbg.mapState()), pairsOf(result.route), `${label}: highlighted roads`);
    assertSameSet(routeNodeIds(dbg.mapState()), result.route.slice().sort(), `${label}: highlighted route nodes`);
    const text = verdictText();
    assert(text.indexOf(String(result.total)) !== -1,
      `${label}: verdict "${text}" does not contain the total ${result.total}`);
  }

  /* ---------- the tests ---------- */

  const TESTS = [
    /* A. Map rendering */
    { group: 'A. Map rendering', name: 'exactly 20 nodes and 31 directed roads are rendered', fn(dbg) {
      const counts = dbg.renderedCounts();
      assert(counts.nodes === 20, `expected 20 rendered nodes, got ${counts.nodes}`);
      assert(counts.edges === 31, `expected 31 rendered directed roads, got ${counts.edges}`);
    } },
    { group: 'A. Map rendering', name: 'every road has a direction arrowhead and a weight label matching the graph', fn(dbg) {
      const counts = dbg.renderedCounts();
      assert(counts.directionArrows === 31, `expected 31 arrowhead polygons, got ${counts.directionArrows}`);
      assert(counts.weightLabels === 31, `expected 31 weight labels, got ${counts.weightLabels}`);
      const groups = document.querySelectorAll('#edge-layer g.edge');
      groups.forEach((group) => {
        const key = `${group.getAttribute('data-from')}>${group.getAttribute('data-to')}`;
        assert(group.querySelector('polygon.head'), `road ${key}: no direction arrowhead polygon`);
        const label = group.querySelector('text.wlabel');
        assert(label, `road ${key}: no weight label`);
        const shown = String(label.textContent).trim();
        assert(shown !== '', `road ${key}: weight label is empty`);
        const expected = weightByKey.get(key);
        assert(expected !== undefined, `road ${key} is rendered but does not exist in the graph data`);
        assert(shown === String(expected), `road ${key}: label shows "${shown}" but the graph weight is ${expected}`);
      });
    } },
    { group: 'A. Map rendering', name: 'all 20 graph node IDs are present in the SVG', fn(dbg) {
      const graphData = dbg.graph();
      assert(graphData && Array.isArray(graphData.nodes) && graphData.nodes.length === 20,
        'graph() did not return 20 nodes');
      for (const node of graphData.nodes) {
        const group = document.querySelector(`#node-layer g.node[data-id="${node.id}"]`);
        assert(group, `node ${node.id} (${node.name}) is missing from the SVG`);
        assert(group.querySelector('circle.main'), `node ${node.id} has no main circle`);
      }
    } },
    { group: 'A. Map rendering', name: "node T's bounding box lies inside the SVG client box", fn() {
      const info = nodeTBbox();
      assert(info, 'node T or the #map SVG was not found');
      assert(info.inside, `T circle [${fmtRect(info.tRect)}] is outside the SVG box [${fmtRect(info.svgRect)}]`);
    } },

    /* B. Algorithm */
    { group: 'B. Algorithm (calculate)', name: 'A→B: ok, route A,F,G,B, total 5 (derived from the graph legs)', fn(dbg) {
      const before = JSON.stringify(dbg.selections());
      const result = dbg.calculate('A', 'B');
      assert(result, 'calculate() returned nothing');
      assert(result.status === 'ok', `expected status "ok", got "${result.status}"`);
      assertRoute(result.route, ['A', 'F', 'G', 'B'], 'A→B');
      const sum = legSumFromGraph(result.route, 'A→B');
      assert(sum === 5, `the graph legs of A→B sum to ${sum}, expected 5`);
      assert(result.total === sum, `total ${result.total} does not match the graph leg sum ${sum}`);
      legsMatchGraph(result, 'A→B');
      assert(JSON.stringify(dbg.selections()) === before,
        `calculate() mutated UI selection state: ${before} → ${JSON.stringify(dbg.selections())}`);
    } },
    { group: 'B. Algorithm (calculate)', name: 'B→A: unreachable, total null, empty route', fn(dbg) {
      const result = dbg.calculate('B', 'A');
      assert(result && result.status === 'unreachable', `expected status "unreachable", got ${result && result.status}`);
      assert(result.total === null, `expected total null, got ${result.total}`);
      assert(Array.isArray(result.route) && result.route.length === 0,
        `expected an empty route, got ${JSON.stringify(result.route)}`);
    } },
    { group: 'B. Algorithm (calculate)', name: 'G→G: same, route [G], total 0', fn(dbg) {
      const result = dbg.calculate('G', 'G');
      assert(result && result.status === 'same', `expected status "same", got ${result && result.status}`);
      assertRoute(result.route, ['G'], 'G→G');
      assert(result.total === 0, `expected total 0, got ${result.total}`);
    } },
    { group: 'B. Algorithm (calculate)', name: 'A→T: ok, total equals the graph leg sum (not hardcoded), 11 stops, starts A and ends T', fn(dbg) {
      const result = dbg.calculate('A', 'T');
      assert(result && result.status === 'ok', `expected status "ok", got ${result && result.status}`);
      assert(result.route.length === 11, `expected 11 stops, got ${result.route.length} (${JSON.stringify(result.route)})`);
      assert(result.route[0] === 'A', `route should start at A, got ${result.route[0]}`);
      assert(result.route[10] === 'T', `route should end at T, got ${result.route[10]}`);
      const sum = legSumFromGraph(result.route, 'A→T');
      assert(result.total === sum, `total ${result.total} does not match the graph leg sum ${sum}`);
      legsMatchGraph(result, 'A→T');
    } },
    { group: 'B. Algorithm (calculate)', name: 'T→A: unreachable', fn(dbg) {
      const result = dbg.calculate('T', 'A');
      assert(result && result.status === 'unreachable', `expected status "unreachable", got ${result && result.status}`);
      assert(result.total === null && result.route.length === 0,
        'unreachable should return total null and an empty route');
    } },
    { group: 'B. Algorithm (calculate)', name: 'Z→A: unknown-node', fn(dbg) {
      const result = dbg.calculate('Z', 'A');
      assert(result && result.status === 'unknown-node', `expected status "unknown-node", got ${result && result.status}`);
    } },

    /* C. UI sync */
    { group: 'C. UI sync (runSearch)', name: 'A→B: exactly the route roads highlighted, route nodes marked, verdict shows the total', fn(dbg) {
      checkUiRouteSync(dbg, 'A', 'B', 'A→B');
    } },
    { group: 'C. UI sync (runSearch)', name: 'A→T: exactly the route roads highlighted (previous highlights replaced)', fn(dbg) {
      checkUiRouteSync(dbg, 'A', 'T', 'A→T');
    } },
    { group: 'C. UI sync (runSearch)', name: 'E→S: exactly the route roads highlighted, route nodes marked, verdict shows the total', fn(dbg) {
      checkUiRouteSync(dbg, 'E', 'S', 'E→S');
    } },

    /* D. Unreachable UI */
    { group: 'D. Unreachable UI', name: 'B→A: verdict reports no route and zero roads are highlighted', fn(dbg) {
      runUiSearch(dbg, 'B', 'A');
      const result = dbg.calculate('B', 'A');
      assert(result && result.status === 'unreachable', 'expected an unreachable result for B→A');
      const text = verdictText();
      assert(text.toLowerCase().indexOf('no route') !== -1,
        `verdict "${text}" does not indicate a missing route`);
      const highlighted = routeEdgeKeys(dbg.mapState());
      assert(highlighted.length === 0, `expected no road with class "route", got [${highlighted.join(', ')}]`);
    } },

    /* E. Repeated searches + Clear */
    { group: 'E. Repeated searches + Clear', name: 'A→B, then A→T, then Clear: highlights, tags, selects and verdict all reset', fn(dbg) {
      runUiSearch(dbg, 'A', 'B');
      let result = dbg.calculate('A', 'B');
      assertSameSet(routeEdgeKeys(dbg.mapState()), pairsOf(result.route), 'A→B: highlighted roads before switching');
      runUiSearch(dbg, 'A', 'T');
      result = dbg.calculate('A', 'T');
      assertSameSet(routeEdgeKeys(dbg.mapState()), pairsOf(result.route),
        'A→T: highlighted roads after switching (old A→B highlights must be gone)');
      dbg.clear();
      const mapState = dbg.mapState();
      for (const [key, classes] of Object.entries(mapState.edges)) {
        assert(classes.indexOf('route') === -1 && classes.indexOf('dim') === -1,
          `road ${key} still has classes [${classes.join(', ')}] after Clear`);
      }
      for (const [id, classes] of Object.entries(mapState.nodes)) {
        assert(classes.indexOf('route-stop') === -1 && classes.indexOf('is-start') === -1 &&
               classes.indexOf('is-end') === -1 && classes.indexOf('dim') === -1,
          `node ${id} still has classes [${classes.join(', ')}] after Clear`);
      }
      assert(document.querySelectorAll('#tag-layer .tag').length === 0,
        'START/END tags are still on the map after Clear');
      const selections = dbg.selections();
      assert(selections.startId === null && selections.destId === null && selections.hasResult === false,
        `selections were not reset: ${JSON.stringify(selections)}`);
      const startSelect = document.getElementById('start-select');
      const destSelect = document.getElementById('dest-select');
      assert(startSelect && startSelect.value === '',
        `start dropdown still has a value ("${startSelect ? startSelect.value : 'missing element'}")`);
      assert(destSelect && destSelect.value === '',
        `destination dropdown still has a value ("${destSelect ? destSelect.value : 'missing element'}")`);
      const verdict = document.getElementById('verdict');
      assert(verdict, '#verdict element is missing');
      assert(verdict.className.indexOf('idle') !== -1,
        `verdict class is "${verdict.className}", expected it to include "idle"`);
      assert(verdict.textContent === 'Click a location on the map to set the start.',
        `verdict text is "${verdict.textContent}", expected the idle prompt`);
    } },

    /* F. Layout diagnostics */
    { group: 'F. Layout diagnostics', name: 'page-scroll diagnostics at the current viewport (vertical scroll asserted only at width >= 880)', fn() {
      const docEl = document.documentElement;
      const wide = window.innerWidth >= 880;
      const horizontalScroll = docEl.scrollWidth > docEl.clientWidth + 1;
      const verticalScroll = docEl.scrollHeight > docEl.clientHeight + 1;
      const info = nodeTBbox();
      console.log(`    viewport ${window.innerWidth}x${window.innerHeight} | ` +
        `document scrollWidth ${docEl.scrollWidth} / scrollHeight ${docEl.scrollHeight} | ` +
        `clientWidth ${docEl.clientWidth} / clientHeight ${docEl.clientHeight}`);
      console.log(`    horizontal page scrolling: ${horizontalScroll ? 'YES' : 'no'} | ` +
        `vertical page scrolling: ${verticalScroll ? 'YES' : 'no'}` +
        (wide ? '' : ' (vertical assertion skipped below 880 px — the stacked layout may scroll)'));
      console.log(`    node T bbox inside the visible SVG box: ${info ? (info.inside ? 'yes' : 'NO') : 'T/SVG not found'}` +
        (info ? ` (T circle ${Math.round(info.tRect.width)}x${Math.round(info.tRect.height)} px, ` +
          `SVG ${Math.round(info.svgRect.width)}x${Math.round(info.svgRect.height)} px)` : ''));
      assert(!horizontalScroll,
        `horizontal page scrolling present (scrollWidth ${docEl.scrollWidth} > clientWidth ${docEl.clientWidth})`);
      if (wide) {
        assert(!verticalScroll,
          `vertical page scrolling present at width ${window.innerWidth} ` +
          `(scrollHeight ${docEl.scrollHeight} > clientHeight ${docEl.clientHeight})`);
      }
    } },
  ];

  /* ---------- runner ---------- */

  function waitForHook() {
    return new Promise((resolve) => {
      const deadline = Date.now() + WAIT_MS;
      const poll = () => {
        const dbg = window.routeFinderDebug;
        if (dbg && typeof dbg.renderedCounts === 'function') {
          let counts = null;
          try { counts = dbg.renderedCounts(); } catch (err) { counts = null; }
          if (counts && counts.nodes === 20) { resolve(dbg); return; }
        }
        if (Date.now() >= deadline) { resolve(null); return; }
        setTimeout(poll, POLL_MS);
      };
      poll();
    });
  }

  /* Puts the app back into its clean initial state (same as the real Clear). */
  function restore(dbg) {
    try { if (dbg && typeof dbg.clear === 'function') dbg.clear(); } catch (err) { /* best effort */ }
    try {
      const startSelect = document.getElementById('start-select');
      const destSelect = document.getElementById('dest-select');
      if (startSelect) startSelect.value = '';
      if (destSelect) destSelect.value = '';
    } catch (err) { /* best effort */ }
  }

  function printReport() {
    console.group('%cFastest Route Finder — browser diagnostic', 'font-weight: bold;');
    let currentGroup = null;
    for (const item of results) {
      if (item.group !== currentGroup) {
        if (currentGroup !== null) console.groupEnd();
        console.group(item.group);
        currentGroup = item.group;
      }
      if (item.pass) {
        console.log(`%cPASS%c ${item.name}`, 'color: #1a7f37; font-weight: bold;', '');
      } else {
        console.error(`FAIL ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
      }
    }
    if (currentGroup !== null) console.groupEnd();
    const failures = results.filter((item) => !item.pass);
    if (failures.length === 0) {
      console.log(`%cPASSED ${results.length}/${results.length}%c — all diagnostic tests passed`,
        'color: #1a7f37; font-weight: bold;', '');
    } else {
      console.error(`PASSED ${results.length - failures.length}/${results.length} — ${failures.length} failure(s):`);
      for (const item of failures) {
        console.error(`  [${item.group}] ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
      }
    }
    console.groupEnd();
  }

  async function main() {
    const dbg = await waitForHook();
    if (!dbg) {
      console.error('FAIL — the diagnostic could not start: window.routeFinderDebug was missing, ' +
        'or the map never rendered 20 nodes within 5 s.');
      console.error('Serve the app over HTTP (python3 -m http.server 8000 --bind 127.0.0.1), ' +
        'open http://127.0.0.1:8000, wait for the map to appear, then paste this script again.');
      console.log('PASSED 0/0 (diagnostic did not run)');
      return;
    }
    const graphData = dbg.graph();
    if (!graphData || !Array.isArray(graphData.nodes) || !Array.isArray(graphData.edges)) {
      console.error('FAIL — the diagnostic could not start: routeFinderDebug.graph() did not return the loaded graph.');
      console.log('PASSED 0/0 (diagnostic did not run)');
      return;
    }
    weightByKey = buildWeightMap(graphData);
    restore(dbg); // clean slate, even if an earlier run of this script left state behind
    try {
      for (const test of TESTS) {
        try {
          test.fn(dbg);
          results.push({ group: test.group, name: test.name, pass: true, detail: '' });
        } catch (err) {
          results.push({
            group: test.group,
            name: test.name,
            pass: false,
            detail: err && err.message ? err.message : String(err),
          });
        }
      }
    } finally {
      restore(dbg); // always finish clean, even when tests fail
    }
    printReport();
  }

  main().catch((err) => {
    console.error('Diagnostic crashed unexpectedly:', err && err.message ? err.message : err);
    try { printReport(); } catch (printErr) { /* ignore */ }
  });
})();
```

The block above is byte-for-byte identical to the `browser-test.js` file in the project
folder.
