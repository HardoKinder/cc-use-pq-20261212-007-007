import { id, type Locale } from "../program/events.js";
import { type Program, origins, typed } from "../program/intake.js";
import { localeReview } from "./localized.js";
import { routeSchedule } from "./calendar.js";
import { reconcileBoards } from "./reconcile.js";

export function explainDisplay(program: Program, area: string, version: number, from: number, to: number,
  display: string, locale: Locale) {
  id(display);
  const schedule = routeSchedule(program, area, version, from, to);
  const item = schedule.events.find(row => row.record.display === display);
  const blocked = schedule.blocked.filter(row => row.display === display);
  if (!item) {
    return { display, found: false as const, area, version, locale, issues: schedule.notices,
      blocks: blocked, known: typed(program, area, "event").filter(row => row.record.display === display).map(row => row.record.revision) };
  }
  const native = localeReview(program, item.record, locale);
  const fallback = native.status === "pending" && native.locale !== "zh"
    ? localeReview(program, item.record, "zh") : null;
  const rendered = native.status === "approved" ? native : fallback?.status === "approved" ? fallback : null;
  return { display, found: true as const, area, version, locale, item: item.record,
    requested: native, fallback, publicText: rendered?.text ?? null,
    signLanguage: rendered?.locale ?? null,
    reasons: rendered ? [] : ["the requested text has no accepted independent review"],
    evidence: origins([...item.origins, ...schedule.route?.origins ?? [], ...native.origins, ...fallback?.origins ?? []]) };
}

/**
 * Backward-compatible conflict entry point. The full board reconciliation
 * (physical board identity, legal handoffs, unconfirmed records and per
 * segment reasons) lives in {@link reconcileBoards}; this keeps the original
 * signature and the `collisions` / `results` / `omitted` / `usable` contract
 * while exposing the richer diagnostics as additional fields.
 */
export function overlappingDisplays(program: Program, area: string, version: number, from: number, to: number, limit: number) {
  return reconcileBoards(program, area, version, from, to, limit);
}

export {
  reconcileBoards, boardConflicts, reconcileBoardOccupancy, analyzeBoardReconciliation,
  boardOverlaps, overlapReport, conflictReport, reconcileSchedule, boardSchedule, explainBoardSchedule,
} from "./reconcile.js";
export type {
  BoardReconciliation, CollisionDiagnostic, HandoffDiagnostic, UnconfirmedRecord,
  BoardMismatch, BoardSegment, UsableRow, BoardSummary, SourceLocationRow, DamageRow,
} from "./reconcile.js";

export function routeHandoff(program: Program, area: string, first: number, next: number) {
  if (next <= first) {
    throw new RangeError("provide older and newer route revisions");
  }
  const known = typed(program, id(area), "route");
  const earlier = known.find(r => r.record.revision === first);
  const later = known.find(r => r.record.revision === next);
  if (!earlier || !later) {
    return { valid: false as const, reason: "a route snapshot is missing or disputed" };
  }
  const old = new Map(earlier.record.stops.map((stop, i) => [stop, i]));
  const newest = new Map(later.record.stops.map((stop, i) => [stop, i]));
  const removed = earlier.record.stops.filter(stop => !newest.has(stop));
  const added = later.record.stops.filter(stop => !old.has(stop));
  const moved = later.record.stops.filter(stop => old.has(stop) && old.get(stop) !== newest.get(stop));
  const scheduled = typed(program, area, "event").filter(row => row.record.routeRevision === first && removed.includes(row.record.stop))
    .map(row => ({ display: row.record.display, stop: row.record.stop, from: row.record.start, to: row.record.end, evidence: row.origins }));
  return { valid: true as const, area, first, next, removed, added, moved,
    currentName: later.record.name, previousName: earlier.record.name, needsReview: scheduled,
    proofs: origins([...earlier.origins, ...later.origins]) };
}
