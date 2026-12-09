import {
  type Change,
  type ChangeKind,
  changeId,
  type DeclarationChange,
  declaredValue,
  diff,
  explain,
  explains,
  formatSource,
  isDerived,
  type QainNode,
  rekey,
  type Snapshot,
  type StateName,
} from '@qain/core'
import type { NamedPair } from './snapshots.js'
import {
  type CauseImpact,
  type ComponentImpact,
  type ImpactConfig,
  type ImpactReport,
  REPORT_VERSION,
  type SnapshotImpact,
  UNGROUPED,
  type Uncaused,
  type UncausedImpact,
} from './types.js'

/**
 * Where a change of each kind lands when nothing explains it and it is not
 * collateral. A change that has a cause is counted under that cause instead.
 */
const UNCAUSED_BUCKET: Record<ChangeKind, Exclude<Uncaused, 'collateral'>> = {
  added: 'structure',
  removed: 'structure',
  attr: 'structure',
  text: 'structure',
  style: 'unexplained',
  box: 'unexplained',
  contrast: 'unexplained',
  'paint-order': 'unexplained',
}

/** Every node of a snapshot, by (state, key). */
function indexNodes(snapshot: Snapshot): Map<string, QainNode> {
  const index = new Map<string, QainNode>()
  for (const state of snapshot.states) {
    for (const node of state.nodes) index.set(changeId(state.state, node.key), node)
  }
  return index
}

/**
 * The component a changed node belongs to: the nearest ancestor carrying one of the
 * configured attributes, the node itself included.
 *
 * A design system stamps its name on the component's root element, but the element
 * that actually changed is usually a descendant: the span inside the button, not
 * the button.
 */
export function componentOf(
  node: QainNode | undefined,
  state: StateName,
  nodes: Map<string, QainNode>,
  attributes: readonly string[],
): string {
  let current = node
  // The depth cap only guards a corrupt snapshot whose parent chain loops.
  for (let depth = 0; current && depth < 256; depth++) {
    for (const attribute of attributes) {
      const value = current.attrs[attribute]
      if (value) return value
    }
    current = current.parent ? nodes.get(changeId(state, current.parent)) : undefined
  }
  return UNGROUPED
}

// ---------------------------------------------------------------------------

/** A cause as the report identifies it. */
interface CauseKey {
  selector: string | null
  property: string
  before: string | null
  after: string | null
  source: string
}

function causeKey(cause: DeclarationChange): CauseKey {
  // Prefer the declaration that renders now; a rule that stopped matching leaves
  // only the `before` side to name.
  const site = cause.after ?? cause.before
  return {
    selector: site?.selector ?? null,
    property: cause.property,
    before: cause.before ? declaredValue(cause.before) : null,
    after: cause.after ? declaredValue(cause.after) : null,
    source: formatSource(site?.source ?? null),
  }
}

function causeId(cause: CauseKey): string {
  return JSON.stringify([cause.selector, cause.property, cause.before, cause.after])
}

/** One change, resolved to where the report counts it. */
interface Placed {
  change: Change
  snapshot: string
  component: string
  causes: CauseKey[]
  bucket: 'explained' | Uncaused
}

/**
 * Diffs one pair and places each change: under the causes that explain it, or in
 * the bucket its kind maps to. A node's causes are not all of its changes' causes:
 * a `color` edit does not explain the same node's resize.
 */
