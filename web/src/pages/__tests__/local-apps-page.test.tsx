// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { LocalApp, StoreAppCatalogItem } from '@/features/local-apps/api';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

const api = vi.hoisted(() => ({
  listLocalApps: vi.fn(),
  listStoreAppDirectory: vi.fn(),
  getSpacesLayout: vi.fn(),
  createLocalApp: vi.fn(),
  installStoreApp: vi.fn(),
  upgradeStoreApp: vi.fn(),
  removeStoreApp: vi.fn(),
  importSpaceBlueprint: vi.fn(),
}));

vi.mock('@/features/local-apps/api', () => ({
  listLocalApps: api.listLocalApps,
  listStoreAppDirectory: api.listStoreAppDirectory,
  getSpacesLayout: api.getSpacesLayout,
  createLocalApp: api.createLocalApp,
  installStoreApp: api.installStoreApp,
  upgradeStoreApp: api.upgradeStoreApp,
  removeStoreApp: api.removeStoreApp,
  importSpaceBlueprint: api.importSpaceBlueprint,
}));

import { LocalAppsPage } from '../local-apps-page';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function HeaderHost() {
  const main = usePageHeaderStore((state) => state.main);
  const end = usePageHeaderStore((state) => state.end);
  return (
    <header data-test-header="">
      {main}
      {end}
    </header>
  );
}

function LocationEcho() {
  const loc = useLocation();
  return <output data-location="">{`${loc.pathname}${loc.search}`}</output>;
}

function makeApp(index: number, overrides: Partial<LocalApp> = {}): LocalApp {
  return {
    id: `app-${index}`,
    extensionId: `local-app-${index}`,
    name: `我的应用 ${index}`,
    idea: `想法 ${index}`,
    description: `描述 ${index}`,
    status: 'installed',
    installationState: 'installed',
    enabled: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  } as LocalApp;
}

function makeStoreItem(name: string, overrides: Partial<StoreAppCatalogItem> = {}): StoreAppCatalogItem {
  return {
    name,
    displayName: name,
    description: `Description for ${name}`,
    category: 'business',
    categories: ['business'],
    tags: [],
    latestVersion: '1.0.0',
    downloads: 10,
    verified: true,
    source: 'store',
    riskTier: 'local-only',
    permissions: [],
    collections: ['items'],
    recommendedMobilePin: false,
    updateAvailable: false,
    ...overrides,
  };
}

async function renderPage(initialEntry = '/apps') {
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <HeaderHost />
          <LocalAppsPage />
          <LocationEcho />
        </MemoryRouter>
      </SWRConfig>,
    );
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'zh' });
  usePageHeaderStore.getState().clearPageHeader();
  api.listLocalApps.mockResolvedValue([makeApp(1)]);
  api.listStoreAppDirectory.mockResolvedValue([
    makeStoreItem('crm-desk', {
      localizations: {
        'zh-CN': {
          displayName: '客户跟进台',
          description: '按客户聚合跟进与等待状态，支持非循环状态切换。',
        },
      },
      category: 'business',
      categories: ['business'],
      tags: ['CRM', '客户'],
    }),
    makeStoreItem('daily-plan', {
      localizations: {
        'zh-CN': {
          displayName: '一日时间表',
          description: '按日期、时段与预计时长编排时间块。',
        },
      },
      category: 'daily',
      categories: ['daily'],
      tags: ['日程'],
    }),
  ]);
  api.getSpacesLayout.mockResolvedValue({ desktopPins: [], mobilePins: [], schedules: {} });
  api.createLocalApp.mockResolvedValue({ id: 'created-1', name: '订阅账单' });
  api.installStoreApp.mockResolvedValue({ app: { id: 'remixed-1' }, alreadyInstalled: false });

  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  usePageHeaderStore.getState().clearPageHeader();
  container.remove();
  vi.clearAllMocks();
});

it('places My Apps above Discover, removes Featured duplicates, and keeps AI creator in header modal', async () => {
  await renderPage();

  const headings = [...container.querySelectorAll('h2')].map((h) => h.textContent);
  expect(headings).toEqual(['我的应用', '发现应用']);
  expect(container.textContent).not.toContain('精选推荐');
  expect(document.querySelector('textarea')).toBeNull();

  const newAppBtn = [...container.querySelectorAll<HTMLButtonElement>('[data-test-header] button')]
    .find((btn) => btn.textContent?.includes('新建应用'));
  expect(newAppBtn).toBeDefined();

  await act(async () => newAppBtn!.click());

  const textarea = document.querySelector<HTMLTextAreaElement>('textarea');
  expect(textarea).not.toBeNull();

  const chip = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((btn) => btn.textContent === '订阅账单');
  expect(chip).toBeDefined();
  await act(async () => chip!.click());

  const submitBtn = document.querySelector<HTMLButtonElement>('form button[type="submit"]');
  expect(submitBtn?.disabled).toBe(false);
  await act(async () => submitBtn!.click());

  expect(api.createLocalApp).toHaveBeenCalledWith({
    name: expect.any(String),
    idea: '帮我做一个「订阅账单」个人应用',
  });
  expect(container.querySelector('[data-location]')?.textContent).toBe('/apps/created-1');
});

it('opens the Create App modal automatically when focusCreate=1 is present', async () => {
  await renderPage('/apps?focusCreate=1');
  expect(document.querySelector('textarea')).not.toBeNull();
  expect(container.querySelector('[data-location]')?.textContent).toBe('/apps');
});

it('collapses My Apps beyond 6 items and expands on demand', async () => {
  api.listLocalApps.mockResolvedValue(Array.from({ length: 8 }, (_, idx) => makeApp(idx + 1)));
  await renderPage();

  expect(container.textContent).toContain('我的应用 6');
  expect(container.textContent).not.toContain('我的应用 7');

  const expandBtn = [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find((btn) => btn.textContent?.includes('展开其余 2 个应用'));
  expect(expandBtn).toBeDefined();
  await act(async () => expandBtn!.click());

  expect(container.textContent).toContain('我的应用 7');
  expect(container.textContent).toContain('我的应用 8');
});

it('filters Discover apps by search query and opens detail modal with Remix action', async () => {
  await renderPage();

  const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
  expect(searchInput).not.toBeNull();

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, '时间表');
    searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
  });

  expect(container.textContent).toContain('一日时间表');
  expect(container.textContent).not.toContain('客户跟进台');

  const storeCard = [...container.querySelectorAll<HTMLElement>('[role="button"]')]
    .find((el) => el.textContent?.includes('一日时间表'));
  expect(storeCard).toBeDefined();
  await act(async () => storeCard!.click());

  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain('按日期、时段与预计时长编排时间块。');
  expect(dialog?.textContent).toContain('基于此改版');

  const remixBtn = [...dialog!.querySelectorAll<HTMLButtonElement>('button')]
    .find((btn) => btn.textContent?.includes('基于此改版'));
  await act(async () => remixBtn!.click());

  expect(api.installStoreApp).toHaveBeenCalledWith({ packageName: 'daily-plan', remix: true });
  expect(container.querySelector('[data-location]')?.textContent).toBe('/apps/remixed-1');
});
