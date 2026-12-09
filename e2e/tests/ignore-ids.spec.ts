import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { type CdpSession, capture, diff, rekey, type Snapshot } from '@qain/core'

const require = createRequire(import.meta.url)
const cliManifest = require.resolve('@qain/cli/package.json')
const cli = join(dirname(cliManifest), require('@qain/cli/package.json').bin.qain)

async function snap(page: Page, path: string, edit?: () => void): Promise<Snapshot> {
  await page.goto(path)
  if (edit) await page.evaluate(edit)
  await page.evaluate(() => document.fonts.ready)
  const cdp = (await page.context().newCDPSession(page)) as unknown as CdpSession
  return capture(cdp, { rules: true })
}

test('ids generated per page load diff clean once ignored', async ({ page }) => {
  const before = await snap(page, '/generated-ids-a.html')
  const after = await snap(page, '/generated-ids-b.html')

  // Keyed on `#mantine-<suffix>`, every node under the field reads as removed and
  // re-added: the page did not change, only the suffix.
  const raw = diff(before, after)
  expect(raw.changes.some((c) => c.kind === 'removed')).toBe(true)
  expect(raw.changes.some((c) => c.kind === 'added')).toBe(true)

  expect(diff(before, after, { ignoreIds: ['mantine-*'] }).changes).toEqual([])
})

test('an id reference does not surface as an attribute change', async ({ page }) => {
  const before = rekey(await snap(page, '/generated-ids-a.html'), { ignoreIds: ['mantine-*'] })
  const after = rekey(await snap(page, '/generated-ids-b.html'), { ignoreIds: ['mantine-*'] })

  const input = after.states[0]!.nodes.find((n) => n.tag === 'input')!
  expect(input.attrs.id).toBe('mantine-*')
  expect(input.attrs['aria-labelledby']).toBe('mantine-*')
  const label = before.states[0]!.nodes.find((n) => n.tag === 'label')!
  expect(label.attrs.for).toBe('mantine-*')
  expect(label.path).not.toContain('#mantine')
})

test('ignoring ids still reports a reference that really changed', async ({ page }) => {
  const before = await snap(page, '/generated-ids-a.html')
  const after = await snap(page, '/generated-ids-b.html', () => {
    document.querySelector('input')!.setAttribute('aria-describedby', 'terms')
  })

  const changes = diff(before, after, { ignoreIds: ['mantine-*'] }).changes
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({
    kind: 'attr',
    attribute: 'aria-describedby',
    before: 'mantine-*',
    after: 'terms',
  })
})

test('no patterns leaves the snapshot untouched', async ({ page }) => {
  const snapshot = await snap(page, '/generated-ids-a.html')
  expect(rekey(snapshot, { ignoreIds: [] })).toBe(snapshot)
})

test('qain diff --ignore-id is repeatable and gates on the rekeyed diff', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'qain-ignore-id-'))
  try {
    const a = join(dir, 'a.qain.json')
    const b = join(dir, 'b.qain.json')
    await writeFile(a, JSON.stringify(await snap(page, '/generated-ids-a.html')))
    await writeFile(b, JSON.stringify(await snap(page, '/generated-ids-b.html')))
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cli, 'diff', a, b, '--no-color', ...args], { encoding: 'utf8' })

    expect(run().status).toBe(1)
    expect(run('--ignore-id', 'mantine-*').status).toBe(0)
    expect(run('--ignore-id', 'other-*', '--ignore-id', 'mantine-*').status).toBe(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
