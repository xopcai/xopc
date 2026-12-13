import * as Dialog from '@radix-ui/react-dialog';
import {
  Battery,
  Bell,
  CalendarDays,
  Camera,
  ChevronRight,
  Clipboard,
  Clock3,
  Contact,
  Download,
  FileText,
  Folder,
  FolderOpen,
  Image,
  Laptop,
  Link2,
  Loader2,
  MapPin,
  Monitor,
  MousePointer2,
  Plus,
  ShieldCheck,
  Smartphone,
  Trash2,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';
import {
  DEVICE_FOLDER_PRESETS,
  type DesktopDeviceChatTool,
  type DeviceChatTool,
  type DeviceConnection,
  type DeviceConnections,
  type DeviceFolderChange,
  type DeviceFolderGrant,
  type DeviceFolderKind,
  type MobileDeviceChatTool,
} from '@xopcai/endpoint-tools-protocol';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { DeviceMobileOnboardingCard } from './device-mobile-onboarding-card';
import { DevicePairingAction } from './device-pairing-action';
import { DevicePairingWizard } from './device-pairing-wizard';
import { revokeManagedDevices } from './management-api';

type LocalizedText = readonly [zh: string, en: string];
type DesktopGroupId = 'files_clipboard' | 'system_actions' | 'desktop_control';
type MobileGroupId = 'files_media' | 'calendar_contacts' | 'location_status';

const DEVICE_CONNECTIONS_PATH = '/api/endpoint-tools/device-connections';

const DESKTOP_GROUPS: ReadonlyArray<{ id: DesktopGroupId; title: LocalizedText }> = [
  { id: 'files_clipboard', title: ['文件与剪贴板', 'Files & clipboard'] },
  { id: 'system_actions', title: ['通知与系统协同', 'Notifications & actions'] },
  { id: 'desktop_control', title: ['桌面应用控制', 'Desktop app control'] },
];

const MOBILE_GROUPS: ReadonlyArray<{ id: MobileGroupId; title: LocalizedText }> = [
  { id: 'files_media', title: ['文件与影像', 'Files & photos'] },
  { id: 'calendar_contacts', title: ['日程与联系人', 'Calendar & contacts'] },
  { id: 'location_status', title: ['位置与设备状态', 'Location & status'] },
];

const desktopTools: ReadonlyArray<readonly [
  id: DesktopDeviceChatTool,
  group: DesktopGroupId,
  icon: LucideIcon,
  description: LocalizedText,
  prompt: LocalizedText,
  autoSend?: false,
]> = [
  [
    'desktop.file.pick',
    'files_clipboard',
    Folder,
    ['从电脑选取文件带入对话', 'Choose a file on this computer to bring into chat'],
    ['请打开选中电脑的文件选择器，帮我阅读所选文件。', 'Open the file picker on the selected computer and read the file I choose.'],
  ],
  [
    'desktop.file.save',
    'files_clipboard',
    FileText,
    ['把对话生成的内容保存到电脑', 'Choose where to save generated text on this computer'],
    ['请在选中的电脑上保存以下文本：', 'Save the following text on the selected computer: '],
    false,
  ],
  [
    'desktop.clipboard.read',
    'files_clipboard',
    Clipboard,
    ['将剪贴板里的文字直接带入对话', 'Bring text from this computer’s clipboard into chat'],
    ['请读取选中电脑剪贴板里的文字。', 'Read the clipboard text on the selected computer.'],
  ],
  [
    'desktop.clipboard.write',
    'files_clipboard',
    Clipboard,
    ['把结果一键复制到电脑剪贴板', 'Copy text directly to this computer’s clipboard'],
    ['请把以下文字复制到选中电脑的剪贴板：', 'Copy this text to the selected computer’s clipboard: '],
    false,
  ],
  [
    'desktop.notification.show',
    'system_actions',
    Bell,
    ['任务完成或需要关注时弹出系统提醒', 'Show a system notification when something needs attention'],
    ['请在选中的电脑显示通知，标题和内容是：', 'Show a notification on the selected computer. Title and message: '],
    false,
  ],
  [
    'desktop.app.open_external',
    'system_actions',
    Link2,
    ['在默认浏览器中直接打开相关链接', 'Open a link in this computer’s default browser'],
    ['请在选中的电脑打开这个链接：', 'Open this link on the selected computer: '],
    false,
  ],
  [
    'desktop.device.get_state',
    'system_actions',
    Monitor,
    ['让智能体了解当前系统版本、语言与时区', 'Check the system version, language, and time zone'],
    ['请查询选中电脑的设备信息。', 'Check the selected computer’s device information.'],
  ],
  [
    'desktop.computer.control',
    'desktop_control',
    MousePointer2,
    ['在已授权的应用窗口中协助完成操作', 'Assist inside application windows you have allowed'],
    ['请在选中的电脑上操作这个应用：', 'Use this app on the selected computer: '],
    false,
  ],
];

const mobileTools: ReadonlyArray<readonly [
  id: MobileDeviceChatTool,
  group: MobileGroupId,
  icon: LucideIcon,
  title: LocalizedText,
  description: LocalizedText,
  prompt: LocalizedText,
  autoSend?: false,
]> = [
  [
    'mobile.file.pick',
    'files_media',
    Folder,
    ['阅读文件', 'Read a file'],
    ['从手机选择一个文件，请智能体阅读或总结', 'Select a file on your phone to read or summarize'],
    ['请在选中的手机上打开文件选择器，帮我阅读并总结所选文件。', 'Let me pick a file on the selected phone, then read and summarize it.'],
  ],
  [
    'mobile.media.pick',
    'files_media',
    Image,
    ['解读照片', 'Analyze a photo'],
    ['从相册选一张照片，快速识别与分析内容', 'Choose a photo from your library and ask about what’s in it'],
    ['请让我在选中的手机上从相册选择一张照片，然后帮我解读。', 'Let me pick a photo on the selected phone, then describe what’s in it.'],
  ],
  [
    'mobile.camera.capture',
    'files_media',
    Camera,
    ['现场拍照', 'Take a photo'],
    ['用手机拍一张照片，直接带到对话里', 'Take a photo on your phone and bring it into chat'],
    ['请在选中的手机上打开相机，让我拍一张照片。', 'Open the camera on the selected phone so I can take a photo.'],
  ],
  [
    'mobile.media.list_recent',
    'files_media',
    Image,
    ['最近照片', 'Recent photos'],
    ['查看最近拍摄的照片记录', 'Browse recently captured photos'],
    ['请列出选中手机上最近拍摄的照片。', 'List the most recent photos on the selected phone.'],
  ],
  [
    'mobile.media.read_image',
    'files_media',
    Image,
    ['读取照片', 'Read a photo'],
    ['按编号读取对应照片内容', 'Read a photo by its ID'],
    ['请从选中的手机读取这张照片，照片编号：', 'Read this photo from the selected phone. Photo ID: '],
    false,
  ],
  [
    'mobile.media.add_to_album',
    'files_media',
    Image,
    ['整理相册', 'Organize albums'],
    ['把指定照片归类到相册', 'Add a photo to an album by its ID'],
    ['请把选中手机上的照片加入相册，照片编号和相册名称：', 'Add a photo on the selected phone to an album. Photo ID and album name: '],
    false,
  ],
  [
    'mobile.calendar.query_events',
    'calendar_contacts',
    CalendarDays,
    ['查看日程', 'Check schedule'],
    ['查看手机上今天的日程安排', 'See today’s events on your phone'],
    ['请查看选中的手机日历，告诉我今天有哪些安排。', 'Check the calendar on the selected phone and tell me what’s scheduled today.'],
  ],
  [
    'mobile.calendar.query_free_busy',
    'calendar_contacts',
    CalendarDays,
    ['查看空闲时间', 'Check availability'],
    ['查看今天哪些时间段有安排', 'See when you are busy or free today'],
    ['请查看选中手机上今天的空闲时间。', 'Check today’s availability on the selected phone.'],
  ],
  [
    'mobile.calendar.create_event',
    'calendar_contacts',
    CalendarDays,
    ['创建日程', 'Create an event'],
    ['把对话中的计划直接加入手机日历', 'Add an event from chat to your phone’s calendar'],
    ['请在选中的手机上创建日程：', 'Create this event on the selected phone: '],
    false,
  ],
  [
    'mobile.contacts.pick',
    'calendar_contacts',
    Contact,
    ['选取联系方式', 'Pick contact details'],
    ['从手机通讯录选择一个联系人电话', 'Pick a phone number from your phone’s contacts'],
    ['请让我从选中的手机通讯录里选择一个联系人的电话号码。', 'Let me pick a contact’s phone number on the selected phone.'],
  ],
  [
    'mobile.contacts.find_by_name',
    'calendar_contacts',
    Contact,
    ['查找联系人', 'Find contacts'],
    ['按姓名查找手机通讯录里的联系方式', 'Find contact details by name'],
    ['请在选中的手机上查找联系人：', 'Find a contact on the selected phone: '],
    false,
  ],
  [
    'mobile.device.get_location',
    'location_status',
    MapPin,
    ['使用当前位置', 'Use current location'],
    ['用大致位置查询天气或附近信息', 'Check local weather or nearby info with approximate location'],
    ['请用选中手机的大致位置查询当地天气。', 'Use the selected phone’s approximate location to check the local weather.'],
  ],
  [
    'mobile.device.get_power',
    'location_status',
    Battery,
    ['电量状态', 'Battery status'],
    ['查看这部手机的电量与充电状态', 'Check battery level and charging status'],
    ['请查询选中手机的电量和充电状态。', 'Check battery level and charging status on the selected phone.'],
  ],
  [
    'mobile.device.get_state',
    'location_status',
    Smartphone,
    ['设备信息', 'Device information'],
    ['查看手机系统版本、语言与时区', 'Check system version, language, and time zone'],
    ['请查询选中手机的设备信息。', 'Check the selected phone’s device information.'],
  ],
];

const folderPresetNames = {
  desktop: ['桌面', 'Desktop'],
  documents: ['文稿', 'Documents'],
  downloads: ['下载', 'Downloads'],
} as const;

const folderPresetIcons: Record<DeviceFolderKind, LucideIcon> = {
  desktop: Monitor,
  documents: FileText,
  downloads: Download,
  custom: FolderOpen,
};

const platformNames: Record<string, string> = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux',
  ios: 'iOS',
  android: 'Android',
  harmonyos: 'HarmonyOS',
};

