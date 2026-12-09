import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { type CdpSession, capture, type Snapshot } from '@qain/core'
import {
  buildReport,
  DEFAULT_CONFIG,
  describeCauseImpact,
  formatImpactMarkdown,
  formatImpactText,
  type ImpactConfig,
  type ImpactReport,
  REPORT_VERSION,
} from '@qain/impact'

const require = createRequire(import.meta.url)
const cliManifest = require.resolve('@qain/cli/package.json')
const cli = join(dirname(cliManifest), require('@qain/cli/package.json').bin.qain)

async function snap(page: Page, path: string): Promise<Snapshot> {
  await page.goto(path)
  await page.evaluate(() => document.fonts.ready)
  const cdp = (await page.context().newCDPSession(page)) as unknown as CdpSession
  return capture(cdp, { rules: true, replay: true })
}

/** Writes `{ name: fixture }` as `<dir>/<name>.qain.json`, as `qain snap` would. */
async function snapSet(page: Page, dir: string, set: Record<string, string>): Promise<string> {
  for (const [name, fixture] of Object.entries(set)) {
    const file = join(dir, `${name}.qain.json`)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(await snap(page, fixture)))
  }
  return dir
}

function impact(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, 'impact', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
}

test.describe('the CLI', () => {
  let dir: string
  test.beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'qain-impact-'))
  })
  test.afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('pairs snapshots by relative path and reports an unpaired name', async ({ page }) => {
    const before = await snapSet(page, join(dir, 'before'), {
      checkout: '/impact-base.html',
      'pages/theme': '/theme-base.html',
      retired: '/base.html',
    })
    const after = await snapSet(page, join(dir, 'after'), {
      checkout: '/impact-base.html',
      'pages/theme': '/theme-changed.html',
      fresh: '/base.html',
    })

    const result = impact(dir, before, after, '--json')
    expect(result.status, result.stderr).toBe(1)
    const report = JSON.parse(result.stdout) as ImpactReport
    const status = Object.fromEntries(report.snapshots.map((s) => [s.name, s.status]))
    expect(status).toEqual({
      checkout: 'unchanged',
      fresh: 'added',
      'pages/theme': 'changed',
      retired: 'removed',
    })
  })

  test('exits 0 when two sets match, and 1 on a name present on one side only', async ({
    page,
  }) => {
    const before = await snapSet(page, join(dir, 'before'), { checkout: '/impact-base.html' })
    const same = await snapSet(page, join(dir, 'same'), { checkout: '/impact-base.html' })
    expect(impact(dir, before, same).status).toBe(0)

    const more = await snapSet(page, join(dir, 'more'), {
      checkout: '/impact-base.html',
      extra: '/base.html',
    })
    expect(impact(dir, before, more).status).toBe(1)
  })

  test('takes two snapshot files as well as two directories', async ({ page }) => {
    await snapSet(page, dir, { a: '/impact-base.html', b: '/impact-bumped.html' })
    const result = impact(dir, join(dir, 'a.qain.json'), join(dir, 'b.qain.json'), '--json')
    expect(result.status).toBe(1)
    expect((JSON.parse(result.stdout) as ImpactReport).snapshots.map((s) => s.name)).toEqual(['b'])
  })

  test('--shots renders each changed pair from the snapshots alone', async ({ page }) => {
    const before = await snapSet(page, join(dir, 'before'), {
      'pages/checkout': '/impact-base.html',
    })
    const after = await snapSet(page, join(dir, 'after'), {
      'pages/checkout': '/impact-bumped.html',
    })
    const browser = process.env.QAIN_CHROME_PATH ? ['--browser', process.env.QAIN_CHROME_PATH] : []

    const result = impact(dir, before, after, '--shots', join(dir, 'shots'), ...browser)
    expect(result.status, result.stderr).toBe(1)
    for (const file of ['before.png', 'after.png', 'diff.png']) {
      expect((await stat(join(dir, 'shots', 'pages', 'checkout', file))).size).toBeGreaterThan(0)
    }
  })

  test('ignoreIds in the config makes generated ids diff clean', async ({ page }) => {
    const before = await snapSet(page, join(dir, 'before'), { form: '/generated-ids-a.html' })
    const after = await snapSet(page, join(dir, 'after'), { form: '/generated-ids-b.html' })
    expect(impact(dir, before, after).status).toBe(1)

    await writeFile(join(dir, 'qain.impact.json'), JSON.stringify({ ignoreIds: ['mantine-*'] }))
    const clean = impact(dir, before, after, '--json')
    expect(clean.status, clean.stdout).toBe(0)
    expect((JSON.parse(clean.stdout) as ImpactReport).structure).toEqual([])
  })

  test('exits 2 on a broken run', async ({ page }) => {
    const before = await snapSet(page, join(dir, 'before'), { checkout: '/impact-base.html' })

    await mkdir(join(dir, 'broken'))
    await writeFile(join(dir, 'broken', 'checkout.qain.json'), '{ not json')
    const unreadable = impact(dir, before, join(dir, 'broken'))
    expect(unreadable.status).toBe(2)
    expect(unreadable.stderr).toContain('checkout.qain.json')

    expect(impact(dir, before, join(dir, 'missing')).status).toBe(2)
    expect(impact(dir, before, join(before, 'checkout.qain.json')).status).toBe(2)
  })

  test('the config is optional, and an old one says what replaced it', async ({ page }) => {
    const before = await snapSet(page, join(dir, 'before'), { checkout: '/impact-base.html' })

    // No qain.impact.json in the working directory: defaults apply.
    expect(impact(dir, before, before).status).toBe(0)

    await writeFile(
      join(dir, 'qain.impact.json'),
      JSON.stringify({ baseUrl: 'http://localhost:3000', targets: [] }),
    )
    const old = impact(dir, before, before)
    expect(old.status).toBe(2)
    expect(old.stderr).toContain('"baseUrl" is no longer read')
    expect(old.stderr).toContain('qain snap')

    await writeFile(join(dir, 'typo.json'), JSON.stringify({ componentAttribute: ['x'] }))
    const typo = impact(dir, before, before, '--config', join(dir, 'typo.json'))
    expect(typo.status).toBe(2)
    expect(typo.stderr).toContain('"componentAttribute"')

    const missing = impact(dir, before, before, '--config', join(dir, 'nope.json'))
    expect(missing.status, 'a config the user named has to exist').toBe(2)
  })
})

