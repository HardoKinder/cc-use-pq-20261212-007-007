import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { encodeFrame, consume } from "../src/stream/framing.js";
import { openProgram } from "../src/program/intake.js";
import { streamFiles, verifySourceLocations } from "../src/program/files.js";
import { overlappingDisplays } from "../src/signs/explain.js";
import { boardConflicts, reconcileBoards } from "../src/signs/reconcile.js";
import { parseRecord, recordKey } from "../src/program/events.js";
import { area } from "../examples/fixtures.js";

const route = { kind: "route" as const, area, revision: 1, name: "山脊艺术站", stops: ["ridge", "lake", "temp-hall"] };
const board = { kind: "board" as const, area, revision: 1, board: "plaque-ridge", stop: "ridge" };
const event = (display: string, stop: string, start: number, end: number, boardCode?: string) => ({
  kind: "event" as const, area, routeRevision: 1, revision: 1, display, stop, start, end,
  ...(boardCode ? { board: boardCode } : {}),
});
const layout = (values: readonly unknown[]) => Buffer.concat(values.map(encodeFrame));
const chunks = (raw: Uint8Array, size: number) => {
  const out: Uint8Array[] = [];
  for (let i = 0; i < raw.length; i += size) {
    out.push(raw.subarray(i, i + size));
  }
  return out;
};
const programOf = (records: readonly unknown[], size?: number) =>
  openProgram([{ id: "route", data: consume("route", size ? chunks(layout(records), size) : [layout(records)]) }]);

test("renamed temporary registration sharing the actual board is caught while exact adjacency is a handoff", () => {
  const oldShow = event("old-show", "ridge", 40, 90, "plaque-ridge");
  const relay = event("night-relay", "ridge", 90, 120, "plaque-ridge");
  // New short name; its registration names a different nominal stop, but the
  // event carries the same physical board code as the old session.
  const popUp = event("pop-up", "temp-hall", 50, 80, "plaque-ridge");
  const data = programOf([route, board, oldShow, relay, popUp]);

  const view = reconcileBoards(data, area, 1, 10, 120, 200);
  assert.equal(view.collisions, 1);
  assert.deepEqual(
    view.results.map(row => [row.board, row.stop, row.left, row.right, row.from, row.to]),
    [["plaque-ridge", "ridge", "old-show", "pop-up", 50, 80]],
  );
  assert.equal(view.results[0].kind, "overlap");
  assert.match(view.results[0].reason, /same physical board/);

  // The exactly touching old/relay pair is a legal relay, never a collision.
  assert.equal(view.handoffCount, 1);
  assert.deepEqual(
    view.handoffs.map(row => [row.board, row.stop, row.left, row.right, row.at]),
    [["plaque-ridge", "ridge", "old-show", "night-relay", 90]],
  );
  assert.equal(view.handoffs[0].kind, "handoff");

  // The registration stop disagreeing with the board position is explained,
  // but the record itself is confirmable (so the unconfirmed bucket stays empty).
  assert.equal(view.unconfirmedCount, 0);
  assert.equal(view.mismatchCount, 1);
  assert.deepEqual(view.mismatches.map(row => [row.display, row.registeredStop, row.boardStop]),
    [["pop-up", "temp-hall", "ridge"]]);

  const conflictSegment = view.segments.find(row => row.status === "conflict" && row.from === 50 && row.to === 80);
  assert.ok(conflictSegment);
  assert.deepEqual(conflictSegment!.displays, ["old-show", "pop-up"]);
  assert.match(conflictSegment!.reason, /share board/);

  // The legacy entry point keeps the original contract and the same totals.
  const legacy = overlappingDisplays(data, area, 1, 10, 120, 200);
  assert.equal(legacy.collisions, 1);
  assert.equal(legacy.omitted, 0);
  assert.equal(legacy.handoffCount, 1);
  assert.equal(boardConflicts(data, area, 1, 10, 120, 200).collisions, 1);
});

test("the same story without a stop mismatch stays fully confirmed", () => {
  const data = programOf([route, board,
    event("old-show", "ridge", 40, 90, "plaque-ridge"),
    event("pop-up", "ridge", 55, 70, "plaque-ridge")]);
  const view = reconcileBoards(data, area, 1, 10, 120, 200);
  assert.equal(view.collisions, 1);
  assert.deepEqual(view.results.map(r => [r.left, r.right, r.from, r.to]), [["old-show", "pop-up", 55, 70]]);
  assert.equal(view.handoffCount, 0);
  assert.equal(view.unconfirmedCount, 0);
  assert.equal(view.mismatchCount, 0);
});

