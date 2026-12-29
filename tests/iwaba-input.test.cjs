const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function element() {
  const listeners = new Map();
  const classes = new Set();
  return {
    dataset: {},
    children: [],
    parentNode: null,
    get firstChild() {
      return this.children[0] || null;
    },
    appendChild(child) {
      this.children.push(child);
      child.parentNode = this;
      return child;
    },
    removeChild(child) {
      this.children.splice(this.children.indexOf(child), 1);
      child.parentNode = null;
    },
    closest(selector) {
      for (let node = this; node; node = node.parentNode) {
        if (node.classList?.contains(selector.slice(1))) return node;
      }
      return null;
    },
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === this) return true;
      return false;
    },
    set className(value) {
      classes.clear();
      for (const name of value.split(/\s+/).filter(Boolean)) classes.add(name);
    },
    style: {
      setProperty(name, value) {
        this[name] = value;
      },
      removeProperty(name) {
        delete this[name];
      },
    },
    classList: {
      contains(name) {
        return classes.has(name);
      },
      add(...names) {
        names.forEach((name) => classes.add(name));
      },
      remove(...names) {
        names.forEach((name) => classes.delete(name));
      },
    },
    getBoundingClientRect() {
      return { left: 100, top: 100, bottom: 134, width: 34, height: 34 };
    },
    setAttribute() {},
    removeAttribute() {},
    addEventListener(type, listener, options) {
      const key = options === true || options?.capture ? `${type}:capture` : type;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(listener);
    },
    listenersFor(key) {
      return listeners.get(key) || [];
    },
    dispatch(type, values = {}) {
      let stopped = false;
      const event = {
        type,
        target: this,
        cancelable: true,
        preventDefault() {},
        ...values,
        stopPropagation() {
          stopped = true;
        },
      };
      const path = [];
      for (let node = this; node; node = node.parentNode) path.push(node);
      const steps = [
        ...[...path].reverse().map((node) => [node, `${type}:capture`]),
        ...path.map((node) => [node, type]),
      ];
      for (const [node, key] of steps) {
        event.currentTarget = node;
        for (const listener of node.listenersFor(key)) listener(event);
        if (stopped) return;
      }
    },
  };
}

function setup({ rows = 2, cols = 3, realSolver = false, clock = performance } = {}) {
  let now = 0;
  let nextTimer = 1;
  const timers = new Map();
  const document = Object.assign(element(), {
    documentElement: element(),
    body: element(),
    activeElement: null,
    createElement: element,
    createTextNode: (text) => ({ textContent: text }),
  });
  document.documentElement.parentNode = document;
  document.body.parentNode = document.documentElement;
  const sandbox = vm.createContext({
    document,
    performance: clock,
    innerWidth: 1000,
    addEventListener() {},
    setTimeout(callback, delay) {
      const id = nextTimer++;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  });
  sandbox.window = sandbox;
  for (const name of ["constants", "utils", "solver", "view", "logic", "input"]) {
    const filename = path.join(__dirname, "..", "js", `iwaba-${name}.js`);
    vm.runInContext(readFileSync(filename, "utf8"), sandbox, { filename });
  }

  const api = sandbox.IWABA;
  const calls = { solves: 0, tips: 0 };
  for (const name of ["renderStageInfo", "renderBoard", "updateModeUI"]) api.view[name] = () => {};
  const showProbTipForCell = api.view.showProbTipForCell;
  api.view.showProbTipForCell = (...args) => {
    calls.tips++;
    showProbTipForCell(...args);
  };
  const solveDeterministic = api.logic.solveDeterministic;
  api.logic.solveDeterministic = (ctx) => {
    calls.solves++;
    if (realSolver) solveDeterministic(ctx);
  };

  const els = Object.fromEntries(
    [
      "difficultyEl",
      "inputModeEl",
      "btnSolve",
      "btnReset",
      "btnUndo",
      "btnRedo",
      "autoSolveEl",
      "toastEl",
      "boardScrollerEl",
      "probTipEl",
      "themeToggleEl",
      "boardEl",
      "toolGridEl",
      "currentToolPillEl",
    ].map((name) => [name, element()]),
  );
  els.inputModeEl.value = "paint";
  els.autoSolveEl.checked = true;
  const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ state: "wall", num: 0 })));
  grid[0][0] = { state: "revealed", num: 1 };
  const board = els.boardEl;
  els.boardScrollerEl.parentNode = document.body;
  board.parentNode = els.boardScrollerEl;
  const makeCell = (r, c) => {
    const cell = element();
    cell.className = "cell";
    cell.dataset = { r: String(r), c: String(c) };
    cell.parentNode = board;
    return cell;
  };
  const cells = grid.flatMap((row, r) => row.map((_, c) => makeCell(r, c)));
  board.querySelectorAll = (selector) =>
    cells.filter((cell) =>
      selector
        .split(".")
        .filter(Boolean)
        .every((name) => cell.classList.contains(name)),
    );
  board.querySelector = (selector) => {
    const match = selector.match(/data-r="(\d+)"\]\[data-c="(\d+)"/);
    return match ? cells[Number(match[1]) * cols + Number(match[2])] : null;
  };
  let captured = null;
  board.setPointerCapture = (id) => {
    captured = id;
  };
  board.releasePointerCapture = () => {
    captured = null;
  };
  const ctx = {
    consts: api.constants,
    utils: api.utils,
    solver: api.solver,
    els,
    state: {
      rows,
      cols,
      grid,
      currentTool: api.constants.Tool.flag(),
      drag: { active: false },
      history: { past: [], future: [], max: 200 },
      lastSuggestMines: new Set(),
      lastSuggestSafes: new Set(),
      lastSuggestRecos: new Set(),
      hasContradictionNow: false,
      stairsToolBlocked: false,
    },
  };
  api.input.bind(ctx);

  return {
    api,
    ctx,
    calls,
    document,
    timers,
    cell(r = 0, c = 1) {
      return cells[r * cols + c];
    },
    renderCells() {
      for (const cell of cells) {
        api.view.setCellVisual(ctx, cell, ctx.state.grid[Number(cell.dataset.r)][Number(cell.dataset.c)]);
      }
    },
    rebuildCells() {
      cells.forEach((old, i) => {
        cells[i] = makeCell(old.dataset.r, old.dataset.c);
      });
      this.renderCells();
    },
    advance(ms) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.callback();
      }
    },
    pointer(type, { r = 0, c = 1, ...values } = {}) {
      const cell = cells[r * cols + c];
      document.elementFromPoint = () => cell;
      (captured === null ? cell : board).dispatch(type, {
        button: 0,
        pointerType: "touch",
        pointerId: 1,
        clientX: 40,
        clientY: 10,
        ...values,
      });
    },
    cellState(r = 0, c = 1) {
      return ctx.state.grid[r][c].state;
    },
    assertReleased() {
      assert.equal(captured, null);
      assert.equal(ctx.state.drag.active, false);
      assert.equal(timers.size, 0);
      assert.equal(document.documentElement.style.overflow, "");
      assert.equal(document.body.style.overflow, "");
    },
  };
}

for (const pointerType of ["touch", "pen"]) {
  test(`${pointerType}: short tap paints once on release and can be undone`, () => {
    const h = setup();
    h.pointer("pointerdown", { pointerType });
    assert.equal(h.cellState(), "wall");
    h.advance(100);
    h.pointer("pointerup", { pointerType });
    assert.equal(h.cellState(), "flag");
    assert.equal(h.ctx.state.history.past.length, 1);
    assert.equal(h.calls.solves, 1);
    h.assertReleased();
    h.advance(500);
    assert.equal(h.calls.tips, 0);
    h.api.logic.undo(h.ctx);
    assert.equal(h.cellState(), "wall");
    h.api.logic.redo(h.ctx);
    assert.equal(h.cellState(), "flag");
  });
}

