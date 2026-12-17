import {
  BookOpen,
  Briefcase,
  Calendar,
  Camera,
  Clapperboard,
  Code,
  Dumbbell,
  Film,
  FlaskConical,
  FolderClosed,
  FolderKanban,
  Gamepad2,
  Gift,
  GraduationCap,
  Heart,
  Home,
  Inbox,
  Laptop,
  Library,
  Lightbulb,
  Microscope,
  Music3,
  NotebookPen,
  PawPrint,
  Plane,
  Rocket,
  ShoppingBag,
  ShoppingCart,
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
  { id: 'folder-kanban', label: '项目', Icon: FolderKanban },
  { id: 'rocket', label: '目标', Icon: Rocket },
  { id: 'laptop', label: '办公', Icon: Laptop },
  { id: 'code', label: '开发', Icon: Code },
  { id: 'flask-conical', label: '科研', Icon: FlaskConical },
  { id: 'microscope', label: '实验', Icon: Microscope },
  { id: 'graduation-cap', label: '学习', Icon: GraduationCap },
  { id: 'notebook-pen', label: '笔记', Icon: NotebookPen },
  { id: 'book-open', label: '书本', Icon: BookOpen },
  { id: 'library', label: '书库', Icon: Library },
  { id: 'lightbulb', label: '灵感', Icon: Lightbulb },
  { id: 'home', label: '生活', Icon: Home },
  { id: 'shopping-cart', label: '购物车', Icon: ShoppingCart },
  { id: 'shopping-bag', label: '购物', Icon: ShoppingBag },
  { id: 'film', label: '影视', Icon: Film },
  { id: 'clapperboard', label: '电影', Icon: Clapperboard },
  { id: 'music-3', label: '音乐', Icon: Music3 },
  { id: 'camera', label: '摄影', Icon: Camera },
  { id: 'gamepad-2', label: '游戏', Icon: Gamepad2 },
  { id: 'plane', label: '出行', Icon: Plane },
  { id: 'heart', label: '健康', Icon: Heart },
  { id: 'dumbbell', label: '运动', Icon: Dumbbell },
  { id: 'utensils', label: '饮食', Icon: Utensils },
  { id: 'wallet', label: '财务', Icon: Wallet },
  { id: 'calendar', label: '日程', Icon: Calendar },
  { id: 'star', label: '重点', Icon: Star },
  { id: 'gift', label: '心愿', Icon: Gift },
  { id: 'paw-print', label: '宠物', Icon: PawPrint },
]

const ICON_MAP = new Map<ListIcon, LucideIcon>(
  LIST_ICON_OPTIONS.map((option) => [option.id, option.Icon]),
)

export function getListIcon(icon?: ListIcon, inbox?: boolean): LucideIcon {
  if (inbox) return Inbox
  return (icon && ICON_MAP.get(icon)) || FolderClosed
}
