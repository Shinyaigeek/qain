import { CURRENT_COLOR_PROPERTIES } from './projection.js'
import { type Declaration, type RuleIndex, winner } from './rules.js'
import { SHORTHANDS, type Shorthand } from './shorthands.js'
import type { CapturedState, Change, QainNode, StateName } from './types.js'

/**
 * Attribution: turning "this button grew 24px" into "`.btn` in base.html:5 changed
 * `padding` from `8px 16px` to `20px 16px`".
 *
 * The projection cannot do this on its own, and that is by design. `padding` is
 * excluded from every snapshot because its effect is already in the layout box, so
 * recording it would report each change twice. Attribution buys the information
 * back — but only for the few nodes that changed, and only from the matched rules,
 * where the *author's* declaration lives rather than its resolved consequence.
 */

export interface DeclarationChange {
  property: string
  /** The declaration that won the cascade before, and after. Either may be absent. */
  before: Declaration | null
  after: Declaration | null
  /**
   * Set when `property` is a custom property the node reached through `var()`:
   * names the node's own property that referenced it, e.g. `color` for a node whose
   * `color: var(--accent)` held while `--accent` changed on `:root`. Absent when the
   * declaration on the node itself changed.
   */
  via?: string
  /**
   * The node's own longhands whose value this declaration decided: `padding-top`
   * and `padding-left` for a `padding` edit, `color` for a token read through
   * `color: var(--accent)`. A change on the node is this declaration's doing only
   * when it depends on one of them; see `explains`.
   */
  longhands: string[]
}

export interface Attribution {
  /**
   * The state whose cascade was consulted. A `:hover` change is explained by the
   * rules that matched while `:hover` was forced, never by the resting ones.
   */
  state: StateName
  key: string
  path: string
  causes: DeclarationChange[]
  /**
   * The node changed, but no author declaration on it did. Something else moved it,
   * a rule stopped matching, or the cause is in a stylesheet qain did not capture.
   */
  unattributed: boolean
}

/**
 * Longhands that feed the layout box. A `box` change reports no property, because
 * none of these are in the projection — so attribution has to try them all.
 */
const BOX_MODEL_PROPERTIES: readonly string[] = [
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'box-sizing',
  'row-gap',
  'column-gap',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'flex-direction',
  'flex-wrap',
  'align-items',
  'justify-content',
  'top',
  'right',
  'bottom',
  'left',
  'position',
  'display',
  'font-size',
  'line-height',
  'letter-spacing',
  'white-space',
  'aspect-ratio',
  'grid-template-columns',
  'grid-template-rows',
]

const CONTRAST_PROPERTIES: readonly string[] = ['color', 'background-color', 'opacity']
const STACKING_PROPERTIES: readonly string[] = ['z-index', 'position', 'transform', 'opacity']

/** Whether `cause` decided a property `change` depends on. */
export function explains(cause: DeclarationChange, change: Change): boolean {
  const properties = suspects(change)
  return cause.longhands.some((longhand) => properties.includes(longhand))
}

/** Which declarations could plausibly have caused this change. */
function suspects(change: Change): readonly string[] {
  switch (change.kind) {
    case 'style':
      // A derived `border-top-color` is the node's own `color`, restated.
      return change.cause === 'derived' && CURRENT_COLOR_PROPERTIES.has(change.property)
        ? [change.property, 'color']
        : [change.property]
    case 'box':
      return BOX_MODEL_PROPERTIES
    case 'contrast':
      return CONTRAST_PROPERTIES
    case 'paint-order':
      return STACKING_PROPERTIES
    default:
      // added, removed, attr, text — the DOM changed, not the stylesheet.
      return []
  }
}

export interface ExplainOptions {
  /** Attribute derived changes too. Off by default: their cause is another node. */
  includeDerived?: boolean
}

/**
 * Explains a set of changes against the rules captured alongside each snapshot.
 *
 * Grouping is by (state, key), not by key. `CSS.getMatchedStylesForNode` does not
 * return `.btn:hover` unless the node is currently forced into `:hover`, so the
 * resting cascade cannot explain a hover regression — and pointing at it would name
 * a rule that has nothing to do with the change.
 *
 * Pure: reads the `rules` each state carries. States captured without `rules: true`
 * yield no attributions.
 */
