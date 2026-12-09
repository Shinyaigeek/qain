import type {
  CauseImpact,
  ComponentImpact,
  ImpactReport,
  ImpactSummary,
  SnapshotImpact,
  UncausedImpact,
} from './types.js'

export interface FormatOptions {
  color?: boolean
}

const ANSI = {
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  reset: '\x1b[0m',
}

function paint(text: string, code: string, color: boolean): string {
  return color ? `${code}${text}${ANSI.reset}` : text
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length)
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** At most `limit` names, then how many more. */
function list(names: string[], limit = 6): string {
  return names.length <= limit
    ? names.join(', ')
    : `${names.slice(0, limit).join(', ')} +${names.length - limit} more`
}

/** `.btn { padding: 8px 16px → 20px 16px }`, the way `qain diff` names a cause. */
export function describeCauseImpact(cause: CauseImpact): string {
  const scope = cause.selector ?? 'style=""'
  return `${scope} { ${cause.property}: ${cause.before ?? '<unset>'} → ${cause.after ?? '<unset>'} }`
}

const STATUS_TEXT: Record<SnapshotImpact['status'], string> = {
  changed: 'changed',
  unchanged: 'unchanged',
  added: 'added',
  removed: 'removed',
}

/** What each uncaused section means, in one line a reviewer can act on. */
const SECTIONS = {
  structure: 'structure: the DOM itself changed',
  unexplained: 'unexplained: the rendering changed and no declaration did',
} as const

function isClean(summary: ImpactSummary): boolean {
  return summary.changes === 0 && summary.added === 0 && summary.removed === 0
}

function headline(summary: ImpactSummary): string {
  if (isClean(summary)) return `no change across ${plural(summary.snapshots, 'snapshot')}`
  const parts = [
    `${summary.changed} of ${summary.snapshots} snapshots changed`,
    `${plural(summary.changes, 'change')} from ${plural(summary.causes, 'cause')}`,
  ]
  if (summary.added > 0) parts.push(`${summary.added} added`)
  if (summary.removed > 0) parts.push(`${summary.removed} removed`)
  return parts.join(' · ')
}

/** `170 explained · 3 structure · 5 collateral`, zeros left out. */
function split(counts: {
  explained: number
  structure: number
  unexplained: number
  collateral: number
}): string {
  return (['explained', 'structure', 'unexplained', 'collateral'] as const)
    .filter((bucket) => counts[bucket] > 0)
    .map((bucket) => `${counts[bucket]} ${bucket}`)
    .join(' · ')
}

/**
 * Said only when true: a change more than one cause explains, such as a resize on
 * a node whose `width` and `display` both moved, counts under each of them.
 */
function overlap(report: ImpactReport): string | null {
  const credited = report.causes.reduce((sum, cause) => sum + cause.changes, 0)
  if (credited <= report.summary.explained) return null
  return `rows overlap: a change with several causes counts under each, so they add up to ${credited}, not ${report.summary.explained}`
}

/** The terminal report. Causes first: "one token moved, and here is where" is the headline. */
export function formatImpactText(report: ImpactReport, options: FormatOptions = {}): string {
  const color = options.color ?? false
  const dim = (text: string) => paint(text, ANSI.dim, color)
  const lines: string[] = [paint(`qain impact — ${headline(report.summary)}`, ANSI.bold, color)]
  if (report.summary.changes > 0) lines.push(dim(split(report.summary)))

  if (report.causes.length > 0) {
    lines.push('', 'causes')
    const note = overlap(report)
    if (note) lines.push(`  ${dim(note)}`)
    for (const cause of report.causes) {
      lines.push(`  ${paint(describeCauseImpact(cause), ANSI.bold, color)}  ${dim(cause.source)}`)
      lines.push(
        `    ${plural(cause.changes, 'change')} in ${list(cause.components)} ${dim(`· ${list(cause.snapshots)}`)}`,
      )
      lines.push(`    ${dim(`e.g. ${cause.example}`)}`)
    }
  }

  for (const bucket of ['structure', 'unexplained'] as const) {
    const groups = report[bucket]
    if (groups.length === 0) continue
    lines.push('', SECTIONS[bucket])
    const width = Math.max(...groups.map((g) => g.component.length))
    for (const group of groups) {
      lines.push(
        `  ${pad(group.component, width)}  ${plural(group.changes, 'change')} ${dim(`· ${list(group.snapshots)}`)}`,
      )
      lines.push(`    ${dim(`e.g. ${group.example}`)}`)
    }
  }

  if (report.components.length > 0) {
    lines.push('', 'components')
    const width = Math.max(...report.components.map((c) => c.component.length))
    for (const component of report.components) {
      lines.push(`  ${pad(component.component, width)}  ${componentLine(component)}`)
    }
  }

  lines.push('', 'snapshots')
  const statusWidth = Math.max(0, ...report.snapshots.map((s) => STATUS_TEXT[s.status].length))
  const nameWidth = Math.max(0, ...report.snapshots.map((s) => s.name.length))
  for (const snapshot of report.snapshots) {
    const code =
      snapshot.status === 'changed'
        ? ANSI.red
        : snapshot.status === 'unchanged'
          ? ANSI.green
          : ANSI.yellow
    let line = `  ${paint(pad(STATUS_TEXT[snapshot.status], statusWidth), code, color)}  ${pad(snapshot.name, nameWidth)}`
    if (snapshot.status === 'changed') {
      line += `  ${plural(snapshot.changes, 'change')}  ${dim(list(snapshot.components, 4))}`
    }
    lines.push(line.trimEnd())
  }

  for (const warning of report.warnings) {
    lines.push(paint(`warning: ${warning}`, ANSI.yellow, color))
  }

  return lines.join('\n')
}