test("movement under 10px waits until release before painting", () => {
  const h = setup();
  h.pointer("pointerdown");
  for (const clientX of [41, 49]) {
    h.pointer("pointermove", { clientX });
    assert.equal(h.cellState(), "wall");
  }
  h.advance(449);
  h.pointer("pointerup", { clientX: 49 });
  assert.equal(h.cellState(), "flag");
  assert.equal(h.ctx.state.history.past.length, 1);
  h.assertReleased();
});

test("long press with slight movement shows probability without painting", () => {
  const h = setup();
  h.pointer("pointerdown");
  h.pointer("pointermove", { clientX: 41 });
  h.advance(450);
  assert.equal(h.calls.tips, 1);
  h.pointer("pointermove", { c: 2, clientX: 74 });
  h.pointer("pointerup", { c: 2, clientX: 74 });
  assert.equal(h.cellState(), "wall");
  assert.equal(h.cellState(0, 2), "wall");
  assert.equal(h.ctx.state.history.past.length, 0);
  assert.equal(h.calls.solves, 0);
  h.assertReleased();
});

test("movement reaching 10px starts a drag and records one undo step", () => {
  const h = setup();
  h.pointer("pointerdown");
  h.pointer("pointermove", { clientX: 50 });
  assert.equal(h.cellState(), "flag");
  h.pointer("pointermove", { c: 2, clientX: 74 });
  assert.equal(h.cellState(0, 2), "flag");
  h.advance(500);
  assert.equal(h.calls.tips, 0);
  h.pointer("pointerup", { c: 2, clientX: 74 });
  assert.equal(h.ctx.state.history.past.length, 1);
  assert.equal(h.calls.solves, 1);
  h.api.logic.undo(h.ctx);
  assert.equal(h.cellState(), "wall");
  assert.equal(h.cellState(0, 2), "wall");
  h.assertReleased();
});

test("cancelling a pending tap never paints or displays a delayed tooltip", () => {
  const h = setup();
  h.pointer("pointerdown");
  h.advance(100);
  h.pointer("pointercancel");
  h.advance(500);
  assert.equal(h.cellState(), "wall");
  assert.equal(h.ctx.state.history.past.length, 0);
  assert.equal(h.calls.solves, 0);
  assert.equal(h.calls.tips, 0);
  h.assertReleased();
});

test("mouse painting still applies immediately on pointerdown", () => {
  const h = setup();
  h.pointer("pointerdown", { pointerType: "mouse" });
  assert.equal(h.cellState(), "flag");
  h.pointer("pointerup", { pointerType: "mouse" });
  assert.equal(h.ctx.state.history.past.length, 1);
  h.assertReleased();
});

test("touch painting without a probability preview still applies immediately", () => {
  const h = setup();
  h.pointer("pointerdown", { c: 2 });
  assert.equal(h.cellState(0, 2), "flag");
  h.pointer("pointerup", { c: 2 });
  assert.equal(h.ctx.state.history.past.length, 1);
  h.assertReleased();
});

function historyCommand(h, command, via) {
  if (via === "keyboard") {
    h.document.dispatch("keydown", { key: command === "undo" ? "z" : "y", ctrlKey: true });
  } else {
    h.ctx.els[command === "undo" ? "btnUndo" : "btnRedo"].dispatch("click");
  }
}

test("a second touch cannot replace an active paint drag or steal its undo snapshot", () => {
  const h = setup();
  h.ctx.els.autoSolveEl.checked = false;
  h.pointer("pointerdown", { c: 2, pointerId: 1 });
  assert.equal(h.cellState(0, 2), "flag");

  h.cell(1, 2).dispatch("pointerdown", {
    button: 0,
    pointerType: "touch",
    pointerId: 2,
    clientX: 74,
    clientY: 44,
  });
  h.cell(1, 2).dispatch("pointerup", { pointerId: 2 });
  assert.equal(h.cellState(1, 2), "wall");
  assert.equal(h.ctx.state.drag.active, true);
  assert.equal(h.ctx.state.drag.pointerId, 1);

  h.pointer("pointermove", { c: 1, pointerId: 1 });
  h.pointer("pointerup", { c: 1, pointerId: 1 });
  assert.equal(h.cellState(0, 1), "flag");
  assert.equal(h.ctx.state.history.past.length, 1);
  h.assertReleased();
  historyCommand(h, "undo", "button");
  assert.equal(h.cellState(0, 1), "wall");
  assert.equal(h.cellState(0, 2), "wall");
  assert.equal(h.ctx.state.history.past.length, 0);
});

for (const via of ["keyboard", "button"]) {
  for (const button of [0, 2]) {
    test(`${via} undo during button-${button} painting undoes only that drag and releases it`, () => {
      const h = setup();
      h.cell(1, 2).dispatch("keydown", { key: "f" });
      h.pointer("pointerdown", { c: 2, pointerType: "mouse", button });
      assert.equal(h.cellState(0, 2), "flag");
      const solvesBefore = h.calls.solves;

      historyCommand(h, "undo", via);
      assert.equal(h.cellState(1, 2), "flag", "the earlier edit A must remain");
      assert.equal(h.cellState(0, 2), "wall", "only the unfinished drag B is undone");
      assert.equal(h.ctx.state.history.past.length, 1);
      assert.equal(h.ctx.state.history.future.length, 1);
      assert.equal(h.calls.solves, solvesBefore + 1, "solve once after undo, not once before and once after");
      h.assertReleased();

      h.pointer("pointerup", { c: 2, pointerType: "mouse", button });
      assert.equal(h.ctx.state.history.past.length, 1, "the later pointerup must not commit B again");
      assert.equal(h.calls.solves, solvesBefore + 1);

      historyCommand(h, "redo", via);
      assert.equal(h.cellState(1, 2), "flag");
      assert.equal(h.cellState(0, 2), "flag");
      assert.equal(h.calls.solves, solvesBefore + 2);
      historyCommand(h, "undo", via);
      assert.equal(h.cellState(1, 2), "flag");
      assert.equal(h.cellState(0, 2), "wall");
      assert.equal(h.calls.solves, solvesBefore + 3);
    });
  }

  for (const command of ["undo", "redo"]) {
    test(`${via} ${command} cancels a pending touch without painting or leaving a timer`, () => {
      const h = setup();
      h.cell(1, 2).dispatch("keydown", { key: "f" });
      if (command === "redo") historyCommand(h, "undo", via);
      h.pointer("pointerdown");
      assert.equal(h.ctx.state.drag.mode, "leftPending");
      assert.equal(h.timers.size, 1);
      const solvesBefore = h.calls.solves;

      historyCommand(h, command, via);
      assert.equal(h.cellState(), "wall", "a history command must never turn the pending tap into paint");
      assert.equal(h.cellState(1, 2), command === "undo" ? "wall" : "flag");
      assert.equal(h.calls.solves, solvesBefore + 1);
      h.assertReleased();
      h.advance(500);
      h.pointer("pointerup");
      assert.equal(h.cellState(), "wall");
      assert.equal(h.calls.tips, 0);
      assert.equal(h.calls.solves, solvesBefore + 1);
    });
  }

  test(`${via} undo ends a probability preview without painting`, () => {
    const h = setup();
    h.cell(1, 2).dispatch("keydown", { key: "f" });
    h.pointer("pointerdown");
    h.advance(450);
    assert.equal(h.ctx.state.drag.mode, "probPreview");
    assert.equal(h.calls.tips, 1);
    const solvesBefore = h.calls.solves;

    historyCommand(h, "undo", via);
    assert.equal(h.cellState(), "wall");
    assert.equal(h.cellState(1, 2), "wall");
    assert.equal(h.calls.solves, solvesBefore + 1);
    h.assertReleased();
    h.pointer("pointerup");
    assert.equal(h.cellState(), "wall");
    assert.equal(h.ctx.state.history.past.length, 0);
    assert.equal(h.calls.solves, solvesBefore + 1);
  });
}