test("stop-only records preserve the legacy half-open grouping and the 200 diagnostic cap", () => {
  const legacyRoute = { ...route, stops: ["ridge", "lake"] };
  const data = programOf([legacyRoute,
    event("show", "ridge", 40, 90),
    event("overlap", "ridge", 75, 100),
    event("next", "ridge", 100, 120),
    event("different", "lake", 70, 90)]);
  const view = overlappingDisplays(data, area, 1, 10, 120, 2);
  assert.equal(view.collisions, 1);
  assert.deepEqual(view.results.map(row => [row.stop, row.left, row.right, row.from, row.to]),
    [["ridge", "show", "overlap", 75, 90]]);
  assert.equal(view.usable, 2);
  assert.deepEqual(view.usableWindow.map(row => row.display).sort(), ["different", "next"]);
  // Touch at minute 100 is now explicitly reported as a legal handoff.
  assert.equal(view.handoffCount, 1);
  assert.deepEqual(view.handoffs.map(h => [h.left, h.right, h.at]), [["overlap", "next", 100]]);
  assert.throws(() => reconcileBoards(data, area, 1, 10, 120, 0), /conflict cap/);
  assert.throws(() => reconcileBoards(data, area, 1, 10, 120, 201), /conflict cap/);
});

test("six thousand events keep exact collision and handoff totals despite the 200-row cap", () => {
  const sequential: unknown[] = [route];
  for (let i = 0; i < 6000; i++) {
    sequential.push(event("d" + String(i).padStart(5, "0"), "ridge", i, i + 1, "plaque-ridge"));
  }
  const seq = reconcileBoards(programOf(sequential), area, 1, 0, 6000, 200);
  assert.equal(seq.collisions, 0);
  assert.equal(seq.handoffCount, 5999);
  assert.equal(seq.handoffs.length, 200);
  assert.equal(seq.handoffOmitted, 5799);
  assert.equal(seq.segmentCount, 6000);
  assert.equal(seq.segments.length, 200);
  assert.equal(seq.segmentOmitted, 5800);

  const dense: unknown[] = [route];
  for (let i = 0; i < 6000; i++) {
    dense.push(event("o" + String(i).padStart(5, "0"), "ridge", 0, 100, "plaque-ridge"));
  }
  const denseView = reconcileBoards(programOf(dense), area, 1, 0, 120, 200);
  const pairs = (6000 * 5999) / 2;
  assert.equal(denseView.collisions, pairs);
  assert.equal(denseView.results.length, 200);
  assert.equal(denseView.omitted, pairs - 200);
  assert.deepEqual([denseView.results[0].left, denseView.results[0].right], ["o00000", "o00001"]);
});

test("arbitrary sharding, same-time duplicates and a half-record cannot change counts or double-occupy", () => {
  const records = [
    route,
    event("a-old", "ridge", 40, 90, "b-ridge"),
    event("b-renamed", "ridge", 75, 100, "b-ridge"),
    event("c-relay", "ridge", 100, 120, "b-ridge"),
    event("d-lake", "lake", 70, 90),
    event("e-lake2", "lake", 80, 110),
  ];
  const projection = (view: ReturnType<typeof reconcileBoards>) =>
    JSON.stringify({
      collisions: view.collisions, handoffs: view.handoffCount,
      rows: view.results.map(r => [r.board, r.stop, r.left, r.right, r.from, r.to]),
      relays: view.handoffs.map(h => [h.board, h.stop, h.left, h.right, h.at]),
    });
  const whole = reconcileBoards(programOf(records), area, 1, 0, 43200, 200);
  assert.equal(whole.collisions, 2);
  assert.equal(whole.handoffCount, 1);

  const raw = layout(records);
  for (const size of [1, 2, 3, 7, 13, 64, 257, 4096]) {
    const sharded = reconcileBoards(programOf(records, size), area, 1, 0, 43200, 200);
    assert.equal(projection(sharded), projection(whole), `chunk ${size} must be equivalent`);
  }

  // The same frames repeated inside one stream merge into one occupancy each.
  const duplicated = openProgram([{ id: "route", data: consume("route", [Buffer.concat([raw, raw])]) }]);
  const dupView = reconcileBoards(duplicated, area, 1, 0, 43200, 200);
  assert.equal(dupView.collisions, whole.collisions);
  assert.equal(dupView.handoffCount, whole.handoffCount);
  assert.equal(projection(dupView), projection(whole));

  // Identical records arriving through two independently sharded streams also merge.
  const first = layout([route, records[1], records[2], records[3]]);
  const second = layout([records[1], records[2], records[4], records[5]]);
  const cross = openProgram([
    { id: "route", data: consume("route", chunks(first, 1)) },
    { id: "editors", data: consume("editors", chunks(second, 7)) },
  ]);
  const crossView = reconcileBoards(cross, area, 1, 0, 43200, 200);
  assert.equal(crossView.collisions, whole.collisions);
  assert.equal(crossView.handoffCount, whole.handoffCount);
  const merged = cross.accepted.get(`${area}/event/a-old/1`);
  assert.ok(merged);
  assert.deepEqual(merged!.origins.map(proof => proof.source).sort(), ["editors", "route"]);

  // A truncated tail is diagnostic only: it never becomes an event or shifts counts.
  const halfRecord = Buffer.from([30, 56, 124, 1, 2, 3]); // MARK, length 8, pipe, 3 of 8 bytes
  const damaged = openProgram([{ id: "route", data: consume("route", [Buffer.concat([raw, halfRecord])]) }]);
  const damagedView = reconcileBoards(damaged, area, 1, 0, 43200, 200);
  assert.equal(damagedView.collisions, whole.collisions);
  assert.equal(damagedView.handoffCount, whole.handoffCount);
  assert.ok(damagedView.unconfirmed.some(row => row.kind === "truncated-record" && row.source === "route"));
  assert.equal(damaged.sources[0].malformed, 1);
});

