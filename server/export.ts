import { Temporal } from '@js-temporal/polyfill'
import {
  children,
  entries,
  progress,
  type List,
  type Section,
  type Task,
  type Workspace,
} from '../shared/model.ts'

const priorityLabels: Record<string, string> = {
  high: '高优先级',
  medium: '中优先级',
  low: '低优先级',
}

export function workspaceToMarkdown(w: Workspace): string {
  const all = entries(w)
  const lists = all
    .filter((e): e is List => e.kind === 'list')
    .sort((a, b) => Number(b.inbox) - Number(a.inbox))
  const lines: string[] = ['# MinTODO 导出', '']

  function renderTask(task: Task, depth: number) {
    const indent = '  '.repeat(depth)
    const done = progress(w, task).complete
    const meta: string[] = []
    if (task.priority && task.priority !== 'none') {
      meta.push(`[${priorityLabels[task.priority] ?? task.priority}]`)
    }
    if (task.due) {
      meta.push(`截止 ${task.due}${task.time ? ' ' + task.time : ''}`)
    }
    if (task.location) meta.push(`地点 ${task.location}`)
    if (task.tags.length) meta.push(task.tags.map((t) => `#${t}`).join(' '))
    lines.push(
      `${indent}- [${done ? 'x' : ' '}] ${task.title}${meta.length ? ' — ' + meta.join(' · ') : ''}`,
    )
    if (task.notes.trim()) {
      for (const noteLine of task.notes.trim().split(/\r?\n/)) {
        lines.push(`${indent}  > ${noteLine}`)
      }
    }
    for (const kid of children(w, task.id)) {
      renderTask(kid, depth + 1)
    }
  }

  for (const list of lists) {
    lines.push(`## ${list.title}`, '')
    const rootTasks = all.filter(
      (e): e is Task =>
        e.kind === 'task' &&
        e.listId === list.id &&
        e.sectionId === null &&
        e.parentId === null,
    )
    for (const task of rootTasks) renderTask(task, 0)
    if (rootTasks.length) lines.push('')

    const sections = all.filter(
      (e): e is Section => e.kind === 'section' && e.listId === list.id,
    )
    for (const section of sections) {
      lines.push(`### ${section.title}`, '')
      const sectionTasks = all.filter(
        (e): e is Task =>
          e.kind === 'task' &&
          e.listId === list.id &&
          e.sectionId === section.id &&
          e.parentId === null,
      )
      for (const task of sectionTasks) renderTask(task, 0)
      if (sectionTasks.length) lines.push('')
    }
  }

  return lines.join('\n')
}

function escapeIcsText(value: string) {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function formatUtcTimestamp(instant: Temporal.Instant) {
  return instant
    .toString({ smallestUnit: 'second' })
    .replace(/[-:]/g, '')
}

export function workspaceToIcs(w: Workspace): string {
  const nowStamp = formatUtcTimestamp(Temporal.Now.instant())
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MinTODO//Calendar Feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:MinTODO',
  ]

  for (const entity of entries(w)) {
    if (entity.kind !== 'task' || !entity.due) continue
    if (progress(w, entity).complete) continue
    const listTitle =
      w[entity.listId]?.kind === 'list' ? w[entity.listId].title : ''
    lines.push('BEGIN:VEVENT')
    lines.push(`UID:${entity.id}@mintodo`)
    lines.push(`DTSTAMP:${nowStamp}`)
    if (entity.time) {
      const start = Temporal.PlainDateTime.from(
        `${entity.due}T${entity.time}`,
      )
        .toZonedDateTime(entity.zone)
        .toInstant()
      const end = start.add({ minutes: 30 })
      lines.push(`DTSTART:${formatUtcTimestamp(start)}`)
      lines.push(`DTEND:${formatUtcTimestamp(end)}`)
    } else {
      const startDay = entity.due.replace(/-/g, '')
      const endDay = Temporal.PlainDate.from(entity.due)
        .add({ days: 1 })
        .toString()
        .replace(/-/g, '')
      lines.push(`DTSTART;VALUE=DATE:${startDay}`)
      lines.push(`DTEND;VALUE=DATE:${endDay}`)
    }
    lines.push(`SUMMARY:${escapeIcsText(entity.title)}`)
    const descParts = [
      listTitle ? `列表：${listTitle}` : '',
      entity.notes.trim(),
    ].filter(Boolean)
    if (descParts.length) {
      lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n\n'))}`)
    }
    if (entity.location.trim()) {
      lines.push(`LOCATION:${escapeIcsText(entity.location.trim())}`)
    }
    if (entity.tags.length) {
      lines.push(
        `CATEGORIES:${entity.tags.map((t) => escapeIcsText(t)).join(',')}`,
      )
    }
    if (entity.priority === 'high') lines.push('PRIORITY:1')
    else if (entity.priority === 'medium') lines.push('PRIORITY:5')
    else if (entity.priority === 'low') lines.push('PRIORITY:9')
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR', '')
  return lines.join('\r\n')
}
