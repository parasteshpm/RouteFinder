/* Fastest Route Finder — browser UI.
 *
 * Loads ./graph.json at runtime (serve this folder over local HTTP, e.g.
 *   python3 -m http.server 8000 --bind 127.0.0.1  then open http://127.0.0.1:8000),
 * renders every location and one-way road as SVG, and drives the route controls.
 *
 * All graph math lives in ./graph.js, which must export:
 *   findShortestRoute(graph, startId, destinationId)
 *     -> { status: 'ok' | 'same' | 'unreachable' | 'unknown-node',
 *          route: [nodeId, ...],                  // 'ok' and 'same'
 *          legs: [{ from, to, weight }, ...],     // 'ok' only
 *          total: number | null }                 // minutes: 'ok', 0 for 'same'
 * This file only renders and orchestrates — it contains no graph algorithms.
 */

const NODE_RADIUS = 24;        // visible node circle radius (viewBox units)
const HIT_RADIUS = 34;         // invisible click/touch target radius
const FOCUS_RING_RADIUS = 31;  // keyboard focus indicator radius
const ARROW_GAP = 7;           // gap between the arrow tip and the destination circle
const ARROW_LEN = 12;          // arrowhead length along the road
const ARROW_HALF = 5.5;        // arrowhead half width
const LABEL_OFFSET = 14;       // perpendicular offset for the weight labels

const SVG_NS = 'http://www.w3.org/2000/svg';

const REQUIRED_IDS = [
  'start-select', 'dest-select', 'instruction', 'find-btn', 'clear-btn',
  'verdict', 'details', 'map', 'edge-layer', 'node-layer', 'tag-layer',
];

const state = { startId: null, destId: null, hasResult: false };

let graph = null;
let findShortestRoute = null; // set once graph.js loads (dynamic import)
let engineError = null;

const nodesById = new Map();  // id -> node object from graph.json
const nodeEls = new Map();    // id -> { group }
const edgeEls = new Map();    // "from>to" -> { group }

const el = {};

/* ---------- small helpers ---------- */

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  return node;
}

function unit(value) {
  return Math.round(value * 100) / 100;
}

function edgeKey(from, to) {
  return `${from}>${to}`;
}

function locationLabel(id) {
  const node = nodesById.get(id);
  return node ? `${node.id} — ${node.name}` : String(id);
}

/* Geometry for one directed road. The stroke stops at the arrow base, the
   arrow tip stops ARROW_GAP outside the destination circle, and the weight
   label sits LABEL_OFFSET perpendicular off the line on a deterministic side:
   above horizontal roads, right of vertical roads, upper side if diagonal. */
function edgeGeometry(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;

  const sx = a.x + ux * NODE_RADIUS;
  const sy = a.y + uy * NODE_RADIUS;
  const tipX = b.x - ux * (NODE_RADIUS + ARROW_GAP);
  const tipY = b.y - uy * (NODE_RADIUS + ARROW_GAP);
  const baseX = tipX - ux * ARROW_LEN;
  const baseY = tipY - uy * ARROW_LEN;

  let px = -uy;
  let py = ux;
  if (py > 0 || (py === 0 && px < 0)) {
    px = -px;
    py = -py;
  }
  const midX = (sx + baseX) / 2 + px * LABEL_OFFSET;
  const midY = (sy + baseY) / 2 + py * LABEL_OFFSET;

  return { sx, sy, tipX, tipY, baseX, baseY, ux, uy, midX, midY };
}

function arrowPoints(geo) {
  const perpX = -geo.uy;
  const perpY = geo.ux;
  const leftX = geo.baseX + perpX * ARROW_HALF;
  const leftY = geo.baseY + perpY * ARROW_HALF;
  const rightX = geo.baseX - perpX * ARROW_HALF;
  const rightY = geo.baseY - perpY * ARROW_HALF;
  return `${unit(geo.tipX)},${unit(geo.tipY)} ${unit(leftX)},${unit(leftY)} ${unit(rightX)},${unit(rightY)}`;
}

/* SVG filters default to filterUnits="objectBoundingBox". Every grid road is
   perfectly horizontal or vertical, so its bounding box is 0 wide or 0 tall —
   a percentage-based filter region then collapses to zero area and the glow
   (sometimes the whole stroke) disappears on those legs. Anchor every glow
   filter in user space over a fixed region that always covers the whole map
   (viewBox 0 0 960 600) plus 80 units of glow bleed, making the highlight
   deterministic for horizontal, vertical, diagonal and curved geometry. */
const GLOW_REGION = { x: -80, y: -80, width: 1120, height: 760 };

function glowFilter(id, color, deviation, opacity) {
  const filter = svgEl('filter', { id, filterUnits: 'userSpaceOnUse', ...GLOW_REGION });
  filter.append(svgEl('feDropShadow', {
    dx: 0, dy: 0, stdDeviation: deviation,
    'flood-color': color, 'flood-opacity': opacity,
  }));
  return filter;
}