function placeChanges(
  name: string,
  pair: { before: Snapshot; after: Snapshot },
  config: ImpactConfig,
  warnings: string[],
): Placed[] {
  const before = rekey(pair.before, config)
  const after = rekey(pair.after, config)
  const { changes } = diff(before, after)
  if (changes.length === 0) return []

  const carriesRules = (s: Snapshot) => s.states.some((state) => state.rules !== undefined)
  if (!carriesRules(before) || !carriesRules(after)) {
    warnings.push(
      `${name}: a side carries no matched rules, so no change here can be traced to a cause. Capture both with \`qain snap --rules\`.`,
    )
  }

  // Derived changes are explained too: a container whose padding grew reads as
  // derived when its children resized to fit, and it is still the cause.
  const attributed = new Map<string, DeclarationChange[]>()
  for (const attribution of explain(changes, before.states, after.states, {
    includeDerived: true,
  })) {
    attributed.set(changeId(attribution.state, attribution.key), attribution.causes)
  }
  const own = (change: Change): CauseKey[] =>
    (attributed.get(changeId(change.state, change.key)) ?? [])
      .filter((cause) => explains(cause, change))
      .map(causeKey)

  const nodes = indexNodes(after)
  const fallback = indexNodes(before)
  const nodeAt = (id: string) => nodes.get(id) ?? fallback.get(id)

  /** The causes of each box change, by node. */
  const resized = new Map(
    changes.filter((c) => c.kind === 'box').map((c) => [changeId(c.state, c.key), own(c)]),
  )
  /**
   * A box that resized with no declaration of its own behind it, under an ancestor
   * whose box changed for a reason that is named: the paragraphs that narrowed when
   * their section's padding grew. The ancestor's box cause is theirs; a colour edit
   * on the same ancestor is not.
   */
  const inherited = (change: Change): CauseKey[] => {
    if (change.kind !== 'box') return []
    let parent = nodeAt(changeId(change.state, change.key))?.parent
    for (let depth = 0; parent !== undefined && depth < 256; depth++) {
      const id = changeId(change.state, parent)
      const causes = resized.get(id)
      if (causes && causes.length > 0) return causes
      parent = nodeAt(id)?.parent
    }
    return []
  }

  // A node whose DOM changed explains its own restyle: a longer label is why the
  // button grew, even though no declaration did.
  const restructured = new Set(
    changes
      .filter((c) => UNCAUSED_BUCKET[c.kind] === 'structure')
      .map((c) => changeId(c.state, c.key)),
  )

  const placed: Placed[] = []
  for (const change of changes) {
    const id = changeId(change.state, change.key)
    const mine = own(change)
    const causes = mine.length > 0 || isDerived(change) ? mine : inherited(change)
    const bucket =
      causes.length > 0
        ? 'explained'
        : isDerived(change)
          ? 'collateral'
          : restructured.has(id)
            ? 'structure'
            : UNCAUSED_BUCKET[change.kind]
    if (bucket === 'collateral' && config.omitDerived) continue

    const owner = nodes.has(id) ? nodes : fallback
    placed.push({
      change,
      snapshot: name,
      component: componentOf(owner.get(id), change.state, owner, config.componentAttributes),
      causes,
      bucket,
    })
  }
  return placed
}

// ---------------------------------------------------------------------------

/** Counts with a first-seen example, the shape every section accumulates. */
class Tally {
  changes = 0
  snapshots = new Set<string>()
  components = new Map<string, number>()
  example = ''

  add(placed: Placed): void {
    this.changes++
    this.snapshots.add(placed.snapshot)
    this.components.set(placed.component, (this.components.get(placed.component) ?? 0) + 1)
    if (!this.example) this.example = placed.change.path
  }

  rankedComponents(): string[] {
    return [...this.components.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([component]) => component)
  }
}

function tallyIn<K>(map: Map<K, Tally>, key: K): Tally {
  let tally = map.get(key)
  if (!tally) {
    tally = new Tally()
    map.set(key, tally)
  }
  return tally
}

/**
 * Turns named snapshot pairs into one blast-radius report, folded by cause.
 *
 * Pure: the caller reads the snapshots. Both sides are rekeyed with the config's
 * `ignoreIds` before diffing, and the walk up to the owning component uses the
 * rekeyed trees, so it follows the keys the diff reports.
 */
