/**
 * Board-conflict entry point for the physical 牌位 reconciliation task.
 * The implementation lives in ./reconcile.ts and is also surfaced through
 * overlappingDisplays in ./explain.ts.
 */
export {
  reconcileBoards,
  boardConflicts,
  reconcileBoardOccupancy,
  analyzeBoardReconciliation,
  boardOverlaps,
  overlapReport,
  conflictReport,
  reconcileSchedule,
  boardSchedule,
  explainBoardSchedule,
} from "./reconcile.js";
export { overlappingDisplays, explainDisplay, routeHandoff } from "./explain.js";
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