function DeviceIcon({ device, selected = false, size = 'md' }: {
  device: DeviceConnection;
  selected?: boolean;
  size?: 'md' | 'lg';
}) {
  const Icon = device.kind === 'mobile' ? Smartphone : device.platform === 'darwin' ? Laptop : Monitor;
  return (
    <span
      className={cn(
        'grid shrink-0 place-items-center transition-colors duration-150',
        size === 'lg' ? 'size-11 rounded-2xl' : 'size-10 rounded-xl',
        selected ? 'bg-accent-soft text-accent-fg' : 'bg-surface-grouped text-fg-muted',
      )}
    >
      <Icon className={size === 'lg' ? 'size-5' : 'size-[1.125rem]'} strokeWidth={1.75} aria-hidden />
    </span>
  );
}

function DeviceStatusPill({ device, zh }: { device: DeviceConnection; zh: boolean }) {
  const offline = device.availability === 'offline';
  const needsForeground = device.kind === 'mobile' && device.availability === 'background';
  const label = offline
    ? (zh ? '离线' : 'Offline')
    : needsForeground
      ? (zh ? '待打开 xopc' : 'Open xopc')
      : (zh ? '在线' : 'Online');

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4',
        offline
          ? 'bg-surface-grouped text-fg-muted'
          : needsForeground
            ? 'bg-warning-soft text-warning-fg'
            : 'bg-success-soft text-success-fg',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'size-1.5 rounded-full',
          offline ? 'bg-fg-disabled' : needsForeground ? 'bg-warning-solid' : 'bg-success-solid',
        )}
      />
      {label}
    </span>
  );
}