export function buildReport(pairs: NamedPair[], config: ImpactConfig): ImpactReport {
  const warnings: string[] = []
  const causes = new Map<string, { key: CauseKey; tally: Tally }>()
  const uncaused = { structure: new Map<string, Tally>(), unexplained: new Map<string, Tally>() }
  const components = new Map<
    string,
    { tally: Tally; buckets: Record<Placed['bucket'], number>; causes: Set<string> }
  >()
  const snapshots: SnapshotImpact[] = []
  const totals: Record<Placed['bucket'], number> = {
    explained: 0,
    structure: 0,
    unexplained: 0,
    collateral: 0,
  }

  for (const pair of pairs) {
    if (!pair.before || !pair.after) {
      snapshots.push({
        name: pair.name,
        status: pair.before ? 'removed' : 'added',
        changes: 0,
        components: [],
      })
      continue
    }

    const placed = placeChanges(
      pair.name,
      { before: pair.before, after: pair.after },
      config,
      warnings,
    )
    const local = new Tally()

    for (const entry of placed) {
      totals[entry.bucket]++
      local.add(entry)

      let component = components.get(entry.component)
      if (!component) {
        component = {
          tally: new Tally(),
          buckets: { explained: 0, structure: 0, unexplained: 0, collateral: 0 },
          causes: new Set(),
        }
        components.set(entry.component, component)
      }
      component.tally.add(entry)
      component.buckets[entry.bucket]++

      if (entry.bucket === 'structure' || entry.bucket === 'unexplained') {
        tallyIn(uncaused[entry.bucket], entry.component).add(entry)
      }

      // A change counts once per distinct cause, however many longhands named it.
      const ids = new Set<string>()
      for (const cause of entry.causes) {
        const id = causeId(cause)
        if (ids.has(id)) continue
        ids.add(id)
        let row = causes.get(id)
        if (!row) {
          row = { key: cause, tally: new Tally() }
          causes.set(id, row)
        }
        row.tally.add(entry)
        component.causes.add(id)
      }
    }

    snapshots.push({
      name: pair.name,
      status: placed.length > 0 ? 'changed' : 'unchanged',
      changes: placed.length,
      components: local.rankedComponents(),
    })
  }

  const causeRows: CauseImpact[] = [...causes.values()]
    .map(({ key, tally }) => ({
      ...key,
      changes: tally.changes,
      components: tally.rankedComponents(),
      snapshots: [...tally.snapshots].sort(),
      example: tally.example,
    }))
    .sort(
      (a, b) =>
        b.components.length - a.components.length ||
        b.snapshots.length - a.snapshots.length ||
        b.changes - a.changes ||
        a.property.localeCompare(b.property) ||
        (a.selector ?? '').localeCompare(b.selector ?? ''),
    )

  const componentRows: ComponentImpact[] = [...components.entries()]
    .map(([component, { tally, buckets, causes: reached }]) => ({
      component,
      snapshots: [...tally.snapshots].sort(),
      changes: tally.changes,
      ...buckets,
      causes: reached.size,
      example: tally.example,
    }))
    .sort(
      (a, b) =>
        b.changes - b.collateral - (a.changes - a.collateral) ||
        b.changes - a.changes ||
        a.component.localeCompare(b.component),
    )

  const changes = Object.values(totals).reduce((sum, n) => sum + n, 0)
  return {
    qain: REPORT_VERSION,
    generatedAt: new Date().toISOString(),
    summary: {
      snapshots: snapshots.length,
      changed: snapshots.filter((s) => s.status === 'changed').length,
      added: snapshots.filter((s) => s.status === 'added').length,
      removed: snapshots.filter((s) => s.status === 'removed').length,
      components: componentRows.length,
      causes: causeRows.length,
      changes,
      ...totals,
    },
    causes: causeRows,
    structure: uncausedRows(uncaused.structure),
    unexplained: uncausedRows(uncaused.unexplained),
    components: componentRows,
    snapshots,
    warnings,
  }
}

function uncausedRows(groups: Map<string, Tally>): UncausedImpact[] {
  return [...groups.entries()]
    .map(([component, tally]) => ({
      component,
      changes: tally.changes,
      snapshots: [...tally.snapshots].sort(),
      example: tally.example,
    }))
    .sort((a, b) => b.changes - a.changes || a.component.localeCompare(b.component))
}
