import { useEffect, useState } from 'react'
import { Temporal } from '@js-temporal/polyfill'
import { entries, subtree, type Task, type Workspace } from '../../shared/model'
import { type SmartList } from '../../shared/preferences'
import { api } from '../cache'
import { Modal, message } from './Common'
import { DatePicker, TimePicker, SearchableCombobox } from './Pickers'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from './ui/alert-dialog'

export type TaskAction = { kind: 'date' | 'move' | 'tag' | 'remove'; tasks: Task[] }
export function TaskActionDialog({ action, workspace, today, close, apply }: {
  action: TaskAction
  workspace: Workspace
  today: string
  close: () => void
  apply: (value: { due: string | null; time: string | null | undefined; destination: string; tag: string }) => Promise<boolean>
}) {
  const [due, setDue] = useState(action.tasks.length === 1 ? action.tasks[0].due : null)
  const [time, setTime] = useState<string | null | undefined>(undefined)
  const [destination, setDestination] = useState('')
  const [tag, setTag] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const options = entries(workspace).flatMap(row => {
    if (row.kind === 'list') return [{ value: row.id, label: row.title }]
    if (row.kind === 'section') return [{ value: row.id, label: workspace[row.listId].title + ' / ' + row.title }]
    return []
  })
  const day = Temporal.PlainDate.from(today)
  const requiresClear = action.kind === 'date' && !due && action.tasks.some(t => t.repeat)
  const affectedCount = action.kind === 'remove'
    ? new Set(action.tasks.flatMap(task => subtree(workspace, task).map(item => item.id))).size
    : 0
  const names = { date: '改期', move: '移动事项', tag: '添加标签', remove: '删除事项' }
  async function submit() {
    if (busy) return
    if (requiresClear && !confirmClear) { setConfirmClear(true); return }
    setBusy(true)
    try {
      if (await apply({ due, time, destination, tag: tag.trim() })) close()
      else setFailed(true)
    } finally { setBusy(false) }
  }
  return <Modal title={names[action.kind]} close={close}>
    <form className="fields" onSubmit={e => { e.preventDefault(); void submit() }}>
      {action.kind === 'date' && <>
        <div className="quick-date-options">
          {[
            ['今天', day],
            ['明天', day.add({ days: 1 })],
            ['本周末', day.add({ days: Math.max(0, 6 - day.dayOfWeek) })],
            ['下周一', day.add({ days: 8 - day.dayOfWeek })],
          ].map(([label, date]) => <Button type="button" variant="outline" key={String(label)}
            onClick={() => setDue(String(date))}>{String(label)}</Button>)}
          <Button type="button" variant="ghost" onClick={() => setDue(null)}>清除日期</Button>
        </div>
        <div className="pair">
          <div><label>截止日期</label><DatePicker ariaLabel="截止日期" value={due} onChange={setDue} /></div>
          <div><label>时间</label><TimePicker ariaLabel="时间" disabled={!due}
            value={time === undefined ? action.tasks[0]?.time ?? null : time} onChange={setTime} /></div>
        </div>
        {requiresClear && <p>清除截止日期会同时取消重复规则。</p>}
      </>}
      {action.kind === 'move' && <SearchableCombobox options={options} ariaLabel="移动目标"
        searchPlaceholder="搜索列表或分区…" value={destination} onChange={setDestination} />}
      {action.kind === 'tag' && <Input aria-label="标签" value={tag} maxLength={100} autoFocus onChange={e => setTag(e.target.value)} />}
      {action.kind === 'remove' && <p>将删除 {affectedCount} 项，含 {affectedCount - action.tasks.length} 个子任务。可从回收站恢复。</p>}
      {failed && <p role="alert">操作未能保存，请检查事项状态后重试。</p>}
      <Button disabled={busy || (action.kind === 'move' && !destination) || (action.kind === 'tag' && !tag.trim())}
        variant={action.kind === 'remove' ? 'dangerSolid' : 'default'}>{confirmClear ? '确认清除日期和重复' : '确认'}</Button>
    </form>
  </Modal>
}

export function SmartListDialog({ value, workspace, close, save }: {
  value?: SmartList
  workspace: Workspace
  close: () => void
  save: (record: SmartList) => void
}) {
  const [draft, setDraft] = useState<SmartList>(() => value ?? {
    id: crypto.randomUUID(), title: '', tag: '', listId: null, date: 'any', status: 'open',
  })
  return <Modal title={value ? '编辑智能列表' : '新建智能列表'} close={close}>
    <form className="fields" onSubmit={e => {
      e.preventDefault()
      if (draft.title.trim()) save({ ...draft, title: draft.title.trim(), tag: draft.tag.trim() })
    }}>
      <label>名称<Input required maxLength={100} value={draft.title}
        onChange={e => setDraft({ ...draft, title: e.target.value })} /></label>
      <label>标签<Input maxLength={100} value={draft.tag}
        onChange={e => setDraft({ ...draft, tag: e.target.value })} /></label>
      <label>所属列表<select value={draft.listId ?? ''} onChange={e => setDraft({ ...draft, listId: e.target.value || null })}>
        <option value="">所有列表</option>
        {entries(workspace).filter(row => row.kind === 'list').map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
      </select></label>
      <label>日期<select value={draft.date} onChange={e => setDraft({ ...draft, date: e.target.value as SmartList['date'] })}>
        <option value="any">任意日期</option><option value="today">今天及逾期</option>
        <option value="upcoming">今天以后</option><option value="none">无截止日期</option>
      </select></label>
      <label>完成状态<select value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value as SmartList['status'] })}>
        <option value="open">未完成</option><option value="done">已完成</option><option value="any">全部</option>
      </select></label>
      <Button>保存</Button>
    </form>
  </Modal>
}

type TrashItem = { op: string; title: string; count: number; deletedAt: string }
export function TrashDialog({ uid, close, refresh }: {
  uid: string
  close: () => void
  refresh: () => void
}) {
  const [items, setItems] = useState<TrashItem[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    api<TrashItem[]>('/account/trash', 'GET', undefined, uid).then(
      rows => { if (active) setItems(rows) },
      e => { if (active) setError(message(e)) },
    ).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [uid])
  async function change(op: string, restore: boolean) {
    setBusy(true)
    setError('')
    try {
      await api('/account/trash/' + op + (restore ? '/restore' : ''), restore ? 'POST' : 'DELETE', undefined, uid)
      setItems(previous => previous.filter(item => item.op !== op))
      if (restore) refresh()
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  return <Modal title="回收站" close={close}>
    {loading && <p role="status">正在读取…</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !error && items.length === 0 && <p>回收站为空</p>}
    {items.map(item => <div className="settings-row" key={item.op}>
      <span>{item.title}（{item.count}）<small>{new Date(item.deletedAt).toLocaleDateString('zh-CN')}</small></span>
      <Button variant="outline" size="small" disabled={busy} onClick={() => void change(item.op, true)}>恢复</Button>
      <AlertDialog>
        <AlertDialogTrigger asChild><Button type="button" variant="danger" size="small" disabled={busy}>永久删除</Button></AlertDialogTrigger>
        <AlertDialogContent><AlertDialogHeader>
          <AlertDialogTitle>永久删除「{item.title}」？</AlertDialogTitle>
          <AlertDialogDescription>删除后无法从回收站恢复。</AlertDialogDescription>
        </AlertDialogHeader><AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="dangerSolid" onClick={() => void change(item.op, false)}>永久删除</AlertDialogAction>
        </AlertDialogFooter></AlertDialogContent>
      </AlertDialog>
    </div>)}
  </Modal>
}
