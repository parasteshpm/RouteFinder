// Pure graph-algorithm module for the shortest-path route finder.
// ES module, zero dependencies, no DOM/SVG/UI code.
//
// Source of truth for the graph is graph.json:
//   { directed: true, unit: 'minutes', nodes: [{id, name, x, y}], edges: [{from, to, weight}] }

/**
 * Build an outgoing-neighbors adjacency list from the parsed graph object.
 *
 * Returns Map<string, Array<{node: string, weight: number}>> with exactly one
 * entry per node id (empty array when the node has no outgoing edges).
 * Only explicitly defined outgoing edges are included; reverse edges are
 * never inferred.
 */
export function buildAdjacencyList(graph) {
  const adjacency = new Map();

  for (const node of graph.nodes) {
    adjacency.set(node.id, []);
  }

  for (const edge of graph.edges) {
    const neighbors = adjacency.get(edge.from);
    if (neighbors === undefined) {
      // Defensive: ignore edges whose origin is not a known node.
      continue;
    }
    neighbors.push({ node: edge.to, weight: edge.weight });
  }

  return adjacency;
}

/**
 * Find the minimum-total-travel-time route with Dijkstra's algorithm.
 *
 * Returns a plain object:
 *   status: 'ok' | 'same' | 'unreachable' | 'unknown-node'
 *   route:  string[] (start -> destination for 'ok'/'same', [] otherwise)
 *   legs:   Array<{from, to, weight}> (directed edges used, for 'ok' only)
 *   total:  number for 'ok', 0 for 'same', null for the other statuses
 */
export function findShortestRoute(graph, startId, destinationId) {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));

  if (!nodeIds.has(startId) || !nodeIds.has(destinationId)) {
    return { status: 'unknown-node', route: [], legs: [], total: null };
  }

  if (startId === destinationId) {
    return { status: 'same', route: [startId], legs: [], total: 0 };
  }

  const adjacency = buildAdjacencyList(graph);

  const distances = new Map(); // nodeId -> best known distance from startId
  const previous = new Map(); // nodeId -> { node: predecessorId, weight: edgeWeight }
  const visited = new Set();

  for (const id of nodeIds) {
    distances.set(id, Infinity);
  }
  distances.set(startId, 0);

  // Simple O(V^2) selection of the unvisited node with the smallest distance.
  for (;;) {
    let current = null;
    let smallest = Infinity;
    for (const [id, distance] of distances) {
      if (!visited.has(id) && distance < smallest) {
        smallest = distance;
        current = id;
      }
    }

    // No reachable unvisited nodes left, or the destination is settled.
    if (current === null || current === destinationId) {
      break;
    }

    visited.add(current);

    for (const { node, weight } of adjacency.get(current)) {
      if (!nodeIds.has(node)) {
        continue; // Defensive: ignore edges into unknown nodes.
      }
      const candidate = distances.get(current) + weight;
      if (candidate < distances.get(node)) {
        distances.set(node, candidate);
        previous.set(node, { node: current, weight });
      }
    }
  }

  if (!Number.isFinite(distances.get(destinationId))) {
    return { status: 'unreachable', route: [], legs: [], total: null };
  }

  // Reconstruct the route by walking the predecessor chain backwards.
  const route = [];
  const legs = [];
  let step = destinationId;
  while (step !== startId) {
    const prev = previous.get(step);
    route.push(step);
    legs.push({ from: prev.node, to: step, weight: prev.weight });
    step = prev.node;
  }
  route.push(startId);
  route.reverse();
  legs.reverse();

  return { status: 'ok', route, legs, total: distances.get(destinationId) };
}
