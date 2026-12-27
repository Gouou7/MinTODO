import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import {
  ArrowUpDown, CalendarDays, Check, ChevronsDown, ChevronsUp, ClipboardPaste, Copy, CopyPlus,
  FolderInput, LayoutTemplate, ListPlus, Pencil, Pin, RotateCcw, Shapes, SkipForward,
  SlidersHorizontal, SquareCheck, Tag, Trash2, X,
} from 'lucide-react'
import type { ListIcon } from '../../shared/model'
import { LIST_ICON_OPTIONS } from '../lib/listIcons'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuPortal, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from './ui/dropdown-menu'

export type ListSort = 'manual' | 'due' | 'priority' | 'title'
const sortLabels: Record<ListSort, string> = {
  manual: '手动排序', due: '按截止日期', priority: '按优先级', title: '按标题',
}

export type MenuAnchor = {
  x: number
  y: number
  align: 'start' | 'end'
  focus: HTMLElement | null
}

export function WorkspaceActionMenu({ anchor, title, close, children }: {
  anchor: MenuAnchor
  title: string
  close: () => void
  children: ReactNode
}) {
  const contentRef = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef(true)

  useLayoutEffect(() => {
    function dismissOnOutsidePress(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Element) || contentRef.current?.contains(target) ||
          target.closest('[data-slot="dropdown-menu-sub-content"]')) return
      // Dismiss before the receiving control handles the press, including touch presses.
      restoreFocus.current = false
      flushSync(close)
    }
    window.addEventListener('pointerdown', dismissOnOutsidePress, true)
    return () => window.removeEventListener('pointerdown', dismissOnOutsidePress, true)
  }, [close])

  return (
    <DropdownMenu open modal={false} onOpenChange={open => { if (!open) close() }}>
      <DropdownMenuTrigger asChild>
        <button type="button" tabIndex={-1} aria-hidden="true"
          className="pointer-events-none fixed size-px opacity-0"
          style={{ left: anchor.x, top: anchor.y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent ref={contentRef} align={anchor.align} collisionPadding={8} aria-label={title}
        className="w-56"
        onInteractOutside={() => { restoreFocus.current = false }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (restoreFocus.current && document.activeElement === document.body && anchor.focus?.isConnected)
            anchor.focus.focus({ preventScroll: true })
        }}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function ListMenuItems({ sort, icon, canPaste, pasteCount = 0, onSort, onFold, onPaste, onTemplate, onIcon, onRename, onDelete }: {
  sort: ListSort
  icon?: ListIcon
  canPaste?: boolean
  pasteCount?: number
  onSort: (sort: ListSort) => void
  onFold: (closed: boolean) => void
  onPaste?: () => void
  onTemplate: () => void
  onIcon?: (icon: ListIcon) => void
  onRename?: () => void
  onDelete?: () => void
}) {
  return <>
    <DropdownMenuGroup>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <ArrowUpDown /><span className="flex-1">排序方式</span>
          <span className="text-xs text-muted-foreground">{sortLabels[sort]}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent sideOffset={4} collisionPadding={8}>
            <DropdownMenuRadioGroup value={sort} onValueChange={value => onSort(value as ListSort)}>
              {Object.entries(sortLabels).map(([key, name]) => <DropdownMenuRadioItem key={key} value={key}>{name}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
      <DropdownMenuItem onSelect={() => onFold(false)}><ChevronsDown />展开全部子事项</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onFold(true)}><ChevronsUp />折叠全部子事项</DropdownMenuItem>
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      {onPaste && (
        <DropdownMenuItem disabled={!canPaste} onSelect={onPaste}>
          <ClipboardPaste />{pasteCount > 1 ? `粘贴 (${pasteCount})` : '粘贴'}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={onTemplate}><LayoutTemplate />从模板新建…</DropdownMenuItem>
    </DropdownMenuGroup>
    {(onIcon || onRename) && <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        {onIcon && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Shapes /><span className="flex-1">更改图标</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent sideOffset={4} collisionPadding={8} className="list-icon-submenu">
                <div className="list-icon-submenu-title">选择图标</div>
                <div className="list-icon-grid" role="radiogroup" aria-label="选择列表图标">
                  {LIST_ICON_OPTIONS.map(({ id, label, Icon }) => {
                    const active = (icon ?? 'folder-closed') === id
                    return (
                      <DropdownMenuItem
                        key={id}
                        className={'list-icon-cell' + (active ? ' active' : '')}
                        aria-label={label}
                        title={label}
                        onSelect={() => onIcon(id)}
                      >
                        <Icon size={16} />
                      </DropdownMenuItem>
                    )
                  })}
                </div>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        )}
        {onRename && <DropdownMenuItem onSelect={onRename}><Pencil />重命名列表</DropdownMenuItem>}
      </DropdownMenuGroup>
    </>}
    {onDelete && <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />删除列表…</DropdownMenuItem>
      </DropdownMenuGroup>
    </>}
  </>
}

export function TaskMenuItems({ selected, pinned, canPaste, pasteCount = 0, onOpen, onAdd, onDate, onMove,
  onCopy, onPaste, onDuplicate, onSelect, onPin, onSaveTemplate, onSkip, onCatchUp, onDelete, confirmDelete }: {
  selected: boolean
  pinned: boolean
  canPaste?: boolean
  pasteCount?: number
  onOpen: () => void
  onAdd?: () => void
  onDate: () => void
  onMove: () => void
  onCopy: () => void
  onPaste?: () => void
  onDuplicate?: () => void
  onSelect: () => void
  onPin: () => void
  onSaveTemplate: () => void
  onSkip?: () => void
  onCatchUp?: () => void
  onDelete: () => void
  confirmDelete: boolean
}) {
  return <>
    <DropdownMenuGroup>
      <DropdownMenuItem onSelect={onOpen}><Pencil />编辑详情</DropdownMenuItem>
      {onAdd && <DropdownMenuItem onSelect={onAdd}><ListPlus />添加子事项</DropdownMenuItem>}
      <DropdownMenuItem onSelect={onDate}><CalendarDays />改期…</DropdownMenuItem>
      <DropdownMenuItem onSelect={onMove}><FolderInput />移动…</DropdownMenuItem>
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      <DropdownMenuItem onSelect={onCopy}><Copy />复制</DropdownMenuItem>
      {onPaste && (
        <DropdownMenuItem disabled={!canPaste} onSelect={onPaste}>
          <ClipboardPaste />{pasteCount > 1 ? `粘贴 (${pasteCount})` : '粘贴'}
        </DropdownMenuItem>
      )}
      {onDuplicate && <DropdownMenuItem onSelect={onDuplicate}><CopyPlus />制作副本</DropdownMenuItem>}
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      <DropdownMenuItem onSelect={onSelect}><SquareCheck />{selected ? '取消选择' : '选择事项'}</DropdownMenuItem>
      <DropdownMenuItem onSelect={onPin}><Pin />{pinned ? '取消置顶' : '置顶'}</DropdownMenuItem>
      <DropdownMenuItem onSelect={onSaveTemplate}><LayoutTemplate />保存为模板</DropdownMenuItem>
      {onSkip && <DropdownMenuItem onSelect={onSkip}><SkipForward />跳过本次</DropdownMenuItem>}
      {onCatchUp && <DropdownMenuItem onSelect={onCatchUp}><CalendarDays />追平至近期</DropdownMenuItem>}
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />{confirmDelete ? '删除事项…' : '删除事项'}</DropdownMenuItem>
    </DropdownMenuGroup>
  </>
}

export function BatchTaskMenuItems({
  count,
  allComplete,
  allPinned,
  allSelected,
  canPaste,
  pasteCount = 0,
  onToggleComplete,
  onDate,
  onMove,
  onTag,
  onCopy,
  onPaste,
  onDuplicate,
  onTogglePin,
  onToggleSelectAll,
  onExit,
  onDelete,
}: {
  count: number
  allComplete: boolean
  allPinned: boolean
  allSelected: boolean
  canPaste?: boolean
  pasteCount?: number
  onToggleComplete: () => void
  onDate: () => void
  onMove: () => void
  onTag: () => void
  onCopy: () => void
  onPaste?: () => void
  onDuplicate?: () => void
  onTogglePin: () => void
  onToggleSelectAll: () => void
  onExit: () => void
  onDelete: () => void
}) {
  return <>
    <DropdownMenuLabel className="text-xs font-semibold text-muted-foreground">
      已选 {count} 项
    </DropdownMenuLabel>
    <DropdownMenuGroup>
      <DropdownMenuItem onSelect={onToggleComplete}>
        {allComplete ? <RotateCcw /> : <Check />}
        {allComplete ? `重开 ${count} 项` : `完成 ${count} 项`}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onDate}><CalendarDays />改期…</DropdownMenuItem>
      <DropdownMenuItem onSelect={onMove}><FolderInput />移动…</DropdownMenuItem>
      <DropdownMenuItem onSelect={onTag}><Tag />添加标签…</DropdownMenuItem>
      <DropdownMenuItem onSelect={onTogglePin}>
        <Pin />{allPinned ? '取消置顶所选项' : '置顶所选项'}
      </DropdownMenuItem>
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      <DropdownMenuItem onSelect={onCopy}><Copy />复制 {count} 项</DropdownMenuItem>
      {onPaste && (
        <DropdownMenuItem disabled={!canPaste} onSelect={onPaste}>
          <ClipboardPaste />{pasteCount > 1 ? `粘贴 (${pasteCount})` : '粘贴'}
        </DropdownMenuItem>
      )}
      {onDuplicate && <DropdownMenuItem onSelect={onDuplicate}><CopyPlus />制作副本</DropdownMenuItem>}
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      <DropdownMenuItem onSelect={onToggleSelectAll}>
        <SquareCheck />{allSelected ? '取消全选' : '全选当前视图'}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onExit}><X />退出多选 (Esc)</DropdownMenuItem>
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      <DropdownMenuItem variant="destructive" onSelect={onDelete}>
        <Trash2 />删除 {count} 项…
      </DropdownMenuItem>
    </DropdownMenuGroup>
  </>
}

export function SmartListMenuItems({ onEdit, onRemove }: { onEdit: () => void; onRemove: () => void }) {
  return <>
    <DropdownMenuGroup>
      <DropdownMenuItem onSelect={onEdit}><SlidersHorizontal />编辑智能列表…</DropdownMenuItem>
    </DropdownMenuGroup>
    <DropdownMenuSeparator />
    <DropdownMenuGroup>
      <DropdownMenuItem variant="destructive" onSelect={onRemove}><Trash2 />移除智能列表…</DropdownMenuItem>
    </DropdownMenuGroup>
  </>
}

export function SectionMenuItems({ canPaste, pasteCount = 0, onPaste, onRename, onDelete }: {
  canPaste?: boolean
  pasteCount?: number
  onPaste?: () => void
  onRename: () => void
  onDelete?: () => void
}) {
  return <>
    <DropdownMenuGroup>
      {onPaste && (
        <DropdownMenuItem disabled={!canPaste} onSelect={onPaste}>
          <ClipboardPaste />{pasteCount > 1 ? `粘贴 (${pasteCount})` : '粘贴'}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={onRename}><Pencil />重命名分区</DropdownMenuItem>
    </DropdownMenuGroup>
    {onDelete && <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />删除分区…</DropdownMenuItem>
      </DropdownMenuGroup>
    </>}
  </>
}
