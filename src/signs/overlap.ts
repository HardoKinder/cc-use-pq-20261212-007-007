/** Compatibility entry point for display overlap analysis. */
export {
  overlappingDisplays,
  reconcileBoards,
  boardConflicts,
  boardOverlaps,
  overlapReport,
  conflictReport,
  reconcileSchedule,
  boardSchedule,
  explainBoardSchedule,
  explainDisplay,
  routeHandoff,
} from "./explain.js";
export type {
  BoardReconciliation,
  CollisionDiagnostic,
  HandoffDiagnostic,
  UnconfirmedRecord,
  BoardMismatch,
  BoardSegment,
  UsableRow,
  BoardSummary,
  SourceLocationRow,
  DamageRow,
} from "./reconcile.js";