// ---------------------------------------------------------------------------
// The report

async function reportFor(
  page: Page,
  pairs: Record<string, [string, string]>,
  config: Partial<ImpactConfig> = {},
): Promise<ImpactReport> {
  const named = []
  for (const [name, [before, after]] of Object.entries(pairs)) {
    named.push({ name, before: await snap(page, before), after: await snap(page, after) })
  }
  return buildReport(named, { ...DEFAULT_CONFIG, ...config })
}

test('a theme token folds every node it reached into one row', async ({ page }) => {
  // Four chips and a note recolour, through an alias and a var() fallback. That is
  // dozens of changes (color, the borders that track it, contrast) and one edit.
  const report = await reportFor(page, {
    'pages/a': ['/theme-base.html', '/theme-changed.html'],
    'pages/b': ['/theme-base.html', '/theme-changed.html'],
  })

  expect(report.summary.changes).toBeGreaterThan(20)
  expect(report.causes).toHaveLength(1)
  const [accent] = report.causes
  expect(accent).toMatchObject({
    selector: ':root',
    property: '--accent',
    before: 'rgb(37, 99, 235)',
    after: 'rgb(220, 38, 38)',
    snapshots: ['pages/a', 'pages/b'],
  })
  expect(accent!.components).toEqual(['Chip', 'Note'])
  expect(accent!.changes).toBe(report.summary.explained)
  expect(accent!.source).toContain('theme-changed.html')
  expect(report.unexplained).toEqual([])
  expect(report.structure).toEqual([])
})