export function explain(
  changes: Change[],
  before: CapturedState[],
  after: CapturedState[],
  options: ExplainOptions = {},
): Attribution[] {
  const rulesFor = (states: CapturedState[], state: StateName): RuleIndex | undefined =>
    states.find((s) => s.state === state)?.rules

  const grouped = new Map<
    string,
    { state: StateName; key: string; path: string; properties: Set<string> }
  >()
  for (const change of changes) {
    if (!options.includeDerived && 'cause' in change && change.cause === 'derived') continue
    const properties = suspects(change)
    if (properties.length === 0) continue
    if (!rulesFor(before, change.state) || !rulesFor(after, change.state)) continue

    const id = `${change.state}\u0000${change.key}`
    const entry = grouped.get(id) ?? {
      state: change.state,
      key: change.key,
      path: change.path,
      properties: new Set<string>(),
    }
    for (const property of properties) entry.properties.add(property)
    grouped.set(id, entry)
  }

  const attributions: Attribution[] = []
  for (const { state, key, path, properties } of grouped.values()) {
    const beforeRules = rulesFor(before, state)![key] ?? []
    const afterRules = rulesFor(after, state)![key] ?? []

    const beforeTree = treeOf(before, state)
    const afterTree = treeOf(after, state)
    const causes: DeclarationChange[] = []
    const custom = new Map<string, DeclarationChange>()
    for (const property of properties) {
      const from = winner(beforeRules, property)
      const to = winner(afterRules, property)
      if (!from && !to) continue
      // A value that held can still render differently, when it reads a custom
      // property that moved somewhere above: `color: var(--accent)` is the same
      // text before and after a theme edit to `--accent`.
      for (const cause of traceCustomProperties(
        { value: from?.value ?? '', at: key, tree: beforeTree },
        { value: to?.value ?? '', at: key, tree: afterTree },
      )) {
        const id = `${cause.property}|${declarationKey(cause.before)}|${declarationKey(cause.after)}`
        const seen = custom.get(id)
        if (seen) seen.longhands.push(property)
        else custom.set(id, { ...cause, via: shorthandName((to ?? from)!), longhands: [property] })
      }
      // An unchanged value is never the cause of a change, so it does not belong in
      // the suspect list. Comparing anything *but* the value would keep it: a v2→v3
      // migration moves the winning rule's selector and source even when the value
      // holds, which is exactly when `display: inline-flex → inline-flex` and
      // `border: none → none` crowd out the one declaration that actually moved.
      if (from && to && from.value === to.value) continue
      causes.push({ property, before: from, after: to, longhands: [property] })
    }

    const all = [...dedupe(causes), ...custom.values()]
    attributions.push({
      state,
      key,
      path,
      causes: all,
      unattributed: all.length === 0,
    })
  }
  return attributions
}

// ---------------------------------------------------------------------------
// Custom properties

/**
 * The cascade as seen from one state: a node's matched declarations, and its
 * parent. A forced state holds only the forced subtrees, so an ancestor outside
 * one (the `:root` that declares the theme) is looked up in the resting state.
 */
interface Tree {
  rules(key: string): Declaration[]
  parent(key: string): string | undefined
}

function treeOf(states: CapturedState[], state: StateName): Tree {
  const layers = [state, 'default']
    .map((name) => states.find((s) => s.state === name))
    .filter((s): s is CapturedState => s !== undefined)
    .map((s) => ({ rules: s.rules ?? {}, nodes: new Map(s.nodes.map((n) => [n.key, n])) }))
  const node = (key: string): QainNode | undefined => {
    for (const layer of layers) {
      const found = layer.nodes.get(key)
      if (found) return found
    }
    return undefined
  }
  return {
    rules: (key) => {
      for (const layer of layers) {
        const found = layer.rules[key]
        if (found) return found
      }
      return []
    },
    parent: (key) => node(key)?.parent,
  }
}

/** A custom property's value, and the node that declared it. */
interface Resolved {
  declaration: Declaration
  at: string
}

/**
 * Custom properties inherit, so the value a node reads is the winning declaration
 * on the nearest node, itself included, that declares one.
 */
function resolveCustomProperty(tree: Tree, name: string, from: string): Resolved | null {
  let cursor: string | undefined = from
  // The depth cap only guards a corrupt snapshot whose parent chain loops.
  for (let depth = 0; cursor !== undefined && depth < 256; depth++) {
    const declaration = winner(tree.rules(cursor), name)
    if (declaration) return { declaration, at: cursor }
    cursor = tree.parent(cursor)
  }
  return null
}

