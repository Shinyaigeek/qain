import {
  type Attribution,
  diff,
  explain,
  formatSource,
  isDerived,
  type QainNode,
  rekey,
  type Snapshot,
  type StateName,
} from '@qain/core'
import type { NamedPair } from './snapshots.js'
import {
  type CauseRef,
  type ComponentImpact,
  type ImpactConfig,
  type ImpactReport,
  REPORT_VERSION,
  type SnapshotImpact,
  UNGROUPED,
} from './types.js'

/** Attribution and change are both addressed by (state, key). */
function slot(state: StateName, key: string): string {
  return `${state}\u0000${key}`
}

/**
 * Index a snapshot's nodes by state and key, so a change can be walked back up the
 * tree. `QainNode.parent` holds a key, not a reference, which is what makes the
 * walk possible from the serialized form at all.
 */
function indexNodes(snapshot: Snapshot | undefined): Map<string, QainNode> {
  const index = new Map<string, QainNode>()
  if (!snapshot) return index
  for (const state of snapshot.states) {
    for (const node of state.nodes) index.set(slot(state.state, node.key), node)
  }
  return index
}

/**
 * The component a changed node belongs to: the nearest ancestor carrying one of the
 * configured attributes, the node itself included.
 *
 * The walk is the whole reason this is not a one-liner. A design system stamps its
 * name on the component's root element, but the element that actually changed is
 * usually a descendant — the span inside the button, not the button.
 */
export function componentOf(
  node: QainNode | undefined,
  state: StateName,
  nodes: Map<string, QainNode>,
  attributes: readonly string[],
): string {
  let current = node
  // The tree is shallow and the map is by key, so a depth cap only guards against a
  // corrupt snapshot whose parent chain contains a cycle.
  for (let depth = 0; current && depth < 256; depth++) {
    for (const attribute of attributes) {
      const value = current.attrs[attribute]
      if (value) return value
    }
    current = current.parent ? nodes.get(slot(state, current.parent)) : undefined
  }
  return UNGROUPED
}

interface Bucket {
  component: string
  snapshots: Set<string>
  changes: number
  primary: number
  derived: number
  causes: Map<string, { cause: CauseRef; count: number }>
  examples: string[]
}

function bucket(map: Map<string, Bucket>, component: string): Bucket {
  let found = map.get(component)
  if (!found) {
    found = {
      component,
      snapshots: new Set(),
      changes: 0,
      primary: 0,
      derived: 0,
      causes: new Map(),
      examples: [],
    }
    map.set(component, found)
  }
  return found
}

/** The declarations behind one change, as readable causes. */
function causesOf(attribution: Attribution | undefined): CauseRef[] {
  if (!attribution || attribution.causes.length === 0) return []

  const out: CauseRef[] = []
  for (const change of attribution.causes) {
    // Prefer the declaration that renders now; a rule that stopped matching leaves
    // only the `before` side to name.
    const winner = change.after ?? change.before
    const source = winner?.source ?? null
    out.push({
      property: change.property,
      selector: winner?.selector ?? null,
      before: change.before?.value,
      after: change.after?.value,
      source: formatSource(source),
    })
  }
  return out
}

function causeId(cause: CauseRef): string {
  return `${cause.source}\u0000${cause.selector}\u0000${cause.property}\u0000${cause.before}\u0000${cause.after}`
}

/**
 * Turns named snapshot pairs into one blast-radius report.
 *
 * Pure: the snapshots are read by the caller. Both sides are rekeyed with the
 * config's `ignoreIds` before diffing, and the walk up to the owning component
 * uses the rekeyed trees, so it follows the same keys the diff reports.
 */
export function buildReport(pairs: NamedPair[], config: ImpactConfig): ImpactReport {
  const components = new Map<string, Bucket>()
  const snapshots: SnapshotImpact[] = []
  const warnings: string[] = []

  let changes = 0
  let primary = 0
  let derived = 0

  for (const pair of pairs) {
    if (!pair.before || !pair.after) {
      snapshots.push({
        name: pair.name,
        status: pair.before ? 'removed' : 'added',
        changes: 0,
        primary: 0,
        derived: 0,
        components: [],
      })
      continue
    }

    const before = rekey(pair.before, config)
    const after = rekey(pair.after, config)
    const result = diff(before, after, { omitDerived: config.omitDerived })
    if (result.changes.length === 0) {
      snapshots.push({
        name: pair.name,
        status: 'unchanged',
        changes: 0,
        primary: 0,
        derived: 0,
        components: [],
      })
      continue
    }

    const nodes = indexNodes(after)
    const fallback = indexNodes(before)
    const attributions = new Map<string, Attribution>()
    // Derived changes are explained too: a container whose padding grew reads as
    // derived when its children resized to fit, and it is still the cause.
    for (const attribution of explain(result.changes, before.states, after.states, {
      includeDerived: true,
    })) {
      attributions.set(slot(attribution.state, attribution.key), attribution)
    }
    if (attributions.size === 0) {
      warnings.push(
        `${pair.name}: no rule attribution, so no change can be traced to a declaration. Capture both sides with \`qain snap --rules\`.`,
      )
    }

    const local = new Map<string, number>()
    let pairPrimary = 0
    let pairDerived = 0

    for (const change of result.changes) {
      const at = slot(change.state, change.key)
      const node = nodes.get(at) ?? fallback.get(at)
      const owner = componentOf(
        node,
        change.state,
        nodes.has(at) ? nodes : fallback,
        config.componentAttributes,
      )

      const entry = bucket(components, owner)
      entry.snapshots.add(pair.name)
      entry.changes++
      changes++
      if (isDerived(change)) {
        entry.derived++
        pairDerived++
        derived++
      } else {
        entry.primary++
        pairPrimary++
        primary++
      }
      if (entry.examples.length < 3 && !entry.examples.includes(change.path)) {
        entry.examples.push(change.path)
      }
      local.set(owner, (local.get(owner) ?? 0) + 1)

      for (const cause of causesOf(attributions.get(at))) {
        const id = causeId(cause)
        const existing = entry.causes.get(id)
        if (existing) existing.count++
        else entry.causes.set(id, { cause, count: 1 })
      }
    }

    snapshots.push({
      name: pair.name,
      status: 'changed',
      changes: result.changes.length,
      primary: pairPrimary,
      derived: pairDerived,
      components: [...local.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name]) => name),
    })
  }

  const listed = [...components.values()]
    .map(toComponentImpact)
    .sort(
      (a, b) =>
        b.primary - a.primary || b.changes - a.changes || a.component.localeCompare(b.component),
    )

  return {
    qain: REPORT_VERSION,
    generatedAt: new Date().toISOString(),
    summary: {
      snapshots: snapshots.length,
      changed: snapshots.filter((s) => s.status === 'changed').length,
      added: snapshots.filter((s) => s.status === 'added').length,
      removed: snapshots.filter((s) => s.status === 'removed').length,
      components: listed.length,
      changes,
      primary,
      derived,
    },
    components: listed,
    snapshots,
    warnings,
  }
}

function toComponentImpact(entry: Bucket): ComponentImpact {
  return {
    component: entry.component,
    snapshots: [...entry.snapshots].sort(),
    changes: entry.changes,
    primary: entry.primary,
    derived: entry.derived,
    causes: [...entry.causes.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map(({ cause }) => cause),
    examples: entry.examples,
  }
}
