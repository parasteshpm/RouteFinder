// Automated tests for the graph algorithm module (graph.js).
// Run from the project folder with: node --test
//
// The tests load graph.json at runtime as the single source of truth.
// Expected routes/totals asserted here are the assignment's mandated cases;
// everything else is computed dynamically from graph.json.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAdjacencyList, findShortestRoute } from './graph.js';

const here = dirname(fileURLToPath(import.meta.url));
const graph = JSON.parse(readFileSync(join(here, 'graph.json'), 'utf8'));

// ---- Helpers derived from graph.json -------------------------------------

const dataEdgeSet = new Set(graph.edges.map((edge) => `${edge.from}->${edge.to}`));
const dataWeightByKey = new Map(
  graph.edges.map((edge) => [`${edge.from}->${edge.to}`, edge.weight])
);
const nodeIds = graph.nodes.map((node) => node.id);

/** Brute-force shortest total over ALL simple paths (DFS over directed edges). */
function bruteForceShortestTotal(startId, destinationId) {
  const adjacency = buildAdjacencyList(graph);
  let bestTotal = Infinity;
  const onPath = new Set([startId]);
  let runningTotal = 0;

  function dfs(node) {
    if (node === destinationId) {
      if (runningTotal < bestTotal) {
        bestTotal = runningTotal;
      }
      return;
    }
    for (const { node: next, weight } of adjacency.get(node)) {
      if (onPath.has(next)) continue; // simple paths only
      onPath.add(next);
      runningTotal += weight;
      dfs(next);
      runningTotal -= weight;
      onPath.delete(next);
    }
  }

  dfs(startId);
  return bestTotal;
}

function assertUnknownNodeResult(result, startId, destinationId) {
  assert.equal(result.status, 'unknown-node');
  assert.deepEqual(result.route, []);
  assert.deepEqual(result.legs, []);
  assert.equal(result.total, null);
}

// ---- buildAdjacencyList invariants ----------------------------------------

test('buildAdjacencyList: one entry per node (20 entries), every node id covered', () => {
  const adjacency = buildAdjacencyList(graph);
  assert.equal(graph.nodes.length, 20); // fixture sanity: the dataset has 20 nodes
  assert.equal(adjacency.size, graph.nodes.length);
  assert.equal(adjacency.size, 20);
  for (const id of nodeIds) {
    assert.ok(adjacency.has(id), `missing adjacency entry for node ${id}`);
    assert.ok(Array.isArray(adjacency.get(id)), `entry for ${id} must be an array`);
  }
  assert.equal([...adjacency.keys()].sort().join(','), [...nodeIds].sort().join(','));
});

test('buildAdjacencyList: 31 outgoing edges in total, mirroring the data exactly', () => {
  const adjacency = buildAdjacencyList(graph);
  assert.equal(graph.edges.length, 31); // fixture sanity: the dataset has 31 edges

  let totalOutgoing = 0;
  for (const [from, neighbors] of adjacency) {
    for (const { node, weight } of neighbors) {
      totalOutgoing += 1;
      const key = `${from}->${node}`;
      assert.ok(
        dataEdgeSet.has(key),
        `adjacency contains edge ${key} that is not defined in graph.json (invented or auto-reversed)`
      );
      assert.equal(
        weight,
        dataWeightByKey.get(key),
        `weight mismatch for edge ${key}`
      );
    }
  }
  assert.equal(totalOutgoing, graph.edges.length);
  assert.equal(totalOutgoing, 31);
});