/* ---------- verdict / details ---------- */

function setVerdict(text, cls) {
  el.verdict.textContent = text;
  el.verdict.className = `verdict ${cls}`;
}

function clearDetails() {
  el.details.replaceChildren();
}

function addParagraph(text, strongClass = null) {
  const p = document.createElement('p');
  if (strongClass) {
    const strong = document.createElement('strong');
    strong.className = strongClass;
    strong.textContent = text;
    p.append(strong);
  } else {
    p.textContent = text;
  }
  el.details.append(p);
  return p;
}

function addRouteChips(route) {
  if (!route.length) return;
  const row = document.createElement('div');
  row.className = 'chips';
  route.forEach((id, index) => {
    if (index > 0) {
      const arrow = document.createElement('span');
      arrow.className = 'chip-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      row.append(arrow);
    }
    const chip = document.createElement('span');
    chip.className = 'chip';
    if (route.length > 1 && index === 0) chip.classList.add('is-start');
    if (route.length > 1 && index === route.length - 1) chip.classList.add('is-end');
    const idSpan = document.createElement('strong');
    idSpan.textContent = id;
    const node = nodesById.get(id);
    const nameSpan = document.createElement('span');
    nameSpan.textContent = node ? node.name : '';
    chip.append(idSpan, nameSpan);
    row.append(chip);
  });
  el.details.append(row);
}

function addLegsList(legs, total) {
  if (!legs.length) return;
  const list = document.createElement('ol');
  list.className = 'legs';
  for (const leg of legs) {
    const li = document.createElement('li');
    const road = document.createElement('span');
    road.className = 'leg-road';
    road.textContent = `${locationLabel(leg.from)} → ${locationLabel(leg.to)}`;
    const min = document.createElement('span');
    min.className = 'leg-min';
    min.textContent = `${leg.weight} min`;
    li.append(road, min);
    list.append(li);
  }
  const totalLi = document.createElement('li');
  totalLi.className = 'total';
  const road = document.createElement('span');
  road.className = 'leg-road';
  const strong = document.createElement('strong');
  strong.textContent = 'Total travel time';
  road.append(strong);
  const min = document.createElement('span');
  min.className = 'leg-min';
  min.textContent = `${total} min`;
  totalLi.append(road, min);
  list.append(totalLi);
  el.details.append(list);
}

function maybeScrollResultIntoView() {
  if (!window.matchMedia) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (window.matchMedia('(max-width: 879px)').matches && !reduced) {
    const rect = el.verdict.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > window.innerHeight) {
      el.verdict.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

/* ---------- map building ---------- */

function buildMap() {
  const defs = svgEl('defs');
  defs.append(
    glowFilter('glow-soft', '#9d6cf5', 2.2, 0.55),
    glowFilter('glow-hover', '#c9a4ff', 3, 0.75),
    glowFilter('glow-pink-soft', '#f2a6ea', 2.6, 0.6),
    glowFilter('glow-pink', '#ed66e4', 3.6, 0.8),
    glowFilter('glow-purple', '#b49aff', 3.6, 0.85),
  );
  el.map.prepend(defs);

  buildEdges();
  buildNodes();
}

function buildEdges() {
  el['edge-layer'].replaceChildren();
  for (const edge of graph.edges) {
    const a = nodesById.get(edge.from);
    const b = nodesById.get(edge.to);
    if (!a || !b) continue; // defensive: skip malformed data rows

    const geo = edgeGeometry(a, b);
    const group = svgEl('g', { class: 'edge', 'data-from': edge.from, 'data-to': edge.to });

    const title = svgEl('title');
    title.textContent = `${locationLabel(edge.from)} → ${locationLabel(edge.to)}: ${edge.weight} min`;

    const line = svgEl('line', {
      class: 'road',
      x1: unit(geo.sx), y1: unit(geo.sy),
      x2: unit(geo.baseX), y2: unit(geo.baseY),
    });
    const head = svgEl('polygon', { class: 'head', points: arrowPoints(geo) });
    const label = svgEl('text', {
      class: 'wlabel',
      x: unit(geo.midX), y: unit(geo.midY),
      'text-anchor': 'middle', dy: '0.34em',
    });
    label.textContent = String(edge.weight);

    group.append(title, line, head, label);
    el['edge-layer'].append(group);
    edgeEls.set(edgeKey(edge.from, edge.to), { group });
  }
}

function buildNodes() {
  el['node-layer'].replaceChildren();
  for (const node of graph.nodes) {
    const group = svgEl('g', { class: 'node', 'data-id': node.id });

    const title = svgEl('title');
    title.textContent = `${node.id} — ${node.name}`;

    const main = svgEl('circle', { class: 'main', cx: node.x, cy: node.y, r: NODE_RADIUS });
    const label = svgEl('text', { class: 'nid', x: node.x, y: node.y, dy: '0.36em' });
    label.textContent = node.id;

    const hit = svgEl('circle', {
      class: 'hit', cx: node.x, cy: node.y, r: HIT_RADIUS,
      fill: 'transparent', tabindex: 0, role: 'button',
      'aria-label': `${node.id} — ${node.name}`,
    });
    const ring = svgEl('circle', {
      class: 'focus-ring', cx: node.x, cy: node.y, r: FOCUS_RING_RADIUS,
    });

    hit.addEventListener('click', () => onNodeActivate(node.id));
    hit.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        onNodeActivate(node.id);
      }
    });

    group.append(title, main, label, hit, ring);
    el['node-layer'].append(group);
    nodeEls.set(node.id, { group });
  }
}

