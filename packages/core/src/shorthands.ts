/**
 * The shorthands qain reads declarations through: the ones that set a property in
 * the projection or in the box model explain() searches.
 *
 * Chromium hands qain both halves of the relation at different times. A shorthand
 * it could parse arrives with its longhands listed; a shorthand holding `var()`
 * arrives alone, its longhands pending substitution and empty. A rule with no source
 * text arrives as longhands only. Both gaps are filled from this one table.
 */
export interface Shorthand {
  readonly name: string
  /** In the order `serialize` reads their values. */
  readonly longhands: readonly string[]
  /**
   * The shorthand value that sets each longhand to the value at the same index, or
   * null when this shorthand cannot state that combination. Absent for shorthands
   * whose grammar qain does not write.
   */
  readonly serialize?: (values: readonly string[]) => string | null
}

const SIDES = ['top', 'right', 'bottom', 'left'] as const
const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const

/** `padding: 1px 2px` from `[1px, 2px, 1px, 2px]`, shortest form first. */
function sides(values: readonly string[]): string | null {
  if (values.some(hasTopLevelSpace)) return null
  const [top, right, bottom, left] = values
  if (left !== right) return `${top} ${right} ${bottom} ${left}`
  if (bottom !== top) return `${top} ${right} ${bottom}`
  if (right !== top) return `${top} ${right}`
  return top!
}

/** `gap: 8px` when both are 8px, `gap: 8px 16px` otherwise. */
function pair(values: readonly string[]): string | null {
  if (values.some(hasTopLevelSpace)) return null
  return values[0] === values[1] ? values[0]! : `${values[0]} ${values[1]}`
}

function join(values: readonly string[]): string {
  return values.join(' ')
}

/** `border` states one width, style and colour for all four sides, or none. */
function border(values: readonly string[]): string | null {
  const parts: string[] = []
  for (let i = 0; i < values.length; i += SIDES.length) {
    const group = values.slice(i, i + SIDES.length)
    if (group.some((value) => value !== group[0])) return null
    parts.push(group[0]!)
  }
  return parts.join(' ')
}

/** `7px 3px` is one elliptical corner, not two values a 4-value list could take. */
function hasTopLevelSpace(value: string): boolean {
  let depth = 0
  for (const char of value.trim()) {
    if (char === '(') depth++
    else if (char === ')') depth--
    else if (depth === 0 && /\s/.test(char)) return true
  }
  return false
}

const each = (pattern: string, parts: readonly string[]) =>
  parts.map((part) => pattern.replace('*', part))

/** Widest first, so a fold names the widest shorthand that states the change. */
export const SHORTHANDS: readonly Shorthand[] = [
  {
    name: 'border',
    longhands: [
      ...each('border-*-width', SIDES),
      ...each('border-*-style', SIDES),
      ...each('border-*-color', SIDES),
    ],
    serialize: border,
  },
  {
    name: 'background',
    longhands: [
      'background-image',
      'background-position-x',
      'background-position-y',
      'background-size',
      'background-repeat',
      'background-attachment',
      'background-origin',
      'background-clip',
      'background-color',
    ],
  },
  {
    name: 'font',
    longhands: [
      'font-style',
      'font-variant-caps',
      'font-weight',
      'font-stretch',
      'font-size',
      'line-height',
      'font-family',
    ],
  },
  { name: 'padding', longhands: each('padding-*', SIDES), serialize: sides },
  { name: 'margin', longhands: each('margin-*', SIDES), serialize: sides },
  { name: 'inset', longhands: [...SIDES], serialize: sides },
  { name: 'border-width', longhands: each('border-*-width', SIDES), serialize: sides },
  { name: 'border-style', longhands: each('border-*-style', SIDES), serialize: sides },
  { name: 'border-color', longhands: each('border-*-color', SIDES), serialize: sides },
  { name: 'border-radius', longhands: each('border-*-radius', CORNERS), serialize: sides },
  {
    name: 'text-decoration',
    longhands: [
      'text-decoration-line',
      'text-decoration-style',
      'text-decoration-color',
      'text-decoration-thickness',
    ],
    serialize: join,
  },
  ...SIDES.map((side) => ({
    name: `border-${side}`,
    longhands: each(`border-${side}-*`, ['width', 'style', 'color']),
    serialize: join,
  })),
  { name: 'flex', longhands: ['flex-grow', 'flex-shrink', 'flex-basis'], serialize: join },
  {
    name: 'outline',
    longhands: ['outline-width', 'outline-style', 'outline-color'],
    serialize: join,
  },
  {
    name: 'grid-template',
    longhands: ['grid-template-rows', 'grid-template-columns', 'grid-template-areas'],
    serialize: ([rows, columns, areas]) => (areas === 'none' ? `${rows} / ${columns}` : null),
  },
  { name: 'flex-flow', longhands: ['flex-direction', 'flex-wrap'], serialize: join },
  { name: 'gap', longhands: ['row-gap', 'column-gap'], serialize: pair },
  { name: 'overflow', longhands: ['overflow-x', 'overflow-y'], serialize: pair },
  { name: 'place-items', longhands: ['align-items', 'justify-items'], serialize: pair },
  { name: 'place-content', longhands: ['align-content', 'justify-content'], serialize: pair },
  { name: 'place-self', longhands: ['align-self', 'justify-self'], serialize: pair },
  ...(['padding', 'margin', 'inset'] as const).flatMap((box) =>
    (['block', 'inline'] as const).map((axis) => ({
      name: `${box}-${axis}`,
      longhands: [`${box}-${axis}-start`, `${box}-${axis}-end`],
      serialize: pair,
    })),
  ),
]

/** The shorthands that set `longhand`, e.g. `border`, `border-top` and `border-color`. */
const COVERING = new Map<string, Shorthand[]>()
for (const shorthand of SHORTHANDS) {
  for (const longhand of shorthand.longhands) {
    COVERING.set(longhand, [...(COVERING.get(longhand) ?? []), shorthand])
  }
}

export function shorthandsCovering(longhand: string): readonly Shorthand[] {
  return COVERING.get(longhand) ?? []
}
