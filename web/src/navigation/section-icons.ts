import {
  Bot,
  Boxes,
  CheckSquare,
  FolderOpen,
  MessageSquare,
  MonitorSmartphone,
  Plug,
  Puzzle,
  Sparkles,
  UserRound,
  type LucideIcon,
} from 'lucide-react';

import type { ProductSectionId } from '@/navigation/product-navigation';

export const PRODUCT_SECTION_ICONS: Record<ProductSectionId, LucideIcon> = {
  'work-tasks': CheckSquare,
  'space-library': FolderOpen,
  'capabilities-extensions': Puzzle,
  'capabilities-skills': Sparkles,
  'capabilities-connectors': Plug,
  'capabilities-devices': MonitorSmartphone,
  'capabilities-agents': Bot,
  'capabilities-channels': MessageSquare,
  'apps-library': Boxes,
  'me-overview': UserRound,
};
