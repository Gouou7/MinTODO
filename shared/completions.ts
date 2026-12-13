import { progress, type Workspace } from './model.ts'

export type CompletionTimes = Record<string, string | null>
export type CompletionDelta = { before: CompletionTimes; after: CompletionTimes }

export function completionDelta(
  before: Workspace,
  after: Workspace,
  times: CompletionTimes,
  at: string,
  restored?: CompletionTimes,
): CompletionDelta {
  const changes: CompletionDelta = { before: {}, after: {} }
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = before[id]
    const next = after[id]
    const wasComplete = old?.kind === 'task' && progress(before, old).complete
    const isComplete = next?.kind === 'task' && progress(after, next).complete
    const time = times[id] ?? null
    const nextTime = isComplete
      ? restored
        ? Object.hasOwn(restored, id) ? restored[id] : wasComplete ? time : null
        : wasComplete ? time : at
      : null
    if (time !== nextTime) {
      changes.before[id] = time
      changes.after[id] = nextTime
    }
  }
  return changes
}