function DevicesPageSkeleton({ zh }: { zh: boolean }) {
  return (
    <div aria-busy="true" aria-label={zh ? '正在加载设备' : 'Loading devices'} className="space-y-5 pt-3 lg:pt-4">
      <div className="rounded-2xl bg-surface-panel p-5">
        <div className="flex items-center gap-3.5">
          <Skeleton className="size-11 rounded-2xl" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-4 w-40 rounded-md" />
            <Skeleton className="h-3.5 w-64 max-w-full rounded-md" />
          </div>
        </div>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <div className="rounded-2xl bg-surface-panel p-4 space-y-3">
            <Skeleton className="h-3.5 w-24 rounded-md" />
            <Skeleton className="h-12 w-full rounded-xl" />
            <Skeleton className="h-12 w-full rounded-xl" />
            <Skeleton className="h-12 w-full rounded-xl" />
          </div>
          <div className="rounded-2xl bg-surface-panel p-4 space-y-3">
            <Skeleton className="h-3.5 w-28 rounded-md" />
            <Skeleton className="h-12 w-full rounded-xl" />
            <Skeleton className="h-12 w-full rounded-xl" />
          </div>
        </div>
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded-2xl bg-surface-panel p-4 space-y-3">
            <Skeleton className="h-4 w-24 rounded-md" />
            <Skeleton className="h-11 w-full rounded-xl" />
            <Skeleton className="h-11 w-full rounded-xl" />
            <Skeleton className="h-11 w-full rounded-xl" />
          </div>
          <div className="rounded-2xl bg-surface-panel p-5 space-y-3">
            <Skeleton className="h-4 w-36 rounded-md" />
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function ConnectDeviceButton({ zh }: { zh: boolean }) {
  const { mutate } = useSWRConfig();
  return (
    <DevicePairingAction
      label={zh ? '连接设备' : 'Connect a device'}
      onPaired={() => void mutate(apiUrl(DEVICE_CONNECTIONS_PATH))}
    />
  );
}

export function DeviceConnectionsPanel({ zh }: { zh: boolean }) {
  const navigate = useNavigate();
  const desktop = window.electronAPI?.deviceFolders;
  const desktopCapabilities = window.electronAPI?.deviceCapabilities;
  const catalog = useSWR(
    apiUrl(DEVICE_CONNECTIONS_PATH),
    async (url) => (await fetchJson<{ payload: DeviceConnections }>(url)).payload,
    { refreshInterval: 5_000, shouldRetryOnError: false },
  );
  const local = useSWR(desktop ? 'device-folders:status' : null, () => desktop?.status(), { refreshInterval: 3_000 });
  const localCapabilities = useSWR(
    desktopCapabilities ? 'device-capabilities:status' : null,
    () => desktopCapabilities?.status(),
    { refreshInterval: 3_000 },
  );

  const [selectedDeviceId, setSelectedDeviceId] = useState<string>();
  const [revoking, setRevoking] = useState<DeviceFolderGrant>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [changingCapability, setChangingCapability] = useState<DesktopDeviceChatTool>();
  const [capabilityError, setCapabilityError] = useState(false);
  const [startingTool, setStartingTool] = useState<{ deviceId: string; key: string }>();
  const [chatError, setChatError] = useState<{ deviceId: string; message: string }>();
  const [pairingDialog, setPairingDialog] = useState<{ open: boolean; targetKind?: 'mobile' }>({ open: false });
  const [removingDevice, setRemovingDevice] = useState<DeviceConnection>();
  const [removalPending, setRemovalPending] = useState(false);
  const [removalError, setRemovalError] = useState<'online' | 'failed'>();

  const devicePanel = useRef<HTMLDivElement>(null);
  const removalTrigger = useRef<HTMLButtonElement>(null);
  const folderTrigger = useRef<HTMLButtonElement>(null);
  const folderFallback = useRef<HTMLButtonElement>(null);
  const selectNewMobileRef = useRef(false);

  const devices = catalog.data?.devices ?? [];
  const removalDeviceOnline = Boolean(
    removingDevice && devices.some((device) => device.id === removingDevice.id && device.availability !== 'offline'),
  );
  const hasMobileDevice = devices.some((device) => device.kind === 'mobile');
  const localEndpoint = localCapabilities.data?.endpointId ?? local.data?.endpointId;
  const localDevice = devices.find((device) => device.endpointId && device.endpointId === localEndpoint);
  const orderedDevices = localDevice
    ? [localDevice, ...devices.filter((device) => device.id !== localDevice.id)]
    : devices;
  const selectedDevice = orderedDevices.find((device) => device.id === selectedDeviceId) ?? orderedDevices[0];
  const locale = zh ? 0 : 1;
  const removeLabel = zh ? '删除设备' : 'Remove device';

  useEffect(() => {
    if (!selectNewMobileRef.current) return;
    const mobile = orderedDevices.find((device) => device.kind === 'mobile');
    if (mobile) {
      selectNewMobileRef.current = false;
      setSelectedDeviceId(mobile.id);
    }
  }, [orderedDevices]);

  const folderName = (kind: DeviceFolderKind, label?: string) => (
    kind === 'custom' ? (label ?? (zh ? '文件夹' : 'Folder')) : folderPresetNames[kind][locale]
  );

  function desktopStats(device: DeviceConnection) {
    const isLocal = device.id === localDevice?.id;
    const canManageCap = isLocal && localCapabilities.data?.ready;
    const reported = desktopTools.flatMap((tool) => {
      const capability = device.capabilities?.find((item) => item.name === tool[0]);
      return capability ? [{ id: tool[0], capability }] : [];
    });
    const enabledCapabilities = reported.filter(({ id, capability }) => (
      canManageCap ? localCapabilities.data?.allowed.includes(id) === true : capability.allowed
    )).length;
    const folders = isLocal ? (local.data?.folders ?? []) : device.folders;
    const enabledFolders = folders.filter((folder) => folder.access === 'gateway').length;
    return {
      enabledCapabilities,
      totalCapabilities: reported.length,
      enabledFolders,
    };
  }

  function mobileStats(device: DeviceConnection) {
    const actions = mobileTools.filter(([id]) => (
      device.capabilities ? device.capabilities.some((capability) => capability.name === id) : device.tools.includes(id)
    ));
    const enabled = actions.filter(([id]) => {
      const capability = device.capabilities?.find((item) => item.name === id);
      return capability?.allowed ?? !device.capabilities;
    }).length;
    return { enabled, total: actions.length };
  }

  function deviceSummaryText(device: DeviceConnection) {
    const platform = platformNames[device.platform] ?? device.platform;
    if (device.availability === 'offline') {
      return `${platform} · ${zh ? '当前离线' : 'Offline'}`;
    }
    if (device.kind === 'desktop') {
      const stats = desktopStats(device);
      const parts = [platform];
      if (stats.totalCapabilities > 0) {
        parts.push(
          stats.enabledCapabilities > 0
            ? (zh ? `已开启 ${stats.enabledCapabilities}/${stats.totalCapabilities} 项能力` : `${stats.enabledCapabilities}/${stats.totalCapabilities} capabilities on`)
            : (zh ? '尚未开启本机能力' : 'No capabilities enabled'),
        );
      }
      if (stats.enabledFolders > 0) {
        parts.push(zh ? `${stats.enabledFolders} 个文件夹` : `${stats.enabledFolders} folder${stats.enabledFolders > 1 ? 's' : ''}`);
      }
      return parts.join(' · ');
    }
    const stats = mobileStats(device);
    if (device.availability === 'background') {
      return `${platform} · ${zh ? '打开手机端即可调用' : 'Open app on phone to use'}`;
    }
    return `${platform} · ${
      stats.enabled > 0
        ? (zh ? `${stats.enabled} 项能力可用` : `${stats.enabled} capabilities ready`)
        : (zh ? '请在手机端开启能力' : 'Enable capabilities on phone')
    }`;
  }

  async function removeOfflineDevice() {
    if (!removingDevice || removalPending || removalDeviceOnline) return;
    const { id } = removingDevice;
    setRemovalPending(true);
    setRemovalError(undefined);
    try {
      await catalog.mutate(async (current) => {
        await revokeManagedDevices([id], { onlyOffline: true });
        return current && { ...current, devices: current.devices.filter((device) => device.id !== id) };
      });
      setRemovingDevice(undefined);
    } catch (error) {
      const isOnline = error instanceof Error && 'status' in error && error.status === 409;
      setRemovalError(isOnline ? 'online' : 'failed');
    } finally {
      setRemovalPending(false);
    }
  }

  async function startChat(
    device: DeviceConnection,
    key: string,
    prompt: string,
    toolName?: DeviceChatTool,
    autoSend = true,
  ) {
    if (startingTool || device.availability === 'offline' || !device.endpointId) return;
    setStartingTool({ deviceId: device.id, key });
    setChatError(undefined);
    try {
      const { payload } = await fetchJson<{ payload: { conversationId: string } }>(
        apiUrl(`${DEVICE_CONNECTIONS_PATH}/chat`),
        { method: 'POST', body: JSON.stringify({ endpointId: device.endpointId, toolName }) },
      );
      const query = new URLSearchParams({ draft: prompt, ...(autoSend && { autoSend: '1' }) });
      navigate(`/chat/${encodeURIComponent(payload.conversationId)}?${query}`);
    } catch (error) {
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
      setChatError({
        deviceId: device.id,
        message: status === 403
          ? (zh ? '请先在来源设备的「设备」页中开启此能力后重试。' : 'Enable this capability in Devices on the source device and try again.')
          : status === 409
            ? (zh ? '此能力暂不可用，请打开设备上的 xopc 后重试。' : 'This capability is unavailable. Open xopc on the device and try again.')
            : (zh ? '暂时无法开启新对话，请重试。' : 'Unable to start a new chat. Try again.'),
      });
      if (status === 403 || status === 409) void catalog.mutate().catch(() => {});
    } finally {
      setStartingTool(undefined);
    }
  }

  async function changeCapability(endpointId: string | undefined, toolName: DesktopDeviceChatTool, allowed: boolean) {
    if (!desktopCapabilities || !endpointId || changingCapability) return;
    setChangingCapability(toolName);
    setCapabilityError(false);
    try {
      await desktopCapabilities.change({ endpointId, toolName, allowed });
    } catch {
      setCapabilityError(true);
    } finally {
      await Promise.allSettled([localCapabilities.mutate(), catalog.mutate()]);
      setChangingCapability(undefined);
    }
  }

  async function changeFolder(input: DeviceFolderChange) {
    if (!desktop || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await desktop.change(input);
      if ('revoke' in input) {
        if (revoking?.kind === 'custom') folderTrigger.current = null;
        setRevoking(undefined);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      await Promise.allSettled([local.mutate(), catalog.mutate()]);
    }
  }

  function renderTryChatButton(
    device: DeviceConnection,
    key: string,
    title: string,
    disabled: boolean,
    start: () => void,
    label?: string,
  ) {
    const loading = startingTool?.deviceId === device.id && startingTool.key === key;
    return (
      <Button
        variant="ghost"
        className="h-8 shrink-0 gap-1 px-2 text-xs text-accent-fg hover:bg-accent-soft hover:text-accent-fg"
        disabled={disabled || Boolean(startingTool)}
        aria-label={zh ? `在新对话中使用「${title}」` : `Use ${title} in a new chat`}
        onClick={start}
      >
        <span>{label ?? (zh ? '去对话' : 'Try in chat')}</span>
        {loading
          ? <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          : <ChevronRight className="size-3.5" aria-hidden />}
      </Button>
    );
  }

  function renderFoldersPanel(device: DeviceConnection) {
    const isLocal = device.id === localDevice?.id;
    const canManage = isLocal && local.data?.ready;
    const canAuthorize = canManage && local.data?.gatewayAccess === true;
    const grants = isLocal ? local.data?.folders ?? [] : [];
    const folders = isLocal ? grants : device.folders;
    const folderRows = [
      ...DEVICE_FOLDER_PRESETS.map((kind) => ({ kind, folder: folders.find((row) => row.kind === kind) })),
      ...folders.filter((folder) => folder.kind === 'custom').map((folder) => ({ kind: folder.kind, folder })),
    ];

    return (
      <section aria-label={zh ? '文件夹访问' : 'Folder access'} className="overflow-hidden rounded-2xl bg-surface-panel">
        <div className="flex items-start justify-between gap-3 px-4 pb-3 pt-4">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-fg">{zh ? '文件夹访问' : 'Folder access'}</h3>
            <p className="mt-0.5 text-xs leading-5 text-fg-muted">
              {zh ? '在对话中查找并阅读已开启文件夹里的文件' : 'Find and read files from approved folders in your chats'}
            </p>
          </div>
          {canAuthorize ? (
            <Button
              ref={folderFallback}
              variant="secondary"
              className="h-8 shrink-0 gap-1 px-2.5 text-xs"
              disabled={busy}
              onClick={() => void changeFolder({ kind: 'custom' })}
            >
              <Plus className="size-3.5" aria-hidden />
              {zh ? '添加' : 'Add'}
            </Button>
          ) : null}
        </div>

        <div className="divide-y divide-edge-subtle border-t border-edge-subtle">
          {folderRows.map(({ kind, folder }) => {
            const grant = grants.find((entry) => entry.id === folder?.id);
            const legacy = Boolean(grant && grant.access !== 'gateway');
            const name = folderName(kind, folder?.label);
            const usable = Boolean(folder?.access === 'gateway' && device.endpointId);
            const Icon = folderPresetIcons[kind];
            const statusText = !folder
              ? (zh ? '未开启' : 'Off')
              : legacy
                ? (zh ? '需更新授权 · 仅原范围只读' : 'Update needed · Previous scope only')
                : (zh ? '只读访问中' : 'Read-only access');

            return (
              <div key={kind === 'custom' ? folder?.id : kind} className="flex items-center gap-3 px-4 py-3">
                <span
                  className={cn(
                    'grid size-9 shrink-0 place-items-center rounded-xl transition-colors duration-150',
                    usable ? 'bg-success-soft text-success-fg' : 'bg-surface-grouped text-fg-muted',
                  )}
                >
                  <Icon className="size-[1.125rem]" strokeWidth={1.75} aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-fg" title={name}>{name}</p>
                  <p
                    className={cn(
                      'mt-0.5 text-xs',
                      !folder ? 'text-fg-subtle' : legacy ? 'text-warning-fg' : 'text-success-fg',
                    )}
                  >
                    {statusText}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {usable && folder
                    ? renderTryChatButton(
                        device,
                        folder.id,
                        name,
                        false,
                        () => void startChat(
                          device,
                          folder.id,
                          zh
                            ? `请在选中电脑的「${name}」里查找文件：`
                            : `Find a file in “${name}” on the selected computer: `,
                          undefined,
                          false,
                        ),
                        zh ? '去查找' : 'Search',
                      )
                    : null}
                  {canAuthorize && (!grant || legacy) ? (
                    <Button
                      variant="tonal"
                      className="h-8 px-2.5 text-xs"
                      disabled={busy}
                      aria-label={zh ? `开启「${name}」文件夹访问` : `Allow access to ${name}`}
                      onClick={() => void changeFolder(grant ? { id: grant.id } : { kind })}
                    >
                      {legacy ? (zh ? '更新授权' : 'Update') : (zh ? '开启访问' : 'Allow')}
                    </Button>
                  ) : null}
                  {canManage && grant ? (
                    <Button
                      variant="ghost"
                      className="h-8 px-2 text-xs text-fg-muted hover:text-fg"
                      disabled={busy}
                      aria-label={zh ? `撤销「${name}」文件夹访问` : `Revoke access to ${name}`}
                      onClick={(event) => {
                        folderTrigger.current = event.currentTarget;
                        setFailed(false);
                        setRevoking(grant);
                      }}
                    >
                      {zh ? '撤销' : 'Revoke'}
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {isLocal && failed && !revoking ? (
          <p role="alert" className="border-t border-edge-subtle px-4 py-2.5 text-xs text-danger-fg">
            {zh ? '无法更新文件夹权限，请检查连接后重试。' : 'Could not update folder access. Check your connection and try again.'}
          </p>
        ) : null}
        {canManage && !canAuthorize ? (
          <p className="border-t border-edge-subtle px-4 py-2.5 text-xs text-fg-muted">
            {zh ? '更新电脑端后即可直接在这里开启文件夹访问。' : 'Update the desktop app to grant direct folder access here.'}
          </p>
        ) : null}

        <div className="flex items-start gap-2 border-t border-edge-subtle bg-surface-grouped/60 px-4 py-3 text-xs leading-5 text-fg-muted">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-fg-subtle" aria-hidden />
          <span>
            {isLocal
              ? (zh ? '仅只读权限，可随时撤销；对话中选中的文件内容会发送给模型。' : 'Read-only and revocable anytime. Selected file contents can be sent to your model.')
              : (zh ? '请在文件所在的电脑上管理文件夹访问权限。' : 'Manage folder access on the computer where the files are stored.')}
          </span>
        </div>
      </section>
    );
  }

  function renderDesktopWorkspace(device: DeviceConnection) {
    const isLocal = device.id === localDevice?.id;
    const canManage = isLocal && localCapabilities.data?.ready;
    const reported = desktopTools.flatMap((tool) => {
      const capability = device.capabilities?.find((item) => item.name === tool[0]);
      return capability ? [{ tool, capability }] : [];
    });
    const showLegacyComputerUseRow = isLocal
      && !device.capabilities?.some((capability) => capability.name === 'desktop.computer.control')
      && (device.platform === 'darwin' || device.platform === 'win32');

    const groupedCapabilities = DESKTOP_GROUPS.map((group) => ({
      ...group,
      items: reported.filter(({ tool }) => tool[1] === group.id),
    })).filter((group) => group.items.length > 0 || (group.id === 'desktop_control' && showLegacyComputerUseRow));

    const hasLeftColumn = groupedCapabilities.length > 0;

    return (
      <div className="space-y-4">
        {isLocal && capabilityError ? (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-2.5 text-xs text-danger-fg">
            {zh ? '无法更新能力权限，请检查电脑连接后重试。' : 'Unable to update capability access. Check the computer connection and try again.'}
          </p>
        ) : null}
        {chatError?.deviceId === device.id ? (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-2.5 text-xs text-danger-fg">
            {chatError.message}
          </p>
        ) : null}

        <div className={cn('grid items-start gap-5', (hasLeftColumn || !hasMobileDevice) && 'lg:grid-cols-12')}>
          {hasLeftColumn ? (
            <div className="space-y-4 lg:col-span-7">
              {groupedCapabilities.map((group) => {
                const enabledCount = group.items.filter(({ tool: [id], capability }) => (
                  canManage ? localCapabilities.data?.allowed.includes(id) === true : capability.allowed
                )).length;

                return (
                  <section
                    key={group.id}
                    aria-label={group.title[locale]}
                    className="overflow-hidden rounded-2xl bg-surface-panel"
                  >
                    <header className="flex items-center justify-between gap-2 px-4 pb-2.5 pt-3.5">
                      <h3 className="text-xs font-semibold text-fg-subtle">{group.title[locale]}</h3>
                      {group.items.length > 1 ? (
                        <span className="text-[11px] text-fg-subtle">
                          {zh ? `已开启 ${enabledCount}/${group.items.length}` : `${enabledCount}/${group.items.length} on`}
                        </span>
                      ) : null}
                    </header>

                    <div className="divide-y divide-edge-subtle border-t border-edge-subtle">
                      {group.items.map(({ tool: [id, , Icon, description, prompt, autoSend], capability }) => {
                        const title = zh ? capability.titleZh : capability.title;
                        const allowed = canManage
                          ? localCapabilities.data?.allowed.includes(id) === true
                          : capability.allowed;
                        const unavailable = capability.requiresForeground && device.availability !== 'foreground';
                        const isUpdating = changingCapability === id;

                        return (
                          <div key={id} className="flex items-center gap-3 px-4 py-3">
                            <span
                              className={cn(
                                'grid size-9 shrink-0 place-items-center rounded-xl transition-colors duration-150',
                                allowed ? 'bg-accent-soft text-accent-fg' : 'bg-surface-grouped text-fg-muted',
                              )}
                            >
                              <Icon className="size-[1.125rem]" strokeWidth={1.75} aria-hidden />
                            </span>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="text-sm font-medium text-fg [overflow-wrap:anywhere]">{title}</p>
                                {capability.allowed && allowed && capability.needsSetup ? (
                                  <Link
                                    to="/settings/computer-use"
                                    className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-fg hover:underline"
                                  >
                                    {zh ? '需先启用电脑控制' : 'Enable in settings'}
                                  </Link>
                                ) : null}
                              </div>
                              <p className="mt-0.5 text-xs leading-5 text-fg-muted [overflow-wrap:anywhere]">
                                {description[locale]}
                              </p>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {id === 'desktop.computer.control' && isLocal ? (
                                <Button asChild variant="ghost" className="h-8 px-2 text-xs text-fg-muted hover:text-fg">
                                  <Link to="/settings/computer-use">{zh ? '应用权限' : 'App permissions'}</Link>
                                </Button>
                              ) : null}

                              {capability.allowed && allowed && !capability.needsSetup && device.endpointId
                                ? renderTryChatButton(
                                    device,
                                    id,
                                    title,
                                    unavailable,
                                    () => void startChat(device, id, prompt[locale], id, autoSend),
                                  )
                                : null}

                              {canManage ? (
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={allowed}
                                  aria-label={zh ? `开启「${title}」` : `Enable ${title}`}
                                  disabled={Boolean(changingCapability)}
                                  onClick={() => void changeCapability(device.endpointId, id, !allowed)}
                                  className="touch-target flex shrink-0 items-center rounded-lg px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                                >
                                  <span
                                    aria-hidden
                                    className={cn(
                                      'flex h-6 w-11 items-center rounded-full p-0.5 transition-colors duration-150 motion-reduce:transition-none',
                                      allowed ? 'bg-accent' : 'bg-surface-inset',
                                    )}
                                  >
                                    <span
                                      className={cn(
                                        'grid size-5 place-items-center rounded-full bg-white shadow-sm transition-transform duration-150 motion-reduce:transition-none',
                                        allowed && 'translate-x-5',
                                      )}
                                    >
                                      {isUpdating ? (
                                        <Loader2 className="size-3 animate-spin text-fg-muted motion-reduce:animate-none" />
                                      ) : null}
                                    </span>
                                  </span>
                                </button>
                              ) : !isLocal ? (
                                <span
                                  className={cn(
                                    'rounded-full px-2 py-0.5 text-[11px] font-medium',
                                    allowed ? 'bg-success-soft text-success-fg' : 'bg-surface-grouped text-fg-subtle',
                                  )}
                                >
                                  {allowed ? (zh ? '已开启' : 'On') : (zh ? '来源电脑未开启' : 'Off on device')}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}

                      {group.id === 'desktop_control' && group.items.length === 0 && showLegacyComputerUseRow ? (
                        <div className="flex items-center gap-3 px-4 py-3">
                          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-grouped text-fg-muted">
                            <MousePointer2 className="size-[1.125rem]" strokeWidth={1.75} aria-hidden />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-fg">
                              {zh ? '操作应用窗口' : 'Operate application windows'}
                            </p>
                            <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                              {zh ? '在设置中管理允许协助操作的应用窗口' : 'Manage allowed application windows in settings'}
                            </p>
                          </div>
                          <Button asChild variant="ghost" className="h-8 shrink-0 gap-1 px-2 text-xs text-accent-fg hover:bg-accent-soft hover:text-accent-fg">
                            <Link to="/settings/computer-use">
                              {zh ? '前往设置' : 'Settings'}
                              <ChevronRight className="size-3.5" aria-hidden />
                            </Link>
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : null}

          <div className={cn('space-y-4', hasLeftColumn ? 'lg:col-span-5' : !hasMobileDevice ? 'lg:col-span-7' : '')}>
            {renderFoldersPanel(device)}
            {hasLeftColumn && !hasMobileDevice ? (
              <DeviceMobileOnboardingCard
                zh={zh}
                onConnectPhone={() => {
                  selectNewMobileRef.current = true;
                  setPairingDialog({ open: true, targetKind: 'mobile' });
                }}
              />
            ) : null}
          </div>

          {!hasLeftColumn && !hasMobileDevice ? (
            <div className="lg:col-span-5">
              <DeviceMobileOnboardingCard
                zh={zh}
                onConnectPhone={() => {
                  selectNewMobileRef.current = true;
                  setPairingDialog({ open: true, targetKind: 'mobile' });
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  function renderPhoneWorkspace(device: DeviceConnection) {
    const actions = mobileTools.filter(([id]) => (
      device.capabilities
        ? device.capabilities.some((capability) => capability.name === id)
        : device.tools.includes(id)
    ));

    if (actions.length === 0) {
      return (
        <div className="rounded-2xl bg-surface-panel p-6 text-center">
          <p className="text-sm font-medium text-fg">
            {zh ? '这部手机暂时没有可调用的功能' : 'No features available on this phone yet'}
          </p>
          <p className="mt-1 text-xs text-fg-muted">
            {zh ? '在手机上更新并打开 xopc 后，可用能力会自动同步到这里。' : 'Update and open xopc on your phone to sync available capabilities here.'}
          </p>
        </div>
      );
    }

    const groupedActions = MOBILE_GROUPS.map((group) => ({
      ...group,
      items: actions.filter((tool) => tool[1] === group.id),
    })).filter((group) => group.items.length > 0);

    return (
      <div className="space-y-4">
        {device.availability === 'background' ? (
          <div className="flex items-start gap-2.5 rounded-xl bg-warning-soft px-4 py-3 text-xs leading-5 text-warning-fg">
            <Clock3 className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>
              {zh
                ? '在手机上打开 xopc 后，即可从这里直接发起调用。部分能力需要手机保持前台运行。'
                : 'Open xopc on your phone to use these features right away. Some capabilities require the app in the foreground.'}
            </p>
          </div>
        ) : null}

        {chatError?.deviceId === device.id ? (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-2.5 text-xs text-danger-fg">
            {chatError.message}
          </p>
        ) : null}

        <div className="grid items-start gap-4 lg:grid-cols-2">
          {groupedActions.map((group) => (
            <section
              key={group.id}
              aria-label={group.title[locale]}
              className="overflow-hidden rounded-2xl bg-surface-panel"
            >
              <header className="px-4 pb-2.5 pt-3.5">
                <h3 className="text-xs font-semibold text-fg-subtle">{group.title[locale]}</h3>
              </header>
              <div className="divide-y divide-edge-subtle border-t border-edge-subtle">
                {group.items.map(([id, , Icon, title, description, prompt, autoSend]) => {
                  const capability = device.capabilities?.find((item) => item.name === id);
                  const allowed = capability?.allowed ?? !device.capabilities;
                  const unavailable = (capability?.requiresForeground ?? true) && device.availability !== 'foreground';

                  return (
                    <div key={id} className="flex items-center gap-3 px-4 py-3">
                      <span
                        className={cn(
                          'grid size-9 shrink-0 place-items-center rounded-xl',
                          allowed ? 'bg-accent-soft text-accent-fg' : 'bg-surface-grouped text-fg-muted',
                        )}
                      >
                        <Icon className="size-[1.125rem]" strokeWidth={1.75} aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-fg">{title[locale]}</p>
                        <p className="mt-0.5 text-xs leading-5 text-fg-muted">{description[locale]}</p>
                      </div>
                      <div className="shrink-0">
                        {!allowed ? (
                          <span className="rounded-full bg-surface-grouped px-2 py-0.5 text-[11px] font-medium text-fg-subtle">
                            {zh ? '在手机端开启' : 'Enable on phone'}
                          </span>
                        ) : device.endpointId ? (
                          renderTryChatButton(
                            device,
                            id,
                            title[locale],
                            unavailable,
                            () => void startChat(device, id, prompt[locale], id, autoSend),
                          )
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </div>
    );
  }

  function renderOfflineWorkspace(device: DeviceConnection) {
    return (
      <div className={cn('grid items-start gap-5', !hasMobileDevice && 'lg:grid-cols-12')}>
        <section
          aria-label={zh ? '设备离线' : 'Device offline'}
          className={cn('rounded-2xl bg-surface-panel p-6 sm:p-8', !hasMobileDevice && 'lg:col-span-7')}
        >
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3.5">
              <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-surface-grouped text-fg-muted">
                <WifiOff className="size-5" strokeWidth={1.75} aria-hidden />
              </span>
              <div>
                <h3 className="text-sm font-semibold text-fg">
                  {zh ? `「${device.name}」当前离线` : `“${device.name}” is offline`}
                </h3>
                <p className="mt-1 text-xs leading-5 text-fg-muted">
                  {zh ? '让设备连上网络并打开 xopc，连接会自动恢复。' : 'Connect the device to the internet and open xopc to reconnect automatically.'}
                </p>
              </div>
            </div>
            {catalog.data?.canRemoveOfflineDevices ? (
              <Button
                variant="ghost"
                className="shrink-0 gap-1.5 px-3 text-xs text-danger-fg hover:bg-danger-soft hover:text-danger-fg"
                aria-label={zh ? `删除设备 ${device.name}` : `Remove device ${device.name}`}
                onClick={(event) => {
                  removalTrigger.current = event.currentTarget;
                  setRemovalError(undefined);
                  setRemovingDevice(device);
                }}
              >
                <Trash2 className="size-4" aria-hidden />
                {removeLabel}
              </Button>
            ) : null}
          </div>
        </section>

        {!hasMobileDevice ? (
          <div className="lg:col-span-5">
            <DeviceMobileOnboardingCard
              zh={zh}
              onConnectPhone={() => {
                selectNewMobileRef.current = true;
                setPairingDialog({ open: true, targetKind: 'mobile' });
              }}
            />
          </div>
        ) : null}
      </div>
    );
  }

  function renderSingleDeviceHeader(device: DeviceConnection) {
    const isLocal = device.id === localDevice?.id;
    const platform = platformNames[device.platform] ?? device.platform;
    const stats = device.kind === 'desktop' ? desktopStats(device) : null;
    const mStats = device.kind === 'mobile' ? mobileStats(device) : null;

    return (
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-surface-panel px-5 py-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <DeviceIcon device={device} selected size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-semibold tracking-tight text-fg" title={device.name}>
                {device.name}
              </h2>
              {isLocal ? (
                <span className="rounded-full bg-surface-grouped px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                  {zh ? '本机' : 'This computer'}
                </span>
              ) : null}
              <DeviceStatusPill device={device} zh={zh} />
            </div>
            <p className="mt-0.5 text-xs leading-5 text-fg-muted">
              {device.kind === 'desktop'
                ? (zh
                    ? `${platform} · 开启需要的能力后，智能体即可在对话中协助处理本机文件与日常操作`
                    : `${platform} · Enable capabilities below so your agent can assist with files and actions on this computer`)
                : (zh
                    ? `${platform} · 从工作站直接调用手机上的相册、文件、日程与位置能力`
                    : `${platform} · Use your phone’s photos, files, calendar, and location directly from chats`)}
            </p>
          </div>
        </div>

        {device.availability !== 'offline' ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {stats ? (
              <>
                {stats.totalCapabilities > 0 ? (
                  <span className="rounded-full bg-surface-grouped px-3 py-1 font-medium text-fg-muted">
                    {zh
                      ? `已开启 ${stats.enabledCapabilities}/${stats.totalCapabilities} 项能力`
                      : `${stats.enabledCapabilities}/${stats.totalCapabilities} capabilities`}
                  </span>
                ) : null}
                <span className="rounded-full bg-surface-grouped px-3 py-1 font-medium text-fg-muted">
                  {zh
                    ? `${stats.enabledFolders} 个已授权文件夹`
                    : `${stats.enabledFolders} approved folder${stats.enabledFolders === 1 ? '' : 's'}`}
                </span>
              </>
            ) : mStats ? (
              <span className="rounded-full bg-surface-grouped px-3 py-1 font-medium text-fg-muted">
                {zh
                  ? `${mStats.enabled}/${mStats.total} 项能力可用`
                  : `${mStats.enabled}/${mStats.total} capabilities ready`}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  function renderMultiDeviceShelf() {
    return (
      <section aria-label={zh ? '已连接设备' : 'Connected devices'} className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h2 className="text-xs font-semibold text-fg-subtle">
            {zh ? `我的设备 · ${orderedDevices.length}` : `My devices · ${orderedDevices.length}`}
          </h2>
        </div>
        <div
          className={cn(
            'grid gap-3',
            orderedDevices.length === 2 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
          )}
        >
          {orderedDevices.map((device) => {
            const isSelected = selectedDevice?.id === device.id;
            const isLocal = device.id === localDevice?.id;

            return (
              <button
                key={device.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedDeviceId(device.id)}
                className={cn(
                  'flex min-w-0 items-center gap-3 rounded-2xl p-4 text-left transition-colors duration-150 ease-out',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base',
                  isSelected
                    ? 'bg-surface-panel shadow-surface ring-1 ring-accent/45'
                    : 'bg-surface-panel/70 hover:bg-surface-panel',
                )}
              >
                <DeviceIcon device={device} selected={isSelected} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-fg" title={device.name}>
                      {device.name}
                    </span>
                    {isLocal ? (
                      <span className="shrink-0 rounded-full bg-surface-grouped px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">
                        {zh ? '本机' : 'Local'}
                      </span>
                    ) : null}
                    <span className="ml-auto shrink-0">
                      <DeviceStatusPill device={device} zh={zh} />
                    </span>
                  </div>
                  <p className="mt-1 truncate text-xs text-fg-muted">{deviceSummaryText(device)}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <div ref={devicePanel} className="pt-3 lg:pt-4">
      {catalog.isLoading || local.isLoading || localCapabilities.isLoading ? (
        <DevicesPageSkeleton zh={zh} />
      ) : catalog.error ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-panel p-5 text-sm text-fg-muted">
          <p>{zh ? '暂时无法加载设备列表，请检查连接后重试。' : 'Unable to load devices. Check your connection and try again.'}</p>
          <Button variant="secondary" onClick={() => void catalog.mutate()}>{zh ? '重试' : 'Retry'}</Button>
        </div>
      ) : orderedDevices.length === 0 ? (
        <DeviceMobileOnboardingCard
          zh={zh}
          standalone
          onConnectPhone={() => {
            selectNewMobileRef.current = true;
            setPairingDialog({ open: true, targetKind: 'mobile' });
          }}
          onConnectOther={() => setPairingDialog({ open: true })}
        />
      ) : (
        <div className="space-y-5">
          {orderedDevices.length === 1
            ? renderSingleDeviceHeader(selectedDevice)
            : renderMultiDeviceShelf()}

          {selectedDevice.availability === 'offline'
            ? renderOfflineWorkspace(selectedDevice)
            : selectedDevice.kind === 'desktop'
              ? renderDesktopWorkspace(selectedDevice)
              : renderPhoneWorkspace(selectedDevice)}
        </div>
      )}

      <DevicePairingWizard
        open={pairingDialog.open}
        targetKind={pairingDialog.targetKind}
        onOpenChange={(open) => setPairingDialog((current) => ({ ...current, open }))}
        onPaired={() => void catalog.mutate()}
      />

      <Dialog.Root
        open={Boolean(removingDevice)}
        onOpenChange={(open) => {
          if (!open && !removalPending) setRemovingDevice(undefined);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[60] bg-scrim" />
          <Dialog.Content
            className="xopc-dialog-content fixed left-1/2 top-1/2 z-[60] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-edge bg-surface-overlay p-5 shadow-float outline-none"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const trigger = removalTrigger.current;
              const target = trigger?.isConnected
                ? trigger
                : devicePanel.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
                  ?? devicePanel.current?.querySelector('button');
              target?.focus();
            }}
          >
            <Dialog.Title className="font-semibold text-fg">{removeLabel}</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-fg-muted [overflow-wrap:anywhere]">
              {removingDevice
                ? (zh
                    ? `删除「${removingDevice.name}」后，需重新配对才能连接。`
                    : `To connect “${removingDevice.name}” again after removal, pair it again.`)
                : null}
            </Dialog.Description>
            {removalError || removalDeviceOnline ? (
              <p role="alert" className="mt-2 text-sm text-danger-fg">
                {removalError === 'online' || removalDeviceOnline
                  ? (zh ? '设备已重新上线，请在设备离线后重试。' : 'The device is online again. Try again when it is offline.')
                  : (zh ? '无法删除设备，请重试。' : 'Could not remove the device. Try again.')}
              </p>
            ) : null}
            <footer className="mt-4 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button disabled={removalPending}>{zh ? '取消' : 'Cancel'}</Button>
              </Dialog.Close>
              <Button
                className="border-danger-solid/40 bg-danger-solid text-white hover:bg-danger-solid/90"
                disabled={removalPending || removalDeviceOnline}
                onClick={() => void removeOfflineDevice()}
              >
                {removalPending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                {removeLabel}
              </Button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={Boolean(revoking)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setFailed(false);
            setRevoking(undefined);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[60] bg-scrim" />
          <Dialog.Content
            className="xopc-dialog-content fixed left-1/2 top-1/2 z-[60] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-edge bg-surface-overlay p-5 shadow-float outline-none"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (folderTrigger.current?.isConnected ? folderTrigger.current : folderFallback.current)?.focus();
            }}
          >
            <Dialog.Title className="font-semibold text-fg">
              {zh ? '撤销文件夹访问' : 'Revoke folder access'}
            </Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-fg-muted">
              {revoking
                ? (zh
                    ? `撤销后，智能体将无法再访问「${folderName(revoking.kind, revoking.label)}」文件夹。`
                    : `Your agent will lose access to “${folderName(revoking.kind, revoking.label)}”.`)
                : null}
            </Dialog.Description>
            {failed ? (
              <p role="alert" className="mt-2 text-sm text-danger-fg">
                {zh ? '无法撤销访问，请重试。' : 'Could not revoke access. Try again.'}
              </p>
            ) : null}
            <footer className="mt-4 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="secondary" disabled={busy}>{zh ? '取消' : 'Cancel'}</Button>
              </Dialog.Close>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => revoking && void changeFolder({ id: revoking.id, revoke: true })}
              >
                {zh ? '确认撤销' : 'Revoke access'}
              </Button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