test('a container padding change is named, and its children land under it', async ({ page }) => {
  // The paragraphs narrow to fit, so they are the deepest nodes that resized and the
  // section's own resize reads as derived. The section's padding is still the cause,
  // and the paragraphs that narrowed are what it reached.
  const report = await reportFor(page, {
    section: ['/container-base.html', '/container-changed.html'],
  })

  expect(report.causes.map(describeCauseImpact)).toEqual(['.section { padding: 16px → 32px 40px }'])
  expect(report.causes[0]!.components).toEqual(['Section'])
  expect(report.causes[0]!.changes).toBe(3)
  expect(report.unexplained).toEqual([])
})

test('two edits on one node each count only the changes they explain', async ({ page }) => {
  // `.tag` changes colour and padding. The colour edit explains the colour and what
  // tracks it; the padding edit explains the resize. Neither explains the other's.
  const report = await reportFor(page, {
    tag: ['/two-causes-base.html', '/two-causes-changed.html'],
  })

  const row = (property: string) => report.causes.find((c) => c.property === property)!
  expect(report.causes.map(describeCauseImpact).sort()).toEqual([
    '.tag { color: rgb(37, 99, 235) → rgb(220, 38, 38) }',
    '.tag { padding: 4px → 12px }',
  ])
  expect(row('padding').changes, 'the resize is the only change padding explains').toBe(1)
  expect(row('color').changes).toBeGreaterThan(1)
  expect(row('color').changes + row('padding').changes).toBe(report.summary.explained)
  expect(formatImpactText(report)).not.toContain('overlap')
})

test('a change two edits both explain counts under each, and the text says so', async ({
  page,
}) => {
  const report = await reportFor(page, {
    tag: ['/two-causes-base.html', '/two-causes-wide.html'],
  })

  expect(report.causes.map((c) => c.property).sort()).toEqual(['min-width', 'padding'])
  expect(report.causes.map((c) => c.changes)).toEqual([1, 1])
  expect(report.summary.explained).toBe(1)
  expect(formatImpactText(report)).toContain('rows overlap')
  expect(formatImpactMarkdown(report)).toContain('rows overlap')
})

test('a token read through a var() shorthand is named as the cause', async ({ page }) => {
  // `.card { padding: var(--space); border-radius: var(--radius) }` is the same text
  // on both pages. Chromium leaves a var() shorthand unexpanded, so its longhands
  // carry no value of their own and only the shorthand names the token.
  const report = await reportFor(page, {
    card: ['/token-shorthand-base.html', '/token-shorthand-changed.html'],
  })

  expect(report.causes.map(describeCauseImpact).sort()).toEqual([
    ':root { --radius: 4px → 12px }',
    ':root { --space: 16px → 24px }',
  ])
  expect(report.causes.every((c) => c.source.includes('token-shorthand-changed.html'))).toBe(true)
  expect(report.unexplained).toEqual([])
})

test('a var() shorthand replaced by a value shows the value it replaced', async ({ page }) => {
  const report = await reportFor(page, {
    card: ['/token-shorthand-base.html', '/token-shorthand-local.html'],
  })

  expect(report.causes.map(describeCauseImpact)).toEqual(['.card { padding: var(--space) → 24px }'])
  expect(report.unexplained).toEqual([])
})

test('the longhands of one border fold into one row', async ({ page }) => {
  // Twelve longhands of one rule, and no shorthand that names them: the shape a
  // CSS-in-JS rule with no source text arrives in. They moved together, so they are
  // one edit. `.edge` has a top colour of its own, which `border` cannot state, so
  // only its width, style and colour each fold.
  const report = await reportFor(page, {
    rings: ['/border-fold-base.html', '/border-fold-changed.html'],
  })

  expect(report.causes.map(describeCauseImpact).sort()).toEqual([
    '.edge { border-color: <unset> → rgb(37, 99, 235) rgb(220, 38, 38) rgb(220, 38, 38) }',
    '.edge { border-style: <unset> → solid }',
    '.edge { border-width: <unset> → 2px }',
    '.ring { border: <unset> → 2px solid rgb(220, 38, 38) }',
  ])
})

