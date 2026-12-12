import { id, integer, type BoardRegistration, type Event, type Item, type Proof } from "../program/events.js";
import { origins, sourceLocations, typed, type Program } from "../program/intake.js";
import { routeSchedule } from "./calendar.js";

/**
 * Board (牌位) reconciliation.
 *
 * The schedule is keyed by registered activity (`display`) and route stop, but
 * the on-site conflict question is about the *physical board*: several
 * registrations may use fresh short names while pointing at the same board,
 * and adjacent sessions may legitimately hand a board over at a shared
 * boundary. This module joins valid event registrations with the accepted
 * physical-board registry, classifies every board segment as conflict,
 * legal handoff, occupied or quiet, and keeps unresolved records visible.
 *
 * Collision counts are exact pair counts over the whole run; only the
 * diagnostic lists are bounded by `limit` (1..200), so a 6000-event run never
 * loses a conflict count to paging or to a per-stop row cap.
 */

export interface CollisionDiagnostic {
  kind: "overlap";
  /** Physical board code, or null when identity falls back to the stop. */
  board: string | null;
  /** Canonical board/stop location used for the on-site explanation. */
  stop: string;
  left: string;
  right: string;
  from: number;
  to: number;
  reason: string;
  evidence: Proof[];
}

export interface HandoffDiagnostic {
  kind: "handoff";
  board: string | null;
  stop: string;
  left: string;
  right: string;
  /** Shared boundary minute where the two half-open intervals meet. */
  at: number;
  from: number;
  to: number;
  reason: string;
  evidence: Proof[];
}

export type UnconfirmedKind =
  | "contested-event"
  | "contested-board"
  | "board-unverified"
  | "truncated-record";

export interface UnconfirmedRecord {
  kind: UnconfirmedKind;
  reason: string;
  key?: string;
  display?: string;
  board?: string;
  source?: string;
  offset?: number;
  ordinal?: number;
  evidence?: Proof[];
}

export interface BoardMismatch {
  kind: "board-stop-mismatch";
  display: string;
  board: string;
  registeredStop: string;
  boardStop: string;
  reason: string;
  evidence: Proof[];
}

export type SegmentStatus = "quiet" | "occupied" | "conflict";

export interface BoardSegment {
  board: string;
  boardCode: string | null;
  stop: string | null;
  from: number;
  to: number;
  status: SegmentStatus;
  displays: string[];
  reason: string;
}

export interface UsableRow {
  display: string;
  stop: string;
  from: number;
  to: number;
  minutes: number;
  evidence: Proof[];
}

export interface BoardSummary {
  key: string;
  board: string | null;
  stop: string | null;
  bases: string[];
  activities: number;
}

export interface SourceLocationRow {
  id: string;
  path: string | null;
  bytes: number;
  typed: number;
  malformed: number;
}

export interface DamageRow extends SourceLocationRow {
  notesByKind: Record<string, number>;
}

export interface BoardReconciliation {
  area: string;
  version: number;
  from: number;
  to: number;
  /** Number of valid activities never party to a collision. */
  usable: number;
  /** Exact total number of overlapping activity pairs across every board. */
  collisions: number;
  /** Collision diagnostics, at most `limit` rows in deterministic order. */
  results: CollisionDiagnostic[];
  omitted: number;
  usableWindow: UsableRow[];
  boardCount: number;
  boards: BoardSummary[];
  /** Exact number of legal back-to-back handoff pairs. */
  handoffCount: number;
  handoffs: HandoffDiagnostic[];
  handoffOmitted: number;
  /** Exact number of records that cannot yet be confirmed. */
  unconfirmedCount: number;
  unconfirmed: UnconfirmedRecord[];
  unconfirmedOmitted: number;
  /** Registration-vs-physical-board position discrepancies (resolved, but flagged). */
  mismatchCount: number;
  mismatches: BoardMismatch[];
  mismatchOmitted: number;
  /** Merged per-board timeline segments with an on-site reason each. */
  segments: BoardSegment[];
  segmentCount: number;
  segmentOmitted: number;
  /** Deterministic schedule exclusions (closed stop, outside route, contested). */
  blocked: ReturnType<typeof routeSchedule>["blocked"];
  issues: string[];
  /** Stream id -> original file path binding for trustworthy provenance. */
  sources: SourceLocationRow[];
  damage: DamageRow[];
  // Readability aliases for callers that use the business vocabulary.
  relays: HandoffDiagnostic[];
  relayCount: number;
  legalHandoffs: HandoffDiagnostic[];
  uncertain: UnconfirmedRecord[];
  uncertainCount: number;
  unresolved: UnconfirmedRecord[];
  unresolvedCount: number;
  unknown: UnconfirmedRecord[];
  unknownCount: number;
  discrepancies: BoardMismatch[];
  discrepancyCount: number;
  explanations: BoardSegment[];
  timeline: BoardSegment[];
}

