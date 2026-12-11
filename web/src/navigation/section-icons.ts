import {
  Bot,
  Boxes,
  BriefcaseBusiness,
  Calendar,
  CheckSquare,
  FileText,
  FolderKanban,
  FolderOpen,
  MessageSquare,
  MonitorSmartphone,
  Plug,
  Puzzle,
  Sparkles,
  UserRound,
  Workflow,
  type LucideIcon,
} from 'lucide-react';

import type { ProductSectionId } from '@/navigation/product-navigation';

export const PRODUCT_SECTION_ICONS: Record<ProductSectionId, LucideIcon> = {
  'work-overview': BriefcaseBusiness,
  'work-tasks': CheckSquare,
  'work-projects': FolderKanban,
  'work-calendar': Calendar,
  'work-automations': Workflow,
  'space-files': FolderOpen,
  'space-notes': FileText,
  'capabilities-extensions': Puzzle,
  'capabilities-skills': Sparkles,
  'capabilities-connectors': Plug,
  'capabilities-devices': MonitorSmartphone,
  'capabilities-agents': Bot,
  'capabilities-channels': MessageSquare,
  'apps-library': Boxes,
  'me-overview': UserRound,
};
