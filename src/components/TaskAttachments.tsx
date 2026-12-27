import { liveQuery } from 'dexie'
import { ImagePlus, Image as ImageIcon, Trash2, ZoomIn, ZoomOut } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  attachmentBlob, compressAttachment, localAttachments, queueAttachment,
  queueAttachmentRemoval, refreshAttachments, type LocalImage,
} from '../attachment-cache'
import { syncNewAttachments } from '../cache'
import { useLanguage } from '../lib/i18n'
import { DangerConfirmContent, Modal, message } from './Common'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from './ui/alert-dialog'
import { ScrollArea } from './ScrollArea'
import { Button } from './ui/button'

function ImagePreview({ uid, taskId, id, online, failed, full }: {
  uid: string
  taskId: string
  id: string
  online: boolean
  failed?: boolean
  full?: boolean
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState('')
  const [missing, setMissing] = useState(false)
  const { t } = useLanguage()
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = ''
    const load = async () => {
      try {
        setMissing(false)
        const blob = await attachmentBlob(uid, taskId, id, controller.signal)
        if (controller.signal.aborted) return
        if (!blob) { setMissing(true); return }
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      } catch {
        if (!controller.signal.aborted) setMissing(true)
      }
    }
    const node = ref.current
    let observer: IntersectionObserver | undefined
    if (!full && node && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer?.disconnect()
          void load()
        }
      })
      observer.observe(node)
    } else void load()
    return () => {
      controller.abort()
      observer?.disconnect()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setUrl('')
    }
  }, [uid, taskId, id, online, full])

  return <span ref={ref} className={full ? 'task-image-full' : 'task-image-preview'}>
    {url ? <img src={url} alt="" onError={() => { setUrl(''); setMissing(true) }} /> : <ImageIcon aria-hidden size={20} />}
    {full && missing && <span>{t(online ? '无法加载图片' : '这张图片尚未缓存')}</span>}
    {failed && <span className="task-image-status">{t('待重试')}</span>}
  </span>
}

