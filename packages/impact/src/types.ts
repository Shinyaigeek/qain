/** Bumped with the on-disk report shape. Tracks @qain/core's snapshot version. */
export const REPORT_VERSION = 3

/** One named cause: the declaration that moved, and the file it lives in. */
export interface CauseRef {
  property: string
  selector: string | null
  before: string | undefined
  after: string | undefined
  /** `button.css:14:3`, or `<unknown>`. */
  source: string
}

export interface ComponentImpact {
  /**
   * The grouping attribute's value on the nearest ancestor — a design-system
   * component name, not an application file. `UNGROUPED` when nothing above the
   * changed node carried the attribute.
   */
  component: string
  /** Snapshot names this component changed in. */
  snapshots: string[]
  changes: number
  primary: number
  derived: number
  /** Deduped causes, most frequent first. */
  causes: CauseRef[]
  /** A few node paths, so a human can find one instance. */
  examples: string[]
}

/**
 * `added` and `removed` are snapshots present on one side only. Each counts as a
 * change: a page nobody compared is unreviewed, not clean.
 */
export type SnapshotStatus = 'changed' | 'unchanged' | 'added' | 'removed'

export interface SnapshotImpact {
  name: string
  status: SnapshotStatus
  changes: number
  primary: number
  derived: number
  /** Components that changed here, most changes first. */
  components: string[]
}

export interface ImpactSummary {
  snapshots: number
  changed: number
  added: number
  removed: number
  components: number
  changes: number
  primary: number
  derived: number
}

export interface ImpactReport {
  qain: typeof REPORT_VERSION
  generatedAt: string
  summary: ImpactSummary
  components: ComponentImpact[]
  snapshots: SnapshotImpact[]
  warnings: string[]
}

// ---------------------------------------------------------------------------

export interface ImpactConfig {
  /**
   * Attributes carrying a component name, tried in order on each ancestor. The
   * design system stamps one of these on its own root elements — one line per
   * component, in a repository the team already owns.
   */
  componentAttributes: string[]
  /** Globs for ids the page generates per load. See `rekey` in @qain/core. */
  ignoreIds: string[]
  /** Drop collateral movement from the report. */
  omitDerived: boolean
}

/** The label used when no ancestor carried a component attribute. */
export const UNGROUPED = '(ungrouped)'
