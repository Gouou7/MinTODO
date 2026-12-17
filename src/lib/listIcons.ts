import {
  BookOpen,
  Briefcase,
  Camera,
  Code,
  Dumbbell,
  FolderClosed,
  Gamepad2,
  Gift,
  GraduationCap,
  Heart,
  Home,
  Inbox,
  Lightbulb,
  Music3,
  Plane,
  ShoppingBag,
  Star,
  Utensils,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import type { ListIcon } from '../../shared/model'

export const LIST_ICON_OPTIONS: readonly {
  id: ListIcon
  label: string
  Icon: LucideIcon
}[] = [
  { id: 'folder-closed', label: '默认', Icon: FolderClosed },
  { id: 'briefcase', label: '工作', Icon: Briefcase },
  { id: 'book-open', label: '阅读', Icon: BookOpen },
  { id: 'graduation-cap', label: '科研/学习', Icon: GraduationCap },
  { id: 'code', label: '开发', Icon: Code },
  { id: 'lightbulb', label: '灵感', Icon: Lightbulb },
  { id: 'home', label: '生活', Icon: Home },
  { id: 'shopping-bag', label: '购物', Icon: ShoppingBag },
  { id: 'plane', label: '出行', Icon: Plane },
  { id: 'heart', label: '健康', Icon: Heart },
  { id: 'wallet', label: '财务', Icon: Wallet },
  { id: 'star', label: '重点', Icon: Star },
  { id: 'music-3', label: '音乐', Icon: Music3 },
  { id: 'dumbbell', label: '运动', Icon: Dumbbell },
  { id: 'utensils', label: '饮食', Icon: Utensils },
  { id: 'camera', label: '摄影', Icon: Camera },
  { id: 'gift', label: '心愿', Icon: Gift },
  { id: 'gamepad-2', label: '游戏', Icon: Gamepad2 },
]

const ICON_MAP = new Map<ListIcon, LucideIcon>(
  LIST_ICON_OPTIONS.map((option) => [option.id, option.Icon]),
)

export function getListIcon(icon?: ListIcon, inbox?: boolean): LucideIcon {
  if (inbox) return Inbox
  return (icon && ICON_MAP.get(icon)) || FolderClosed
}