export function TaskAttachments({ uid, taskId, offline, headerTitle, children }: {
  uid: string
  taskId: string
  offline: boolean
  headerTitle?: string
  children: ReactNode
}) {
  const { t } = useLanguage()
  const fileInput = useRef<HTMLInputElement>(null)
  const [items, setItems] = useState<LocalImage[]>([])
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [zoom, setZoom] = useState(false)
  const [removing, setRemoving] = useState<string>()
  const selected = items.find(item => item.id === selectedId)
  useEffect(() => {
    const listener = liveQuery(() => localAttachments(uid, taskId)).subscribe({
      next: setItems,
      error: () => setError('无法读取本机图片'),
    })
    let request: AbortController | undefined
    const reload = () => {
      if (!navigator.onLine || document.visibilityState === 'hidden') return
      request?.abort()
      const current = request = new AbortController()
      void refreshAttachments(uid, taskId, current.signal).catch(() => {
        // Let the previously cached list remain usable during network errors.
      })
    }
    reload()
    document.addEventListener('visibilitychange', reload)
    window.addEventListener('online', reload)
    return () => {
      listener.unsubscribe()
      request?.abort()
      document.removeEventListener('visibilitychange', reload)
      window.removeEventListener('online', reload)
    }
  }, [uid, taskId])

  async function add(files: File[]) {
    if (!files.length || working.current) return
    working.current = true
    setBusy(true)
    setError('')
    let queued = false
    try {
      for (const file of files) {
        await queueAttachment(uid, taskId, await compressAttachment(file))
        queued = true
      }
    } catch (e) {
      setError(message(e))
    } finally {
      working.current = false
      setBusy(false)
    }
    if (queued) void syncNewAttachments(uid).catch(() => {})
  }

  async function remove(id: string) {
    try {
      await queueAttachmentRemoval(uid, taskId, id)
      setSelectedId(undefined)
      await syncNewAttachments(uid)
    } catch (e) {
      setError(message(e))
    } finally {
      setRemoving(undefined)
    }
  }

  return <div className="task-attachments" onPaste={event => {
    const pictures = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
    if (!pictures.length) return
    if (!event.clipboardData.getData('text/plain')) event.preventDefault()
    void add(pictures)
  }}>
    {headerTitle && (
      <div className="detail-card-head">
        <h3 className="detail-card-title">{t(headerTitle)}</h3>
        <div className="detail-card-head-actions">
          {items.some(item => item.failed) && (
            <button
              type="button"
              className="detail-attach-btn"
              disabled={offline}
              onClick={() => void syncNewAttachments(uid).catch(e => setError(message(e)))}
            >
              {t('重试')}
            </button>
          )}
        </div>
      </div>
    )}
    {children}
    <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      void add(files)
    }} />
    {!headerTitle && (
      <div className="task-attachment-actions">
        <Button type="button" size="small" variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>
          <ImagePlus data-icon="inline-start" />
          {t(busy ? '正在压缩图片' : '添加图片')}
        </Button>
        {items.some(item => item.failed) && <Button type="button" variant="ghost" size="small" disabled={offline}
          onClick={() => void syncNewAttachments(uid).catch(e => setError(message(e)))}>{t('重试')}</Button>}
      </div>
    )}
    {error && <p className="settings-help" role="alert">{t(error)}</p>}
    {(items.length > 0 || headerTitle) && <div className="task-attachment-grid">
      {items.map((item, i) => <button type="button" key={item.id} className="task-attachment-tile"
        aria-label={t('打开图片 {n}', { n: i + 1 })} onClick={() => { setZoom(false); setSelectedId(item.id) }}>
        <ImagePreview uid={uid} taskId={taskId} id={item.id} online={!offline} failed={item.failed} />
        {item.pending && !item.failed && <span className="task-image-status">{t('待上传')}</span>}
      </button>)}
      {headerTitle && (
        <button
          type="button"
          className="task-attachment-add-tile"
          aria-label={t(busy ? '正在压缩图片' : '添加图片')}
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlus size={16} aria-hidden="true" />
        </button>
      )}
    </div>}
    {selected && <Modal title={t('图片附件')} close={() => setSelectedId(undefined)} className="task-image-modal">
      <ScrollArea label={t('图片附件')} viewportProps={{ className: 'task-image-viewport' + (zoom ? ' is-zoomed' : '') }}>
        <ImagePreview uid={uid} taskId={taskId} id={selected.id} online={!offline} full />
      </ScrollArea>
      <div className="task-attachment-actions">
        <Button type="button" size="small" variant="secondary" onClick={() => setZoom(!zoom)}>
          {zoom ? <ZoomOut data-icon="inline-start" /> : <ZoomIn data-icon="inline-start" />}
          {t(zoom ? '适合窗口' : '实际大小')}
        </Button>
        <Button type="button" size="small" variant="ghost" onClick={() => setRemoving(selected.id)}>
          <Trash2 data-icon="inline-start" />{t('移除图片')}
        </Button>
      </div>
    </Modal>}
    <AlertDialog open={Boolean(removing)} onOpenChange={open => { if (!open) setRemoving(undefined) }}>
      <AlertDialogContent className="confirm-dialog-modal">
        <DangerConfirmContent
          icon={<Trash2 size={18} />}
          titleNode={<AlertDialogTitle className="confirm-dialog-title">{t('移除这张图片？')}</AlertDialogTitle>}
          descriptionNode={<AlertDialogDescription className="confirm-dialog-desc">{t('移除后将从此事项和已同步的设备中删除。')}</AlertDialogDescription>}
          footer={<>
            <AlertDialogCancel className="confirm-dialog-cancel">{t('取消')}</AlertDialogCancel>
            <AlertDialogAction className="confirm-dialog-submit" onClick={() => { if (removing) void remove(removing) }}>
              {t('确认移除')}
            </AlertDialogAction>
          </>}
        />
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