test("contested board registrations and missing board corroboration stay unconfirmed", () => {
  const contested = programOf([route,
    event("show", "ridge", 40, 90, "b1"),
    { kind: "board", area, revision: 1, board: "b1", stop: "ridge" },
    { kind: "board", area, revision: 1, board: "b1", stop: "lake" }]);
  const view = reconcileBoards(contested, area, 1, 10, 120, 200);
  assert.ok(view.unconfirmed.some(row => row.kind === "contested-board" && row.board === "b1"));

  const unverified = programOf([route,
    { kind: "board", area, revision: 1, board: "known", stop: "ridge" },
    event("show", "ridge", 40, 90, "ghost-board")]);
  const missing = reconcileBoards(unverified, area, 1, 10, 120, 200);
  assert.ok(missing.unconfirmed.some(row => row.kind === "board-unverified" && row.board === "ghost-board"));
  // The declared board still drives the analysis instead of dropping the record.
  assert.equal(missing.boardCount, 1);
});

test("board record assignments and the plaque alias resolve physical sharing", () => {
  const assignedRoute = { ...route, stops: ["ridge", "lake", "temp-hall"] };
  const data = programOf([assignedRoute,
    { kind: "board", area, revision: 1, board: "b-ridge", stop: "ridge", display: "ghost-temp" },
    event("a-old", "ridge", 40, 90, "b-ridge"),
    event("ghost-temp", "temp-hall", 45, 70)]);
  const view = reconcileBoards(data, area, 1, 0, 43200, 200);
  assert.equal(view.collisions, 1);
  assert.deepEqual(view.results.map(r => [r.left, r.right, r.from, r.to]), [["a-old", "ghost-temp", 45, 70]]);
  assert.equal(view.mismatchCount, 1);

  const aliased = parseRecord({ kind: "event", area, routeRevision: 1, revision: 1,
    display: "alias-temp", stop: "lake", start: 10, end: 20, plaque: "b-ridge" });
  assert.equal(aliased.kind === "event" && aliased.board, "b-ridge");
  assert.equal(recordKey(aliased), `${area}/event/alias-temp/1`);
  assert.equal(recordKey(board), `${area}/board/plaque-ridge/1`);
  assert.throws(() => parseRecord({ kind: "event", area, routeRevision: 1, revision: 1,
    display: "x", stop: "ridge", start: 1, end: 2, board: "b1", plaque: "b2" }), /unexpected record shape/);
  assert.throws(() => parseRecord({ kind: "board", area, revision: 1, board: "b1", stop: "ridge", extra: 1 }),
    /unexpected record shape/);
});

test("multiple file streams keep the original path bound on every report source", async t => {
  const root = await mkdtemp(join(tmpdir(), "pq-board-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const routePath = join(root, "route.dat");
  const editorsPath = join(root, "editors.dat");
  await writeFile(routePath, layout([route, board,
    event("old-show", "ridge", 40, 90, "plaque-ridge"),
    event("night-relay", "ridge", 90, 120, "plaque-ridge"),
    event("pop-up", "temp-hall", 50, 80, "plaque-ridge")]));
  await writeFile(editorsPath, layout([
    { kind: "caption", area, display: "old-show", revision: 1, locale: "zh", text: "旧场", author: "writer-a" },
  ]));
  const args = [`route=${routePath}`, `editors=${editorsPath}`];
  for (const size of [1, 4_096, 131_072]) {
    const data = await streamFiles(args, size);
    const view = reconcileBoards(data, area, 1, 10, 120, 200);
    assert.equal(view.collisions, 1, `chunk ${size} keeps the conflict count`);
    const byId = new Map(view.sources.map(source => [source.id, source.path]));
    assert.equal(byId.get("route"), routePath);
    assert.equal(byId.get("editors"), editorsPath);
    const proofSources = new Set(view.results.flatMap(row => row.evidence.map(proof => proof.source)));
    for (const source of proofSources) {
      assert.ok(byId.has(source), `evidence source ${source} must bind to an original file location`);
    }
    const attestations = await verifySourceLocations(data);
    assert.ok(attestations.every(row => row.trusted),
      JSON.stringify(attestations.map(row => [row.id, row.trusted, row.reason])));
  }
});
