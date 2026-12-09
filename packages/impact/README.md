# @qain/impact

**Hand it two snapshot sets, get back the blast radius.**

A library bump, a theme edit, a one-line component tweak: the question is always
the same. *What does this actually change, and where?* `@qain/impact` pairs the
snapshots you captured before and after the change, diffs each pair, and folds
the result into one row per cause: the declaration that moved, the components it
reached, and the pages it reached them on.

```
qain impact — 3 of 12 snapshots changed · 187 changes from 2 causes
171 explained · 2 structure · 14 collateral

causes
  :root { --accent: rgb(37, 99, 235) → rgb(220, 38, 38) }  tokens.css:7:3
    164 changes in Button, Chip, Link, Tabs · checkout, settings, storybook/button
    e.g. html > body > main > button[data-testid=pay] > span
  .acme-Card { padding: 12px → 16px }  card.css:14:3
    7 changes in Card · checkout
    e.g. html > body > main > div > section

structure: the DOM itself changed
  Tabs  2 changes · settings
    e.g. html > body > main > div > div(2) > button

components
  Button  84 changes · 1 cause · 84 explained
  Chip    46 changes · 1 cause · 46 explained
  ...

snapshots
  changed    checkout          93 changes  Button, Card, Chip
  changed    settings          80 changes  Tabs, Link, Button
  changed    storybook/button  14 changes  Button
  unchanged  billing
  ...
```

A theme edit that recolours every button is one row, not one row per button. A
change reached through a custom property is named by the token that moved:
`color: var(--accent)` reads the same before and after, so qain follows the
`var()` up the tree to the `--accent` that changed.

## Install

```sh
pnpm add -D @qain/cli     # the `qain impact` command
pnpm add -D @qain/impact  # the library, if you want to build your own report
```

## Capture, then compare

Building, serving and capturing the app are yours. qain does not know how your
pages are built or where they are served, and `impact` never launches them. It
reads snapshots that `qain snap`, [`@qain/storybook`](../storybook) or
[`@qain/playwright`](../playwright) wrote, one set per revision:

```sh
# on the base revision, with the app served at :3000
qain snap http://localhost:3000/checkout --rules -o before/checkout.qain.json
qain snap http://localhost:3000/settings --rules -o before/settings.qain.json

# on the PR revision, the same pages
qain snap http://localhost:3000/checkout --rules -o after/checkout.qain.json
qain snap http://localhost:3000/settings --rules -o after/settings.qain.json

qain impact before/ after/
```

Capture with `--rules` on both sides. The matched rules are what let a change
be traced to its declaration; without them every restyle reports as
unexplained, and the report warns.

Each argument is a directory of `*.qain.json`, walked recursively, or a single
snapshot file. Directories pair by relative path: `before/pages/checkout.qain.json`
pairs with `after/pages/checkout.qain.json`, and the pair is named
`pages/checkout`. A name on one side only is reported as `added` or `removed`.

```sh
qain impact before/ after/ --markdown impact.md   # + a PR comment
qain impact before/ after/ --shots shots/         # + before/after/diff PNGs per changed pair
qain impact before/ after/ --json                 # the report as data
```

Exit code is `0` when nothing changed, `1` when something did **or a name is on
one side only**, and `2` on a broken run: an unreadable snapshot, or a bad
config. A page captured on one side only is unreviewed rather than clean, and
exiting `0` on one would be the silent miss the whole tool exists to prevent.

## Reading the report

Every change lands in exactly one place.

- **causes.** One row per distinct declaration that changed: selector, property,
  and its value before and after. The source location is shown but is not part of
  the identity, because a rebuilt bundle renames its file and the same edit must
  still fold into one row. Widest reach first. A row counts only the changes its
  declaration explains: on a node whose `color` and `padding` both changed, the
  resize counts under `padding` and the colour under `color`. A change that two
  declarations both explain, such as a resize on a node whose `padding` and
  `width` both moved, counts under each, and the report says the rows overlap.
- **structure.** The DOM itself changed: a node added or removed, an attribute,
  text. A restyle of that same node that no declaration explains lands here too,
  since a longer label is why its button grew.
- **unexplained.** The rendering changed and no declaration qain can see did. A
  stylesheet captured without `--rules`, or a rule that stopped matching. This is
  the section to read closely.
- **collateral.** A node that only moved, or only resized to fit something else.
  Counted in the totals, not listed. `--omit-derived` drops it.

A container whose own padding changed is still named, even though its resize is
classified as collateral: its children narrowed to fit, so they are the deepest
nodes that resized. Those children count under the container's cause.

## Configure

Everything is optional. `qain impact` reads `qain.impact.json` from the working
directory when it exists, or the file `--config` names:

```json
{
  "componentAttributes": ["data-component", "data-qain-component"],
  "ignoreIds": ["mantine-*", "«r*»*"],
  "omitDerived": false
}
```

| key | default | what |
| --- | --- | --- |
| `componentAttributes` | `data-component`, `data-qain-component` | Attributes carrying a component name, tried in order on each ancestor. |
| `ignoreIds` | none | Globs for ids a library generates per page load. See below. |
| `omitDerived` | `false` | Drop collateral from the report. Same as `--omit-derived`. |

Any other key is an error that names it. A config from before `impact` took
snapshot sets (`targets`, `baseUrl`, `baselineDir`, ...) fails with a pointer to
`qain snap`.

### Generated ids

Mantine, Ark UI and React's `useId` mint ids per page load:
`mantine-7zbizd9a0`, `«r4»`. qain keys a node on its `id`, so two captures of the
same page diff as a removed and an added subtree. List the patterns in
`ignoreIds`, or pass `--ignore-id 'mantine-*'`, and those ids are treated as
absent. `*` matches any run of characters. Every attribute token matching a
pattern, `for` and `aria-labelledby` included, is masked as the pattern, so a
reference to a generated id does not surface as an attribute change either.

## Where component names come from

A snapshot holds tags, attributes, roles and paths. It has no component identity, so
something has to put the name in the DOM. If your design system ships React
components, that something is the design system itself:

```jsx
export function Button(props) {
  return <button data-component="Button" className={styles.button} {...props} />
}
```

One line per component, in a repository you already own. No babel plugin, no Vite
plugin, no fiber introspection, and nothing that breaks when React changes its
internals. It also makes the report independent of how you write CSS: Tailwind,
CSS Modules and emotion all group identically.

The attribute sits on the component's root element, but the element that actually
changed is usually a descendant: the span inside the button, not the button. The
report walks up from each changed node to the nearest ancestor carrying one of
`componentAttributes`, so descendants land under their owner. Anything with no such
ancestor is grouped under `(ungrouped)`.

**Add the attribute one release before you need the analysis.** Both sides of the
comparison have to carry it.

## What it cannot do

**Runtime CSS-in-JS loses its source location.** emotion and styled-components
inject stylesheets at runtime, so the rules point at the document and an offset
into the injected sheet, never `Button.tsx:14`. The cause row still names the
selector, property and values; only the source string degrades.

## Library

The command is a thin shell over exported functions. `buildReport` is pure, so you
can drive it with snapshots from anywhere:

```ts
import { buildReport, DEFAULT_CONFIG, formatImpactMarkdown, loadPairs } from '@qain/impact'

const pairs = await loadPairs('before', 'after')
const report = buildReport(pairs, { ...DEFAULT_CONFIG, ignoreIds: ['mantine-*'] })
console.log(formatImpactMarkdown(report))
```

MIT © Shinyaigeek