function componentLine(component: ComponentImpact): string {
  return [plural(component.changes, 'change'), plural(component.causes, 'cause'), split(component)]
    .filter(Boolean)
    .join(' · ')
}

/** A PR comment. Causes as the table up top; everything else folded away. */
export function formatImpactMarkdown(report: ImpactReport): string {
  const { summary } = report
  const out: string[] = ['### qain impact', '']

  if (isClean(summary)) {
    out.push(`No change across ${plural(summary.snapshots, 'snapshot')}.`)
    return `${out.join('\n')}\n`
  }

  out.push(`**${headline(summary)}**${summary.changes > 0 ? ` (${split(summary)})` : ''}`)

  if (report.causes.length > 0) {
    out.push('', '| cause | changes | components | snapshots |', '| --- | ---: | --- | --- |')
    for (const cause of report.causes) {
      out.push(
        `| \`${cell(describeCauseImpact(cause))}\` ${cell(cause.source)} | ${cause.changes} | ${cell(list(cause.components))} | ${cell(list(cause.snapshots))} |`,
      )
    }
    const note = overlap(report)
    if (note) out.push('', `_${note}._`)
  }

  for (const bucket of ['structure', 'unexplained'] as const) {
    const groups = report[bucket]
    if (groups.length === 0) continue
    out.push('', `<details><summary>${SECTIONS[bucket]} (${total(groups)})</summary>`, '')
    out.push('| component | changes | snapshots | e.g. |', '| --- | ---: | --- | --- |')
    for (const group of groups) {
      out.push(
        `| ${cell(group.component)} | ${group.changes} | ${cell(list(group.snapshots))} | \`${cell(group.example)}\` |`,
      )
    }
    out.push('', '</details>')
  }

  if (report.components.length > 0) {
    out.push('', '<details><summary>Components</summary>', '')
    out.push('| component | changes | causes | split |', '| --- | ---: | ---: | --- |')
    for (const component of report.components) {
      out.push(
        `| ${cell(component.component)} | ${component.changes} | ${component.causes} | ${split(component)} |`,
      )
    }
    out.push('', '</details>')
  }

  const notable = report.snapshots.filter((s) => s.status !== 'unchanged')
  if (notable.length > 0) {
    out.push('', '<details><summary>Snapshots</summary>', '')
    out.push('| snapshot | status | changes |', '| --- | --- | ---: |')
    for (const snapshot of notable) {
      out.push(`| ${cell(snapshot.name)} | ${STATUS_TEXT[snapshot.status]} | ${snapshot.changes} |`)
    }
    out.push('', '</details>')
  }

  for (const warning of report.warnings) out.push('', `> ⚠️ ${warning}`)

  return `${out.join('\n')}\n`
}

function total(groups: UncausedImpact[]): number {
  return groups.reduce((sum, group) => sum + group.changes, 0)
}

/** A pipe would end the table cell early. */
function cell(text: string): string {
  return text.replace(/\|/g, '\\|')
}
