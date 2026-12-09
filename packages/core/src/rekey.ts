import { assignKeys, displayPath, type IdentityInput } from './identity.js'
import type { RuleIndex } from './rules.js'
import type { CapturedState, QainNode, Snapshot } from './types.js'

export interface RekeyOptions {
  /**
   * Globs matched against whole `id` values, `*` matching any run of characters.
   * A matching id is treated as absent when keying the node, and is masked in its
   * attributes, e.g. `["mantine-*"]`.
   */
  ignoreIds?: readonly string[]
}

/**
 * Re-derives node identity as if ids matching `ignoreIds` were never there.
 *
 * Libraries that generate an id per page load (`mantine-7zbizd9a0`, React's
 * `«r4»`) give every node keyed on it, and everything beneath, a new key on each
 * run. Two captures of an unchanged page then diff as a removed and an added
 * subtree.
 *
 * Keys are recomputed from the resting state, the only one that holds the whole
 * tree; the forced states carry subtrees whose siblings are missing, so their keys
 * are translated through the resting state's instead.
 *
 * Every attribute token matching a pattern is masked as the pattern itself, so
 * both sides of a diff agree on it. That covers `id` and the attributes that refer
 * to one (`for`, `aria-labelledby`, `aria-controls`, ...), and also the ones a
 * library invents for the same purpose, such as Ark UI's `data-ownedby`.
 *
 * Pure. With no patterns the snapshot is returned as is.
 */
export function rekey(snapshot: Snapshot, options: RekeyOptions = {}): Snapshot {
  const patterns = (options.ignoreIds ?? []).map((glob) => ({ glob, regex: globToRegExp(glob) }))
  if (patterns.length === 0) return snapshot

  const mask = (id: string): string => patterns.find((p) => p.regex.test(id))?.glob ?? id
  const ignored = (id: string | undefined): boolean =>
    id !== undefined && patterns.some((p) => p.regex.test(id))

  const resting = snapshot.states.find((s) => s.state === 'default')
  const translation = resting ? rekeyTree(resting.nodes, ignored) : new Map<string, Rekeyed>()

  return {
    ...snapshot,
    states: snapshot.states.map((state) => rekeyState(state, translation, mask)),
  }
}

interface Rekeyed {
  key: string
  path: string
}

/** Old key to new key and path, for every node of a full tree in document order. */
function rekeyTree(
  nodes: QainNode[],
  ignored: (id: string | undefined) => boolean,
): Map<string, Rekeyed> {
  // `parent` holds a key. Document order puts a parent before its children, so the
  // most recent node carrying that key is the parent, even when a malformed page
  // repeats an id.
  const latest = new Map<string, number>()
  const parents: number[] = []
  const identities: IdentityInput[] = []
  for (const [i, node] of nodes.entries()) {
    parents.push(node.parent === undefined ? -1 : (latest.get(node.parent) ?? -1))
    latest.set(node.key, i)

    const attrs = ignored(node.attrs.id) ? withoutId(node.attrs) : node.attrs
    const identity: IdentityInput = { tag: node.tag, attrs }
    if (node.pseudo) identity.pseudo = node.pseudo
    if (node.role) identity.role = node.role
    if (node.name) identity.name = node.name
    identities.push(identity)
  }

  const { keys, ordinals } = assignKeys(identities, parents)
  const translation = new Map<string, Rekeyed>()
  for (const [i, node] of nodes.entries()) {
    if (translation.has(node.key)) continue
    translation.set(node.key, {
      key: keys[i]!,
      path: displayPath(identities, parents, ordinals, i),
    })
  }
  return translation
}

function withoutId(attrs: Record<string, string>): Record<string, string> {
  const { id: _id, ...rest } = attrs
  return rest
}

function rekeyState(
  state: CapturedState,
  translation: Map<string, Rekeyed>,
  mask: (id: string) => string,
): CapturedState {
  const keyOf = (key: string): string => translation.get(key)?.key ?? translatePrefix(key)
  const translatePrefix = (key: string): string => {
    // A node only the forced state has (a pseudo-element that appears on hover):
    // its key extends an ancestor's, so rewrite the longest prefix that is known.
    for (let cut = key.lastIndexOf('/'); cut > 0; cut = key.lastIndexOf('/', cut - 1)) {
      const prefix = translation.get(key.slice(0, cut))
      if (prefix) return prefix.key + key.slice(cut)
    }
    return key
  }

  const nodes = state.nodes.map((node): QainNode => {
    const rekeyed: QainNode = {
      ...node,
      key: keyOf(node.key),
      path: translation.get(node.key)?.path ?? node.path,
      attrs: maskAttributes(node.attrs, mask),
    }
    if (node.parent !== undefined) rekeyed.parent = keyOf(node.parent)
    return rekeyed
  })

  if (!state.rules) return { ...state, nodes }
  const rules: RuleIndex = {}
  for (const [key, declarations] of Object.entries(state.rules)) rules[keyOf(key)] = declarations
  return { ...state, nodes, rules }
}

function maskAttributes(
  attrs: Record<string, string>,
  mask: (id: string) => string,
): Record<string, string> {
  let out: Record<string, string> | undefined
  for (const [attribute, value] of Object.entries(attrs)) {
    const masked = value
      .split(/(\s+)/)
      .map((token) => (token.trim() ? mask(token) : token))
      .join('')
    if (masked === value) continue
    out ??= { ...attrs }
    out[attribute] = masked
  }
  return out ?? attrs
}

/** `*` matches any run of characters, including none. Everything else is literal. */
function globToRegExp(glob: string): RegExp {
  const body = glob
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${body}$`)
}
