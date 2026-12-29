const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadSolver(clock = { now: () => 0 }) {
  const sandbox = vm.createContext({ performance: clock });
  sandbox.window = sandbox;
  for (const name of ["constants", "utils", "solver"]) {
    const filename = path.join(__dirname, "..", "js", `iwaba-${name}.js`);
    vm.runInContext(readFileSync(filename, "utf8"), sandbox, { filename });
  }
  return sandbox.IWABA.solver;
}

function board(rows, cols, clues = [], flags = []) {
  const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ state: "wall", num: 0 })));
  for (const [r, c, num] of clues) grid[r][c] = { state: "revealed", num };
  for (const [r, c] of flags) grid[r][c] = { state: "flag", num: 0 };
  return grid;
}

function startArea(clues = [], flags = []) {
  const opened = [3, 4, 5].flatMap((r) => [0, 1, 2].map((c) => [r, c, 0]));
  return board(6, 9, [...opened, ...clues], flags);
}

function probability(solver, grid, r, c, mines = new Set(), safes = new Set(), options = {}) {
  return solver.computeMineProbabilityForWall(grid, grid.length, grid[0].length, r, c, mines, safes, options);
}

function enumerateBoard(grid, mines = new Set(), safes = new Set(), odds = 1) {
  const walls = [];
  const clues = [];
  grid.forEach((row, r) =>
    row.forEach((cell, c) => {
      const key = `${r},${c}`;
      if (cell.state === "wall" && !mines.has(key) && !safes.has(key)) walls.push([r, c]);
      if (cell.state === "revealed") clues.push([r, c, cell.num]);
    }),
  );
  assert.ok(walls.length <= 16, "oracle only runs on small boards");
  const counts = walls.map(() => 0);
  let total = 0;
  for (let mask = 0; mask < 2 ** walls.length; mask++) {
    const placements = new Set(mines);
    grid.forEach((row, r) =>
      row.forEach((cell, c) => {
        if (cell.state === "flag") placements.add(`${r},${c}`);
      }),
    );
    walls.forEach(([r, c], i) => {
      if (mask & (1 << i)) placements.add(`${r},${c}`);
    });
    const consistent = clues.every(([r, c, num]) => {
      let count = 0;
      for (let rr = r - 1; rr <= r + 1; rr++) {
        for (let cc = c - 1; cc <= c + 1; cc++) {
          if ((rr !== r || cc !== c) && placements.has(`${rr},${cc}`)) count++;
        }
      }
      return count === num;
    });
    if (!consistent) continue;
    const w = odds ** walls.filter((_, i) => mask & (1 << i)).length;
    total += w;
    counts.forEach((_, i) => {
      if (mask & (1 << i)) counts[i] += w;
    });
  }
  return { walls, total, counts, clues };
}

function assertMatchesOracle(solver, grid, mines = new Set(), safes = new Set(), odds = 1) {
  const oracle = enumerateBoard(grid, mines, safes, odds);
  assert.ok(oracle.total > 0);
  oracle.walls.forEach(([r, c], i) => {
    if (!oracle.clues.some(([rr, cc]) => Math.abs(rr - r) <= 1 && Math.abs(cc - c) <= 1)) return;
    const result = probability(solver, grid, r, c, mines, safes, { mineOdds: odds });
    assert.equal(result.kind, "exact", `(${r},${c})`);
    assert.ok(Math.abs(result.p - oracle.counts[i] / oracle.total) < 1e-12, `(${r},${c}) odds=${odds}`);
  });
}

test("a nonadjacent connected clue changes the target probability from 1/3 to 3/5", () => {
  const solver = loadSolver();
  const grid = board(6, 9, [
    [0, 0, 1],
    [0, 2, 1],
  ]);
  const result = probability(solver, grid, 1, 0);
  assert.equal(result.kind, "exact");
  assert.equal(result.cons, 2);
  assert.equal(result.vars, 6);
  assert.equal(result.total, 5);
  assert.equal(result.mine, 3);
  assert.equal(result.p, 0.6);
});

test("long chains with more than 20 variables can still be solved exactly", () => {
  const solver = loadSolver();
  const clues = Array.from({ length: 21 }, (_, i) => [0, 2 * i + 1, 1]);
  const grid = board(1, 43, clues);
  const result = probability(solver, grid, 0, 0);
  assert.equal(result.kind, "exact");
  assert.equal(result.cons, 21);
  assert.equal(result.vars, 22);
  assert.equal(result.total, 2);
  assert.equal(result.p, 0.5);
});

