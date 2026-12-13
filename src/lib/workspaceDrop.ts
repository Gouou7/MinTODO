import { ancestors, entries, subtree, type Entity, type Input, type Workspace } from '../../shared/model.ts'

export type DragSource = Pick<Entity, 'kind' | 'id' | 'title'>
type Destination =
  | { kind: 'relative'; id: string; side: 'before' | 'after' }
  | { kind: 'inside'; id: string }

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
    const sectionId = target.kind === 'task' ? target.sectionId : target.kind === 'section' ? target.id : null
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
  } else {
    if (destination.kind !== 'relative') return null
    if (item.kind === 'list') {
      if (item.inbox || target.kind !== 'list' || target.inbox) return null
      inContainer = row => row.kind === 'list' && !row.inbox
    } else {
      if (target.kind !== 'section' || target.listId !== item.listId) return null
      inContainer = row => row.kind === 'section' && row.listId === item.listId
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
  if (source.kind !== 'task') {
    const collection = hit.closest<HTMLElement>(source.kind === 'list' ? '[data-sort-list]' : '[data-sort-section]')
    const id = collection?.dataset[source.kind === 'list' ? 'sortList' : 'sortSection']
    if (!collection || !id) return null
    const rect = collection.getBoundingClientRect()
    const before = y < rect.top + rect.height / 2
    const destination = { kind: 'relative', id, side: before ? 'before' : 'after' } as const
    return allowed(destination) ? { destination, line: { x: rect.left + 8, y: before ? rect.top : rect.bottom, width: rect.width - 16 } } : null
  }

  if (!row && container?.dataset.dropTask) {
    const destination = { kind: 'inside', id: container.dataset.dropTask } as const
    return allowed(destination) ? { destination } : null
  }

  const ringCenter = (row: HTMLElement) => {
    const rect = row.querySelector('.progress-ring')?.getBoundingClientRect() ?? row.getBoundingClientRect()
    return rect.left + rect.width / 2
  }
  const gap = (anchor: HTMLElement, at: HTMLElement, side: 'before' | 'after'): DropTarget => {
    const end = at.getBoundingClientRect(), x = ringCenter(anchor)
    return { destination: { kind: 'relative', id: anchor.dataset.taskRow!, side },
      line: { x, y: side === 'before' ? end.top : end.bottom, width: Math.max(0, end.right - x - 8) } }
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
    // Keep the insertion gap reachable just below the last row of a group.
    const group = hit.closest<HTMLElement>('[data-task-group]') ??
      (hit.closest('[data-task-end-gap]') ? root.querySelector<HTMLElement>('.canvas') : null)
    end = group ? lastVisibleRow(group) : undefined
    if (!end || Math.abs(y - end.getBoundingClientRect().bottom) > 16) return null
    initialNode = end.closest<HTMLElement>('[data-task-node]')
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