/* START / DESTINATION badges above the nodes */
function showTag(id, kind) {
  const node = nodesById.get(id);
  if (!node) return;
  const text = kind === 'both' ? 'START · END' : (kind === 'start' ? 'START' : 'END');
  const width = kind === 'both' ? 116 : (kind === 'start' ? 72 : 56);
  const centerY = node.y - NODE_RADIUS - 24;
  const group = svgEl('g', { class: `tag ${kind}` });
  const rect = svgEl('rect', {
    x: unit(node.x - width / 2), y: unit(centerY - 12),
    width, height: 24, rx: 12, 'aria-hidden': 'true',
  });
  const label = svgEl('text', { x: node.x, y: centerY, dy: '0.36em' });
  label.textContent = text;
  group.append(rect, label);
  el['tag-layer'].append(group);
}

/* ---------- map state (highlights + dimming) ---------- */

function clearMapHighlights() {
  for (const refs of nodeEls.values()) {
    refs.group.classList.remove('dim', 'route-stop', 'is-start', 'is-end');
  }
  for (const refs of edgeEls.values()) {
    refs.group.classList.remove('dim', 'route');
  }
  el['tag-layer'].replaceChildren();
}

function markNode(id, kind) {
  const refs = nodeEls.get(id);
  if (!refs) return;
  if (kind === 'start' || kind === 'both') refs.group.classList.add('is-start');
  if (kind === 'end' || kind === 'both') refs.group.classList.add('is-end');
}

/* Returns the list of problems surfaced while applying the result (empty when
   everything matched), so callers can show them next to the route details. */
function applyResultToMap(result) {
  const warnings = [];
  clearMapHighlights();
  if (result && (result.status === 'ok' || result.status === 'same')) {
    const route = Array.isArray(result.route) ? result.route : [];
    const routeSet = new Set(route);

    // Highlight exactly the ordered route the engine returned: for every
    // consecutive pair (route[i], route[i + 1]) look up the directed road by
    // its stable key "from>to". Never match by coordinates, element order,
    // CSS queries or undirected pairs — and restyle the existing road
    // elements (no overlay geometry is drawn).
    const routeKeys = new Set();
    for (let i = 0; i + 1 < route.length; i += 1) {
      const key = edgeKey(route[i], route[i + 1]);
      if (edgeEls.has(key)) {
        routeKeys.add(key);
      } else {
        // A route leg without a matching road element is a data/render bug:
        // surface it (console.warn + note in the details), never skip silently.
        const warning = `Route leg ${route[i]} → ${route[i + 1]} has no matching road on the map.`;
        console.warn(`Fastest Route Finder: ${warning}`);
        warnings.push(warning);
      }
    }

    for (const [key, refs] of edgeEls) {
      refs.group.classList.add(routeKeys.has(key) ? 'route' : 'dim');
    }
    for (const [id, refs] of nodeEls) {
      refs.group.classList.add(routeSet.has(id) ? 'route-stop' : 'dim');
    }
  } else if (result && (result.status === 'unreachable' || result.status === 'unknown-node')) {
    for (const refs of edgeEls.values()) refs.group.classList.add('dim');
    for (const [id, refs] of nodeEls) {
      if (id !== state.startId && id !== state.destId) refs.group.classList.add('dim');
    }
  }
  if (state.startId) markNode(state.startId, 'start');
  if (state.destId) markNode(state.destId, state.destId === state.startId ? 'both' : 'end');
  if (state.startId) {
    showTag(state.startId, state.destId && state.destId === state.startId ? 'both' : 'start');
  }
  if (state.destId && state.destId !== state.startId) {
    showTag(state.destId, 'end');
  }
  return warnings;
}

/* ---------- guidance + results ---------- */

function guidanceText() {
  if (state.startId && state.destId) {
    return 'Both locations chosen — press “Find Route” to calculate, or click a circle to start over.';
  }
  if (state.startId) {
    return `Start set: ${locationLabel(state.startId)}. Now click a destination on the map, or pick one from the dropdown.`;
  }
  return 'Click a location on the map to set the start, or choose one from the dropdown.';
}