function highlightedSafes(h) {
  return h.ctx.els.boardEl.querySelectorAll(".cell.suggest-safe").map(({ dataset }) => `${dataset.r},${dataset.c}`);
}

function initialBoard() {
  const h = setup({ rows: 6, cols: 9, realSolver: true });
  h.api.logic.initGrid(h.ctx);
  h.renderCells();
  h.api.logic.solveDeterministic(h.ctx);
  h.ctx.els.autoSolveEl.checked = false;
  assert.equal(h.ctx.state.lastSuggestSafes.size, 8);
  assert.deepEqual(highlightedSafes(h), ["3,1", "4,0", "4,2", "5,1"]);
  return h;
}

function assertNoHints(h) {
  for (const key of ["lastSuggestSafes", "lastSuggestMines", "lastSuggestRecos"]) {
    assert.equal(h.ctx.state[key].size, 0, key);
  }
  for (const name of ["suggest-safe", "suggest-mine", "suggest-reco"]) {
    assert.equal(h.ctx.els.boardEl.querySelectorAll(`.cell.${name}`).length, 0, name);
  }
  for (const cell of h.ctx.els.boardEl.querySelectorAll(".cell")) {
    assert.notEqual(cell.dataset.hintMine, "1");
  }
}

for (const event of ["click", "contextmenu"]) {
  test(`cycle ${event} clears old safety results with auto solve off`, () => {
    const h = initialBoard();
    h.ctx.els.inputModeEl.value = "cycle";
    h.cell(4, 1).dispatch(event);
    assertNoHints(h);
    assert.equal(h.calls.solves, 1);
    assert.equal(h.ctx.state.history.past.length, 1);
    if (event === "click") assert.equal(h.ctx.state.grid[4][1].num, 1);
  });
}

for (const mode of ["paint", "cycle"]) {
  test(`${mode} keyboard edits clear old safety results`, () => {
    const h = initialBoard();
    h.ctx.els.inputModeEl.value = mode;
    h.cell(4, 1).dispatch("keydown", { key: "1" });
    assert.equal(h.ctx.state.grid[4][1].num, 1);
    assertNoHints(h);
  });
}

for (const button of [0, 2]) {
  test(`paint button ${button} clears hints as soon as a drag changes the board`, () => {
    const h = initialBoard();
    h.ctx.els.autoSolveEl.checked = true;
    h.ctx.state.currentTool = h.api.constants.Tool.num(1);
    h.pointer("pointerdown", { r: 4, c: 1, pointerType: "mouse", button });
    assertNoHints(h);
    assert.equal(h.calls.solves, 1);
    h.pointer("pointerup", { r: 4, c: 1, pointerType: "mouse", button });
    assert.equal(h.calls.solves, 2);
  });
}

for (const number of [1, 3]) {
  test(`editing a clue of ${number} removes recommendation or mine hints`, () => {
    const h = setup({ realSolver: true });
    h.ctx.state.grid[0][0].num = number;
    h.renderCells();
    h.api.logic.solveDeterministic(h.ctx);
    const hintClass = number === 3 ? "suggest-mine" : "suggest-reco";
    assert.ok(h.ctx.els.boardEl.querySelectorAll(`.cell.${hintClass}`).length > 0);
    h.ctx.els.autoSolveEl.checked = false;
    h.ctx.els.inputModeEl.value = "cycle";
    h.cell(0, 0).dispatch("keydown", { key: "2" });
    assertNoHints(h);
    assert.equal(h.cell().firstChild.textContent, h.api.constants.WALL_CHAR);
  });
}

test("editing a contradictory clue clears the old warning", () => {
  const h = setup({ realSolver: true });
  h.ctx.state.grid[0][0].num = 8;
  h.renderCells();
  h.api.logic.solveDeterministic(h.ctx);
  assert.equal(h.ctx.state.hasContradictionNow, true);
  assert.equal(h.ctx.els.toastEl.classList.contains("show"), true);
  h.ctx.els.autoSolveEl.checked = false;
  h.ctx.els.inputModeEl.value = "cycle";
  h.cell(0, 0).dispatch("keydown", { key: "1" });
  assert.equal(h.ctx.state.hasContradictionNow, false);
  assert.equal(h.ctx.els.toastEl.classList.contains("show"), false);
  assert.equal(h.ctx.els.boardEl.querySelectorAll(".cell.contradiction").length, 0);
});

test("auto solve replaces the old safety highlights with fresh recommendations", () => {
  const h = initialBoard();
  h.ctx.els.autoSolveEl.checked = true;
  h.ctx.els.inputModeEl.value = "cycle";
  h.cell(4, 1).dispatch("click");
  assert.equal(h.ctx.state.lastSuggestSafes.size, 0);
  assert.equal(h.ctx.els.boardEl.querySelectorAll(".cell.suggest-safe").length, 0);
  assert.equal(h.ctx.state.lastSuggestRecos.size, 4);
  assert.equal(h.ctx.els.boardEl.querySelectorAll(".cell.suggest-reco").length, 4);
  assert.equal(h.calls.solves, 2);
});

test("painting the same value keeps still-valid hints and creates no undo step", () => {
  const h = initialBoard();
  h.ctx.state.currentTool = h.api.constants.Tool.wall();
  h.pointer("pointerdown", { r: 3, c: 1, pointerType: "mouse" });
  h.pointer("pointerup", { r: 3, c: 1, pointerType: "mouse" });
  assert.equal(h.ctx.state.lastSuggestSafes.size, 8);
  assert.equal(highlightedSafes(h).length, 4);
  assert.equal(h.ctx.state.history.past.length, 0);
});

test("the probability tooltip includes a connected nonadjacent clue and the stage density", () => {
  const h = setup({ rows: 6, cols: 9, realSolver: true });
  h.ctx.state.difficulty = "beginner";
  h.ctx.state.grid[0][2] = { state: "revealed", num: 1 };
  h.renderCells();
  h.cell(1, 0).dispatch("mouseover");
  assert.equal(h.ctx.els.probTipEl.firstChild.textContent, "地雷確率：20%");
});

function openStartArea(clues, flags = []) {
  const h = initialBoard();
  const { grid } = h.ctx.state;
  for (let r = 3; r < 6; r++) for (let c = 0; c < 3; c++) grid[r][c] = { state: "revealed", num: 0 };
  for (const [r, c, num] of clues) grid[r][c] = { state: "revealed", num };
  for (const [r, c] of flags) grid[r][c] = { state: "flag", num: 0 };
  h.renderCells();
  h.api.logic.solveDeterministic(h.ctx);
  return h;
}

test("only certain cells are shown as 0% or 100%", () => {
  const h = setup();
  for (const [p, text] of [
    [0, "0%"],
    [0.0042, "1%未満"],
    [0.01, "1%"],
    [0.2, "20%"],
    [0.99, "99%"],
    [0.9958, "99%超"],
    [1, "100%"],
  ]) {
    h.ctx.solver.computeMineProbabilityForWall = () => ({ kind: "exact", p });
    h.cell().dispatch("mouseover");
    assert.equal(h.ctx.els.probTipEl.firstChild.textContent, `地雷確率：${text}`);
  }
});

