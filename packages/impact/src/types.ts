/** Bumped with the on-disk report shape. Tracks @qain/core's snapshot version. */
export const REPORT_VERSION = 3

/**
 * One distinct cause and everything it reached: the primary section of the report.
 *
 * Identity is selector + property + before + after. Not the source location: a
 * rebuilt bundle renames its file, and the same theme edit must still fold into
 * one row across every snapshot it touched.
 */
export interface CauseImpact {
  /** null for an inline `style=""`. */
  selector: string | null
  /** The property as authored: `padding` for a shorthand, `--accent` for a token. */
  property: string
  /** As authored, `<unset>` meaning absent on that side. */
  before: string | null
  after: string | null
  /** `button.css:14:3`, or `<unknown>`, from the first change it explained. */
  source: string
  /** Changes it explains, across every snapshot. */
  changes: number
  /** Components it reached, most changes first. */
  components: string[]
  /** Snapshot names it reached. */
  snapshots: string[]
  example: string
}

/**
 * Where a change with no cause of its own lands. A change with a cause is counted
 * under it instead, whatever its kind.
 *
 * - `structure`: the DOM itself changed (a node added or removed, an attribute,
 *   text), along with any restyle of that same node: a longer label is why its
 *   button grew. There is no declaration to name; the change explains itself.
 * - `unexplained`: the rendering changed and no declaration on the node or its
 *   custom properties did. A stylesheet qain did not see, or a rule that stopped
 *   matching. The bucket a reviewer should read.
 * - `collateral`: derived, so the cause is another node. Counted, not listed.
 */
export type Uncaused = 'structure' | 'unexplained' | 'collateral'

/** Uncaused changes of one bucket, grouped by component. */
export interface UncausedImpact {
  component: string
  changes: number
  snapshots: string[]
  example: string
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
  /** Every change here, then the same split the report sections use. */
  changes: number
  explained: number
  structure: number
  unexplained: number
  collateral: number
  /** Distinct causes that reached this component. */
  causes: number
  example: string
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
  /** Components that changed here, most changes first. */
  components: string[]
}

export interface ImpactSummary {
  snapshots: number
  changed: number
  added: number
  removed: number
  components: number
  /** Distinct causes. */
  causes: number
  changes: number
  explained: number
  structure: number
  unexplained: number
  collateral: number
}

export interface ImpactReport {
  qain: typeof REPORT_VERSION
  generatedAt: string
  summary: ImpactSummary
  /** One row per distinct cause, widest reach first. The headline of the report. */
  causes: CauseImpact[]
  /** Uncaused changes, by component. Collateral is only counted. */
  structure: UncausedImpact[]
  unexplained: UncausedImpact[]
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
  /**
   * Drop collateral from the report: derived changes with no cause of their own
   * are neither counted nor listed. A derived change that has a cause, like a
   * container whose padding grew, still counts under it.
   */
  omitDerived: boolean
}

/** The label used when no ancestor carried a component attribute. */
export const UNGROUPED = '(ungrouped)'
