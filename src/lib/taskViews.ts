import { Temporal } from '@js-temporal/polyfill'
import { calendarDue, dueLabel, progress, type Task, type Workspace } from '../../shared/model.ts'

export function completionDay(at: string | null | undefined, zone: string) {
  return at ? Temporal.Instant.from(at).toZonedDateTimeISO(zone).toPlainDate().toString() : ''
}

export function matchesDate(view: string, task: Task, zone: string, now: string) {
  const due = calendarDue(task, zone)
  return !!due && (view === 'scheduled' || due <= now)
}

export function smartGroup(view: string, task: Task, complete: boolean, at: string | null | undefined, retained: boolean, zone: string, now: string) {
  const date = Temporal.PlainDate.from(now)
  const monday = date.subtract({ days: date.dayOfWeek - 1 })
  const due = calendarDue(task, zone) ?? ''
  if (view === 'done') {
    const day = completionDay(at, zone)
    if (!day) return '日期未知'
    if (day >= now) return '今天'
    if (day === date.subtract({ days: 1 }).toString()) return '昨天'
    return day >= monday.toString() ? '本周' : '更早'
  }
  if (view === 'today') {
    if (complete && !retained) return '今天已完成'
    if (due < now && due) return '逾期'
    return task.time ? '定时' : '今天内'
  }
  if (due < now) return '逾期'
  if (due === now) return '今天'
  if (due === date.add({ days: 1 }).toString()) return '明天'
  if (due < monday.add({ weeks: 1 }).toString()) return '本周剩余'
  if (due < monday.add({ weeks: 2 }).toString()) return '下周'
  return '更晚'
}

export const smartGroups: Record<string, string[]> = {
  today: ['逾期', '定时', '今天内', '今天已完成'],
  scheduled: ['逾期', '今天', '明天', '本周剩余', '下周', '更晚'],
  done: ['今天', '昨天', '本周', '更早', '日期未知'],
}

export function relativeDue(task: Task, zone: string, now: string) {
  const raw = dueLabel(task, zone)
  if (!raw) return ''
  const [day, time] = raw.split(' ')
  const date = Temporal.PlainDate.from(now)
  const target = Temporal.PlainDate.from(day)
  const offset = date.until(target).days
  const label = offset === 0 ? '今天' : offset === -1 ? '昨天' : offset === 1 ? '明天'
    : offset > 1 && offset <= 6 ? '周' + '一二三四五六日'[target.dayOfWeek - 1]
      : date.year === target.year ? target.month + '月' + target.day + '日' : day
  return time ? label + ' ' + time : label
}

export function newlyCompleted(before: Workspace, after: Workspace) {
  return Object.values(before).filter((task): task is Task => {
    const next = after[task.id]
    return task.kind === 'task' && next?.kind === 'task'
      && !progress(before, task).complete && progress(after, next).complete
  })
}