test("full-component certainty is highlighted as safe instead of recommending riskier cells", () => {
  const h = openStartArea([
    [3, 0, 1],
    [3, 1, 1],
    [3, 2, 2],
    [4, 2, 2],
    [5, 2, 1],
  ]);
  assert.equal(h.ctx.state.lastSuggestSafes.has("2,2"), true);
  assert.equal(h.cell(2, 2).classList.contains("suggest-safe"), true);
  assert.equal(h.ctx.state.lastSuggestRecos.size, 0);
});

test("a safe cell behind a wall corner shows 0% on hover and is highlighted once the way is open", () => {
  const h = openStartArea(
    [
      [3, 1, 1],
      [3, 2, 2],
      [4, 2, 1],
    ],
    [
      [2, 2],
      [3, 3],
    ],
  );
  assert.equal(h.ctx.state.hasContradictionNow, false);
  assert.equal(h.ctx.state.lastSuggestSafes.has("2,3"), true, "still known to the solver");
  assert.deepEqual(highlightedSafes(h), ["2,0", "2,1", "4,3", "5,3"]);

  h.cell(2, 3).dispatch("mouseover");
  assert.equal(h.ctx.els.probTipEl.firstChild.textContent, "地雷確率：0%");
  assert.equal(h.ctx.els.probTipEl.children[1].textContent, "");

  h.ctx.els.autoSolveEl.checked = true;
  for (const [r, c] of [
    [4, 3],
    [4, 4],
    [3, 4],
    [2, 4],
  ]) {
    assert.equal(highlightedSafes(h).includes("2,3"), false);
    h.cell(r, c).dispatch("keydown", { key: "1" });
  }
  assert.equal(h.ctx.state.hasContradictionNow, false);
  assert.equal(highlightedSafes(h).includes("2,3"), true, "reached the long way round");
});

test("a start cell mistakenly painted as a wall is still highlighted as safe", () => {
  const h = openStartArea([]);
  h.ctx.els.autoSolveEl.checked = true;
  h.cell(4, 1).dispatch("keydown", { key: "w" });
  assert.equal(h.ctx.state.grid[4][1].state, "wall");
  assert.equal(highlightedSafes(h).includes("4,1"), true);
  h.cell(4, 1).dispatch("mouseover");
  assert.equal(h.ctx.els.probTipEl.children.length, 0, "a highlighted cell needs no tooltip");
});

test("safe cells around an opened area cut off from the start are not highlighted", () => {
  const h = initialBoard();
  h.ctx.state.grid[2][5] = { state: "revealed", num: 0 };
  h.renderCells();
  h.api.logic.solveDeterministic(h.ctx);
  assert.equal(h.ctx.state.lastSuggestSafes.has("2,4"), true);
  assert.deepEqual(highlightedSafes(h), ["3,1", "4,0", "4,2", "5,1"]);
});

test("an incomplete calculation shows an explanation without probability or certainty hints", () => {
  let now = 0;
  const h = setup({
    rows: 2,
    cols: 19,
    realSolver: true,
    clock: {
      now() {
        now += 26;
        return now;
      },
    },
  });
  h.ctx.state.grid[0][0] = { state: "wall", num: 0 };
  for (let c = 1; c < 19; c += 2) h.ctx.state.grid[0][c] = { state: "revealed", num: 2 };
  h.renderCells();
  h.cell(1, 0).dispatch("mouseover");
  assert.equal(h.ctx.els.probTipEl.firstChild.textContent, "地雷確率：算出できません");
  assert.equal(h.ctx.els.probTipEl.children[1].textContent.includes("計算を完了できませんでした"), true);
  h.api.logic.solveDeterministic(h.ctx);
  assertNoHints(h);
});

function toolSetup(options) {
  const h = setup(options);
  for (const name of ["renderTools", "updateCurrentToolPill"]) h.api.view[name] = () => {};
  h.ctx.state.toolCursorIndex = h.api.constants.TOOL_DEFS.findIndex((def) => def.id === "flag");
  h.ctx.state.difficulty = "beginner";
  return h;
}

function focusControl(h, el, tagName, type) {
  el.tagName = tagName;
  if (type) el.type = type;
  el.blur = () => {
    if (h.document.activeElement === el) h.document.activeElement = h.document.body;
  };
  h.document.activeElement = el;
}

for (const button of [0, 2]) {
  test(`paint button ${button} on the board releases focus left on the difficulty select`, () => {
    const h = toolSetup();
    focusControl(h, h.ctx.els.difficultyEl, "SELECT");
    h.pointer("pointerdown", { pointerType: "mouse", button });
    assert.notEqual(h.document.activeElement, h.ctx.els.difficultyEl);
    h.pointer("pointerup", { pointerType: "mouse", button });
    h.document.dispatch("keydown", { key: "ArrowDown" });
    assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 5 });
  });
}

test("painting releases focus left on another cell so number keys switch tools", () => {
  const h = toolSetup();
  focusControl(h, h.cell(1, 2), "DIV");
  h.pointer("pointerdown", { pointerType: "mouse" });
  h.pointer("pointerup", { pointerType: "mouse" });
  assert.equal(h.document.activeElement, h.document.body);
  h.document.dispatch("keydown", { key: "2" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 2 });
  assert.equal(h.cellState(1, 2), "wall");
});

test("changing the input mode releases focus so number keys switch tools", () => {
  const h = toolSetup();
  const select = h.ctx.els.inputModeEl;
  for (const name of ["updateHistoryButtonLabels", "renderOpsInfo"]) h.api.view[name] = () => {};
  focusControl(h, select, "SELECT");
  select.value = "paint";
  select.dispatch("change");
  assert.equal(h.document.activeElement, h.document.body, "the select should not keep focus");
  h.document.dispatch("keydown", { key: "2" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 2 });
});

test("a difficulty change can be undone and redone with the board intact", () => {
  const h = toolSetup({ rows: 6, cols: 9 });
  const select = h.ctx.els.difficultyEl;
  select.value = "beginner";
  focusControl(h, select, "SELECT");
  h.pointer("pointerdown", { pointerType: "mouse" });
  h.pointer("pointerup", { pointerType: "mouse" });
  assert.equal(h.cellState(), "flag");

  focusControl(h, select, "SELECT");
  select.value = "intermediate";
  select.dispatch("change");
  assert.equal(h.document.activeElement, h.document.body, "the select should not keep focus");
  assert.deepEqual([h.ctx.state.rows, h.ctx.state.cols], [9, 13]);
  assert.equal(h.ctx.state.history.past.length, 2);

  h.document.dispatch("keydown", { key: "z", ctrlKey: true });
  assert.equal(select.value, "beginner");
  assert.deepEqual([h.ctx.state.rows, h.ctx.state.cols], [6, 9]);
  assert.equal(h.cellState(), "flag");

  h.document.dispatch("keydown", { key: "y", ctrlKey: true });
  assert.equal(select.value, "intermediate");
  assert.deepEqual([h.ctx.state.rows, h.ctx.state.cols], [9, 13]);
});

test("shortcuts keep working while the auto-solve checkbox has focus", () => {
  const h = toolSetup();
  h.pointer("pointerdown", { pointerType: "mouse" });
  h.pointer("pointerup", { pointerType: "mouse" });
  focusControl(h, h.ctx.els.autoSolveEl, "INPUT", "checkbox");
  h.document.dispatch("keydown", { key: "2" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 2 });
  h.document.dispatch("keydown", { key: "z", ctrlKey: true });
  assert.equal(h.cellState(), "wall");
});