function updateGuidance() {
  el.instruction.textContent = guidanceText();
  if (!state.hasResult) {
    if (state.startId && state.destId) {
      setVerdict('Start and destination chosen — press “Find Route”.', 'idle');
    } else if (state.startId) {
      setVerdict(`Start set: ${locationLabel(state.startId)}. Now click a destination.`, 'idle');
    } else {
      setVerdict('Click a location on the map to set the start.', 'idle');
    }
    clearDetails();
  }
}

function renderResult(result) {
  const warnings = applyResultToMap(result);
  clearDetails();

  if (result.status === 'ok') {
    setVerdict(`${result.total} min`, 'ok');
    addRouteChips(result.route || []);
    addLegsList(result.legs || [], result.total);
    el.instruction.textContent =
      `Fastest route from ${locationLabel(state.startId)} to ${locationLabel(state.destId)} — click any circle to search again.`;
  } else if (result.status === 'same') {
    const id = (result.route && result.route[0]) || state.startId;
    setVerdict(`${locationLabel(id)} is your start and destination: 0 minutes.`, 'same');
    addRouteChips([id]);
    addParagraph('No travel needed — you are already there.');
    el.instruction.textContent = 'Start and destination are the same — click a different circle to search again.';
  } else if (result.status === 'unreachable') {
    setVerdict('No route available', 'bad');
    addParagraph(`There is no directed path from ${locationLabel(state.startId)} to ${locationLabel(state.destId)}.`);
    addParagraph('Roads only travel the way their arrows point, so this pair of locations cannot be connected. Try reversing the trip or picking different endpoints.');
    el.instruction.textContent = 'No road leads from the start to the destination — click a location to try another pair.';
  } else { // 'unknown-node' or anything unexpected
    setVerdict('Unknown location', 'bad');
    addParagraph(`One of the chosen locations (${JSON.stringify(state.startId)} or ${JSON.stringify(state.destId)}) is not part of the map data.`);
    el.instruction.textContent = 'Pick two locations from the map or the dropdowns and search again.';
  }
  for (const warning of warnings) {
    addParagraph(`Map note: ${warning}`, 'bad');
  }
  maybeScrollResultIntoView();
}

function showEngineError() {
  setVerdict('Route engine unavailable.', 'bad');
  clearDetails();
  addParagraph('graph.js could not be loaded, so routes cannot be calculated. The map itself is fine.', 'bad');
  addParagraph(`Details: ${engineError && engineError.message ? engineError.message : engineError}`);
  el.instruction.textContent = 'Make sure graph.js sits next to app.js and reload the page.';
}

function runSearch() {
  if (!state.startId || !state.destId) {
    state.hasResult = false;
    applyResultToMap(null);
    updateGuidance();
    return;
  }
  if (!findShortestRoute) {
    state.hasResult = true;
    applyResultToMap(null); // clear stale highlights before showing the error
    showEngineError();
    return;
  }
  let result;
  try {
    result = findShortestRoute(graph, state.startId, state.destId);
  } catch (err) {
    state.hasResult = true;
    applyResultToMap(null); // clear stale highlights before showing the error
    setVerdict('Route calculation failed.', 'bad');
    clearDetails();
    addParagraph(`The route module threw an error: ${err && err.message ? err.message : err}`);
    return;
  }
  if (!result || typeof result.status !== 'string') {
    state.hasResult = true;
    applyResultToMap(null); // clear stale highlights before showing the error
    setVerdict('Unexpected route result.', 'bad');
    clearDetails();
    addParagraph('graph.js returned something other than the expected { status, route, legs, total } object.');
    return;
  }
  state.hasResult = true;
  renderResult(result);
}

/* ---------- accessible custom dropdowns ---------- */

/* Native <select> popups always open downward, overflow the viewport on
   laptop-sized screens and render as unstylable OS menus (the last options,
   e.g. "T — Lighthouse", were unreachable). Each real <select> (class
   sr-only-select, hidden in the DOM) is therefore paired with a custom
   listbox dropdown: a visible trigger <button> exactly where the select used
   to sit, plus a position:fixed <ul role="listbox"> appended to
   document.body so no ancestor overflow can clip it and so the page's
   scroll size can never change while it is open.

   State flow (unchanged app.js logic): choosing an option writes the hidden
   select's .value and dispatches a real 'change' event, so the existing
   change handlers — and programmatic drivers like
   window.routeFinderDebug.runSearch() — keep working untouched. The factory
   also listens for 'change' to keep the visible trigger label in sync, and
   syncSelects() additionally calls refreshDropdownLabels() because it sets
   .value directly without an event. */
const dropdowns = {}; // select id -> dropdown api

const DD_VIEWPORT_MARGIN = 8; // the popup never comes closer than this to a viewport edge
const DD_ANCHOR_GAP = 6;      // gap between the trigger and the popup

