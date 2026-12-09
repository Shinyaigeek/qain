export { buildReport, componentOf } from './aggregate.js'
export {
  ConfigError,
  DEFAULT_CONFIG,
  DEFAULT_CONFIG_FILE,
  loadConfig,
  parseConfig,
} from './config.js'
export {
  describeCauseImpact,
  type FormatOptions,
  formatImpactMarkdown,
  formatImpactText,
} from './report.js'
export { type RunOptions, runImpact } from './run.js'
export { composeDiff, hasTextRuns, renderShots, type Shots } from './shots.js'
export {
  InputError,
  loadPairs,
  type NamedPair,
  readSnapshot,
  SNAPSHOT_SUFFIX,
} from './snapshots.js'
export {
  type CauseImpact,
  type ComponentImpact,
  type ImpactConfig,
  type ImpactReport,
  type ImpactSummary,
  REPORT_VERSION,
  type SnapshotImpact,
  type SnapshotStatus,
  UNGROUPED,
  type Uncaused,
  type UncausedImpact,
} from './types.js'