interface VarReference {
  name: string
  /** The text after the comma in `var(--x, fallback)`. */
  fallback?: string
}

/**
 * The `var()` references in a value, outermost first. A `var()` nested in another
 * one's fallback is not listed: it applies only when the outer property is unset,
 * and the trace reaches it then.
 */
function varReferences(value: string): VarReference[] {
  const out: VarReference[] = []
  const pattern = /var\(\s*(--[^\s,)]+)\s*/g
  for (let match = pattern.exec(value); match; match = pattern.exec(value)) {
    let depth = 1
    let i = match.index + match[0].length
    const comma = value[i] === ',' ? i : -1
    for (; i < value.length && depth > 0; i++) {
      if (value[i] === '(') depth++
      else if (value[i] === ')') depth--
    }
    const reference: VarReference = { name: match[1]! }
    if (comma >= 0) reference.fallback = value.slice(comma + 1, i - 1).trim()
    out.push(reference)
    pattern.lastIndex = i
  }
  return out
}

/** Deep enough for any theme's alias chain, shallow enough to stop a cycle. */
const MAX_VAR_DEPTH = 8

interface Reading {
  value: string
  /** The node the value is resolved at: custom properties resolve where declared. */
  at: string
  tree: Tree
}

/**
 * The custom properties behind two readings of a value that resolve differently.
 * Follows `var(--a)` to the declaration of `--a` on each side; when both declare
 * the same text, follows that text's own `var()` in turn.
 *
 * Only a property both sides read is traced. When the node's own value switched
 * from `var(--a)` to `var(--b)`, that declaration is the cause, and whatever
 * happened to `--a` since is not this node's business.
 */
function traceCustomProperties(
  before: Reading,
  after: Reading,
  depth = 0,
): Omit<DeclarationChange, 'via' | 'longhands'>[] {
  if (depth >= MAX_VAR_DEPTH) return []
  const references = new Map<string, { before?: VarReference; after?: VarReference }>()
  for (const reference of varReferences(before.value)) {
    references.set(reference.name, { ...references.get(reference.name), before: reference })
  }
  for (const reference of varReferences(after.value)) {
    references.set(reference.name, { ...references.get(reference.name), after: reference })
  }

  const out: Omit<DeclarationChange, 'via' | 'longhands'>[] = []
  for (const [name, reference] of references) {
    // A property read on one side only is not what changed: the value that stopped
    // or started reading it is, and that is the node's own declaration.
    if (!reference.before || !reference.after) continue
    const from = resolveCustomProperty(before.tree, name, before.at)
    const to = resolveCustomProperty(after.tree, name, after.at)

    if (!from && !to) {
      // Unset on both sides, so each falls back. A fallback that changed text is
      // the node's own declaration changing, which is reported already.
      out.push(
        ...traceCustomProperties(
          { ...before, value: reference.before.fallback ?? '' },
          { ...after, value: reference.after.fallback ?? '' },
          depth + 1,
        ),
      )
      continue
    }
    if (from?.declaration.value !== to?.declaration.value) {
      out.push({
        property: name,
        before: from?.declaration ?? null,
        after: to?.declaration ?? null,
      })
      continue
    }
    out.push(
      ...traceCustomProperties(
        { value: from!.declaration.value, at: from!.at, tree: before.tree },
        { value: to!.declaration.value, at: to!.at, tree: after.tree },
        depth + 1,
      ),
    )
  }
  return out
}

function declarationKey(declaration: Declaration | null): string {
  return declaration ? `${sourceKey(declaration)}|${declaration.value}` : '-'
}

// ---------------------------------------------------------------------------

/**
 * `padding: 8px 16px -> 20px 16px` wins four longhands, two of which are unchanged
 * and two of which restate one edit. Collapse anything that came from the same
 * shorthand at the same source location into a single cause.
 *
 * A rule with no source text names no shorthand at all: Chromium reports its twelve
 * border longhands and nothing else. When every longhand of a shorthand changed in
 * one rule, and the shorthand can state both sides, they are one edit too.
 */