function createAccessibleDropdown(select, { label }) {
  const PLACEHOLDER_TEXT = 'Choose a location…';

  /* --- visible trigger, placed exactly where the select was --- */
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'dd-trigger is-placeholder';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', `${select.id}-listbox`);
  trigger.setAttribute('aria-label', label);

  const valueSpan = document.createElement('span');
  valueSpan.className = 'dd-value';
  valueSpan.setAttribute('aria-live', 'polite'); // announce programmatic label changes
  valueSpan.textContent = PLACEHOLDER_TEXT;
  trigger.append(valueSpan);

  const field = select.closest('.field') || select.parentElement;
  field.append(trigger); // right after the (now absolutely positioned) hidden select

  /* A visible <label for=…> click must not focus the hidden select — move
     focus to the trigger instead (same intent: focus lands on that control). */
  const labelEl = document.querySelector(`label[for="${select.id}"]`);
  if (labelEl) {
    labelEl.addEventListener('click', (event) => {
      event.preventDefault();
      trigger.focus();
    });
  }

  /* --- popup listbox on document.body (fixed → cannot clip, cannot scroll) --- */
  const popup = document.createElement('ul');
  popup.className = 'dd-popup';
  popup.id = `${select.id}-listbox`;
  popup.setAttribute('role', 'listbox');
  popup.setAttribute('aria-label', label);
  popup.tabIndex = -1;
  // Keep focus on the trigger during mouse interaction (activedescendant pattern).
  popup.addEventListener('mousedown', (event) => event.preventDefault());
  document.body.append(popup);

  const options = []; // { value, text, letter, li } — real locations only (placeholder skipped)
  let open = false;
  let activeIndex = -1;

  /* "A — School" -> "school": type-ahead matches the letter after "X — ". */
  function matchLetter(text) {
    const separator = text.indexOf(' — ');
    const name = separator >= 0 ? text.slice(separator + 3) : text;
    return name.trim().toLowerCase();
  }

  function refreshOptions() {
    options.length = 0;
    popup.replaceChildren();
    for (const option of select.options) {
      if (option.disabled) continue; // skip the placeholder option
      const li = document.createElement('li');
      li.id = `${select.id}-opt-${option.value}`;
      li.className = 'dd-option';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      const textSpan = document.createElement('span');
      textSpan.className = 'dd-option-text';
      textSpan.textContent = option.textContent;
      const check = document.createElement('span');
      check.className = 'dd-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      li.append(textSpan, check);
      popup.append(li);
      options.push({
        value: option.value,
        text: option.textContent,
        letter: matchLetter(option.textContent),
        li,
      });
    }
    refreshFromSelect();
  }

  /* Mirror the hidden select's current value into the trigger label and the
     options' selected state. Runs on every 'change' event (user commits and
     programmatic events alike) and from refreshDropdownLabels(), so the
     visible UI can never drift from the hidden selects. */
  function refreshFromSelect() {
    const value = select.value || '';
    let text = PLACEHOLDER_TEXT;
    for (const option of options) {
      const isSelected = option.value === value;
      option.li.setAttribute('aria-selected', String(isSelected));
      option.li.classList.toggle('is-selected', isSelected);
      if (isSelected) text = option.text;
    }
    valueSpan.textContent = text;
    trigger.classList.toggle('is-placeholder', value === '');
  }

  function selectedIndexOr(fallback) {
    const index = options.findIndex((option) => option.value === (select.value || ''));
    return index >= 0 ? index : fallback;
  }

  /* Scroll the active option into view by adjusting the popup's own scrollTop
     — deliberately NOT scrollIntoView(), which could scroll the page. */
  function scrollActiveIntoView() {
    const option = options[activeIndex];
    if (!option) return;
    const popupBox = popup.getBoundingClientRect();
    const box = option.li.getBoundingClientRect();
    if (box.top < popupBox.top) popup.scrollTop -= popupBox.top - box.top;
    else if (box.bottom > popupBox.bottom) popup.scrollTop += box.bottom - popupBox.bottom;
  }

  function setActive(index, { scroll = true } = {}) {
    if (!options.length) return;
    activeIndex = ((index % options.length) + options.length) % options.length;
    options.forEach((option, i) => option.li.classList.toggle('is-active', i === activeIndex));
    trigger.setAttribute('aria-activedescendant', options[activeIndex].li.id);
    if (scroll) scrollActiveIntoView();
  }

  /* Smart positioning (the core fix): measure the trigger, compute the
     natural popup height (20 options ≈ 770px at the default font size) and
     the room below/above it, then open downward when it fully fits, otherwise
     upward; when neither side fits, pick the side with more room and clamp
     max-height to it (minus the margin) so the popup scrolls internally and
     stays inside the viewport (top ≥ 8px, bottom ≤ innerHeight − 8px).
     Example at 1366×768: Start trigger box y≈169–210 → ~546px below, ~147px
     above, natural ≈770px → neither side fits → opens UPWARD with
     max-height ≈147px and all 20 options reachable by internal scrolling. */
  function positionPopup() {
    const triggerBox = trigger.getBoundingClientRect();
    popup.style.maxHeight = '';
    popup.style.top = '0px';
    popup.style.left = '0px';
    const natural = popup.getBoundingClientRect().height;
    const spaceBelow = window.innerHeight - DD_VIEWPORT_MARGIN - DD_ANCHOR_GAP - triggerBox.bottom;
    const spaceAbove = triggerBox.top - DD_VIEWPORT_MARGIN - DD_ANCHOR_GAP;
    let top;
    let maxHeight = '';
    if (natural <= spaceBelow) {
      top = triggerBox.bottom + DD_ANCHOR_GAP;                 // fully fits below
    } else if (natural <= spaceAbove) {
      top = triggerBox.top - DD_ANCHOR_GAP - natural;          // fully fits above
    } else if (spaceBelow >= spaceAbove) {
      top = triggerBox.bottom + DD_ANCHOR_GAP;                 // clamped below
      maxHeight = `${Math.max(spaceBelow, 60)}px`;
    } else {
      maxHeight = `${Math.max(spaceAbove, 60)}px`;             // clamped above
      top = triggerBox.top - DD_ANCHOR_GAP - Math.max(spaceAbove, 60);
    }
    // Hard clamp: never past either viewport edge, whatever the measurements.
    const height = maxHeight ? parseFloat(maxHeight) : natural;
    top = Math.max(DD_VIEWPORT_MARGIN, Math.min(top, window.innerHeight - DD_VIEWPORT_MARGIN - height));
    popup.scrollTop = 0;
    popup.style.top = `${Math.round(top * 100) / 100}px`;
    popup.style.left = `${triggerBox.left}px`;
    popup.style.width = `${triggerBox.width}px`;
    popup.style.maxHeight = maxHeight;
  }

  function openDropdown(initialIndex) {
    if (open || trigger.disabled || !options.length) return;
    open = true;
    popup.classList.add('dd-open');
    for (const [id, other] of Object.entries(dropdowns)) { // only one open at a time
      if (id !== select.id) other.close();
    }
    positionPopup();
    setActive(initialIndex !== undefined ? initialIndex : selectedIndexOr(0));
    trigger.setAttribute('aria-expanded', 'true');
  }

  function closeDropdown({ refocus = false } = {}) {
    if (open) {
      open = false;
      popup.classList.remove('dd-open');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-activedescendant');
      options.forEach((option) => option.li.classList.remove('is-active'));
      activeIndex = -1;
    }
    if (refocus) trigger.focus();
  }

  function commit(index) {
    const option = options[index];
    if (!option) return;
    if (select.value !== option.value) {
      select.value = option.value;
      select.dispatchEvent(new Event('change')); // drives the existing app.js handlers unchanged
    }
    refreshFromSelect();
    closeDropdown({ refocus: true });
  }

  function typeAhead(char) {
    const matches = [];
    options.forEach((option, i) => { if (option.letter.startsWith(char)) matches.push(i); });
    if (!matches.length) return;
    const from = activeIndex >= 0 ? activeIndex : selectedIndexOr(-1);
    const next = matches.find((i) => i > from);
    setActive(next === undefined ? matches[0] : next); // wrap around to keep cycling
  }

  /* --- mouse --- */
  trigger.addEventListener('click', () => {
    if (open) closeDropdown({ refocus: true });
    else openDropdown(); // active option = selected or first
  });

  popup.addEventListener('pointerover', (event) => {
    const li = event.target.closest('.dd-option');
    if (!li) return;
    const index = options.findIndex((option) => option.li === li);
    if (index >= 0) setActive(index, { scroll: false });
  });

  popup.addEventListener('click', (event) => {
    const li = event.target.closest('.dd-option');
    if (!li) return;
    commit(options.findIndex((option) => option.li === li));
  });

  /* Pointerdown outside this trigger/popup closes it (this also makes opening
     one dropdown close the other, and closes on outside taps on touch). */
  document.addEventListener('pointerdown', (event) => {
    if (open && !trigger.contains(event.target) && !popup.contains(event.target)) closeDropdown();
  });

  /* Never keep a stale anchor: close on resize and on any scroll except the
     popup's own internal scrolling (scroll events do not bubble, so capture
     is required to see them all). */
  window.addEventListener('resize', () => { if (open) closeDropdown(); });
  document.addEventListener('scroll', (event) => {
    if (open && event.target !== popup && !popup.contains(event.target)) closeDropdown();
  }, { capture: true, passive: true });

  /* --- keyboard (focus stays on the trigger; aria-activedescendant marks the
         candidate option; defaults are prevented so arrows/Space never scroll
         the page) --- */
  trigger.addEventListener('keydown', (event) => {
    const key = event.key;
    if (!open) {
      if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
        event.preventDefault();
        openDropdown(); // active = selected or first
      } else if (key === 'ArrowDown') {
        event.preventDefault();
        openDropdown(selectedIndexOr(0));
      } else if (key === 'ArrowUp') {
        event.preventDefault();
        openDropdown(selectedIndexOr(options.length - 1)); // bottom-anchored: start at the end
      }
      return;
    }
    if (key === 'ArrowDown') {
      event.preventDefault();
      setActive(activeIndex + 1);
    } else if (key === 'ArrowUp') {
      event.preventDefault();
      setActive(activeIndex - 1);
    } else if (key === 'Home') {
      event.preventDefault();
      setActive(0);
    } else if (key === 'End') {
      event.preventDefault();
      setActive(options.length - 1);
    } else if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
      event.preventDefault();
      commit(activeIndex);
    } else if (key === 'Escape') {
      event.preventDefault();
      closeDropdown({ refocus: true }); // close without committing
    } else if (key === 'Tab') {
      closeDropdown(); // close without committing; let focus move on
    } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      typeAhead(key.toLowerCase());
    }
  });

  select.addEventListener('change', refreshFromSelect);

  const api = {
    refresh: refreshFromSelect,
    refreshOptions,
    close: () => closeDropdown(),
    focusTrigger: () => trigger.focus(),
    setDisabled: (disabled) => { trigger.disabled = disabled; },
    isOpen: () => open,
  };
  dropdowns[select.id] = api;
  return api;
}

