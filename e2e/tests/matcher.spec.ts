import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FORMAT_VERSION } from '@qain/core'
import { expect, test } from '@qain/playwright'

// The matcher writes a baseline on first run and fails, exactly as Playwright's
// own toHaveScreenshot does — a run that silently passes because there was
// nothing to compare against is worse than useless in CI.

test('writes a baseline on first run, then matches it', async ({ page }, testInfo) => {
  const dir = await mkdtemp(join(tmpdir(), 'qain-'))
  const path = join(dir, 'baseline.qain.json')
  try {
    await page.goto('/base.html')
    await page.evaluate(() => document.fonts.ready)

    // First run: no baseline yet.
    await expect(async () => {
      await expect(page).toMatchStyleSnapshot({ path })
    }).rejects.toThrow(/created a new style baseline/)

    const written = JSON.parse(await readFile(path, 'utf8'))
    expect(written.qain).toBe(FORMAT_VERSION)
    expect(written.states[0].state).toBe('default')

    // Second run: the page has not changed.
    await expect(page).toMatchStyleSnapshot({ path })
  } finally {
    await rm(dir, { recursive: true, force: true })
    void testInfo
  }
})

test('fails with a readable diff and attaches a report', async ({ page }, testInfo) => {
  const dir = await mkdtemp(join(tmpdir(), 'qain-'))
  const path = join(dir, 'baseline.qain.json')
  try {
    await page.goto('/base.html')
    await page.evaluate(() => document.fonts.ready)
    await expect(async () => {
      await expect(page).toMatchStyleSnapshot({ path })
    }).rejects.toThrow()

    await page.goto('/contrast-regression.html')
    await page.evaluate(() => document.fonts.ready)

    let message = ''
    try {
      await expect(page).toMatchStyleSnapshot({ path })
    } catch (error) {
      message = (error as Error).message
    }

    expect(message).toContain('style snapshot does not match')
    expect(message).toContain('color:')
    expect(message).toContain('WCAG AA-normal')

    const attached = testInfo.attachments.map((a) => a.name)
    expect(attached.some((n) => n.endsWith('-diff.html'))).toBe(true)
    expect(attached.some((n) => n.endsWith('-actual.json'))).toBe(true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('attaches a replay when the snapshots were captured for it', async ({ page }, testInfo) => {
  const dir = await mkdtemp(join(tmpdir(), 'qain-'))
  const path = join(dir, 'baseline.qain.json')
  try {
    await page.goto('/base.html')
    await page.evaluate(() => document.fonts.ready)
    await expect(async () => {
      await expect(page).toMatchStyleSnapshot({ path, replay: true })
    }).rejects.toThrow(/created a new style baseline/)

    await page.goto('/derived-shift.html')
    await page.evaluate(() => document.fonts.ready)
    await expect(async () => {
      await expect(page).toMatchStyleSnapshot({ path, replay: true })
    }).rejects.toThrow(/does not match/)

    const replay = testInfo.attachments.find((a) => a.name.endsWith('-replay.html'))
    expect(replay).toBeDefined()
    expect(replay!.contentType).toBe('text/html')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// --update-snapshots is fixed for a whole run, so the modes this suite does not
// run under are exercised through a nested Playwright process.
const playwrightCli = createRequire(import.meta.url).resolve('@playwright/test/cli')

function firstRun(baselinePath: string, flags: string[]) {
  const config = join(import.meta.dirname, '../fixtures/update-mode')
  const output = join(baselinePath, '../test-results')
  const args = [playwrightCli, 'test', '-c', config, '--output', output, ...flags]
  return spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, QAIN_BASELINE: baselinePath },
  })
}

test('--update-snapshots=missing creates the baseline and passes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qain-'))
  const path = join(dir, 'baseline.qain.json')
  try {
    const run = firstRun(path, ['--update-snapshots=missing'])
    expect(run.stdout + run.stderr).toContain('1 passed')
    expect(run.status).toBe(0)
    expect(JSON.parse(await readFile(path, 'utf8')).qain).toBe(FORMAT_VERSION)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('without the flag, the run that creates the baseline fails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qain-'))
  const path = join(dir, 'baseline.qain.json')
  try {
    const run = firstRun(path, [])
    expect(run.stdout + run.stderr).toContain('created a new style baseline')
    expect(run.status).toBe(1)
    expect(JSON.parse(await readFile(path, 'utf8')).qain).toBe(FORMAT_VERSION)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
