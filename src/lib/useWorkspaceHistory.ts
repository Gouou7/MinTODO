import { useEffect, useRef, useState } from 'react'
import type { Target } from '../Details'

type Page =
  | { kind: 'home' }
  | { kind: 'list'; view: string }
  | { kind: 'detail'; view: string; target: Target }

type Entry = { owner: string; depth: number; page: Page }
type PopHandler = (page: Page) => void
type Guard = (page: Page) => ((proceed: () => void) => void) | undefined

export function useWorkspaceHistory(onPop: PopHandler, getGuard: Guard) {
  const [page, setPage] = useState<Page>({ kind: 'home' })
  const current = useRef<Entry | null>(null)
  const pending = useRef<(() => void) | null>(null)
  const approved = useRef<number | null>(null)
  const handlers = useRef({ onPop, getGuard })
  handlers.current = { onPop, getGuard }

  function push(next: Page) {
    const previous = current.current
    if (!previous) return
    const entry = { ...previous, depth: previous.depth + 1, page: next }
    history.pushState({ ...history.state, mintodoPage: entry }, '')
    current.current = entry
    setPage(next)
  }

  useEffect(() => {
    const root: Entry = { owner: crypto.randomUUID(), depth: 0, page: { kind: 'home' } }
    current.current = root
    history.replaceState({ ...history.state, mintodoPage: root }, '')

    function pop(event: PopStateEvent) {
      const next = event.state?.mintodoPage as Entry | undefined
      const previous = current.current
      if (!previous) return
      if (!next || next.owner !== root.owner) {
        // A reload can leave earlier same-document entries behind the new home.
        // Give a revisited entry a home state before pushing new pages from it.
        pending.current = null
        approved.current = null
        current.current = root
        history.replaceState({ ...history.state, mintodoPage: root }, '')
        setPage(root.page)
        if (previous.depth > 0) handlers.current.onPop(root.page)
        return
      }

      const after = pending.current
      if (after) {
        pending.current = null
        current.current = next
        setPage(next.page)
        after()
        return
      }
      if (next.depth === previous.depth) return

      const guarded = approved.current !== next.depth && handlers.current.getGuard(next.page)
      approved.current = null
      if (guarded) {
        const delta = next.depth - previous.depth
        // Restore the current entry before asking about edits. A cancelled guard
        // leaves the page and the browser's back/forward position in agreement.
        pending.current = () => {
          const restored = current.current
          const proceed = () => {
            if (current.current !== restored) return
            approved.current = next.depth
            history.go(delta)
          }
          const guard = handlers.current.getGuard(next.page)
          if (guard) guard(proceed)
          else proceed()
        }
        history.go(-delta)
        return
      }
      current.current = next
      setPage(next.page)
      handlers.current.onPop(next.page)
    }

    window.addEventListener('popstate', pop)
    return () => {
      pending.current = null
      approved.current = null
      window.removeEventListener('popstate', pop)
    }
  }, [])

  function openList(view: string, after?: () => void) {
    const entry = current.current
    if (!entry) return
    // Switching lists starts a new branch from home so Forward cannot reopen
    // a detail whose enclosing list has been replaced.
    const destination = entry.page.kind !== 'home' && entry.page.view === view ? 1 : 0
    const show = () => {
      if (destination === 0) push({ kind: 'list', view })
      after?.()
    }
    if (entry.depth === destination) show()
    else if (!pending.current) {
      pending.current = show
      history.go(destination - entry.depth)
    }
  }

  function openDetail(target: Target) {
    const active = current.current?.page
    if (!active || active.kind === 'home') return
    if (active.kind === 'detail' && active.target.id === target.id) return
    push({ kind: 'detail', view: active.view, target })
  }

  function back(to?: 'home' | 'list') {
    const depth = current.current?.depth ?? 0
    const destination = to === 'home' ? 0 : to === 'list' ? 1 : depth - 1
    if (destination >= 0 && destination < depth && !pending.current) history.go(destination - depth)
  }

  return { page, openList, openDetail, back }
}