/* Single point of truth for the visible trigger labels: reads both hidden
   selects and updates the triggers. Called by syncSelects() (which sets
   .value without an event) — the 'change' path is covered by the factory's
   own change listener. */
function refreshDropdownLabels() {
  for (const dropdown of Object.values(dropdowns)) {
    if (dropdown) dropdown.refresh();
  }
}

/* ---------- selection flow ---------- */

function syncSelects() {
  el['start-select'].value = state.startId || '';
  el['dest-select'].value = state.destId || '';
  // No 'change' event fires here, so refresh the visible trigger labels too.
  refreshDropdownLabels();
}

function onNodeActivate(id) {
  // No start yet, or both slots filled: the click begins a new selection.
  if (!state.startId || state.destId) selectStart(id);
  else selectDestination(id);
}

function selectStart(id) {
  state.startId = id;
  state.destId = null;
  state.hasResult = false;
  syncSelects();
  applyResultToMap(null);
  updateGuidance();
}

function selectDestination(id) {
  state.destId = id;
  syncSelects();
  runSearch();
}

function bindEvents() {
  el['find-btn'].addEventListener('click', () => {
    const startId = el['start-select'].value || null;
    const destId = el['dest-select'].value || null;
    if (!startId || !destId) {
      state.hasResult = false;
      applyResultToMap(null); // a partial selection must clear any previous result
      setVerdict('Choose both a start and a destination — then press “Find Route”.', 'idle');
      clearDetails();
      el.instruction.textContent = 'Pick a start and a destination from the dropdowns (or click the map) first.';
      return;
    }
    state.startId = startId;
    state.destId = destId;
    runSearch();
  });

  el['clear-btn'].addEventListener('click', () => {
    state.startId = null;
    state.destId = null;
    state.hasResult = false;
    syncSelects();
    applyResultToMap(null);
    updateGuidance();
    // The hidden select cannot take visible focus — focus its trigger instead.
    const startDropdown = dropdowns['start-select'];
    if (startDropdown) startDropdown.focusTrigger();
  });

  el['start-select'].addEventListener('change', () => {
    state.startId = el['start-select'].value || null;
    state.hasResult = false;
    applyResultToMap(null);
    updateGuidance();
  });

  el['dest-select'].addEventListener('change', () => {
    state.destId = el['dest-select'].value || null;
    state.hasResult = false;
    applyResultToMap(null);
    updateGuidance();
  });
}

