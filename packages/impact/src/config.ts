import { readFile } from 'node:fs/promises'
import type { ImpactConfig } from './types.js'

export const DEFAULT_CONFIG_FILE = 'qain.impact.json'

export const DEFAULT_CONFIG: ImpactConfig = {
  componentAttributes: ['data-component', 'data-qain-component'],
  ignoreIds: [],
  omitDerived: false,
}

export class ConfigError extends Error {}

/**
 * Keys an older `qain.impact.json` carried, from when `qain impact` captured pages
 * itself. Named so the error says what to do instead of only that the key is unknown.
 */
const REMOVED_KEYS = new Set([
  'targets',
  'baseUrl',
  'baselineDir',
  'viewport',
  'states',
  'browser',
  'origins',
])

/**
 * Reads the config. Every key is optional, and a missing file is fine unless the
 * caller named it: `qain impact` runs on defaults.
 */
export async function loadConfig(
  path: string,
  options: { required?: boolean } = {},
): Promise<ImpactConfig> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !options.required) {
      return { ...DEFAULT_CONFIG }
    }
    throw new ConfigError(`cannot read config ${path}: ${(error as Error).message}`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new ConfigError(`${path} is not valid JSON: ${(error as Error).message}`)
  }
  return parseConfig(parsed, path)
}

export function parseConfig(input: unknown, path: string): ImpactConfig {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ConfigError(`${path} must contain a JSON object`)
  }

  for (const key of Object.keys(input)) {
    if (key in DEFAULT_CONFIG) continue
    if (REMOVED_KEYS.has(key)) {
      throw new ConfigError(
        `${path}: "${key}" is no longer read. qain impact compares snapshots you capture ` +
          'yourself: run `qain snap` (or @qain/storybook, @qain/playwright) on each side, ' +
          'then `qain impact <before> <after>`.',
      )
    }
    throw new ConfigError(
      `${path}: unknown key "${key}"; allowed: ${Object.keys(DEFAULT_CONFIG).join(', ')}`,
    )
  }

  const config = input as Partial<Record<keyof ImpactConfig, unknown>>
  return {
    componentAttributes: stringList(config.componentAttributes, 'componentAttributes', path) ?? [
      ...DEFAULT_CONFIG.componentAttributes,
    ],
    ignoreIds: stringList(config.ignoreIds, 'ignoreIds', path) ?? [],
    omitDerived: flag(config.omitDerived, 'omitDerived', path) ?? DEFAULT_CONFIG.omitDerived,
  }
}

function stringList(value: unknown, key: string, path: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new ConfigError(`${path}: "${key}" must be an array of strings`)
  }
  return value
}

function flag(value: unknown, key: string, path: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new ConfigError(`${path}: "${key}" must be true or false`)
  return value
}