test("all probabilities match whole-board enumeration, including disconnected regions", () => {
  const solver = loadSolver();
  assertMatchesOracle(
    solver,
    board(2, 4, [
      [0, 0, 1],
      [0, 2, 1],
    ]),
  );
  assertMatchesOracle(
    solver,
    board(2, 7, [
      [0, 0, 1],
      [0, 6, 2],
    ]),
  );
  assertMatchesOracle(
    solver,
    board(
      3,
      4,
      [
        [0, 1, 2],
        [2, 1, 2],
      ],
      [[1, 0]],
    ),
  );
});

test("small generated boards agree with an independent exhaustive oracle", () => {
  const solver = loadSolver();
  let seed = 924;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  }
  for (let sample = 0; sample < 40; sample++) {
    const truth = Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => random() < 0.3));
    const grid = board(3, 4);
    truth.forEach((row, r) =>
      row.forEach((mine, c) => {
        if (mine || random() > 0.5) return;
        let num = 0;
        truth.forEach((otherRow, rr) =>
          otherRow.forEach((otherMine, cc) => {
            if (otherMine && Math.abs(rr - r) <= 1 && Math.abs(cc - c) <= 1) num++;
          }),
        );
        grid[r][c] = { state: "revealed", num };
      }),
    );
    for (const odds of [1, 0.25]) assertMatchesOracle(solver, grid, new Set(), new Set(), odds);
  }
});

test("connected cells reuse enumeration without caching stale grid or inferred states", () => {
  let clockReads = 0;
  const solver = loadSolver({
    now() {
      clockReads++;
      return 0;
    },
  });
  const grid = board(2, 4, [
    [0, 0, 1],
    [0, 2, 1],
  ]);
  const mines = new Set();
  const safes = new Set();
  assert.equal(probability(solver, grid, 1, 0, mines, safes).p, 0.6);
  const afterFirstSearch = clockReads;
  assert.equal(probability(solver, grid, 0, 3, mines, safes).p, 0.2);
  assert.equal(clockReads, afterFirstSearch, "another cell should reuse the component result");
  grid[0][2].num = 2;
  assertMatchesOracle(solver, grid, mines, safes);
  mines.add("0,1");
  assertMatchesOracle(solver, grid, mines, safes);
  mines.clear();
  safes.add("0,1");
  assertMatchesOracle(solver, grid, mines, safes);
  safes.clear();
  grid[0][1] = { state: "flag", num: 0 };
  assertMatchesOracle(solver, grid, mines, safes);
});

test("jointly impossible clues are detected even when each clue is locally possible", () => {
  const solver = loadSolver();
  const grid = board(
    6,
    9,
    [
      [5, 1, 1],
      [4, 1, 5],
    ],
    [
      [3, 0],
      [3, 1],
      [3, 2],
    ],
  );
  assert.equal(solver.validateContradictions(grid, 6, 9).length, 0);
  assert.equal(probability(solver, grid, 5, 0).kind, "contradiction");
  assert.equal(probability(solver, grid, 4, 2).kind, "contradiction");
  assert.deepEqual(Array.from(probability(solver, grid, 5, 0).clues).sort(), ["4,1", "5,1"]);
  assert.equal(solver.computeRecommendations(grid, 6, 9, new Set(), new Set()).size, 0);
});

test("recommendations prefer a globally certain safe cell over a locally low probability", () => {
  const solver = loadSolver();
  const grid = startArea([
    [3, 0, 1],
    [3, 1, 1],
    [3, 2, 2],
    [4, 2, 2],
    [5, 2, 1],
  ]);
  assert.equal(probability(solver, grid, 2, 2).p, 0);
  assert.deepEqual([...solver.computeRecommendations(grid, 6, 9, new Set(), new Set())], ["2,2"]);
});

function largeComponent() {
  return board(
    2,
    19,
    Array.from({ length: 9 }, (_, i) => [0, 2 * i + 1, 2]),
  );
}

test("time limits never expose partial counts as probabilities or recommendations", () => {
  let now = 0;
  const solver = loadSolver({
    now() {
      now += 26;
      return now;
    },
  });
  const grid = largeComponent();
  const result = probability(solver, grid, 1, 0);
  assert.equal(result.kind, "unavailable");
  assert.equal(result.reason, "limit");
  assert.equal(result.p, undefined);
  assert.equal(result.mine, undefined);
  assert.equal(probability(solver, grid, 1, 18), result);
  assert.equal(solver.computeRecommendations(grid, 2, 19, new Set(), new Set()).size, 0);
});

test("the node limit also stops overly large searches with a frozen clock", () => {
  const solver = loadSolver();
  const grid = board(
    3,
    19,
    Array.from({ length: 9 }, (_, i) => [1, 2 * i + 1, 3]),
  );
  const result = probability(solver, grid, 1, 0);
  assert.equal(result.kind, "unavailable");
  assert.equal(result.p, undefined);
});

