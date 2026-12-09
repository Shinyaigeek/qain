import type { CauseRef, ComponentImpact, ImpactReport, SnapshotImpact } from './types.js'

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

function describeCause(cause: CauseRef): string {
  const selector = cause.selector ?? 'inline style'
  const from = cause.before ?? '(unset)'
  const to = cause.after ?? '(unset)'
  return `${selector} { ${cause.property}: ${from} → ${to} }  ${cause.source}`
}

const STATUS_TEXT: Record<SnapshotImpact['status'], string> = {
  changed: 'changed',
  unchanged: 'unchanged',
  added: 'added',
  removed: 'removed',
}

/** The terminal report. */
export function formatImpactText(report: ImpactReport, options: FormatOptions = {}): string {
  const color = options.color ?? false
  const { summary } = report
  const lines: string[] = []

  const headline =
    summary.changes === 0 && summary.added === 0 && summary.removed === 0
      ? `qain impact — no change across ${plural(summary.snapshots, 'snapshot')}`
      : `qain impact — ${summary.changed} of ${summary.snapshots} snapshots changed · ` +
        `${plural(summary.changes, 'change')} (${summary.primary} primary, ${summary.derived} derived)`
  lines.push(paint(headline, ANSI.bold, color))

  if (report.components.length > 0) {
    lines.push('', 'components')
    for (const component of report.components) {
      lines.push(`  ${paint(component.component, ANSI.bold, color)}  ${countsOf(component)}`)
      lines.push(`    ${paint(`in ${component.snapshots.join(', ')}`, ANSI.dim, color)}`)
      for (const cause of component.causes) {
        lines.push(`    ${paint('←', ANSI.dim, color)} ${describeCause(cause)}`)
      }
      for (const example of component.examples.slice(0, 1)) {
        lines.push(`    ${paint(`e.g. ${example}`, ANSI.dim, color)}`)
      }
    }
  }

  lines.push('', 'snapshots')
  const statusWidth = Math.max(0, ...report.snapshots.map((t) => STATUS_TEXT[t.status].length))
  const nameWidth = Math.max(0, ...report.snapshots.map((t) => t.name.length))
  for (const snapshot of report.snapshots) {
    const code =
      snapshot.status === 'changed'
        ? ANSI.red
        : snapshot.status === 'unchanged'
          ? ANSI.green
          : ANSI.yellow
    let line = `  ${paint(pad(STATUS_TEXT[snapshot.status], statusWidth), code, color)}  ${pad(snapshot.name, nameWidth)}`
    if (snapshot.status === 'changed') {
      line += `  ${plural(snapshot.changes, 'change')} (${snapshot.primary} primary)`
      if (snapshot.components.length > 0) {
        line += `  ${paint(snapshot.components.slice(0, 4).join(', '), ANSI.dim, color)}`
      }
    }
    lines.push(line)
  }

  for (const warning of report.warnings) {
    lines.push(paint(`warning: ${warning}`, ANSI.yellow, color))
  }

  return lines.join('\n')
}

function countsOf(component: ComponentImpact): string {
  return `${plural(component.changes, 'change')} (${component.primary} primary)`
}

/** A PR comment. Same information, folded so it does not dominate the thread. */
export function formatImpactMarkdown(report: ImpactReport): string {
  const { summary } = report
  const out: string[] = ['### qain impact', '']

  if (summary.changes === 0 && summary.added === 0 && summary.removed === 0) {
    out.push(`No style change across ${plural(summary.snapshots, 'snapshot')}.`)
    return `${out.join('\n')}\n`
  }

  out.push(
    `**${summary.changed} of ${summary.snapshots} snapshots changed** — ` +
      `${plural(summary.changes, 'change')} (${summary.primary} primary, ${summary.derived} derived) ` +
      `across ${plural(summary.components, 'component')}.`,
  )

  if (report.components.length > 0) {
    out.push('', '<details><summary>Components</summary>', '')
    for (const component of report.components) {
      out.push(
        `**${component.component}** — ${countsOf(component)} in ${component.snapshots.join(', ')}`,
      )
      for (const cause of component.causes) out.push(`- \`${describeCause(cause)}\``)
      out.push('')
    }
    out.push('</details>')
  }

  const notable = report.snapshots.filter((t) => t.status !== 'unchanged')
  if (notable.length > 0) {
    out.push(
      '',
      '<details><summary>Snapshots</summary>',
      '',
      '| snapshot | status | changes |',
      '| --- | --- | ---: |',
    )
    for (const snapshot of notable) {
      out.push(`| ${snapshot.name} | ${STATUS_TEXT[snapshot.status]} | ${snapshot.changes} |`)
    }
    out.push('', '</details>')
  }

  for (const warning of report.warnings) out.push('', `> ⚠️ ${warning}`)

  return `${out.join('\n')}\n`
}
