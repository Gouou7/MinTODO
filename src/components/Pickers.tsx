import { useEffect, useState } from 'react'
import { format, addDays, nextMonday, parseISO, isValid } from 'date-fns'
import { zhCN } from 'date-fns/locale'
import { Temporal } from '@js-temporal/polyfill'
import {
  Bell,
  Calendar as CalendarIcon,
  Check,
  ChevronDown,
  Clock,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { ScrollArea } from './ScrollArea'
import { Calendar } from './ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from './ui/command'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))
const MINUTES = Array.from({ length: 12 }, (_, i) =>
  String(i * 5).padStart(2, '0'),
)
const QUICK_TIMES = ['09:00', '12:00', '18:00', '21:00']

function toDateObj(iso: string | null): Date | undefined {
  if (!iso || !DATE_RE.test(iso)) return undefined
  const d = parseISO(iso)
  return isValid(d) ? d : undefined
}

export function DatePicker({
  value,
  onChange,
  onBlur,
  ariaLabel,
  placeholder,
  compact = false,
  inline = false,
}: {
  value: string | null
  onChange: (next: string | null) => void
  onBlur?: () => void
  ariaLabel?: string
  placeholder?: string
  compact?: boolean
  inline?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(value ?? '')
  const resolvedPlaceholder = placeholder ?? (inline ? '未设置' : 'YYYY-MM-DD')

  useEffect(() => {
    setText(value ?? '')
  }, [value])

  function apply(next: string | null) {
    setText(next ?? '')
    onChange(next)
    setOpen(false)
    onBlur?.()
  }

  const todayDate = new Date()
  const selected = toDateObj(value)

  return (
    <div className={cn('picker-field', compact && 'is-compact', inline && 'is-inline')}>
      <input
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        placeholder={resolvedPlaceholder}
        value={text}
        onChange={(e) => {
          const v = e.target.value.trim()
          setText(e.target.value)
          if (!v) onChange(null)
          else if (DATE_RE.test(v)) onChange(v)
        }}
        onBlur={() => {
          const v = text.trim()
          if (!v) {
            setText('')
            if (value !== null) onChange(null)
          } else if (DATE_RE.test(v)) {
            if (value !== v) onChange(v)
          } else {
            setText(value ?? '')
          }
          onBlur?.()
        }}
      />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="picker-trigger"
            aria-label="打开日历"
          >
            <CalendarIcon className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          className="w-auto p-0 bg-popover text-popover-foreground border border-border shadow-md"
          align={inline ? 'end' : 'start'}
        >
          <div className="flex flex-wrap items-center gap-1 border-b border-border p-2">
            <button
              type="button"
              className="picker-chip"
              onClick={() => apply(format(todayDate, 'yyyy-MM-dd'))}
            >
              今天
            </button>
            <button
              type="button"
              className="picker-chip"
              onClick={() => apply(format(addDays(todayDate, 1), 'yyyy-MM-dd'))}
            >
              明天
            </button>
            <button
              type="button"
              className="picker-chip"
              onClick={() => apply(format(nextMonday(todayDate), 'yyyy-MM-dd'))}
            >
              下周一
            </button>
            {value && (
              <button
                type="button"
                className="picker-chip ml-auto text-muted-foreground"
                onClick={() => apply(null)}
              >
                清除
              </button>
            )}
          </div>
          <Calendar
            mode="single"
            locale={zhCN}
            weekStartsOn={1}
            selected={selected}
            onSelect={(d) => apply(d ? format(d, 'yyyy-MM-dd') : null)}
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}

export function TimePicker({
  value,
  onChange,
  onBlur,
  disabled = false,
  ariaLabel,
  placeholder,
  inline = false,
}: {
  value: string | null
  onChange: (next: string | null) => void
  onBlur?: () => void
  disabled?: boolean
  ariaLabel?: string
  placeholder?: string
  inline?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(value ?? '')
  const resolvedPlaceholder =
    placeholder ?? (inline ? (disabled ? '未设置' : '添加时间') : 'HH:mm')

  useEffect(() => {
    setText(value ?? '')
  }, [value])

  const [curHour, curMin] = (value && TIME_RE.test(value) ? value : '09:00').split(
    ':',
  )

  function pick(h: string, m: string) {
    const next = `${h}:${m}`
    setText(next)
    onChange(next)
    onBlur?.()
  }

  return (
    <div className={cn('picker-field', disabled && 'is-disabled', inline && 'is-inline')}>
      <input
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        placeholder={resolvedPlaceholder}
        disabled={disabled}
        value={text}
        onChange={(e) => {
          const v = e.target.value.trim()
          setText(e.target.value)
          if (!v) onChange(null)
          else if (TIME_RE.test(v)) onChange(v)
        }}
        onBlur={() => {
          const v = text.trim()
          if (!v) {
            setText('')
            if (value !== null) onChange(null)
          } else if (TIME_RE.test(v)) {
            if (value !== v) onChange(v)
          } else {
            setText(value ?? '')
          }
          onBlur?.()
        }}
      />
      <Popover open={open && !disabled} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="picker-trigger"
            disabled={disabled}
            aria-label="打开时钟"
          >
            <Clock className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          className="w-60 p-2 bg-popover text-popover-foreground border border-border shadow-md"
          align={inline ? 'end' : 'start'}
        >
          <div className="flex flex-wrap items-center gap-1 border-b border-border pb-2 mb-2">
            {QUICK_TIMES.map((qt) => (
              <button
                key={qt}
                type="button"
                className={cn('picker-chip', value === qt && 'is-active')}
                onClick={() => {
                  setText(qt)
                  onChange(qt)
                  setOpen(false)
                  onBlur?.()
                }}
              >
                {qt}
              </button>
            ))}
            {value && (
              <button
                type="button"
                className="picker-chip ml-auto text-muted-foreground"
                onClick={() => {
                  setText('')
                  onChange(null)
                  setOpen(false)
                  onBlur?.()
                }}
              >
                清除
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <ScrollArea label="小时" viewportProps={{ className: 'flex flex-col gap-0.5 max-h-44 overflow-y-auto pr-1' }}>
              <span className="text-[11px] text-muted-foreground px-2 py-0.5">
                小时
              </span>
              {HOURS.map((h) => (
                <button
                  key={h}
                  type="button"
                  className={cn('time-cell', curHour === h && value && 'is-active')}
                  onClick={() => pick(h, curMin)}
                >
                  {h} 时
                </button>
              ))}
            </ScrollArea>
            <ScrollArea label="分钟" viewportProps={{ className: 'flex flex-col gap-0.5 max-h-44 overflow-y-auto pr-1' }}>
              <span className="text-[11px] text-muted-foreground px-2 py-0.5">
                分钟
              </span>
              {MINUTES.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={cn('time-cell', curMin === m && value && 'is-active')}
                  onClick={() => {
                    pick(curHour, m)
                    setOpen(false)
                  }}
                >
                  {m} 分
                </button>
              ))}
            </ScrollArea>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

export function ReminderPicker({
  value,
  due,
  dueTime,
  zone,
  onChange,
  onBlur,
  ariaLabel,
  placeholder,
  inline = false,
}: {
  value: string // YYYY-MM-DDTHH:mm or ''
  due: string | null
  dueTime: string | null
  zone: string
  onChange: (nextLocal: string) => void
  onBlur?: () => void
  ariaLabel?: string
  placeholder?: string
  inline?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(value)
  const resolvedPlaceholder =
    placeholder ?? (inline ? '未设置' : 'YYYY-MM-DDTHH:mm')

  useEffect(() => {
    setText(value)
  }, [value])

  const [datePart, timePart] = value.includes('T')
    ? value.split('T')
    : ['', '']

  function applyLocal(nextDate: string, nextTime: string) {
    if (!nextDate) {
      setText('')
      onChange('')
      onBlur?.()
      return
    }
    const combined = `${nextDate}T${nextTime || '09:00'}`
    setText(combined)
    onChange(combined)
    onBlur?.()
  }

  function applyRelative(minutesBefore: number) {
    if (!due) return
    try {
      const baseTime = dueTime || '09:00'
      const zdt = Temporal.PlainDateTime.from(`${due}T${baseTime}`).toZonedDateTime(
        zone,
      )
      const target = zdt.subtract({ minutes: minutesBefore })
      const localStr = target
        .toPlainDateTime()
        .toString({ smallestUnit: 'minute' })
      setText(localStr)
      onChange(localStr)
      setOpen(false)
      onBlur?.()
    } catch {
      // ignore invalid zone/date
    }
  }

  return (
    <div className={cn('picker-field', inline && 'is-inline')}>
      <input
        type="text"
        aria-label={ariaLabel}
        placeholder={resolvedPlaceholder}
        value={text}
        onChange={(e) => {
          const v = e.target.value.trim()
          setText(e.target.value)
          if (!v) onChange('')
          else if (DATETIME_RE.test(v)) onChange(v)
        }}
        onBlur={() => {
          const v = text.trim()
          if (!v) {
            setText('')
            if (value) onChange('')
          } else if (DATETIME_RE.test(v)) {
            if (value !== v) onChange(v)
          } else {
            setText(value)
          }
          onBlur?.()
        }}
      />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="picker-trigger"
            aria-label="打开提醒面板"
          >
            <Bell className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          className="w-72 p-3 bg-popover text-popover-foreground border border-border shadow-md"
          align={inline ? 'end' : 'start'}
        >
          <div className="flex flex-col gap-3">
            {due && (
              <div className="flex flex-wrap gap-1 border-b border-border pb-2">
                <button
                  type="button"
                  className="picker-chip"
                  onClick={() => applyRelative(15)}
                >
                  截止前 15 分钟
                </button>
                <button
                  type="button"
                  className="picker-chip"
                  onClick={() => applyRelative(60)}
                >
                  截止前 1 小时
                </button>
                <button
                  type="button"
                  className="picker-chip"
                  onClick={() => applyRelative(60 * 24)}
                >
                  截止前 1 天
                </button>
              </div>
            )}
            <div className="flex flex-col gap-2">
              <span className="text-xs text-muted-foreground">提醒日期</span>
              <DatePicker
                value={datePart || null}
                onChange={(d) => applyLocal(d ?? '', timePart || '09:00')}
                compact
              />
              <span className="text-xs text-muted-foreground">提醒时间</span>
              <TimePicker
                value={timePart || null}
                disabled={!datePart}
                onChange={(t) => applyLocal(datePart, t ?? '09:00')}
              />
            </div>
            {value && (
              <button
                type="button"
                className="picker-chip self-end text-muted-foreground inline-flex items-center gap-1"
                onClick={() => {
                  setText('')
                  onChange('')
                  setOpen(false)
                  onBlur?.()
                }}
              >
                <X className="size-3.5" />
                清除提醒
              </button>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

export type ComboOption = { value: string; label: string }

export function SearchableCombobox({
  value,
  options,
  onChange,
  placeholder = '选择…',
  searchPlaceholder = '搜索…',
  emptyText = '没有匹配项',
  ariaLabel,
  inline = false,
}: {
  value: string
  options: ComboOption[]
  onChange: (next: string) => void
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  ariaLabel?: string
  inline?: boolean
}) {
  const [open, setOpen] = useState(false)
  const current = options.find((o) => o.value === value)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          className={cn('combobox-trigger', inline && 'is-inline', !current && 'is-muted')}
        >
          <span className="truncate">{current?.label ?? placeholder}</span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-64 p-1"
        align={inline ? 'end' : 'start'}
        sideOffset={4}
      >
        <Command className="combobox-command gap-1">
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList className="max-h-[240px]">
            <CommandEmpty className="py-4 text-center text-xs text-muted-foreground">{emptyText}</CommandEmpty>
            <CommandGroup className="p-0">
              {options.map((opt) => (
                <CommandItem
                  key={opt.value}
                  value={opt.label}
                  className="relative flex w-full cursor-default items-center justify-start gap-2 rounded-lg py-1.5 pr-8 pl-2.5 text-sm outline-hidden select-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
                  onSelect={() => {
                    onChange(opt.value)
                    setOpen(false)
                  }}
                >
                  <span className="truncate">{opt.label}</span>
                  <span className="pointer-events-none absolute right-2 flex size-3.5 items-center justify-center">
                    {opt.value === value && <Check className="size-4 text-muted-foreground" />}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