test("shortcuts stay disabled while a select has focus", () => {
  const h = toolSetup();
  focusControl(h, h.ctx.els.inputModeEl, "SELECT");
  h.document.dispatch("keydown", { key: "2" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
});

test("the S key selects the stairs tool in paint mode and painting is undoable", () => {
  const h = toolSetup();
  h.document.dispatch("keydown", { key: "s" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "stairs" });
  h.pointer("pointerdown", { pointerType: "mouse" });
  h.pointer("pointerup", { pointerType: "mouse" });
  assert.equal(h.cellState(), "stairs");
  assert.equal(h.cell().firstChild.textContent, h.api.constants.STAIRS_CHAR);
  h.api.logic.undo(h.ctx);
  assert.equal(h.cellState(), "wall");
});

function pressOnCell(cell, values) {
  let prevented = false;
  cell.dispatch("keydown", {
    ...values,
    preventDefault() {
      prevented = true;
    },
  });
  return prevented;
}

const browserCombos = [
  { key: "f", ctrlKey: true },
  { key: "0", ctrlKey: true },
  { key: "s", ctrlKey: true },
  { key: "1", ctrlKey: true },
  { key: "f", metaKey: true },
  { key: "w", altKey: true },
];
for (const mode of ["paint", "cycle"]) {
  test(`${mode} mode leaves Ctrl / Cmd / Alt key combos to the browser`, () => {
    const h = toolSetup();
    h.ctx.els.inputModeEl.value = mode;
    for (const combo of browserCombos) {
      assert.equal(pressOnCell(h.cell(), combo), false, JSON.stringify(combo));
      assert.equal(pressOnCell(h.document.body, combo), false, JSON.stringify(combo));
    }
    assert.equal(h.cellState(), "wall");
    assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
    assert.equal(h.ctx.state.history.past.length, 0);
  });
}

test("arrow keys with Alt or Ctrl do not move the tool cursor", () => {
  const h = toolSetup();
  const before = h.ctx.state.toolCursorIndex;
  for (const combo of [
    { key: "ArrowLeft", altKey: true },
    { key: "ArrowDown", ctrlKey: true },
  ]) {
    assert.equal(pressOnCell(h.document.body, combo), false, JSON.stringify(combo));
  }
  assert.equal(h.ctx.state.toolCursorIndex, before);
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
});

test("Shift shortcuts and Ctrl+Z still work while a cell has focus", () => {
  const h = toolSetup();
  h.ctx.els.inputModeEl.value = "cycle";
  assert.equal(pressOnCell(h.cell(0, 0), { key: "?", shiftKey: true }), true);
  assert.equal(h.cellState(0, 0), "wall");
  assert.equal(pressOnCell(h.cell(0, 0), { key: "F", shiftKey: true }), true);
  assert.equal(h.cellState(0, 0), "flag");
  assert.equal(pressOnCell(h.cell(0, 0), { key: "z", ctrlKey: true }), true);
  assert.equal(h.cellState(0, 0), "wall");
  assert.equal(pressOnCell(h.cell(0, 0), { key: "y", ctrlKey: true }), true);
  assert.equal(h.cellState(0, 0), "flag");
});

test("a number key on a focused cell edits that cell and leaves the selected tool alone", () => {
  const h = toolSetup();
  assert.equal(pressOnCell(h.cell(), { key: "2" }), true);
  assert.deepEqual({ ...h.ctx.state.grid[0][1] }, { state: "revealed", num: 2 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" }, "the key does not also switch the tool");
});

test("cell keys and tool shortcuts share one key table", () => {
  const T = setup().api.constants.Tool;
  const table = [
    ...Array.from({ length: 9 }, (_, n) => [String(n), T.num(n), { state: "revealed", num: n }]),
    ["f", T.flag(), { state: "flag", num: 0 }],
    ["F", T.flag(), { state: "flag", num: 0 }],
    ["w", T.wall(), { state: "wall", num: 0 }],
    ["?", T.wall(), { state: "wall", num: 0 }],
    ["s", T.stairs(), { state: "stairs", num: 0 }],
  ];
  for (const [key, tool, cellState] of table) {
    const h = toolSetup();
    h.ctx.state.grid[0][1] = { state: "revealed", num: 7 };
    h.ctx.state.currentTool = T.num(7);
    h.document.dispatch("keydown", { key });
    assert.deepEqual({ ...h.ctx.state.currentTool }, { ...tool }, `tool for ${key}`);
    assert.equal(pressOnCell(h.cell(), { key }), true, `cell key ${key}`);
    assert.deepEqual({ ...h.ctx.state.grid[0][1] }, cellState, `cell for ${key}`);
  }
  for (const key of ["9", "x", "Enter", "F1"]) {
    const h = toolSetup();
    h.document.dispatch("keydown", { key });
    assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" }, `tool for ${key}`);
    assert.equal(pressOnCell(h.cell(), { key }), false, `cell key ${key}`);
    assert.equal(h.cellState(), "wall", `cell for ${key}`);
  }
});

test("cells replaced by a new render respond without being bound again", () => {
  const h = setup();
  h.ctx.els.inputModeEl.value = "cycle";
  const before = h.cell();
  h.rebuildCells();
  assert.notEqual(h.cell(), before);
  h.cell().firstChild.dispatch("click");
  assert.equal(h.cellState(), "flag", "a click on the icon inside the cell counts");
  h.cell().dispatch("contextmenu");
  assert.equal(h.cellState(), "wall");
  h.cell().dispatch("keydown", { key: "3" });
  assert.deepEqual({ ...h.ctx.state.grid[0][1] }, { state: "revealed", num: 3 });
  assert.equal(h.ctx.state.history.past.length, 3);
});

test("hovering shows a cell's probability once, and leaving the cell hides it", () => {
  const h = setup();
  h.renderCells();
  const cell = h.cell();
  const icon = cell.firstChild;
  const tip = h.ctx.els.probTipEl;
  cell.dispatch("mouseover", { relatedTarget: h.ctx.els.boardEl });
  assert.equal(h.calls.tips, 1);
  cell.dispatch("mouseout", { relatedTarget: icon });
  icon.dispatch("mouseover", { relatedTarget: cell });
  assert.equal(h.calls.tips, 1, "moving onto the icon stays inside the cell");
  assert.equal(tip.classList.contains("show"), true);
  icon.dispatch("mouseout", { relatedTarget: h.cell(1, 1) });
  assert.equal(tip.classList.contains("show"), false);
});

test("cycle mode: a long press shows the probability, and the tap that ends it edits nothing", () => {
  const h = setup();
  h.ctx.els.inputModeEl.value = "cycle";
  h.pointer("pointerdown");
  h.advance(450);
  assert.equal(h.calls.tips, 1);
  h.pointer("pointerup");
  h.cell().dispatch("click");
  assert.equal(h.cellState(), "wall");
  assert.equal(h.ctx.state.history.past.length, 0);

  h.pointer("pointerdown");
  h.pointer("pointermove", { clientX: 50 });
  h.advance(450);
  assert.equal(h.calls.tips, 1, "moving 10px cancels the long press");
  h.pointer("pointerup", { clientX: 50 });
  h.cell().dispatch("click");
  assert.equal(h.cellState(), "flag", "so the tap cycles the cell");
  assert.equal(h.timers.size, 0);
});

test("cycle mode: a tap still edits the cell after a long press that slid off it", () => {
  const h = setup();
  h.ctx.els.inputModeEl.value = "cycle";
  h.pointer("pointerdown");
  h.advance(450);
  assert.equal(h.calls.tips, 1);
  h.pointer("pointerup", { c: 2, clientX: 74 });
  assert.equal(h.cellState(), "wall");

  h.pointer("pointerdown");
  h.advance(80);
  h.pointer("pointerup");
  h.cell().dispatch("click");
  assert.equal(h.cellState(), "flag");
});

test("the solve button is disabled while auto solve is on", () => {
  const h = setup();
  const { btnSolve, autoSolveEl } = h.ctx.els;
  assert.equal(btnSolve.disabled, true);
  assert.ok(btnSolve.title.includes("自動推論"));

  autoSolveEl.checked = false;
  autoSolveEl.dispatch("change");
  assert.equal(btnSolve.disabled, false);
  assert.equal(btnSolve.title, "");
  btnSolve.dispatch("click");
  assert.equal(h.calls.solves, 1);

  autoSolveEl.checked = true;
  autoSolveEl.dispatch("change");
  assert.equal(btnSolve.disabled, true);
  assert.equal(h.calls.solves, 2, "turning it on solves right away");
});

test("cycle mode passes through stairs between 8 and wall in both directions", () => {
  const h = setup();
  h.ctx.els.inputModeEl.value = "cycle";
  h.ctx.els.autoSolveEl.checked = false;
  h.ctx.state.grid[0][1] = { state: "revealed", num: 8 };
  h.cell().dispatch("click");
  assert.equal(h.cellState(), "stairs");
  h.cell().dispatch("click");
  assert.equal(h.cellState(), "wall");
  h.cell().dispatch("contextmenu");
  assert.equal(h.cellState(), "stairs");
  h.cell().dispatch("contextmenu");
  assert.deepEqual({ ...h.ctx.state.grid[0][1] }, { state: "revealed", num: 8 });
});

for (const [difficulty, rows, cols, coord] of [
  ["beginner", 6, 9, "五-8"],
  ["intermediate", 9, 13, "八-12"],
  ["advanced", 12, 19, "十一-18"],
]) {
  test(`${difficulty}: the stairs start point-symmetric to the start cell at ${coord}`, () => {
    const h = setup({ rows, cols });
    h.api.logic.initGrid(h.ctx);
    const stairs = [];
    h.ctx.state.grid.forEach((row, r) =>
      row.forEach((st, c) => {
        if (st.state === "stairs") stairs.push([r, c]);
      }),
    );
    assert.equal(stairs.length, 1);
    assert.equal(h.api.utils.cellCoord(stairs[0][0], stairs[0][1], rows), coord);
  });
}

test("the default stairs mark no neighbors as safe and can be moved by the user", () => {
  const h = initialBoard();
  assert.equal(h.ctx.state.grid[1][7].state, "stairs");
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
    assert.equal(h.ctx.state.lastSuggestSafes.has(`${r},${c}`), false, `(${r},${c})`);
    assert.equal(h.ctx.state.lastSuggestMines.has(`${r},${c}`), false, `(${r},${c})`);
  }

  h.cell(1, 7).dispatch("keydown", { key: "w" });
  h.cell(0, 4).dispatch("keydown", { key: "s" });
  assert.equal(h.ctx.state.grid[1][7].state, "wall");
  assert.equal(h.ctx.state.grid[0][4].state, "stairs");
  h.api.logic.solveDeterministic(h.ctx);
  assert.equal(h.ctx.state.lastSuggestSafes.size, 8, "only the start cell's neighbors are safe");
  h.api.logic.undo(h.ctx);
  h.api.logic.undo(h.ctx);
  assert.equal(h.ctx.state.grid[1][7].state, "stairs");
  assert.equal(h.ctx.state.grid[0][4].state, "wall");
});

test("the stairs button sits to the left of the wall button", () => {
  const h = setup();
  assert.deepEqual(
    Array.from(h.api.constants.TOOL_DEFS.slice(0, 3), (def) => def.id),
    ["stairs", "wall", "flag"],
  );
});

test("the S key on a cell places nothing while the board already has stairs", () => {
  const h = initialBoard();
  const before = h.ctx.state.history.past.length;
  h.cell(0, 4).dispatch("keydown", { key: "s" });
  assert.equal(h.ctx.state.grid[0][4].state, "wall");
  assert.equal(h.ctx.state.grid[1][7].state, "stairs");
  assert.equal(h.ctx.state.history.past.length, before);
});

const stairsButton = (h) => h.ctx.els.toolGridEl.children[0];

test("the stairs button is disabled while stairs exist and comes back once they are cleared", () => {
  const h = initialBoard();
  h.api.logic.initGrid(h.ctx);
  h.ctx.state.currentTool = h.api.constants.Tool.flag();
  assert.equal(stairsButton(h).classList.contains("disabled"), true);
  h.ctx.els.inputModeEl.value = "cycle";
  stairsButton(h).dispatch("click");
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
  assert.equal(h.ctx.els.inputModeEl.value, "cycle", "a disabled button does not switch the mode");

  h.cell(1, 7).dispatch("keydown", { key: "w" });
  assert.equal(stairsButton(h).classList.contains("disabled"), false);
  h.ctx.els.inputModeEl.value = "paint";
  h.document.dispatch("keydown", { key: "s" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "stairs" });
});

test("the global S key does not pick the stairs tool while stairs exist", () => {
  const h = toolSetup();
  h.ctx.state.grid[1][2] = { state: "stairs", num: 0 };
  h.document.dispatch("keydown", { key: "s" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
});

test("the wheel and arrow keys skip the stairs tool while stairs exist", () => {
  const h = toolSetup();
  h.ctx.state.grid[1][2] = { state: "stairs", num: 0 };
  const board = h.ctx.els.boardScrollerEl;
  wheel(board, { deltaY: -100, timeStamp: 0 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "wall" });
  wheel(board, { deltaY: -100, timeStamp: 400 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 8 }, "wheel wraps past the stairs");
  wheel(board, { deltaY: 100, timeStamp: 800 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "wall" }, "and skips it going forward too");

  h.document.dispatch("keydown", { key: "ArrowLeft" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 2 }, "ArrowLeft wraps past the stairs");
  h.document.dispatch("keydown", { key: "ArrowRight" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "wall" });
  h.api.logic.setCurrentTool(h.ctx, h.api.constants.Tool.num(3));
  h.document.dispatch("keydown", { key: "ArrowUp" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 3 }, "no other tool above, so it stays");
});

test("the stairs tool steps aside when undo brings stairs back", () => {
  const h = initialBoard();
  h.cell(1, 7).dispatch("keydown", { key: "w" });
  h.document.dispatch("keydown", { key: "s" });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "stairs" });
  h.api.logic.undo(h.ctx);
  assert.equal(h.ctx.state.grid[1][7].state, "stairs");
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "wall" });
});

test("cycling skips stairs while the board has one, so the real stairs survive", () => {
  const h = initialBoard();
  h.ctx.els.inputModeEl.value = "cycle";
  h.ctx.state.grid[3][4] = { state: "revealed", num: 8 };
  h.cell(3, 4).dispatch("click");
  assert.equal(h.ctx.state.grid[3][4].state, "wall", "8 -> wall when stairs exist elsewhere");
  h.cell(3, 4).dispatch("contextmenu");
  assert.deepEqual({ ...h.ctx.state.grid[3][4] }, { state: "revealed", num: 8 }, "wall -> 8 likewise");
  assert.equal(h.ctx.state.grid[1][7].state, "stairs");
});

test("cycling reaches stairs once the old stairs is cleared", () => {
  const h = initialBoard();
  h.ctx.els.inputModeEl.value = "cycle";
  h.cell(1, 7).dispatch("click");
  assert.equal(h.ctx.state.grid[1][7].state, "wall");
  h.ctx.state.grid[0][2] = { state: "revealed", num: 8 };
  h.cell(0, 2).dispatch("click");
  assert.equal(h.ctx.state.grid[0][2].state, "stairs");
  h.cell(0, 6).dispatch("contextmenu");
  assert.deepEqual({ ...h.ctx.state.grid[0][6] }, { state: "revealed", num: 8 });
  h.cell(0, 2).dispatch("contextmenu");
  h.cell(5, 8).dispatch("contextmenu");
  assert.equal(h.ctx.state.grid[5][8].state, "stairs");
});

test("dragging the stairs tool places one stairs where the drag starts, then the tool steps aside", () => {
  const h = initialBoard();
  h.cell(1, 7).dispatch("keydown", { key: "w" });
  h.api.logic.setCurrentTool(h.ctx, h.api.constants.Tool.stairs());
  const before = h.ctx.state.history.past.length;
  h.pointer("pointerdown", { r: 0, c: 1, pointerType: "mouse" });
  h.pointer("pointermove", { r: 0, c: 2, pointerType: "mouse" });
  h.pointer("pointermove", { r: 0, c: 3, pointerType: "mouse" });
  h.pointer("pointerup", { r: 0, c: 3, pointerType: "mouse" });
  const stairs = [];
  h.ctx.state.grid.forEach((row, r) =>
    row.forEach((st, c) => {
      if (st.state === "stairs") stairs.push(`${r},${c}`);
    }),
  );
  assert.deepEqual(stairs, ["0,1"]);
  assert.equal(h.ctx.state.grid[0][2].state, "wall");
  assert.equal(h.ctx.state.history.past.length, before + 1);
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "wall" });
});