test('groups changes under the component that owns them, collateral apart', async ({ page }) => {
  const report = await reportFor(page, {
    checkout: ['/impact-base.html', '/impact-bumped.html'],
  })

  // The label's colour lives on a span *inside* the button, and the span carries no
  // attribute of its own: it is only found by walking up to the nearest one.
  const label = report.causes.find((c) => c.property === 'color')!
  expect(label.selector).toBe('.acme-Button__label')
  expect(label.components).toEqual(['Button'])
  expect(label.example).toContain('span')

  const padding = report.causes.find((c) => c.property === 'padding')!
  expect(padding).toMatchObject({
    selector: '.acme-Button',
    before: '8px 16px',
    after: '14px 16px',
  })

  // The card sits below the button, so a taller button pushes it down. That is
  // collateral, counted and not billed as a regression.
  const card = report.components.find((c) => c.component === 'Card')!
  expect(card.collateral).toBe(card.changes)
  expect(card.causes).toBe(0)
  expect(report.unexplained).toEqual([])

  const trimmed = await reportFor(
    page,
    { checkout: ['/impact-base.html', '/impact-bumped.html'] },
    { omitDerived: true },
  )
  expect(trimmed.summary.collateral).toBe(0)
  expect(trimmed.components.map((c) => c.component)).not.toContain('Card')
  expect(trimmed.causes.map(describeCauseImpact)).toEqual(report.causes.map(describeCauseImpact))
})

test('a DOM change is structure, and a restyle nothing explains is unexplained', async ({
  page,
}) => {
  const report = await reportFor(page, {
    inserted: ['/base.html', '/inserted.html'],
    // A longer label widens the button: the text change explains it.
    relabelled: ['/ext-base.html', '/ext-longer-text.html'],
  })
  expect(report.structure.length).toBeGreaterThan(0)
  expect(report.structure.flatMap((g) => g.snapshots)).toEqual(
    expect.arrayContaining(['inserted', 'relabelled']),
  )
  expect(report.unexplained).toEqual([])

  // The same restyle with the stylesheet out of sight: the rendering moved, and no
  // declaration qain can see did.
  const before = await snap(page, '/theme-base.html')
  await page.goto('/theme-base.html')
  await page.addStyleTag({ content: '.chip { letter-spacing: 2px; }' })
  const cdp = (await page.context().newCDPSession(page)) as unknown as CdpSession
  const after = await capture(cdp, { rules: false })
  const blind = buildReport([{ name: 'theme', before, after }], DEFAULT_CONFIG)
  expect(blind.unexplained.map((g) => g.component)).toContain('Chip')
  expect(blind.warnings.join('\n')).toContain('qain snap --rules')
})

test('text, markdown and JSON carry the same report', async ({ page }) => {
  const report = await reportFor(page, {
    theme: ['/theme-base.html', '/theme-changed.html'],
    inserted: ['/base.html', '/inserted.html'],
  })
  const text = formatImpactText(report)
  const markdown = formatImpactMarkdown(report)
  const json = JSON.parse(JSON.stringify(report)) as ImpactReport

  const cause = describeCauseImpact(report.causes[0]!)
  expect(text).toContain(cause)
  expect(markdown).toContain(cause)
  expect(json.causes[0]).toEqual(report.causes[0])
  expect(json.qain).toBe(REPORT_VERSION)

  for (const output of [text, markdown]) {
    expect(output).toContain('the DOM itself changed')
    expect(output.indexOf(cause)).toBeLessThan(output.indexOf('the DOM itself changed'))
  }
})
