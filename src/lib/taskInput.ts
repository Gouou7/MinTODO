import { Temporal } from '@js-temporal/polyfill'
import type { Fields, Task } from '../../shared/model.ts'

export type ParsedInput = { text: string; field: 'date' | 'tags' | 'repeat' | 'reminder' | 'priority'; index: number }
const datePattern = /\d{4}-\d{2}-\d{2}|明天|后天|今天|(?:本|这|下)?(?:周|星期)[一二三四五六日天]|\d{1,2}月\d{1,2}[日号]|\b(?:today|tomorrow)\b/iu
const clockPattern = /(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2})(?:[:：](\d{2})|点(?:(\d{1,2})分?|半)?)|\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/iu
const weekDay = (char: string) => '一二三四五六日天'.indexOf(char) % 7 + 1

export function formatTags(tags: string[]) {
  return tags.map(tag => '#' + tag).join(' ')
}

export function parseTagField(input: string) {
  const tags: string[] = []
  for (const raw of input.split(/[\s,，、]+/u)) {
    const tag = raw.replace(/^#+/u, '').trim().slice(0, 100)
    if (tag && !tags.includes(tag)) tags.push(tag)
  }
  return tags
}

const trailingTagsPattern = /(?:^|\s)((?:#[^\s#]{1,100})(?:\s+#[^\s#]{1,100})*)\s*$/u

export function extractTrailingTags(input: string) {
  const match = input.match(trailingTagsPattern)
  if (!match) return { title: input.trim(), tags: [] as string[] }
  const title = input.slice(0, match.index!).trim()
  if (!title) return { title: input.trim(), tags: [] as string[] }
  return { title, tags: parseTagField(match[1]) }
}

export function parseTaskInput(input: string, now: string, zone: string, disabled: ReadonlySet<string> = new Set(), explicit: Fields = {}) {
  const base = Temporal.PlainDate.from(now)
  const fields: Fields = {}
  const chips: ParsedInput[] = []
  const ranges: [number, number][] = []
  function accept(match: RegExpMatchArray, field: ParsedInput['field']) {
    const index = match.index!
    const end = index + match[0].length
    if (ranges.some(([from, to]) => index < to && end > from)) return false
    chips.push({ text: match[0].trim(), field, index })
    if (disabled.has(field + ':' + index)) return false
    ranges.push([index, end])
    return true
  }
  const repeat = input.match(/每(?:个?工作日|两周|双周|年|天|日|(?:周|星期)[一二三四五六日天]?|月(?:\d{1,2}[号日])?)|\bevery\s+(?:weekday|day|2\s+weeks|week|month|year)\b/iu)
  if (repeat && accept(repeat, 'repeat')) {
    const text = repeat[0].toLowerCase()
    fields.repeat =
      text.includes('工作日') || text.includes('weekday')
        ? 'weekday'
        : text.includes('两周') || text.includes('双周') || text.includes('2 week')
          ? 'biweek'
          : text.includes('年') || text.includes('year')
            ? 'year'
            : text.includes('月') || text.includes('month')
              ? 'month'
              : /周|星期|week/u.test(text)
                ? 'week'
                : 'day'
    const weekday = weekDay(repeat[0].at(-1)!)
    const monthDay = Number(repeat[0].match(/\d+/u)?.[0])
    if (fields.repeat === 'week' && weekday)
      fields.due = base.add({ days: (weekday - base.dayOfWeek + 7) % 7 }).toString()
    if (fields.repeat === 'month' && monthDay >= 1 && monthDay <= 31) {
      const month = base.day <= monthDay ? base : base.add({ months: 1 })
      fields.due = month.with({ day: Math.min(monthDay, month.daysInMonth) }).toString()
    }
  }
  const date = [...input.matchAll(new RegExp(datePattern.source, 'giu'))]
    .find(m => !repeat || m.index! < repeat.index! || m.index! >= repeat.index! + repeat[0].length)
  if (date) {
    try {
      const text = date[0], lower = text.toLowerCase(), weekday = weekDay(text.at(-1)!)
      const day = /^\d{4}-/u.test(text) ? Temporal.PlainDate.from(text)
        : (text === '明天' || lower === 'tomorrow') ? base.add({ days: 1 }) : text === '后天' ? base.add({ days: 2 })
          : (text === '今天' || lower === 'today') ? base : weekday ? base.add({ days: text.startsWith('下')
            ? 7 + weekday - base.dayOfWeek : /^(本|这)/u.test(text)
              ? weekday - base.dayOfWeek : (weekday - base.dayOfWeek + 7) % 7 })
            : Temporal.PlainDate.from({ year: base.year, month: Number(text.split('月')[0]), day: Number(text.split('月')[1].slice(0, -1)) }, { overflow: 'reject' })
      if (accept(date, 'date')) fields.due = day.toString()
    } catch { /* Keep ambiguous or invalid text in the task title. */ }
  }
  const clock = input.match(clockPattern)
  if (clock) {
    let hour = Number(clock[1] ?? clock[4])
    const minute = Number(clock[2] ?? clock[3] ?? clock[5] ?? (clock[0].endsWith('半') ? 30 : 0))
    const ampm = clock[6]?.toLowerCase()
    if (ampm === 'pm' && hour < 12) hour += 12
    if (ampm === 'am' && hour === 12) hour = 0
    if (/下午|傍晚|晚上|中午/u.test(clock[0]) && hour < 12) hour += 12
    if (clock[0].includes('凌晨') && hour === 12) hour = 0
    if (hour < 24 && minute < 60 && accept(clock, 'date'))
      fields.time = String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
  }
  const prio = input.match(/(?:^|\s)([!！](?:高|中|低|high|medium|low|[123]|!!|!))(?=\s|$)/iu)
  if (prio) {
    const token = prio[1]
    const offset = prio.index! + prio[0].indexOf(token)
    const synthetic = Object.assign([token], { index: offset, input }) as RegExpMatchArray
    const lower = token.slice(1).toLowerCase()
    const mapped =
      lower === '高' || lower === 'high' || lower === '1' || lower === '!!'
        ? 'high'
        : lower === '中' || lower === 'medium' || lower === '2' || lower === '!'
          ? 'medium'
          : 'low'
    if (accept(synthetic, 'priority')) fields.priority = mapped
  }
  if ((fields.time || fields.repeat) && !fields.due) fields.due = now
  Object.assign(fields, explicit)
  const reminder = input.match(/提前\s*(\d{1,4})\s*(分钟|小时|天)\s*提醒/u)
  if (reminder && typeof fields.due === 'string' && typeof fields.time === 'string' && accept(reminder, 'reminder')) {
    const minutes = Number(reminder[1]) * (reminder[2] === '小时' ? 60 : reminder[2] === '天' ? 1440 : 1)
    fields.remindAt = Temporal.PlainDateTime.from(fields.due + 'T' + fields.time)
      .toZonedDateTime(zone).toInstant().subtract({ minutes }).toString()
  }
  const tags: string[] = []
  const trailingTags = input.match(trailingTagsPattern)
  if (trailingTags) {
    const blockOffset = trailingTags.index! + trailingTags[0].indexOf(trailingTags[1])
    for (const tag of trailingTags[1].matchAll(/#([^\s#]{1,100})/gu)) {
      const synthetic = Object.assign([tag[0], tag[1]], {
        index: blockOffset + tag.index!,
        input,
      }) as RegExpMatchArray
      if (accept(synthetic, 'tags') && !tags.includes(tag[1])) tags.push(tag[1])
    }
  }
  const title = ranges.sort((a, b) => b[0] - a[0]).reduce((text, [from, to]) =>
    text.slice(0, from) + ' ' + text.slice(to), input).trim().replace(/\s{2,}/gu, ' ')
  if (!title) return { title: input.trim(), fields: explicit, chips: [], tags: [] }
  return { title, fields, chips, tags }
}

export function textLines(text: string) {
  return text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
}

export function reschedule(task: Task, due: string | null, time?: string | null): Fields {
  if (!due) return { due: null, time: null, repeat: null }
  const nextTime = time === undefined ? task.time : time
  let remindAt = task.remindAt
  if (task.due && remindAt) {
    const instant = (day: string, clock: string | null) => Temporal.PlainDateTime
      .from(day + 'T' + (clock ?? '00:00')).toZonedDateTime(task.zone).toInstant()
    const elapsed = instant(task.due, task.time).until(Temporal.Instant.from(remindAt))
    remindAt = instant(due, nextTime).add(elapsed).toString()
  }
  return { due, time: nextTime, remindAt }
}