function toastLines(h) {
  const list = h.ctx.els.toastEl.children.find((child) => child.classList.contains("toastList"));
  return list ? list.children.map((li) => li.textContent) : [];
}

test("jointly impossible clues are explained through the pair that rules itself out", () => {
  const h = initialBoard();
  h.ctx.state.grid[0][1] = { state: "revealed", num: 1 };
  h.ctx.state.grid[1][1] = { state: "revealed", num: 5 };
  h.renderCells();
  assert.equal(h.api.solver.validateContradictions(h.ctx.state.grid, 6, 9).length, 0, "each clue alone is fine");

  h.api.logic.solveDeterministic(h.ctx);
  assert.equal(h.ctx.state.hasContradictionNow, true);
  assert.equal(h.ctx.els.toastEl.classList.contains("show"), true);
  assert.equal(h.cell(0, 1).classList.contains("contradiction"), true);
  assert.equal(h.cell(1, 1).classList.contains("contradiction"), true);
  assert.equal(h.ctx.state.lastSuggestRecos.size, 0);
  assert.deepEqual(toastLines(h), [
    "六-2 の「1」と 五-2 の「5」の周りで共通する壁 4 マスには、六-2 から見ると地雷は多くても 1 個、" +
      "五-2 から見ると少なくとも 2 個必要で、両立しません。",
  ]);

  h.cell(0, 0).dispatch("mouseover");
  assert.equal(h.ctx.els.probTipEl.children.length, 0, "no probability while the board is contradictory");
});

