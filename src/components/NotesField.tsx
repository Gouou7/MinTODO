import { Fragment, useEffect, useRef, useState } from 'react'
import { Textarea } from './ui/input'

const TOKEN_RE =
  /(https?:\/\/[^\s<>()]+|`[^`]+`|\*\*[^*]+\*\*)/g

function renderInline(line: string) {
  const parts = line.split(TOKEN_RE)
  return parts.map((part, i) => {
    if (!part) return null
    if (part.startsWith('http://') || part.startsWith('https://')) {
      const clean = part.replace(/[.,;:!?)]+$/, '')
      const suffix = part.slice(clean.length)
      return (
        <Fragment key={i}>
          <a
            href={clean}
            target="_blank"
            rel="noopener noreferrer"
            className="notes-link"
            onClick={(e) => e.stopPropagation()}
          >
            {clean}
          </a>
          {suffix}
        </Fragment>
      )
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={i} className="notes-code">
          {part.slice(1, -1)}
        </code>
      )
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>
    }
    return <Fragment key={i}>{part}</Fragment>
  })
}

export function NotesField({
  value,
  onChange,
  onBlur,
  placeholder = '添加备注…',
  ariaLabel = '备注',
}: {
  value: string
  onChange: (value: string) => void
  onBlur: () => void
  placeholder?: string
  ariaLabel?: string
}) {
  const [editing, setEditing] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(320, Math.max(44, el.scrollHeight)) + 'px'
  }, [value, editing])

  const hasRichContent =
    !!value.trim() &&
    (/(https?:\/\/|`[^`]+`|\*\*[^*]+\*\*)/u.test(value) ||
      /^[-*]\s+/mu.test(value))

  if (!editing && hasRichContent) {
    const lines = value.split(/\r?\n/)
    return (
      <div
        className="notes-preview"
        role="button"
        tabIndex={0}
        aria-label="编辑备注"
        onClick={() => {
          setEditing(true)
          requestAnimationFrame(() => ref.current?.focus())
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setEditing(true)
            requestAnimationFrame(() => ref.current?.focus())
          }
        }}
      >
        {lines.map((line, idx) => {
          const bullet = line.match(/^[-*]\s+(.*)$/)
          if (bullet) {
            return (
              <div key={idx} className="notes-bullet">
                <span aria-hidden="true">•</span>
                <span>{renderInline(bullet[1])}</span>
              </div>
            )
          }
          return (
            <div key={idx} className="notes-line">
              {line ? renderInline(line) : '\u00A0'}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <Textarea
      ref={ref}
      aria-label={ariaLabel}
      rows={2}
      placeholder={placeholder}
      value={value}
      onFocus={() => setEditing(true)}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => {
        setEditing(false)
        onBlur()
      }}
    />
  )
}
