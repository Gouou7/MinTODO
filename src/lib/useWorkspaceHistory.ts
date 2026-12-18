import { useEffect, useRef, useState } from 'react'
import type { Target } from '../Details'

export type WorkspacePage =
  | { kind: 'home' }
  | { kind: 'list'; view: string }
  | { kind: 'detail'; view: string; target: Target }

type Entry = { owner: string; depth: number; page: WorkspacePage; prev?: WorkspacePage }
type PopHandler = (page: WorkspacePage) => void
type Guard = (page: WorkspacePage) => ((proceed: () => void) => void) | undefined

export function useWorkspaceHistory(onPop: PopHandler, getGuard: Guard) {
  const [page, setPage] = useState<WorkspacePage>({ kind: 'home' })
  const [previousPage, setPreviousPage] = useState<WorkspacePage | null>(null)
  const current = useRef<Entry | null>(null)
  const pending = useRef<(() => void) | null>(null)
  const approved = useRef<number | null>(null)
  const handlers = useRef({ onPop, getGuard })
  handlers.current = { onPop, getGuard }

  function applyEntry(entry: Entry) {
    current.current = entry
    setPage(entry.page)
    setPreviousPage(entry.prev ?? null)
  }

  function push(next: WorkspacePage) {
    const previous = current.current
    if (!previous) return
    const entry: Entry = { owner: previous.owner, depth: previous.depth + 1, page: next, prev: previous.page }
    history.pushState({ ...history.state, mintodoPage: entry }, '')
    applyEntry(entry)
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
        history.replaceState({ ...history.state, mintodoPage: root }, '')
        applyEntry(root)
        if (previous.depth > 0) handlers.current.onPop(root.page)
        return
      }

      const after = pending.current
      if (after) {
        pending.current = null
        applyEntry(next)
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
      applyEntry(next)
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

  function back(to?: 'home' | 'list', expectedDepth?: number) {
    const depth = current.current?.depth ?? 0
    if (expectedDepth !== undefined && depth !== expectedDepth) return
    const destination = to === 'home' ? 0 : to === 'list' ? 1 : depth - 1
    if (destination >= 0 && destination < depth && !pending.current) history.go(destination - depth)
  }

  function depth() {
    return current.current?.depth ?? 0
  }

  return { page, previousPage, depth, openList, openDetail, back }
}
