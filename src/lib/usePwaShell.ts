import { useEffect } from 'react'

export const PWA_SYNC_EVENT = 'mintodo:sync'

const NATIVE_CONTEXT_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  'code',
  'pre',
  '[role="alert"]',
  '.error',
  '.settings-banner',
  '.floating-message',
  '.conflict',
  '.notes-preview',
  '.select-text',
  '[data-selectable]',
].join(', ')

function hasTextSelection(): boolean {
  const sel = window.getSelection()
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0)
}

/**
 * Global PWA native-feel guards:
 * 1. Bubble-phase contextmenu filtering: suppress default browser menu on chrome/blank space,
 *    while preserving custom menus (already defaultPrevented) and native menus on inputs/selectable text.
 * 2. Browser accelerator key interception: redirect F5 / Ctrl(Cmd)+R / Ctrl(Cmd)+S to in-app sync,
 *    and block Ctrl(Cmd)+P browser print dialog.
 * 3. External file dragover/drop guard & decorative media dragstart guard so dragging files or icons
 *    never navigates away from the PWA window.
 */
export function usePwaShell() {
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest(NATIVE_CONTEXT_SELECTOR) || hasTextSelection()) return
      event.preventDefault()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const key = event.key.toLowerCase()
      const mod = event.ctrlKey || event.metaKey

      // Refresh: F5 or Ctrl/Cmd + R (leave Ctrl/Cmd + Shift + R as hard-reload escape hatch)
      if (
        (event.key === 'F5' && !event.ctrlKey && !event.metaKey && !event.altKey) ||
        (mod && !event.altKey && !event.shiftKey && key === 'r')
      ) {
        event.preventDefault()
        window.dispatchEvent(new CustomEvent(PWA_SYNC_EVENT, { detail: { source: 'refresh' } }))
        return
      }

      // Save page: Ctrl/Cmd + S -> trigger in-app sync
      if (mod && !event.altKey && !event.shiftKey && key === 's') {
        event.preventDefault()
        window.dispatchEvent(new CustomEvent(PWA_SYNC_EVENT, { detail: { source: 'save' } }))
        return
      }

      // Print page: Ctrl/Cmd + P -> suppress accidental print dialog
      if (mod && !event.altKey && !event.shiftKey && key === 'p') {
        event.preventDefault()
      }
    }

    const onDragOver = (event: DragEvent) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
    }

    const onDrop = (event: DragEvent) => {
      if (event.defaultPrevented) return
      event.preventDefault()
    }

    const onDragStart = (event: DragEvent) => {
      if (event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      if (!target) return
      if (target.closest('[draggable="true"]')) return
      if (target.closest('img, svg')) {
        event.preventDefault()
      }
    }

    window.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragstart', onDragStart)
    return () => {
      window.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragstart', onDragStart)
    }
  }, [])
}
