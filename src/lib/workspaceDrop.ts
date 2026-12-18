import { ancestors, entries, subtree, type Entity, type Input, type Task, type Workspace } from '../../shared/model.ts'

export type DragSource = Pick<Entity, 'kind' | 'id' | 'title'>
type Destination =
  | { kind: 'relative'; id: string; side: 'before' | 'after' }
  | { kind: 'inside'; id: string }

function firstSectionId(workspace: Workspace, listId: string): string | null {
  return entries(workspace)
    .filter(e => e.kind === 'section' && e.listId === listId)
    .sort((a, b) => a.order - b.order)[0]?.id ?? null
}

export function dropCommand(
  workspace: Workspace,
  pinned: ReadonlySet<string>,
  source: DragSource,
  destination: Destination,
): Input | null {
  const item = workspace[source.id], target = workspace[destination.id]
  if (!item || item.kind !== source.kind || !target || item.id === target.id) return null

  let inContainer: (row: Entity) => boolean
  let placement = {}
  if (item.kind === 'task') {
    if (destination.kind === 'relative' && target.kind !== 'task') return null
    const listId = target.kind === 'list' ? target.id : target.listId
    const sectionId = target.kind === 'task'
      ? target.sectionId
      : target.kind === 'section'
        ? target.id
        : firstSectionId(workspace, target.id)
    const parentId = target.kind === 'task'
      ? destination.kind === 'inside' ? target.id : target.parentId
      : null
    const tree = subtree(workspace, item)
    if (tree.some(row => row.id === target.id)) return null
    const parent = parentId ? workspace[parentId] : null
    if (parent?.kind === 'task' && tree.some(row => row.repeat) &&
        [parent, ...ancestors(workspace, parent)].some(row => row.repeat)) return null
    inContainer = row => row.kind === 'task' && row.parentId === parentId &&
      row.listId === listId && row.sectionId === sectionId
    placement = { listId, sectionId, parentId }
  } else if (item.kind === 'list') {
    if (destination.kind !== 'relative' || item.inbox || target.kind !== 'list' || target.inbox) return null
    inContainer = row => row.kind === 'list' && !row.inbox
  } else {
    if (destination.kind === 'inside') {
      if (target.kind !== 'list' || target.id === item.listId) return null
      inContainer = row => row.kind === 'section' && row.listId === target.id
      placement = { listId: target.id }
    } else {
      if (target.kind !== 'section') return null
      inContainer = row => row.kind === 'section' && row.listId === target.listId
      placement = target.listId !== item.listId ? { listId: target.listId } : {}
    }
  }

  const siblings = entries(workspace).filter(inContainer).sort((a, b) => a.order - b.order ||
    (a.kind === 'task' && b.kind === 'task' ? Number(a.previousId === b.id) - Number(b.previousId === a.id) : 0))
  const isPinned = (row: Entity) => row.kind === 'task' && pinned.has(row.id)
  const samePriority = (row: Entity) => isPinned(row) === isPinned(item)
  const peers = siblings.filter(samePriority)
  const oldIndex = peers.findIndex(row => row.id === item.id)
  if (oldIndex >= 0) peers.splice(oldIndex, 1)
  let index = peers.length
  if (destination.kind === 'relative') {
    if (!inContainer(target)) return null
    const anchor = peers.findIndex(row => row.id === target.id)
    if (anchor >= 0) {
      index = anchor + Number(destination.side === 'after')
    } else {
      // The only shared gap is between the last pinned and first unpinned item.
      const opposite = siblings.filter(row => row.id !== item.id && !samePriority(row))
      if (isPinned(item) && destination.side === 'before' && opposite[0]?.id === target.id) index = peers.length
      else if (!isPinned(item) && destination.side === 'after' && opposite.at(-1)?.id === target.id) index = 0
      else return null
    }
  }
  if (oldIndex === index) return null

  const prev = peers[index - 1]?.order, next = peers[index]?.order
  const order = prev === undefined ? (next ?? 1000) - 1000
    : next === undefined ? prev + 1000 : prev / 2 + next / 2
  const move = (order: number) => ({ action: 'edit' as const, id: item.id, kind: item.kind, values: { ...placement, order } })
  if (Number.isFinite(order) && (prev === undefined || prev < order) && (next === undefined || order < next))
    return move(order)

  // Restore space between ranks when a midpoint rounds to an existing rank.
  // Write the ranks and the actual move atomically through the existing batch API.
  if (peers.length >= 500) return null
  const commands = peers.map((row, i) => ({
    action: 'edit' as const, id: row.id, kind: row.kind,
    values: { order: (i + Number(i >= index)) * 1000 },
  }))
  return { action: 'batch', id: item.id, kind: item.kind, commands: [...commands, move(index * 1000)] }
}

