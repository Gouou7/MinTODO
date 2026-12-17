import type { ReactNode } from 'react'
import {
  ArrowUpDown, CalendarDays, ChevronsDown, ChevronsUp, FolderInput, LayoutTemplate,
  ListPlus, Pencil, Pin, Shapes, SkipForward, SlidersHorizontal, SquareCheck, Trash2,
} from 'lucide-react'
import type { ListIcon } from '../../shared/model'
import { LIST_ICON_OPTIONS } from '../lib/listIcons'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem,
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
  return (
    <DropdownMenu open modal={false} onOpenChange={open => { if (!open) close() }}>
      <DropdownMenuTrigger asChild>
        <button type="button" tabIndex={-1} aria-hidden="true"
          className="pointer-events-none fixed size-px opacity-0"
          style={{ left: anchor.x, top: anchor.y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={anchor.align} collisionPadding={8} aria-label={title}
        className="w-56"
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (document.activeElement === document.body && anchor.focus?.isConnected)
            anchor.focus.focus({ preventScroll: true })
        }}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function ListMenuItems({ sort, icon, onSort, onFold, onTemplate, onIcon, onRename, onDelete }: {
  sort: ListSort
  icon?: ListIcon
  onSort: (sort: ListSort) => void
  onFold: (closed: boolean) => void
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
      <DropdownMenuItem onSelect={onTemplate}><LayoutTemplate />从模板新建…</DropdownMenuItem>
    </DropdownMenuGroup>
    {(onIcon || (onRename && onDelete)) && <>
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
        {onDelete && <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />删除列表…</DropdownMenuItem>}
      </DropdownMenuGroup>
    </>}
  </>
}

export function TaskMenuItems({ selected, pinned, onOpen, onAdd, onDate, onMove,
  onSelect, onPin, onSaveTemplate, onSkip, onCatchUp, onDelete, confirmDelete }: {
  selected: boolean
  pinned: boolean
  onOpen: () => void
  onAdd?: () => void
  onDate: () => void
  onMove: () => void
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

export function SectionMenuItems({ onRename, onDelete }: { onRename: () => void; onDelete?: () => void }) {
  return <>
    <DropdownMenuGroup>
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
