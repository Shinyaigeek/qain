import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import type { Snapshot } from '@qain/core'

export const SNAPSHOT_SUFFIX = '.qain.json'

/** A snapshot on one side, the other, or both. Never neither. */
export type NamedPair =
  | { name: string; before: Snapshot; after: Snapshot }
  | { name: string; before: Snapshot; after?: undefined }
  | { name: string; before?: undefined; after: Snapshot }

/** A run that cannot produce a report: a file that is not a snapshot, a bad argument. */
export class InputError extends Error {}

/**
 * Pairs two snapshot sets by name. Each side is a directory, walked recursively,
 * or a single snapshot file. A directory's snapshots are named by their path
 * relative to it, without the suffix, so `pages/checkout.qain.json` pairs with
 * the file at the same relative path on the other side.
 */
export async function loadPairs(beforePath: string, afterPath: string): Promise<NamedPair[]> {
  const [beforeIsDir, afterIsDir] = await Promise.all([
    isDirectory(beforePath),
    isDirectory(afterPath),
  ])
  if (beforeIsDir !== afterIsDir) {
    throw new InputError(
      `${beforeIsDir ? beforePath : afterPath} is a directory and ` +
        `${beforeIsDir ? afterPath : beforePath} is not; pass two directories or two snapshot files`,
    )
  }

  if (!beforeIsDir) {
    return [
      {
        name: nameOf(basename(afterPath)),
        before: await readSnapshot(beforePath),
        after: await readSnapshot(afterPath),
      },
    ]
  }

  const [before, after] = await Promise.all([listSnapshots(beforePath), listSnapshots(afterPath)])
  const names = [...new Set([...before.keys(), ...after.keys()])].sort()
  return Promise.all(
    names.map(async (name): Promise<NamedPair> => {
      const from = before.get(name)
      const to = after.get(name)
      if (from && to)
        return { name, before: await readSnapshot(from), after: await readSnapshot(to) }
      if (from) return { name, before: await readSnapshot(from) }
      return { name, after: await readSnapshot(to!) }
    }),
  )
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    throw new InputError(`cannot read ${path}: ${(error as Error).message}`)
  }
}

/** Snapshot name to file path, for every snapshot under `dir`. */
async function listSnapshots(dir: string): Promise<Map<string, string>> {
  const entries = await readdir(dir, { recursive: true })
  const out = new Map<string, string>()
  for (const entry of entries) {
    if (!entry.endsWith(SNAPSHOT_SUFFIX)) continue
    out.set(nameOf(entry.split(sep).join('/')), join(dir, entry))
  }
  return out
}

function nameOf(relativePath: string): string {
  return relativePath.endsWith(SNAPSHOT_SUFFIX)
    ? relativePath.slice(0, -SNAPSHOT_SUFFIX.length)
    : relativePath
}

export async function readSnapshot(path: string): Promise<Snapshot> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    throw new InputError(`cannot read snapshot ${path}: ${(error as Error).message}`)
  }
  const snapshot = parsed as Snapshot
  if (typeof snapshot?.qain !== 'number' || !Array.isArray(snapshot.states)) {
    throw new InputError(`${path} is not a qain snapshot`)
  }
  return snapshot
}
