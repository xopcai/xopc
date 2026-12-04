import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  ChartNoAxesColumn,
  FileText,
  Download,
  History,
  Network,
  PanelsTopLeft,
  MonitorSmartphone,
  Plug,
  Radio,
  RefreshCw,
  Keyboard,
  Layers,
  MousePointer2,
  Package,
  TerminalSquare,
  Palette,
  PawPrint,
  Share2,
  Shield,
  Search,
} from 'lucide-react';

import { Loopi } from '@/components/brand/loopi';
import type { Tab } from '@/i18n/messages';
import { cn } from '@/lib/cn';

const TAB_ICONS: Record<Exclude<Tab, 'settingsAssistant'>, LucideIcon> = {
  sessions: History,
  usage: ChartNoAxesColumn,
  tracing: Activity,
  logs: FileText,
  settingsImports: Download,
  settingsOverview: Activity,
  settingsModels: Layers,
  settingsSearch: Search,
  settingsAppearance: Palette,
  settingsKeyboardShortcuts: Keyboard,
  settingsSystem: Shield,
  settingsDesktopPet: PawPrint,
  settingsDesktopApp: Package,
  settingsAgentBrowser: PanelsTopLeft,
  settingsComputerUse: MousePointer2,
  settingsAgentDefaults: Layers,
  settingsGateway: Network,
  settingsMcpServer: Plug,
  settingsUpdates: RefreshCw,
  settingsRuntimes: TerminalSquare,
  settingsDevices: MonitorSmartphone,
  settingsTunnel: Radio,
  settingsShares: Share2,
};

export function TabIcon({ tab, className }: { tab: Tab; className?: string }) {
  if (tab === 'settingsAssistant') {
    return (
      <span className={cn('flex items-center justify-center', className)} aria-hidden>
        <Loopi variant="avatar" className="size-full" />
      </span>
    );
  }

  const Icon = TAB_ICONS[tab];
  return <Icon className={className} strokeWidth={1.75} aria-hidden />;
}