interface Activity {
  item: Item<Event>;
  record: Event;
  key: string;
  boardCode: string | null;
  stop: string;
  basis: "declared" | "registry" | "stop";
  a0: number;
  a1: number;
  caveats: string[];
}

const BOARD_PREFIX = "board:";
const STOP_PREFIX = "stop:";

function intersectsWindow(r: { start: number; end: number }, from: number, to: number) {
  return r.start < to && from < r.end;
}

function compareDisplay(a: string, b: string) {
  return a.localeCompare(b, "en");
}

function describeSegment(status: SegmentStatus, displays: string[], label: string, from: number, to: number) {
  if (status === "conflict") {
    return `${displays.length} activities share board "${label}" between minute ${from} and ${to}; resolve the occupancy`;
  }
  if (status === "occupied") {
    return `activity "${displays[0]}" holds board "${label}" from ${from} to ${to}`;
  }
  return `board "${label}" has no confirmed activity between ${from} and ${to}`;
}

export function reconcileBoards(
  program: Program,
  area: string,
  version: number,
  from: number,
  to: number,
  limit: number,
): BoardReconciliation {
  id(area);
  integer(limit, 1, 200, "conflict cap");
  const schedule = routeSchedule(program, area, version, from, to);

  // Accepted physical-board registry: highest revision per board code wins.
  const registry = new Map<string, { record: BoardRegistration; origins: Proof[] }>();
  for (const item of typed(program, area, "board")) {
    const code = item.record.board;
    const current = registry.get(code);
    if (!current || item.record.revision > current.record.revision) {
      registry.set(code, { record: item.record, origins: item.origins });
    }
  }
  // Board feed may also carry the short name of the activity mounted on it.
  const assignmentByDisplay = new Map<string, { record: BoardRegistration; origins: Proof[] }>();
  for (const entry of registry.values()) {
    if (entry.record.display) {
      assignmentByDisplay.set(entry.record.display, entry);
    }
  }

  const mismatches: BoardMismatch[] = [];

  // Resolve every valid registered activity to its actual board key.
  const activities: Activity[] = [];
  for (const item of schedule.events) {
    const event = item.record;
    const a0 = Math.max(event.start, from);
    const a1 = Math.min(event.end, to);
    const caveats: string[] = [];
    let key: string;
    let boardCode: string | null = event.board ?? null;
    let basis: Activity["basis"];
    let boardEntry: { record: BoardRegistration; origins: Proof[] } | undefined;

    if (event.board) {
      key = BOARD_PREFIX + event.board;
      basis = "declared";
      boardCode = event.board;
      boardEntry = registry.get(event.board);
      if (registry.size > 0 && !boardEntry) {
        caveats.push(`declared board "${event.board}" has no accepted physical board registration`);
      }
    } else {
      const assigned = event.display ? assignmentByDisplay.get(event.display) : undefined;
      const mounted = Array.from(registry.values()).filter(row => row.record.stop === event.stop);
      if (assigned) {
        boardEntry = assigned;
        boardCode = assigned.record.board;
        key = BOARD_PREFIX + boardCode;
        basis = "registry";
      } else if (mounted.length === 1) {
        boardEntry = mounted[0];
        boardCode = boardEntry.record.board;
        key = BOARD_PREFIX + boardCode;
        basis = "registry";
      } else {
        key = STOP_PREFIX + event.stop;
        basis = "stop";
      }
    }

    if (boardEntry && boardEntry.record.stop !== event.stop) {
      mismatches.push({
        kind: "board-stop-mismatch", display: event.display, board: boardEntry.record.board,
        registeredStop: event.stop, boardStop: boardEntry.record.stop,
        reason: `activity "${event.display}" is registered at stop "${event.stop}" while physical board "${boardEntry.record.board}" is mounted at "${boardEntry.record.stop}"`,
        evidence: origins([...item.origins, ...boardEntry.origins]),
      });
    }

    activities.push({ item, record: event, key, boardCode, stop: event.stop, basis, a0, a1, caveats });
  }

  const groups = new Map<string, Activity[]>();
  for (const activity of activities) {
    const group = groups.get(activity.key) ?? [];
    group.push(activity);
    groups.set(activity.key, group);
  }
  for (const rows of groups.values()) {
    rows.sort((a, b) => a.record.start - b.record.start
      || compareDisplay(a.record.display, b.record.display)
      || a.record.revision - b.record.revision);
  }

  const groupStop = (key: string, rows: Activity[]): string => {
    if (key.startsWith(BOARD_PREFIX)) {
      const code = key.slice(BOARD_PREFIX.length);
      const registered = registry.get(code);
      if (registered) {
        return registered.record.stop;
      }
      return rows[0].stop;
    }
    return key.slice(STOP_PREFIX.length);
  };
  const groupBoardCode = (key: string): string | null =>
    key.startsWith(BOARD_PREFIX) ? key.slice(BOARD_PREFIX.length) : null;

  const orderedKeys = Array.from(groups.keys()).sort((a, b) =>
    groupStop(a, groups.get(a)!).localeCompare(groupStop(b, groups.get(b)!), "en") || a.localeCompare(b));

  let collisions = 0;
  let handoffCount = 0;
  const results: CollisionDiagnostic[] = [];
  const handoffs: HandoffDiagnostic[] = [];
  const accepted: UsableRow[] = [];
  const allSegments: BoardSegment[] = [];

  for (const key of orderedKeys) {
    const rows = groups.get(key)!;
    const stop = groupStop(key, rows);
    const boardCode = groupBoardCode(key);

    // Sweep line over half-open intervals. Retain intervals that end exactly
    // at the current begin so boundary touches can be classified as handoffs
    // instead of being silently dropped by a strict expiry filter.
    let active: Activity[] = [];
    const disputed = new Set<string>();
    for (const next of rows) {
      const begin = next.a0;
      active = active.filter(prior => prior.a1 >= begin);
      for (const prior of active) {
        const overlapFrom = Math.max(prior.a0, next.a0);
        const overlapTo = Math.min(prior.a1, next.a1);
        if (overlapTo > overlapFrom) {
          disputed.add(prior.record.display);
          disputed.add(next.record.display);
          collisions++;
          if (results.length < limit) {
            results.push({
              kind: "overlap", board: boardCode, stop,
              left: prior.record.display, right: next.record.display,
              from: overlapFrom, to: overlapTo,
              reason: "two valid activity registrations occupy the same physical board during overlapping minutes",
              evidence: origins([...prior.item.origins, ...next.item.origins]),
            });
          }
        } else if (overlapTo === overlapFrom) {
          handoffCount++;
          if (handoffs.length < limit) {
            handoffs.push({
              kind: "handoff", board: boardCode, stop,
              left: prior.record.display, right: next.record.display,
              at: overlapFrom, from: overlapFrom, to: overlapFrom,
              reason: "adjacent sessions meet at one boundary minute; the half-open intervals share no occupied minute and form a legal relay",
              evidence: origins([...prior.item.origins, ...next.item.origins]),
            });
          }
        }
      }
      active.push(next);
    }

    for (const item of rows) {
      if (!disputed.has(item.record.display)) {
        accepted.push({
          display: item.record.display, stop: item.record.stop,
          from: item.a0, to: item.a1, minutes: item.a1 - item.a0,
          evidence: origins(item.item.origins),
        });
      }
    }

    // Per-board elementary timeline, merged where the occupancy state is stable.
    const points = new Set<number>([from, to]);
    for (const activity of rows) {
      points.add(activity.a0);
      points.add(activity.a1);
    }
    const boundaries = Array.from(points).sort((a, b) => a - b);
    for (let i = 1; i < boundaries.length; i++) {
      const segmentFrom = boundaries[i - 1];
      const segmentTo = boundaries[i];
      if (segmentTo <= segmentFrom) {
        continue;
      }
      const covering = rows.filter(activity => activity.a0 <= segmentFrom && activity.a1 >= segmentTo);
      let status: SegmentStatus;
      let displays: string[];
      if (covering.length >= 2) {
        status = "conflict";
        displays = covering.map(activity => activity.record.display);
      } else if (covering.length === 1) {
        status = "occupied";
        displays = [covering[0].record.display];
      } else {
        status = "quiet";
        displays = [];
      }
      const label = boardCode ?? stop;
      const previous = allSegments.at(-1);
      if (previous && previous.board === key && previous.status === status
          && JSON.stringify(previous.displays) === JSON.stringify(displays) && previous.to === segmentFrom) {
        previous.to = segmentTo;
        previous.reason = describeSegment(status, displays, label, previous.from, previous.to);
      } else {
        allSegments.push({ board: key, boardCode, stop, from: segmentFrom, to: segmentTo, status, displays,
          reason: describeSegment(status, displays, label, segmentFrom, segmentTo) });
      }
    }
  }

  // Records that cannot be confirmed and therefore must not silently occupy.
  const unconfirmed: UnconfirmedRecord[] = [];
  for (const [key, variants] of program.conflicting) {
    if (key.startsWith(area + "/event/")) {
      const hit = variants.some(item => item.record.kind === "event"
        && item.record.area === area && intersectsWindow(item.record, from, to));
      if (!hit) {
        continue;
      }
      const model = variants[0].record;
      unconfirmed.push({
        kind: "contested-event", key,
        display: model.kind === "event" ? model.display : key.split("/")[2],
        reason: "incompatible registrations share one activity key; the authoritative interval cannot be confirmed",
        evidence: origins(variants.flatMap(item => item.origins)),
      });
    } else if (key.startsWith(area + "/board/")) {
      unconfirmed.push({
        kind: "contested-board", key, board: key.split("/")[2],
        reason: "incompatible physical board registrations share one board code; its position cannot be confirmed",
        evidence: origins(variants.flatMap(item => item.origins)),
      });
    }
  }
  for (const activity of activities) {
    for (const caveat of activity.caveats) {
      unconfirmed.push({
        kind: "board-unverified", display: activity.record.display,
        ...(activity.boardCode ? { board: activity.boardCode } : {}),
        reason: caveat, evidence: origins(activity.item.origins),
      });
    }
  }
  for (const note of program.notes) {
    if (note.kind === "truncated") {
      unconfirmed.push({
        kind: "truncated-record", source: note.source, offset: note.offset,
        ...(note.ordinal !== undefined ? { ordinal: note.ordinal } : {}),
        reason: "a half-record was cut at the byte boundary and could not be parsed or registered; it never occupies the board",
      });
    }
  }
  unconfirmed.sort((a, b) =>
    (a.kind + "|" + (a.key ?? a.source ?? "") + "|" + String(a.offset ?? 0))
      .localeCompare(b.kind + "|" + (b.key ?? b.source ?? "") + "|" + String(b.offset ?? 0)));

  const sources = sourceLocations(program);
  const damage: DamageRow[] = program.sources.map(source => {
    const notesByKind: Record<string, number> = {};
    for (const note of program.notes) {
      if (note.source === source.id) {
        notesByKind[note.kind] = (notesByKind[note.kind] ?? 0) + 1;
      }
    }
    return { id: source.id, path: program.locations[source.id] ?? null, bytes: source.bytes,
      typed: source.typed, malformed: source.malformed, notesByKind };
  });

  const segments = allSegments.slice(0, limit);
  const unconfirmedRows = unconfirmed.slice(0, limit);
  const mismatchRows = mismatches
    .sort((a, b) => a.display.localeCompare(b.display, "en") || a.board.localeCompare(b.board, "en"))
    .slice(0, limit);
  const boards: BoardSummary[] = orderedKeys.map(key => {
    const rows = groups.get(key)!;
    return {
      key, board: groupBoardCode(key), stop: groupStop(key, rows),
      bases: Array.from(new Set(rows.map(row => row.basis))).sort(), activities: rows.length,
    };
  });

  return {
    area, version, from, to,
    usable: accepted.length,
    collisions,
    results,
    omitted: collisions - results.length,
    usableWindow: accepted.slice(0, limit),
    boardCount: orderedKeys.length,
    boards,
    handoffCount,
    handoffs,
    handoffOmitted: handoffCount - handoffs.length,
    unconfirmedCount: unconfirmed.length,
    unconfirmed: unconfirmedRows,
    unconfirmedOmitted: unconfirmed.length - unconfirmedRows.length,
    mismatchCount: mismatches.length,
    mismatches: mismatchRows,
    mismatchOmitted: mismatches.length - mismatchRows.length,
    segments,
    segmentCount: allSegments.length,
    segmentOmitted: allSegments.length - segments.length,
    blocked: schedule.blocked,
    issues: schedule.notices,
    sources,
    damage,
    relays: handoffs,
    relayCount: handoffCount,
    legalHandoffs: handoffs,
    uncertain: unconfirmedRows,
    uncertainCount: unconfirmed.length,
    unresolved: unconfirmedRows,
    unresolvedCount: unconfirmed.length,
    unknown: unconfirmedRows,
    unknownCount: unconfirmed.length,
    discrepancies: mismatchRows,
    discrepancyCount: mismatches.length,
    explanations: segments,
    timeline: segments,
  };
}

/** Business-vocabulary aliases for callers looking for the conflict entry point. */
export const boardConflicts = reconcileBoards;
export const reconcileBoardOccupancy = reconcileBoards;
export const analyzeBoardReconciliation = reconcileBoards;
export const boardOverlaps = reconcileBoards;
export const overlapReport = reconcileBoards;
export const conflictReport = reconcileBoards;
export const reconcileSchedule = reconcileBoards;
export const boardSchedule = reconcileBoards;
export const explainBoardSchedule = reconcileBoards;