test("fixing the typo clears the joint warning and solving resumes", () => {
  const h = initialBoard();
  h.ctx.state.grid[0][1] = { state: "revealed", num: 1 };
  h.ctx.state.grid[1][1] = { state: "revealed", num: 5 };
  h.renderCells();
  h.api.logic.solveDeterministic(h.ctx);
  assert.equal(h.ctx.state.hasContradictionNow, true);

  h.ctx.els.autoSolveEl.checked = true;
  h.cell(1, 1).dispatch("keydown", { key: "4" });
  assert.equal(h.ctx.state.hasContradictionNow, false);
  assert.equal(h.ctx.els.toastEl.classList.contains("show"), false);
  assert.equal(h.ctx.els.boardEl.querySelectorAll(".cell.contradiction").length, 0);
  assert.ok(h.ctx.state.lastSuggestSafes.size > 0, "safe cells are deduced again");
});

function contradictionOn(edit) {
  const h = initialBoard();
  edit(h.ctx.state.grid);
  h.renderCells();
  h.api.logic.solveDeterministic(h.ctx);
  const framed = h.ctx.els.boardEl
    .querySelectorAll(".cell.contradiction")
    .map((el) => h.api.utils.cellCoord(Number(el.dataset.r), Number(el.dataset.c), 6));
  const texts = h.ctx.els.toastEl.children.map((child) => child.textContent);
  return { h, lines: toastLines(h), framed, texts };
}

test("too many flags around a clue counts only the player's flags", () => {
  const { lines, framed, texts } = contradictionOn((g) => {
    g[0][1] = { state: "revealed", num: 1 };
    g[0][0] = { state: "flag", num: 0 };
    g[0][2] = { state: "flag", num: 0 };
  });
  assert.deepEqual(lines, ["六-2 の「1」の周りに地雷が 2 個あり、多すぎます。"]);
  assert.deepEqual(framed, ["六-2"]);
  assert.equal(texts.includes("入力に矛盾があります"), true);
  assert.equal(
    texts.some((t) => t && t.startsWith("赤枠の数字とその周りを確認してください。")),
    true,
  );
});

test("a number larger than its walls allow says how many walls there are", () => {
  assert.deepEqual(
    contradictionOn((g) => {
      g[0][0] = { state: "revealed", num: 8 };
    }).lines,
    ["六-1 の「8」の周りには、地雷を置ける壁が 3 マスしかありません。"],
  );
  assert.deepEqual(
    contradictionOn((g) => {
      g[0][0] = { state: "revealed", num: 8 };
      g[0][1] = { state: "flag", num: 0 };
    }).lines,
    ["六-1 の「8」の周りには、地雷が 1 個と、地雷を置ける壁が 2 マスしかなく、合わせても 3 個にしかなりません。"],
  );
});

test("a contradiction reached by deduction names and frames the clue it came from", () => {
  const { h, lines, framed } = contradictionOn((g) => {
    g[0][0] = { state: "revealed", num: 3 };
    g[0][2] = { state: "revealed", num: 1 };
  });
  assert.deepEqual(lines, [
    "六-1 の「3」から 六-2・五-2 が地雷確定になりますが、そうすると 六-3 の「1」の周りの地雷が 2 個になり、合いません。",
  ]);
  assert.deepEqual(framed, ["六-1", "六-3"]);
  assert.equal(h.ctx.state.grid.flat().filter((st) => st.state === "flag").length, 0, "no flags were placed");
});

test("a deduced safe cell that leaves too few walls is explained the same way", () => {
  const { lines, framed } = contradictionOn((g) => {
    g[0][0] = { state: "revealed", num: 0 };
    g[0][2] = { state: "revealed", num: 4 };
  });
  assert.deepEqual(lines, [
    "六-1 の無地（0）から 六-2・五-2 が安全確定になりますが、そうすると 六-3 の「4」の周りの地雷は多くても 3 個になり、足りません。",
  ]);
  assert.deepEqual(framed, ["六-1", "六-3"]);
});

test("a contradiction that needs three clues lists every clue of the region", () => {
  const h = setup({ rows: 4, cols: 5, realSolver: true });
  const g = Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => ({ state: "wall", num: 0 })));
  for (const [r, c, num] of [
    [1, 1, 1],
    [1, 2, 3],
    [1, 4, 1],
    [2, 2, 3],
  ])
    g[r][c] = { state: "revealed", num };
  h.ctx.state.grid = g;
  h.renderCells();
  h.api.logic.solveDeterministic(h.ctx);
  assert.deepEqual(toastLines(h), [
    "三-2・三-3・三-5・二-3 の数字をすべて満たす地雷の置き方がありません。どれかの数字が間違っている可能性があります。",
  ]);
  const framed = h.ctx.els.boardEl
    .querySelectorAll(".cell.contradiction")
    .map((el) => h.api.utils.cellCoord(Number(el.dataset.r), Number(el.dataset.c), 4));
  assert.deepEqual(framed, ["三-2", "三-3", "三-5", "二-3"]);
});