test("walls without a clue and already fixed cells do not expose a probability", () => {
  const solver = loadSolver();
  const grid = board(6, 9, [[0, 0, 1]], [[0, 1]]);
  assert.equal(probability(solver, grid, 5, 8), null);
  assert.equal(probability(solver, grid, 0, 0), null);
  assert.equal(probability(solver, grid, 0, 1), null);
  assert.equal(probability(solver, grid, 1, 0, new Set(["1,0"])), null);
});

function beginnerOdds() {
  const { constants } = loadSolverWithConstants();
  return constants.mineOdds(constants.STAGES.beginner);
}
function loadSolverWithConstants() {
  const sandbox = vm.createContext({ performance: { now: () => 0 } });
  sandbox.window = sandbox;
  for (const name of ["constants", "utils", "solver"]) {
    const filename = path.join(__dirname, "..", "js", `iwaba-${name}.js`);
    vm.runInContext(readFileSync(filename, "utf8"), sandbox, { filename });
  }
  return sandbox.IWABA;
}

test("stage density weighting lowers cells that need extra bombs and raises shared ones", () => {
  const solver = loadSolver();
  const odds = beginnerOdds();
  assert.ok(Math.abs(odds - 6.5 / 38.5) < 1e-12);
  const grid = board(6, 9, [
    [0, 0, 1],
    [0, 2, 1],
  ]);
  const p = (r, c) => probability(solver, grid, r, c, new Set(), new Set(), { mineOdds: odds }).p;
  const denom = 2 + 3 * odds;
  assert.ok(Math.abs(p(1, 0) - (3 * odds) / denom) < 1e-12);
  assert.ok(Math.abs(p(0, 1) - 1 / denom) < 1e-12);
  assert.ok(Math.abs(p(0, 3) - odds / denom) < 1e-12);
  assert.equal(probability(solver, grid, 1, 0, new Set(), new Set(), { mineOdds: odds }).total, 5);
});

test("recommendations skip a shared cell that equal weighting would call safest", () => {
  const solver = loadSolver();
  const grid = startArea([
    [3, 0, 1],
    [3, 1, 2],
    [3, 2, 4],
    [4, 2, 3],
    [5, 2, 2],
  ]);
  const recos = (options) => [...solver.computeRecommendations(grid, 6, 9, new Set(), new Set(), options)].sort();
  assert.deepEqual(recos(), ["2,0", "2,1"]);
  assert.deepEqual(recos({ mineOdds: beginnerOdds() }), ["2,0"]);
});

function diggableSafes(solver, grid, keys) {
  return [...solver.collectDiggableSafes(grid, 6, 9, new Set(keys))].sort();
}

test("a safe wall behind a wall corner is not diggable until an orthogonal neighbor is opened", () => {
  const solver = loadSolver();
  const opened = (r, c) => {
    const grid = startArea();
    if (r !== undefined) grid[r][c] = { state: "revealed", num: 0 };
    return diggableSafes(solver, grid, ["2,3"]);
  };
  assert.deepEqual(opened(), [], "4-四 only touches the opened 3-三 diagonally");
  assert.deepEqual(opened(2, 2), ["2,3"], "through 3-四");
  assert.deepEqual(opened(3, 3), ["2,3"], "through 4-三");
  assert.deepEqual(opened(1, 3), [], "4-五 is open but cut off from the start");
  assert.deepEqual(opened(2, 4), [], "5-四 is open but cut off from the start");
});

test("the start cell stays in reach while it is entered as a wall", () => {
  const solver = loadSolver();
  const grid = startArea();
  grid[4][1] = { state: "wall", num: 0 };
  assert.deepEqual(diggableSafes(solver, grid, ["4,1", "2,1", "2,3"]), ["2,1", "4,1"]);
});

test("flags block the way, and stairs can be walked over once they are reached", () => {
  const solver = loadSolver();
  const grid = startArea();
  grid[4][4] = { state: "revealed", num: 0 };
  for (const [state, expected] of [
    ["wall", []],
    ["flag", []],
    ["stairs", ["4,5"]],
    ["revealed", ["4,5"]],
  ]) {
    grid[4][3] = { state, num: 0 };
    assert.deepEqual(diggableSafes(solver, grid, ["4,5"]), expected, state);
  }
});