export function dropBatchCommand(
  workspace: Workspace,
  pinned: ReadonlySet<string>,
  sources: DragSource[],
  destination: Destination,
): Input | null {
  if (sources.length === 0) return null
  if (sources.length === 1) return dropCommand(workspace, pinned, sources[0], destination)
  const items = sources.map(s => workspace[s.id]).filter((r): r is Task => r?.kind === 'task')
  if (items.length !== sources.length) return null
  const target = workspace[destination.id]
  if (!target) return null
  if (destination.kind === 'relative' && target.kind !== 'task') return null

  const listId = target.kind === 'list' ? target.id : target.listId
  const sectionId = target.kind === 'task'
    ? target.sectionId
    : target.kind === 'section'
      ? target.id
      : firstSectionId(workspace, target.id)
  const parentId = target.kind === 'task'
    ? destination.kind === 'inside' ? target.id : target.parentId
    : null
  const itemIds = new Set(items.map(i => i.id))
  const trees = items.flatMap(item => subtree(workspace, item))
  if (trees.some(row => row.id === target.id)) return null
  const parent = parentId ? workspace[parentId] : null
  if (parent?.kind === 'task' && trees.some(row => row.repeat) &&
      [parent, ...ancestors(workspace, parent)].some(row => row.repeat)) return null

  const inContainer = (row: Entity) => row.kind === 'task' && row.parentId === parentId &&
    row.listId === listId && row.sectionId === sectionId
  const siblings = entries(workspace).filter(inContainer).sort((a, b) => a.order - b.order ||
    (a.kind === 'task' && b.kind === 'task' ? Number(a.previousId === b.id) - Number(b.previousId === a.id) : 0))
  const isPinned = (row: Entity) => row.kind === 'task' && pinned.has(row.id)
  const primary = items[0]
  const samePriority = (row: Entity) => isPinned(row) === isPinned(primary)
  const peers = siblings.filter(row => samePriority(row) && !itemIds.has(row.id))

  let index = peers.length
  if (destination.kind === 'relative') {
    if (!inContainer(target) || itemIds.has(target.id)) return null
    const anchor = peers.findIndex(row => row.id === target.id)
    if (anchor >= 0) {
      index = anchor + Number(destination.side === 'after')
    } else {
      const opposite = siblings.filter(row => !itemIds.has(row.id) && !samePriority(row))
      if (isPinned(primary) && destination.side === 'before' && opposite[0]?.id === target.id) index = peers.length
      else if (!isPinned(primary) && destination.side === 'after' && opposite.at(-1)?.id === target.id) index = 0
      else return null
    }
  }

  const k = items.length
  const prev = peers[index - 1]?.order, next = peers[index]?.order
  const orders = prev === undefined
    ? items.map((_, i) => (next ?? 1000) - (k - i) * 1000)
    : next === undefined
      ? items.map((_, i) => prev + (i + 1) * 1000)
      : items.map((_, i) => prev + ((next - prev) * (i + 1)) / (k + 1))
  const validOrders = orders.every((o, i) =>
    Number.isFinite(o) &&
    (i === 0 ? prev === undefined || prev < o : orders[i - 1] < o) &&
    (i === k - 1 ? next === undefined || o < next : true))
  if (validOrders) {
    return {
      action: 'batch',
      id: primary.id,
      kind: 'task',
      commands: items.map((item, i) => ({
        action: 'edit' as const,
        id: item.id,
        kind: 'task' as const,
        values: { listId, sectionId, parentId, order: orders[i] },
      })),
    }
  }

  if (peers.length + k > 500) return null
  const peerCommands = peers.map((row, i) => ({
    action: 'edit' as const,
    id: row.id,
    kind: 'task' as const,
    values: { order: (i >= index ? i + k : i) * 1000 },
  }))
  const moveCommands = items.map((item, i) => ({
    action: 'edit' as const,
    id: item.id,
    kind: 'task' as const,
    values: { listId, sectionId, parentId, order: (index + i) * 1000 },
  }))
  return { action: 'batch', id: primary.id, kind: 'task', commands: [...peerCommands, ...moveCommands] }
}