test('buildAdjacencyList: never infers reverse edges (only mutual pairs defined in data may appear)', () => {
  const adjacency = buildAdjacencyList(graph);
  // Derive the mutual (bidirectional) pairs from the data itself.
  const mutualDataCount = graph.edges.filter((edge) =>
    dataEdgeSet.has(`${edge.to}->${edge.from}`)
  ).length;
  // Sanity check on this dataset (derived above, not hardcoded): zero mutual pairs.
  assert.equal(mutualDataCount, 0);

  let adjacencyReverseCount = 0;
  for (const edge of graph.edges) {
    const reverseInAdjacency = adjacency
      .get(edge.to)
      .some((entry) => entry.node === edge.from);
    const reverseInData = dataEdgeSet.has(`${edge.to}->${edge.from}`);
    assert.equal(
      reverseInAdjacency,
      reverseInData,
      `edge ${edge.from}->${edge.to}: reverse appears in adjacency iff it exists in the data`
    );
    if (reverseInAdjacency) adjacencyReverseCount += 1;
  }
  assert.equal(adjacencyReverseCount, mutualDataCount);
});

test('buildAdjacencyList: no duplicate directed pairs in the data', () => {
  assert.equal(dataEdgeSet.size, graph.edges.length);
});

// ---- Mandatory cases from README.md ---------------------------------------

test('A -> B: optimal route A,F,G,B costing 5 (beats the direct edge A->B at 9)', () => {
  const result = findShortestRoute(graph, 'A', 'B');
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.route, ['A', 'F', 'G', 'B']);
  assert.deepEqual(result.legs, [
    { from: 'A', to: 'F', weight: 2 },
    { from: 'F', to: 'G', weight: 2 },
    { from: 'G', to: 'B', weight: 1 },
  ]);
  assert.equal(result.total, 5);
  // The direct edge is worse, confirming the algorithm does not just take it.
  assert.equal(dataWeightByKey.get('A->B'), 9);
  assert.ok(result.total < dataWeightByKey.get('A->B'));
});

test('B -> A: unreachable (no path back)', () => {
  const result = findShortestRoute(graph, 'B', 'A');
  assert.equal(result.status, 'unreachable');
  assert.deepEqual(result.route, []);
  assert.deepEqual(result.legs, []);
  assert.equal(result.total, null);
});

test('G -> G: same node, route [G], total 0', () => {
  const result = findShortestRoute(graph, 'G', 'G');
  assert.equal(result.status, 'same');
  assert.deepEqual(result.route, ['G']);
  assert.deepEqual(result.legs, []);
  assert.equal(result.total, 0);
});

test('A -> T: optimal route A,F,G,B,C,D,E,J,O,S,T costing 34', () => {
  const result = findShortestRoute(graph, 'A', 'T');
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.route, [
    'A', 'F', 'G', 'B', 'C', 'D', 'E', 'J', 'O', 'S', 'T',
  ]);
  assert.equal(result.total, 34);
  assert.equal(result.legs.length, result.route.length - 1);
  assert.equal(
    result.legs.reduce((sum, leg) => sum + leg.weight, 0),
    34
  );
});

test('T -> A: unreachable (T has no outgoing edges in the data)', () => {
  const adjacency = buildAdjacencyList(graph);
  assert.deepEqual(adjacency.get('T'), []); // derived from graph.json
  const result = findShortestRoute(graph, 'T', 'A');
  assert.equal(result.status, 'unreachable');
  assert.deepEqual(result.route, []);
  assert.deepEqual(result.legs, []);
  assert.equal(result.total, null);
});

test('repeated searches: results are consistent and unaffected by earlier calls', () => {
  const first = findShortestRoute(graph, 'A', 'B');
  const back = findShortestRoute(graph, 'B', 'A');
  const again = findShortestRoute(graph, 'A', 'B');

  assert.deepEqual(first, again); // pure/stateless: identical on repeat
  assert.notDeepEqual(first, back);
  assert.equal(back.status, 'unreachable');
  assert.equal(again.status, 'ok');
  assert.deepEqual(again.route, ['A', 'F', 'G', 'B']);
  assert.equal(again.total, 5);

  // The graph object passed in is never mutated either.
  assert.equal(graph.nodes.length, 20);
  assert.equal(graph.edges.length, 31);
});

// ---- Unknown node IDs ------------------------------------------------------

test('unknown start or destination -> unknown-node', () => {
  assertUnknownNodeResult(findShortestRoute(graph, 'Z', 'A'), 'Z', 'A');
  assertUnknownNodeResult(findShortestRoute(graph, 'A', 'ZZ'), 'A', 'ZZ');
  assertUnknownNodeResult(findShortestRoute(graph, 'ZZ', 'QQ'), 'ZZ', 'QQ');
});