function dedupe(causes: DeclarationChange[]): DeclarationChange[] {
  const seen = new Map<string, DeclarationChange>()
  const out: DeclarationChange[] = []

  for (const cause of foldLonghands(causes)) {
    const shorthand = cause.after?.shorthand ?? cause.before?.shorthand
    if (!shorthand) {
      out.push(cause)
      continue
    }
    const origin = `${shorthand}|${sourceKey(cause.before)}|${sourceKey(cause.after)}`
    const folded = seen.get(origin)
    if (folded) {
      folded.longhands.push(...cause.longhands)
      continue
    }
    // Report the shorthand the author actually wrote, not the longhand we derived.
    const named: DeclarationChange = {
      property: cause.after?.shorthand ? shorthandName(cause.after) : shorthandName(cause.before!),
      before: cause.before,
      after: cause.after,
      longhands: [...cause.longhands],
    }
    seen.set(origin, named)
    out.push(named)
  }
  return out
}

function foldLonghands(causes: DeclarationChange[]): DeclarationChange[] {
  const rules = new Map<string, Map<string, DeclarationChange>>()
  for (const cause of causes) {
    const id = `${ruleKey(cause.before)}|${ruleKey(cause.after)}`
    const byProperty = rules.get(id) ?? new Map<string, DeclarationChange>()
    byProperty.set(cause.property, cause)
    rules.set(id, byProperty)
  }

  const replaced = new Map<DeclarationChange, DeclarationChange | null>()
  for (const byProperty of rules.values()) {
    for (const shorthand of SHORTHANDS) {
      if (!shorthand.serialize) continue
      const members = shorthand.longhands.map((longhand) => byProperty.get(longhand))
      if (members.some((m) => m === undefined || replaced.has(m))) continue
      const changes = members as DeclarationChange[]
      const before = stateAs(
        shorthand,
        changes.map((c) => c.before),
      )
      const after = stateAs(
        shorthand,
        changes.map((c) => c.after),
      )
      if (before === undefined || after === undefined) continue
      for (const member of changes) replaced.set(member, null)
      replaced.set(changes[0]!, {
        property: shorthand.name,
        before,
        after,
        longhands: changes.flatMap((c) => c.longhands),
      })
    }
  }

  return causes.flatMap((cause) => {
    const replacement = replaced.get(cause)
    if (replacement === undefined) return [cause]
    return replacement ? [replacement] : []
  })
}

/**
 * One side of a fold as a single declaration of `shorthand`, null when no member is
 * set, or undefined when the shorthand cannot state what the members hold.
 */
function stateAs(
  shorthand: Shorthand,
  members: (Declaration | null)[],
): Declaration | null | undefined {
  if (members.every((m) => m === null)) return null
  if (members.some((m) => m === null)) return undefined
  const declarations = members as Declaration[]
  const first = declarations[0]!

  if (declarations.every((d) => d.shorthand === undefined)) {
    const value = shorthand.serialize!(declarations.map((d) => d.value))
    return value === null ? undefined : { ...first, property: shorthand.name, value }
  }
  // Already one declared shorthand: its own text says it better than a rebuild.
  const declared =
    shorthandName(first) === shorthand.name &&
    declarations.every((d) => d.shorthand === first.shorthand)
  return declared ? first : undefined
}

function ruleKey(declaration: Declaration | null): string {
  if (!declaration) return '-'
  const { origin, inline, selector, order } = declaration
  return `${origin}|${inline}|${selector}|${order}`
}

function shorthandName(declaration: Declaration): string {
  return declaration.shorthand?.split(':')[0]?.trim() ?? declaration.property
}

function sourceKey(declaration: Declaration | null): string {
  if (!declaration) return '-'
  const source = declaration.source
  return source
    ? `${source.url}:${source.line}:${source.column}`
    : (declaration.selector ?? 'inline')
}

/** How the cause reads in a report: `.btn { padding: 8px 16px → 20px 16px }`. */
export function describeCause(cause: DeclarationChange): string {
  const { before, after } = cause
  const site = after ?? before!
  const scope = site.inline ? 'style=""' : (site.selector ?? '?')

  const from = before ? declaredValue(before) : '<unset>'
  const to = after ? declaredValue(after) : '<unset>'
  const bang = after?.important ? ' !important' : ''

  const via = cause.via ? ` (via ${cause.via})` : ''
  return `${scope} { ${cause.property}: ${from} → ${to}${bang} }${via}`
}

/** The value as the author wrote it: the whole shorthand when it came from one. */
export function declaredValue(declaration: Declaration): string {
  const shorthand = declaration.shorthand
  return shorthand
    ? (shorthand.split(':').slice(1).join(':').trim() ?? declaration.value)
    : declaration.value
}
