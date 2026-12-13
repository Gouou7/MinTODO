// Motion helpers and reduced-motion utilities.
export const MOTION = {
  micro: 120,
  short: 200,
  panel: 240,
  exitShort: 150,
  exitPanel: 180,
  toast: 6000,
} as const

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return document.documentElement.dataset.motion === 'reduced' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function motionDuration(ms: number, reducedMs = 80): number {
  return prefersReducedMotion() ? reducedMs : ms
}

/**
 * Capture current vertical positions of keyed task rows for FLIP animation.
 */
export function capturePositions(
  container: ParentNode | null,
  selector = '[data-task-row]',
): Map<string, number> {
  const map = new Map<string, number>()
  if (!container || prefersReducedMotion()) return map
  const nodes = container.querySelectorAll<HTMLElement>(selector)
  if (nodes.length > 200) return map
  for (const el of nodes) {
    const id = el.dataset.taskRow
    if (id) map.set(id, el.getBoundingClientRect().top)
  }
  return map
}

/**
 * Play FLIP translateY animations for moved rows using Web Animations API.
 */
export function playFlip(
  container: ParentNode | null,
  before: Map<string, number>,
  selector = '[data-task-row]',
) {
  if (!container || before.size === 0 || prefersReducedMotion()) return
  const nodes = container.querySelectorAll<HTMLElement>(selector)
  if (nodes.length > 200) return
  for (const el of nodes) {
    const id = el.dataset.taskRow
    if (!id) continue
    const prevTop = before.get(id)
    if (prevTop === undefined) continue
    const nextTop = el.getBoundingClientRect().top
    const dy = prevTop - nextTop
    if (Math.abs(dy) < 1) continue
    el.animate(
      [
        { transform: `translateY(${dy}px)` },
        { transform: 'translateY(0)' },
      ],
      {
        duration: MOTION.short,
        easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
      },
    )
  }
}