/* ---------- data loading + init ---------- */

function populateSelects() {
  for (const select of [el['start-select'], el['dest-select']]) {
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.disabled = true;
    placeholder.selected = true;
    placeholder.textContent = 'Choose a location…';
    select.append(placeholder);
    for (const node of graph.nodes) {
      const option = document.createElement('option');
      option.value = node.id;
      option.textContent = `${node.id} — ${node.name}`;
      select.append(option);
    }
    if (dropdowns[select.id]) dropdowns[select.id].refreshOptions();
  }
}

function showLoadError(err) {
  setVerdict('Could not load the map data.', 'bad');
  clearDetails();
  addParagraph(`Reason: ${err && err.message ? err.message : err}`, 'bad');
  addParagraph('Serve this folder over local HTTP and reload — for example: python3 -m http.server 8000 --bind 127.0.0.1, then open http://127.0.0.1:8000.');
  el.instruction.textContent = 'The map cannot be drawn without graph.json.';
  el['find-btn'].disabled = true;
  el['clear-btn'].disabled = true;
  for (const id of ['start-select', 'dest-select']) {
    if (dropdowns[id]) dropdowns[id].setDisabled(true); // nothing to pick without map data
  }
}

async function init() {
  for (const id of REQUIRED_IDS) {
    el[id] = document.getElementById(id);
    if (!el[id]) {
      console.error(`Fastest Route Finder: missing element #${id}`);
      return;
    }
  }

  // Custom dropdowns (one per hidden select), created before the data loads so
  // the controls exist — and keep the layout intact — even if graph.json fails.
  createAccessibleDropdown(el['start-select'], { label: 'Start location' });
  createAccessibleDropdown(el['dest-select'], { label: 'Destination location' });

  try {
    const res = await fetch('./graph.json');
    if (!res.ok) throw new Error(`HTTP ${res.status} while loading graph.json`);
    graph = await res.json();
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      throw new Error('graph.json has an unexpected shape (nodes/edges arrays missing)');
    }
  } catch (err) {
    showLoadError(err);
    return;
  }

  // Route engine (separate module, built by another part of the project).
  // Loaded dynamically so the map still renders even if it is missing yet.
  try {
    const mod = await import('./graph.js');
    if (mod && typeof mod.findShortestRoute === 'function') {
      findShortestRoute = mod.findShortestRoute;
    } else {
      throw new Error('graph.js does not export findShortestRoute');
    }
  } catch (err) {
    engineError = err;
  }

  for (const node of graph.nodes) nodesById.set(node.id, node);

  buildMap();
  populateSelects();
  bindEvents();
  updateGuidance();
}