// ---- Route invariants across a sample of pairs (all mandated ones included) -

test('every returned route uses real directed edges, in order, with consistent totals', () => {
  const mandatedPairs = [
    ['A', 'B'],
    ['B', 'A'],
    ['G', 'G'],
    ['A', 'T'],
    ['T', 'A'],
  ];
  const extraPairs = [
    ['A', 'A'], ['K', 'Q'], ['Q', 'T'], ['N', 'B'], ['P', 'J'], ['S', 'F'],
    ['C', 'K'], ['D', 'L'], ['H', 'S'], ['E', 'M'],
  ];
  const pairs = [...mandatedPairs, ...extraPairs];

  for (const [startId, destinationId] of pairs) {
    const result = findShortestRoute(graph, startId, destinationId);

    if (startId === destinationId) {
      assert.equal(result.status, 'same', `${startId}->${destinationId}`);
      assert.deepEqual(result.route, [startId]);
      assert.deepEqual(result.legs, []);
      assert.equal(result.total, 0);
      continue;
    }

    if (result.status === 'ok') {
      assert.equal(result.route[0], startId, `${startId}->${destinationId} must start at start`);
      assert.equal(
        result.route[result.route.length - 1],
        destinationId,
        `${startId}->${destinationId} must end at destination`
      );
      assert.equal(
        result.legs.length,
        result.route.length - 1,
        `${startId}->${destinationId}: legs.length === route.length - 1`
      );

      let sum = 0;
      for (let i = 0; i < result.legs.length; i++) {
        const leg = result.legs[i];
        const key = `${leg.from}->${leg.to}`;
        assert.ok(
          dataEdgeSet.has(key),
          `${startId}->${destinationId}: leg ${key} is not a directed edge in graph.json`
        );
        assert.equal(
          leg.weight,
          dataWeightByKey.get(key),
          `${startId}->${destinationId}: leg ${key} weight mismatch`
        );
        assert.equal(leg.from, result.route[i], `${startId}->${destinationId}: leg i matches route[i]`);
        assert.equal(leg.to, result.route[i + 1], `${startId}->${destinationId}: leg i matches route[i+1]`);
        sum += leg.weight;
      }
      assert.equal(
        result.total,
        sum,
        `${startId}->${destinationId}: total equals the sum of leg weights`
      );
    } else {
      assert.equal(result.status, 'unreachable', `${startId}->${destinationId}`);
      assert.deepEqual(result.route, []);
      assert.deepEqual(result.legs, []);
      assert.equal(result.total, null);
    }
  }
});

// ---- Dijkstra correctness spot-check vs brute force ------------------------

test('Dijkstra totals match a brute-force enumeration of all simple paths', () => {
  // Non-mandated pairs, chosen to exercise detours, ties and far corners.
  const pairs = [
    ['Q', 'T'],
    ['K', 'S'],
    ['N', 'B'],
    ['P', 'J'],
  ];

  for (const [startId, destinationId] of pairs) {
    const result = findShortestRoute(graph, startId, destinationId);
    const bruteTotal = bruteForceShortestTotal(startId, destinationId);

    assert.equal(
      result.status,
      'ok',
      `${startId}->${destinationId} expected reachable`
    );
    assert.ok(Number.isFinite(bruteTotal));
    assert.equal(
      result.total,
      bruteTotal,
      `${startId}->${destinationId}: Dijkstra total must equal the brute-force optimum`
    );
  }

  // Also cross-check unreachability: brute force finds no path iff Dijkstra says so.
  for (const [startId, destinationId] of [['B', 'A'], ['T', 'A'], ['T', 'S']]) {
    const result = findShortestRoute(graph, startId, destinationId);
    const bruteTotal = bruteForceShortestTotal(startId, destinationId);
    assert.equal(result.status, 'unreachable');
    assert.equal(bruteTotal, Infinity);
  }
});