test("a joint contradiction also lists the clue whose deduction it relies on", () => {
  const h = setup({ rows: 4, cols: 5, realSolver: true });
  const g = Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => ({ state: "wall", num: 0 })));
  for (const [r, c, num] of [
    [0, 4, 1],
    [1, 0, 0],
    [1, 3, 1],
    [3, 2, 3],
  ])
    g[r][c] = { state: "revealed", num };
  h.ctx.state.grid = g;
  h.renderCells();
  h.api.logic.solveDeterministic(h.ctx);
  assert.equal(h.ctx.state.hasContradictionNow, true);
  assert.deepEqual(toastLines(h), [
    "四-5・三-1・三-4・一-3 の数字をすべて満たす地雷の置き方がありません。どれかの数字が間違っている可能性があります。",
  ]);
  const framed = h.ctx.els.boardEl
    .querySelectorAll(".cell.contradiction")
    .map((el) => h.api.utils.cellCoord(Number(el.dataset.r), Number(el.dataset.c), 4));
  assert.deepEqual(framed, ["四-5", "三-1", "三-4", "一-3"]);
});

test("a deduced bomb count adds the bombs the player entered and never says 旗", () => {
  const { lines } = contradictionOn((g) => {
    g[0][0] = { state: "revealed", num: 3 };
    g[0][2] = { state: "revealed", num: 1 };
    g[0][3] = { state: "flag", num: 0 };
  });
  assert.deepEqual(lines, [
    "六-1 の「3」から 六-2・五-2 が地雷確定になりますが、そうすると 六-3 の「1」の周りの地雷が、入力した地雷 1 個と合わせて 3 個になり、合いません。",
  ]);
  assert.equal(
    lines.some((line) => line.includes("旗")),
    false,
  );
});

function wheel(el, values) {
  let prevented = false;
  el.dispatch("wheel", {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    timeStamp: 0,
    ...values,
    preventDefault() {
      prevented = true;
    },
  });
  return prevented;
}

test("the wheel outside the board scrolls the page and keeps the tool", () => {
  const h = toolSetup();
  for (const el of [h.document, h.document.body, h.ctx.els.toastEl]) {
    assert.equal(wheel(el, { deltaY: 100 }), false);
  }
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
});

test("one mouse notch on the board switches one tool and blocks the scroll", () => {
  const h = toolSetup();
  const board = h.ctx.els.boardScrollerEl;
  assert.equal(wheel(board, { deltaY: 100 }), true);
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 0 });
  assert.equal(wheel(board, { deltaY: -100, timeStamp: 400 }), true);
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
});

test("small trackpad deltas add up before the tool switches", () => {
  const h = toolSetup();
  const board = h.ctx.els.boardScrollerEl;
  for (let i = 0; i < 4; i++) wheel(board, { deltaY: 10, timeStamp: i * 16 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
  wheel(board, { deltaY: 10, timeStamp: 64 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 0 });
  for (let i = 5; i < 10; i++) wheel(board, { deltaY: 10, timeStamp: i * 16 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 1 });
});

test("turning back or pausing starts the count again", () => {
  const h = toolSetup();
  const board = h.ctx.els.boardScrollerEl;
  wheel(board, { deltaY: 40, timeStamp: 0 });
  wheel(board, { deltaY: -10, timeStamp: 16 });
  wheel(board, { deltaY: 30, timeStamp: 32 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" }, "direction change resets");
  wheel(board, { deltaY: 40, timeStamp: 400 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" }, "a pause resets");
  wheel(board, { deltaY: -40, timeStamp: 416 });
  wheel(board, { deltaY: -40, timeStamp: 432 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "wall" });
});

test("line-based wheel deltas count as one notch for three lines", () => {
  const h = toolSetup();
  const board = h.ctx.els.boardScrollerEl;
  wheel(board, { deltaY: 3, deltaMode: 1 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 0 });
  wheel(board, { deltaY: 1, deltaMode: 2, timeStamp: 400 });
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "num", num: 1 });
});

test("Ctrl+wheel and cycle mode leave the wheel to the browser", () => {
  const h = toolSetup();
  const board = h.ctx.els.boardScrollerEl;
  assert.equal(wheel(board, { deltaY: 100, ctrlKey: true }), false);
  assert.equal(wheel(board, { deltaY: 100, metaKey: true }), false);
  h.ctx.els.inputModeEl.value = "cycle";
  assert.equal(wheel(board, { deltaY: 100, timeStamp: 400 }), false);
  assert.deepEqual({ ...h.ctx.state.currentTool }, { kind: "flag" });
});

function arrowWalk(cols, start, keys, { stairs = false } = {}) {
  const h = toolSetup();
  h.api.view.toolGridColumns = () => cols;
  if (stairs) h.ctx.state.grid[1][2] = { state: "stairs", num: 0 };
  h.api.logic.setCurrentTool(h.ctx, start);
  return keys.map((key) => {
    h.document.dispatch("keydown", { key });
    return h.api.constants.TOOL_DEFS[h.ctx.state.toolCursorIndex].id;
  });
}

test("arrow keys follow a 5-column tool grid with three rows", () => {
  const T = setup().api.constants.Tool;
  assert.deepEqual(arrowWalk(5, T.num(3), ["ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown"]), [
    "wall",
    "n3",
    "n8",
    "wall",
  ]);
  assert.deepEqual(arrowWalk(5, T.num(8), ["ArrowRight", "ArrowRight", "ArrowLeft"]), ["n7", "n8", "n7"]);
  assert.deepEqual(
    arrowWalk(5, T.num(6), ["ArrowDown", "ArrowUp"]),
    ["n8", "n3"],
    "a short last row clamps the column",
  );
});

test("arrow keys follow 4- and 3-column tool grids", () => {
  const T = setup().api.constants.Tool;
  assert.deepEqual(arrowWalk(4, T.num(0), ["ArrowDown", "ArrowDown", "ArrowDown"]), ["n4", "n8", "n0"]);
  assert.deepEqual(arrowWalk(3, T.wall(), ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown"]), [
    "n1",
    "n4",
    "n7",
    "wall",
  ]);
  assert.deepEqual(arrowWalk(3, T.num(2), ["ArrowRight", "ArrowLeft", "ArrowLeft"]), ["n0", "n2", "n1"]);
});

test("arrow keys skip the stairs tool in any grid width", () => {
  const T = setup().api.constants.Tool;
  assert.deepEqual(arrowWalk(3, T.num(0), ["ArrowUp", "ArrowDown"], { stairs: true }), ["n6", "n0"]);
  assert.deepEqual(arrowWalk(3, T.wall(), ["ArrowLeft"], { stairs: true }), ["flag"]);
  assert.deepEqual(arrowWalk(5, T.num(2), ["ArrowUp", "ArrowUp"], { stairs: true }), ["n7", "n2"]);
  assert.deepEqual(arrowWalk(3, T.num(0), ["ArrowUp"]), ["stairs"], "without stairs on the board it is reachable");
});

test("the tool grid width is counted from the buttons in the first row", () => {
  const h = setup();
  const grid = h.ctx.els.toolGridEl;
  const layout = (cols, width = 40) => {
    grid.children = Array.from({ length: 12 }, (_, i) => ({
      getBoundingClientRect: () => ({ top: 10 + Math.floor(i / cols) * 48, width }),
    }));
  };
  for (const cols of [3, 4, 5, 6]) {
    layout(cols);
    assert.equal(h.api.view.toolGridColumns(h.ctx), cols);
  }
  layout(5, 0);
  assert.equal(h.api.view.toolGridColumns(h.ctx), 6, "a hidden grid falls back to the default");
  grid.children = [];
  assert.equal(h.api.view.toolGridColumns(h.ctx), 6);
});