test("an opened area cut off from the start neither hides nor supplies recommendations", () => {
  const solver = loadSolver();
  const grid = board(6, 9, [
    [4, 1, 1],
    [1, 5, 1],
  ]);
  const recos = (safes) => [...solver.computeRecommendations(grid, 6, 9, new Set(), new Set(safes))].sort();
  const aroundStart = ["3,1", "4,0", "4,2", "5,1"];
  assert.deepEqual(recos([]), aroundStart);
  assert.deepEqual(recos(["0,5"]), aroundStart, "a safe wall out of reach does not replace them");
  assert.deepEqual(recos(["4,2"]), [], "a safe wall within reach does");
});

test("walls beside reached stairs that touch no number do not cancel recommendations", () => {
  const solver = loadSolver();
  const grid = board(6, 9, [[4, 1, 1]]);
  grid[4][2] = { state: "stairs", num: 0 };
  assert.equal(probability(solver, grid, 4, 3), null);
  assert.deepEqual(
    [...solver.computeRecommendations(grid, 6, 9, new Set(), new Set())].sort(),
    ["3,1", "3,2", "4,0", "5,1", "5,2"],
    "3-三 and 3-一 can be broken from the stairs",
  );
});

test("certainty stays exact under weighting", () => {
  const solver = loadSolver();
  const grid = board(6, 9, [
    [0, 2, 2],
    [0, 3, 2],
    [1, 0, 2],
    [1, 1, 4],
    [1, 3, 3],
  ]);
  const res = probability(solver, grid, 2, 3, new Set(), new Set(), { mineOdds: 0.2 });
  assert.equal(res.mine, 0);
  assert.equal(res.p, 0);
});

test("stairs are never bombs: a neighboring clue does not count them as candidates", () => {
  const solver = loadSolver();
  const grid = board(6, 9, [[0, 0, 1]]);
  assert.equal(probability(solver, grid, 1, 0).p, 1 / 3);
  grid[0][1] = { state: "stairs", num: 0 };
  assert.equal(probability(solver, grid, 1, 0).p, 1 / 2);
  assert.equal(probability(solver, grid, 0, 1), null, "the stairs cell itself has no probability");

  grid[0][0].num = 3;
  assert.deepEqual(
    Array.from(solver.validateContradictions(grid, 6, 9), (it) => it.kind),
    ["notEnoughCandidates"],
  );
});

test("stairs carry no number, so walls around them stay unknown", () => {
  const solver = loadSolver();
  const grid = board(6, 9);
  grid[1][7] = { state: "stairs", num: 0 };
  for (const [r, c] of [
    [0, 6],
    [0, 7],
    [0, 8],
    [1, 6],
    [1, 8],
    [2, 6],
    [2, 7],
    [2, 8],
  ]) {
    assert.equal(probability(solver, grid, r, c), null, `(${r},${c})`);
  }
  assert.equal(solver.validateContradictions(grid, 6, 9).length, 0);
  assert.equal(
    solver.computeRecommendations(grid, 6, 9, new Set(), new Set()).size,
    0,
    "unreached stairs are not a place to dig from",
  );
});

test("contradiction items separate the player's flags from inferred cells", () => {
  const solver = loadSolver();
  const grid = board(6, 9, [[0, 2, 1]], [[1, 3]]);
  const [item] = Array.from(solver.validateContradictions(grid, 6, 9, new Set(["0,1", "1,1"]), new Set(["1,2"])));
  assert.equal(item.kind, "tooManyFlags");
  assert.equal(item.flags, 1);
  assert.deepEqual(
    Array.from(item.inferredMines, (cell) => Array.from(cell)),
    [
      [0, 1],
      [1, 1],
    ],
  );
  assert.deepEqual(
    Array.from(item.inferredSafes, (cell) => Array.from(cell)),
    [[1, 2]],
  );
  assert.equal(item.flagged, 3);
});

test("a joint contradiction is explained by a pair when two clues rule each other out", () => {
  const solver = loadSolver();
  const grid = board(6, 9, [
    [0, 1, 1],
    [1, 1, 5],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(solver.explainJointContradiction(grid, 6, 9, ["1,1", "0,1"]))), {
    shared: 4,
    atMost: { r: 0, c: 1, n: 1, max: 1 },
    atLeast: { r: 1, c: 1, n: 5, min: 2 },
  });
});

test("no pair is claimed when three clues are needed for the contradiction", () => {
  const solver = loadSolver();
  const grid = board(4, 5, [
    [1, 1, 1],
    [1, 2, 3],
    [1, 4, 1],
    [2, 2, 3],
  ]);
  assert.equal(probability(solver, grid, 0, 1).kind, "contradiction");
  assert.equal(solver.explainJointContradiction(grid, 4, 5, ["1,1", "1,2", "1,4", "2,2"]), null);
});