init();

/* ---------- development/testing-only diagnostic hook ----------
 *
 * window.routeFinderDebug is a small READ-ONLY helper for the manual
 * browser-console diagnostic (see browser-test.js / TESTING.md). It is not
 * used by the application itself and is safe to ignore in production.
 *   - graph(), calculate(), selections(), renderedCounts(), mapState():
 *     read-only access and pure computation only — they never mutate UI
 *     selection state, highlights or the result block;
 *   - runSearch(), clear(): drive the REAL user controls (dropdown change
 *     events + "Find Route" / "Clear" clicks) so the UI behaves exactly as
 *     if a person had clicked.
 * There are deliberately no setters for internal state.
 */
if (!window.routeFinderDebug) {
  window.routeFinderDebug = {
    version: 'diagnostic-v1',

    /* The loaded graph object, or null before graph.json has loaded. */
    graph() {
      return graph;
    },

    /* Pure route calculation through the same engine the UI uses. Does NOT
       touch selections, highlights, verdict or any other UI state — the
       app's own search path (runSearch below) is completely separate. */
    calculate(startId, destId) {
      if (!graph) throw new Error('diagnostic: graph.json is not loaded yet');
      if (!findShortestRoute) throw new Error('diagnostic: route engine (graph.js) is not loaded yet');
      return findShortestRoute(graph, startId, destId);
    },

    /* Plain snapshot of the current UI selection state. */
    selections() {
      return { startId: state.startId, destId: state.destId, hasResult: state.hasResult };
    },

    /* Counts of the live SVG elements, recomputed from the DOM on each call. */
    renderedCounts() {
      const edgeGroups = el['edge-layer'] ? el['edge-layer'].querySelectorAll('g.edge') : [];
      const nodeGroups = el['node-layer'] ? el['node-layer'].querySelectorAll('g.node') : [];
      let weightLabels = 0;
      let directionArrows = 0;
      edgeGroups.forEach((group) => {
        if (group.querySelector('polygon.head')) directionArrows += 1;
        if (group.querySelector('text.wlabel')) weightLabels += 1;
      });
      return { nodes: nodeGroups.length, edges: edgeGroups.length, weightLabels, directionArrows };
    },

    /* Class-list snapshots as plain copies (fresh objects/arrays): edges
       keyed "from>to", nodes keyed by node id. */
    mapState() {
      const edges = {};
      const nodes = {};
      edgeEls.forEach((refs, key) => { edges[key] = Array.from(refs.group.classList); });
      nodeEls.forEach((refs, id) => { nodes[id] = Array.from(refs.group.classList); });
      return { edges, nodes };
    },

    /* Drives the REAL user path: set both dropdowns, fire their change
       events, then click "Find Route". Synchronous — highlights, verdict
       and details are already updated when this returns. */
    runSearch(startId, destId) {
      if (!el['start-select'] || !el['dest-select'] || !el['find-btn']) return false;
      el['start-select'].value = startId;
      el['start-select'].dispatchEvent(new Event('change'));
      el['dest-select'].value = destId;
      el['dest-select'].dispatchEvent(new Event('change'));
      el['find-btn'].click();
      return true;
    },

    /* Clicks the real Clear button. */
    clear() {
      if (el['clear-btn']) el['clear-btn'].click();
    },
  };
}
