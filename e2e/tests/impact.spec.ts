import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { type CdpSession, capture, type Snapshot } from '@qain/core'
import { buildReport, DEFAULT_CONFIG, type ImpactReport } from '@qain/impact'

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

test('groups changes under the design-system component that owns them', async ({ page }) => {
  const report = buildReport(
    [
      {
        name: 'checkout',
        before: await snap(page, '/impact-base.html'),
        after: await snap(page, '/impact-bumped.html'),
      },
    ],
    DEFAULT_CONFIG,
  )

  const button = report.components.find((c) => c.component === 'Button')
  expect(button, 'the Button component should appear in the report').toBeTruthy()
  expect(button!.snapshots).toEqual(['checkout'])
  // The label's colour lives on a span *inside* the button, and the span carries no
  // attribute of its own: it is only found by walking up to the nearest one.
  expect(button!.examples.some((path) => path.includes('span'))).toBe(true)
})