export type DropTarget = {
  destination: Destination
  line?: { x: number; y: number; width: number }
}

function lastVisibleRow(node: HTMLElement) {
  const rows = node.querySelectorAll<HTMLElement>('[data-task-row]')
  return Array.from(rows).findLast(row => !row.closest('[inert]') && row.getBoundingClientRect().height > 0)
}

export function hitDropTarget(
  root: HTMLElement,
  source: DragSource,
  x: number,
  y: number,
  projectedRingX: number,
  allowed: (destination: Destination) => boolean,
): DropTarget | null {
  const hit = document.elementFromPoint(x, y)
  if (!hit || !root.contains(hit) || hit.closest('[inert]')) return null
  const row = hit.closest<HTMLElement>('[data-task-row]')
  const container = hit.closest<HTMLElement>('[data-drop-task]')
  if (source.kind === 'list') {
    const lists = Array.from(root.querySelectorAll<HTMLElement>('[data-sort-list]'))
      .filter(el => !el.closest('[inert]') && el.getBoundingClientRect().height > 0)
    let collection = hit.closest<HTMLElement>('[data-sort-list]')
    let id = collection?.dataset.sortList
    let before = false
    if (collection && id) {
      const rect = collection.getBoundingClientRect()
      before = y < rect.top + rect.height / 2
    } else {
      const idx = lists.findIndex((el, i) => {
        const next = lists[i + 1]
        if (!next) return false
        const b = el.getBoundingClientRect().bottom
        const t = next.getBoundingClientRect().top
        return y >= b && y <= t && t - b <= 16
      })
      if (idx >= 0) {
        const prevEl = lists[idx], nextEl = lists[idx + 1]
        if (allowed({ kind: 'relative', id: prevEl.dataset.sortList!, side: 'after' })) {
          collection = prevEl
          id = prevEl.dataset.sortList
          before = false
        } else {
          collection = nextEl
          id = nextEl.dataset.sortList
          before = true
        }
      }
    }
    if (!collection || !id) return null
    const rect = collection.getBoundingClientRect()
    const destination = { kind: 'relative', id, side: before ? 'before' : 'after' } as const
    if (!allowed(destination)) return null
    const idx = lists.indexOf(collection)
    const sibling = before ? (idx > 0 ? lists[idx - 1] : undefined) : lists[idx + 1]
    const siblingRect = sibling?.getBoundingClientRect()
    const lineY = before
      ? (siblingRect && rect.top - siblingRect.bottom >= 0 && rect.top - siblingRect.bottom <= 16
        ? (siblingRect.bottom + rect.top) / 2
        : rect.top)
      : (siblingRect && siblingRect.top - rect.bottom >= 0 && siblingRect.top - rect.bottom <= 16
        ? (rect.bottom + siblingRect.top) / 2
        : rect.bottom)
    return { destination, line: { x: rect.left + 8, y: lineY, width: rect.width - 16 } }
  }
  if (source.kind === 'section') {
    const card = hit.closest<HTMLElement>('.task-section')
    const sectionEl = hit.closest<HTMLElement>('[data-sort-section]') ?? card?.querySelector<HTMLElement>('[data-sort-section]') ?? null
    const sectionId = sectionEl?.dataset.sortSection
    if (sectionEl && sectionId) {
      const box = card ?? sectionEl
      const rect = box.getBoundingClientRect()
      const before = y < rect.top + rect.height / 2
      const destination = { kind: 'relative', id: sectionId, side: before ? 'before' : 'after' } as const
      if (!allowed(destination)) return null
      const sibling = before ? box.previousElementSibling : box.nextElementSibling
      const siblingRect = sibling?.classList.contains('task-section') ? sibling.getBoundingClientRect() : null
      const lineY = before
        ? (siblingRect && rect.top - siblingRect.bottom >= 0 && rect.top - siblingRect.bottom <= 24
          ? (siblingRect.bottom + rect.top) / 2
          : rect.top - 7)
        : (siblingRect && siblingRect.top - rect.bottom >= 0 && siblingRect.top - rect.bottom <= 24
          ? (rect.bottom + siblingRect.top) / 2
          : rect.bottom + 7)
      return { destination, line: { x: rect.left + 8, y: lineY, width: rect.width - 16 } }
    }
    if (container?.dataset.dropTask) {
      const destination = { kind: 'inside', id: container.dataset.dropTask } as const
      return allowed(destination) ? { destination } : null
    }
    return null
  }

  if (!row && container?.dataset.dropTask) {
    const destination = { kind: 'inside', id: container.dataset.dropTask } as const
    return allowed(destination) ? { destination } : null
  }

  const visibleRowsIn = (scope: HTMLElement) =>
    Array.from(scope.querySelectorAll<HTMLElement>('[data-task-row]'))
      .filter(r => !r.closest('[inert]') && r.getBoundingClientRect().height > 0)

  const gapY = (at: HTMLElement, side: 'before' | 'after') => {
    const end = at.getBoundingClientRect()
    const scope = at.closest<HTMLElement>('[data-task-group]') ?? root
    const rows = visibleRowsIn(scope)
    const idx = rows.indexOf(at)
    if (side === 'before') {
      const prev = idx > 0 ? rows[idx - 1] : undefined
      if (prev) {
        const prevRect = prev.getBoundingClientRect()
        const delta = end.top - prevRect.bottom
        if (delta >= 0 && delta <= 16) return (prevRect.bottom + end.top) / 2
      }
      return end.top
    }
    const next = idx >= 0 ? rows[idx + 1] : undefined
    if (next) {
      const nextRect = next.getBoundingClientRect()
      const delta = nextRect.top - end.bottom
      if (delta >= 0 && delta <= 16) return (end.bottom + nextRect.top) / 2
    }
    return end.bottom
  }

  const ringCenter = (row: HTMLElement) => {
    const rect = row.querySelector('.progress-ring')?.getBoundingClientRect() ?? row.getBoundingClientRect()
    return rect.left + rect.width / 2
  }
  const gap = (anchor: HTMLElement, at: HTMLElement, side: 'before' | 'after'): DropTarget => {
    const end = at.getBoundingClientRect(), x = ringCenter(anchor)
    return { destination: { kind: 'relative', id: anchor.dataset.taskRow!, side },
      line: { x, y: gapY(at, side), width: Math.max(0, end.right - x - 8) } }
  }

  let end: HTMLElement | undefined
  let initialNode: HTMLElement | null
  if (row) {
    const rect = row.getBoundingClientRect()
    const fraction = (y - rect.top) / rect.height
    if (fraction < .25) {
      const target = gap(row, row, 'before')
      return allowed(target.destination) ? target : null
    }
    if (fraction < .75) {
      const destination = { kind: 'inside', id: row.dataset.taskRow! } as const
      return allowed(destination) ? { destination } : null
    }
    initialNode = row.closest<HTMLElement>('[data-task-node]')
    end = initialNode ? lastVisibleRow(initialNode) : row
  } else {
    // Keep the insertion gap reachable both between adjacent rows and just below the last row of a group.
    const group = hit.closest<HTMLElement>('[data-task-group]') ??
      (hit.closest('[data-task-end-gap]') ? root.querySelector<HTMLElement>('.canvas') : null)
    const rows = group ? visibleRowsIn(group) : []
    const between = rows.find((r, i) => {
      const next = rows[i + 1]
      if (!next) return false
      const b = r.getBoundingClientRect().bottom
      const t = next.getBoundingClientRect().top
      return y >= b && y <= t
    })
    if (between) {
      end = between
      initialNode = between.closest<HTMLElement>('[data-task-node]')
    } else {
      end = rows.at(-1)
      if (!end || Math.abs(y - end.getBoundingClientRect().bottom) > 16) return null
      initialNode = end.closest<HTMLElement>('[data-task-node]')
    }
  }
  if (!end) return null

  const candidates: DropTarget[] = []
  for (let node = initialNode; node; node = node.parentElement?.closest<HTMLElement>('[data-task-node]') ?? null) {
    if (lastVisibleRow(node) !== end) break
    const anchor = node.querySelector<HTMLElement>('[data-task-row]')
    if (anchor) candidates.push(gap(anchor, end, 'after'))
  }
  // Resolve the requested depth before validating it, so an invalid target
  // cannot turn into a different move merely by being hovered.
  const target = candidates.sort((a, b) => Math.abs(a.line!.x - projectedRingX) - Math.abs(b.line!.x - projectedRingX))[0]
  return target && allowed(target.destination) ? target : null
}
