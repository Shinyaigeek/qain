import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { buildReport } from './aggregate.js'
import { hasTextRuns, renderShots } from './shots.js'
import { loadPairs, type NamedPair } from './snapshots.js'
import type { ImpactConfig, ImpactReport } from './types.js'

export interface RunOptions {
  /** Write before/after/diff PNGs for every changed snapshot into this directory. */
  shotsDir?: string
  /** Chromium executable for `shotsDir`, when not using the bundled one. */
  browser?: string
}

/**
 * Pairs two snapshot sets, diffs each pair, and folds the results into one
 * blast-radius report.
 *
 * Building, serving and capturing the app are the caller's: `qain snap`,
 * @qain/storybook or @qain/playwright write the snapshots, on whatever two
 * revisions are being compared. Only `shotsDir` needs a browser, to rasterize
 * the snapshots it already has.
 */
export async function runImpact(
  beforePath: string,
  afterPath: string,
  config: ImpactConfig,
  options: RunOptions = {},
): Promise<ImpactReport> {
  const pairs = await loadPairs(beforePath, afterPath)
  const report = buildReport(pairs, config)
  if (options.shotsDir) await writeShots(pairs, report, options.shotsDir, options.browser)
  return report
}

/**
 * One before/after/diff triptych per changed snapshot, rendered from the snapshots
 * alone. Needs the text rectangles on both sides; a pair captured without them is
 * skipped rather than failing the run.
 */
async function writeShots(
  pairs: NamedPair[],
  report: ImpactReport,
  dir: string,
  executablePath: string | undefined,
): Promise<void> {
  const changed = new Set(report.snapshots.filter((s) => s.status === 'changed').map((s) => s.name))
  const drawable = pairs.filter(
    (pair) =>
      changed.has(pair.name) &&
      pair.before &&
      pair.after &&
      hasTextRuns(pair.before) &&
      hasTextRuns(pair.after),
  )
  if (drawable.length === 0) return

  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  })
  try {
    const page = await browser.newPage()
    for (const pair of drawable) {
      const out = join(dir, pair.name)
      await mkdir(out, { recursive: true })
      const shots = await renderShots(page, pair.before!, pair.after!)
      await writeFile(join(out, 'before.png'), shots.before)
      await writeFile(join(out, 'after.png'), shots.after)
      await writeFile(join(out, 'diff.png'), shots.diff)
    }
  } finally {
    await browser.close()
  }
}
