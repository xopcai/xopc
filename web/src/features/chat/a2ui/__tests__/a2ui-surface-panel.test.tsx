// @vitest-environment jsdom
import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  A2UI_XOPC_CATALOG_ID,
  type A2uiSurfacePresentation,
} from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ apiFetch: vi.fn(), fetchJson: vi.fn() }));
vi.mock('@/lib/fetch', () => ({ apiFetch: mock.apiFetch, fetchJson: mock.fetchJson }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => path }));

import {
  UI_SURFACE_PERMISSION_REVIEW_EVENT,
  UI_SURFACE_TOAST_EVENT,
} from '@/features/chat/ui-surface/host-effects';
import { UiSurfaceSidepaneHost } from '@/features/chat/ui-surface/ui-surface-sidepane-host';
import { useUiSurfaceStore } from '@/features/chat/ui-surface/ui-surface-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import {
  __resetA2uiSurfaceRegistryForTests,
  A2uiSurfacePanel,
  ensureA2uiSidepaneRendererRegistered,
} from '../a2ui-surface-panel';
import { isSafeImageUrl } from '../basic-catalog';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function makeJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Forbidden',
    json: async () => body,
  } as unknown as Response;
}

function setNativeInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetA2uiSurfaceRegistryForTests();
  useRightWorkspaceStore.getState().reset();
  useUiSurfaceStore.getState().reset();
  ensureA2uiSidepaneRendererRegistered();

  // Default GET hydration returns 404-like rejection so initial messages drive the render unless overridden.
  mock.fetchJson.mockRejectedValue(new Error('not hydrated'));

  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function buildFormPresentation(surfaceId = 'surf_form_1'): A2uiSurfacePresentation {
  return {
    kind: 'a2ui_surface',
    surfaceId,
    protocolVersion: A2UI_PROTOCOL_V1,
    catalogId: A2UI_XOPC_CATALOG_ID,
    title: 'Launch Checklist',
    preferredDisplayMode: 'inline',
    status: 'active',
    messagesV1: [
      {
        version: A2UI_PROTOCOL_V1,
        createSurface: {
          surfaceId,
          catalogId: A2UI_XOPC_CATALOG_ID,
          components: [
            {
              id: 'root',
              component: 'Column',
              children: [
                'heading',
                'status_text',
                'metrics_row',
                'progress_bar',
                'title_field',
                'confirm_check',
                'channels_picker',
                'priority_slider',
                'due_date',
                'unsafe_img',
                'unknown_widget',
                'actions_row',
              ],
            },
            { id: 'heading', component: 'Text', text: '#### Release Configuration', variant: 'body' },
            { id: 'status_text', component: 'Text', text: { '@path': '/statusMessage' }, variant: 'caption' },
            {
              id: 'metrics_row',
              component: 'Row',
              children: ['metric_ready', 'badge_env', 'resource_chip'],
            },
            { id: 'metric_ready', component: 'XopcMetric', label: 'Checks', value: '8/10', trend: 'up', delta: '+2' },
            { id: 'badge_env', component: 'XopcBadge', label: 'Staging', tone: 'info' },
            {
              id: 'resource_chip',
              component: 'XopcResourceChip',
              label: 'Open Project',
              locator: { kind: 'project', id: 'proj-alpha' },
            },
            { id: 'progress_bar', component: 'XopcProgress', label: 'Rollout', value: 80, max: 100 },
            {
              id: 'title_field',
              component: 'TextField',
              label: 'Release Name',
              value: { '@path': '/form/name' },
            },
            {
              id: 'confirm_check',
              component: 'CheckBox',
              label: 'Notify stakeholders',
              value: { '@path': '/form/notify' },
            },
            {
              id: 'channels_picker',
              component: 'MultipleChoice',
              label: 'Target Channels',
              value: { '@path': '/form/channels' },
              options: [
                { value: 'web', label: 'Web' },
                { value: 'desktop', label: 'Desktop' },
              ],
            },
            {
              id: 'priority_slider',
              component: 'Slider',
              label: 'Rollout Percent',
              min: 0,
              max: 100,
              step: 10,
              value: { '@path': '/form/rollout' },
            },
            {
              id: 'due_date',
              component: 'DateTimeInput',
              label: 'Target Date',
              value: { '@path': '/form/date' },
            },
            {
              id: 'unsafe_img',
              component: 'Image',
              url: 'javascript:alert(1)',
              alt: 'Blocked image',
            },
            {
              id: 'unknown_widget',
              component: 'FutureCustomWidget',
            },
            {
              id: 'actions_row',
              component: 'Row',
              children: ['submit_btn'],
            },
            {
              id: 'submit_btn',
              component: 'Button',
              variant: 'primary',
              child: 'submit_btn_label',
              action: {
                event: {
                  name: 'submitLaunch',
                  context: {
                    name: { '@path': '/form/name' },
                    notify: { '@path': '/form/notify' },
                    channels: { '@path': '/form/channels' },
                    rollout: { '@path': '/form/rollout' },
                    date: { '@path': '/form/date' },
                  },
                },
              },
            },
            { id: 'submit_btn_label', component: 'Text', text: 'Submit Launch' },
          ],
          dataModel: {
            statusMessage: 'Pending confirmation',
            form: {
              name: 'v2.0',
              notify: false,
              channels: ['web'],
              rollout: 50,
              date: '2026-12-10',
            },
          },
        },
      },
    ],
    fallbackMarkdown: 'Launch Checklist fallback',
  };
}

function buildComparisonPresentation(surfaceId = 'surf_cmp_1'): A2uiSurfacePresentation {
  return {
    kind: 'a2ui_surface',
    surfaceId,
    protocolVersion: A2UI_PROTOCOL_V1,
    catalogId: A2UI_V1_BASIC_CATALOG_ID,
    title: 'Project Comparison',
    preferredDisplayMode: 'inline',
    status: 'active',
    messagesV1: [
      {
        version: A2UI_PROTOCOL_V1,
        createSurface: {
          surfaceId,
          catalogId: A2UI_V1_BASIC_CATALOG_ID,
          components: [
            { id: 'root', component: 'Column', children: ['title', 'selection', 'div', 'row_0'] },
            { id: 'title', component: 'Text', text: '#### Active Projects', variant: 'body' },
            { id: 'selection', component: 'Text', text: { '@path': '/selection' }, variant: 'caption' },
            { id: 'div', component: 'Divider' },
            { id: 'row_0', component: 'Row', children: ['p0_col', 'p0_btn'] },
            { id: 'p0_col', component: 'Column', children: ['p0_name', 'p0_status'] },
            { id: 'p0_name', component: 'Text', text: '##### Apollo', variant: 'body' },
            { id: 'p0_status', component: 'Text', text: { '@path': '/project_0/status' }, variant: 'caption' },
            {
              id: 'p0_btn',
              component: 'Button',
              variant: 'borderless',
              child: 'p0_btn_txt',
              action: {
                event: {
                  name: 'inspectProject',
                  context: {
                    projectId: { '@path': '/project_0/id' },
                    status: { '@path': '/project_0/status' },
                  },
                },
              },
            },
            { id: 'p0_btn_txt', component: 'Text', text: 'Inspect' },
          ],
          dataModel: {
            selection: 'No project selected',
            project_0: { id: 'proj-apollo', status: 'in_progress' },
          },
        },
      },
    ],
    fallbackMarkdown: 'Active Projects: Apollo',
  };
}

describe('A2uiSurfacePanel', () => {
  it('validates image URLs strictly', () => {
    expect(isSafeImageUrl('https://example.com/chart.png')).toBe(true);
    expect(isSafeImageUrl('/assets/preview.png')).toBe(true);
    expect(isSafeImageUrl('./local.png')).toBe(true);
    expect(isSafeImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeImageUrl('data:image/svg+xml,<svg/>')).toBe(false);
    expect(isSafeImageUrl('http://insecure.example.com/a.png')).toBe(false);
    expect(isSafeImageUrl('//protocol-relative.example.com/a.png')).toBe(false);
    expect(isSafeImageUrl('/\\evil.com/x.png')).toBe(false);
    expect(isSafeImageUrl('/assets\\evil.png')).toBe(false);
    expect(isSafeImageUrl('https://example.com/img.png?q=a\\b')).toBe(true);
  });

  it('renders a form, updates two-way bound inputs, submits action, applies patches, dispatches effects, and locks on submitted', async () => {
    const toastListener = vi.fn();
    window.addEventListener(UI_SURFACE_TOAST_EVENT, toastListener);

    mock.apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url === '/api/ui-surfaces/surf_form_1/actions') {
        return makeJsonResponse({
          ok: true,
          surfaceId: 'surf_form_1',
          status: 'submitted',
          revision: 2,
          messages: [
            {
              version: A2UI_PROTOCOL_V1,
              updateDataModel: {
                surfaceId: 'surf_form_1',
                path: '/statusMessage',
                value: 'Launch scheduled for v2.1',
              },
            },
          ],
          effects: [
            { kind: 'toast', level: 'success', title: 'Submitted', message: 'Launch confirmed' },
          ],
        });
      }
      throw new Error('unexpected apiFetch call');
    });

    try {
      await act(async () =>
        root.render(
          <A2uiSurfacePanel
            presentation={buildFormPresentation('surf_form_1')}
            conversationId="conv-1"
            language="en"
            mode="inline"
          />,
        ),
      );

      // Verifies headings, xopc catalog extensions, unsafe image block, and unknown fallback.
      expect(container.querySelector('h4')?.textContent).toBe('Release Configuration');
      expect(container.textContent).toContain('Pending confirmation');
      expect(container.textContent).toContain('Staging');
      expect(container.textContent).toContain('8/10');
      expect(container.querySelector('[data-a2ui-blocked-url="true"]')).not.toBeNull();
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('[data-a2ui-unknown="FutureCustomWidget"]')).not.toBeNull();

      // Update TextField
      const textInput = container.querySelector('input[type="text"]') as HTMLInputElement;
      await act(async () => setNativeInputValue(textInput, 'v2.1'));

      // Toggle CheckBox
      const checkboxes = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
      const notifyCheckbox = checkboxes[0];
      await act(async () => {
        notifyCheckbox?.click();
      });

      // Toggle Desktop in MultipleChoice
      const desktopCheckbox = checkboxes[2];
      await act(async () => {
        desktopCheckbox?.click();
      });

      // Adjust Slider
      const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
      await act(async () => setNativeInputValue(slider, '80'));

      // Change DateTimeInput
      const dateInput = container.querySelector('input[type="date"]') as HTMLInputElement;
      await act(async () => setNativeInputValue(dateInput, '2026-12-20'));

      // Submit action
      const submitBtn = container.querySelector('button[data-a2ui-action="submitLaunch"]') as HTMLButtonElement;
      await act(async () => {
        submitBtn.click();
      });

      // Verify POST payload contains updated reactive values
      const postCall = mock.apiFetch.mock.calls.find(
        ([url, init]) => url === '/api/ui-surfaces/surf_form_1/actions' && (init as RequestInit)?.method === 'POST',
      );
      expect(postCall).toBeDefined();
      const parsedBody = JSON.parse((postCall![1] as RequestInit).body as string) as {
        version: string;
        action: { name: string; surfaceId: string; sourceComponentId: string; context: Record<string, unknown> };
      };
      expect(parsedBody.version).toBe(A2UI_PROTOCOL_V1);
      expect(parsedBody.action.name).toBe('submitLaunch');
      expect(parsedBody.action.surfaceId).toBe('surf_form_1');
      expect(parsedBody.action.sourceComponentId).toBe('submit_btn');
      expect(parsedBody.action.context).toEqual({
        name: 'v2.1',
        notify: true,
        channels: ['web', 'desktop'],
        rollout: 80,
        date: '2026-12-20',
      });

      // Patch applied, toast dispatched, status badge shown, and controls locked on submitted
      expect(container.textContent).toContain('Launch scheduled for v2.1');
      expect(container.textContent).toContain('Submitted');
      expect(toastListener).toHaveBeenCalledTimes(1);
      expect(textInput.disabled).toBe(true);
      expect(submitBtn.disabled).toBe(true);
    } finally {
      window.removeEventListener(UI_SURFACE_TOAST_EVENT, toastListener);
    }
  });

  it('renders a comparison card, supports sidepane expansion, and renders inside UiSurfaceSidepaneHost', async () => {
    const presentation = buildComparisonPresentation('surf_cmp_1');
    mock.apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url === '/api/ui-surfaces/surf_cmp_1/actions') {
        return makeJsonResponse({
          ok: true,
          surfaceId: 'surf_cmp_1',
          status: 'active',
          revision: 2,
          messages: [
            {
              version: A2UI_PROTOCOL_V1,
              updateDataModel: {
                surfaceId: 'surf_cmp_1',
                path: '/selection',
                value: 'Selected Apollo (verified)',
              },
            },
          ],
          effects: [],
        });
      }
      throw new Error('unexpected apiFetch call');
    });

    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-cmp"
          language="en"
          mode="inline"
        />,
      ),
    );

    expect(container.querySelector('h4')?.textContent).toBe('Active Projects');
    expect(container.querySelector('h5')?.textContent).toBe('Apollo');

    // Click Inspect action button and confirm updateDataModel patch updates the card
    const inspectBtn = container.querySelector('button[data-a2ui-action="inspectProject"]') as HTMLButtonElement;
    await act(async () => {
      inspectBtn.click();
    });
    expect(container.textContent).toContain('Selected Apollo (verified)');

    // Click expand-to-sidepane button in header
    const expandBtn = container.querySelector('button[aria-label="Open in side workspace"]') as HTMLButtonElement;
    await act(async () => {
      expandBtn.click();
    });

    expect(useUiSurfaceStore.getState().displayModes.surf_cmp_1).toBe('sidepane');
    expect(container.querySelector('[data-a2ui-sidepane-placeholder="surf_cmp_1"]')).not.toBeNull();
    expect(container.textContent).toContain('Opened in side workspace');

    // Verify registered sidepane renderer renders the surface inside UiSurfaceSidepaneHost
    const activeScope = useRightWorkspaceStore.getState().scope;
    const tab = useRightWorkspaceStore.getState().panes[activeScope]?.tabs.find(
      (t) => t.kind === 'ui-surface' && t.surfaceId === 'surf_cmp_1',
    );
    expect(tab).toBeDefined();

    await act(async () =>
      root.render(
        <UiSurfaceSidepaneHost
          tab={tab as Extract<typeof tab, { kind: 'ui-surface' }>}
          scope={activeScope}
          zh={false}
          onClose={() => {}}
        />,
      ),
    );

    expect(container.querySelector('[data-a2ui-surface="surf_cmp_1"][data-a2ui-mode="sidepane"]')).not.toBeNull();
    // Preserves patched state across inline -> sidepane transition
    expect(container.textContent).toContain('Selected Apollo (verified)');

    // Return inline via UiSurfaceSidepaneHost button
    const returnInlineBtn = container.querySelector('button[aria-label="Return inline"]') as HTMLButtonElement;
    await act(async () => {
      returnInlineBtn.click();
    });
    expect(useUiSurfaceStore.getState().displayModes.surf_cmp_1).toBe('inline');
  });

  it('keeps edited form values after a rejected continuation and locks only after the retry queues', async () => {
    const surfaceId = 'surf_retry';
    mock.apiFetch
      .mockResolvedValueOnce(makeJsonResponse({ ok: false, code: 'TURN_NOT_ACCEPTED', error: 'Please try again.' }, 503))
      .mockResolvedValueOnce(makeJsonResponse({ ok: true, surfaceId, revision: 2, status: 'submitted', continuation: 'queued' }));
    await act(async () => root.render(<A2uiSurfacePanel presentation={buildFormPresentation(surfaceId)} language="en" />));
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    const submit = container.querySelector<HTMLButtonElement>('[data-a2ui-action="submitLaunch"]')!;
    await act(async () => setNativeInputValue(input, 'Keep this draft'));
    await act(async () => submit.click());

    expect(container.textContent).toContain('Please try again.');
    expect(input.value).toBe('Keep this draft');
    expect(input.disabled).toBe(false);
    expect(submit.disabled).toBe(false);

    await act(async () => submit.click());
    expect(mock.apiFetch.mock.calls.map(([, init]) => JSON.parse(init.body).action.context.name))
      .toEqual(['Keep this draft', 'Keep this draft']);
    expect(container.textContent).toContain('Queued for the assistant.');
    expect(submit.disabled).toBe(true);
  });

  it('keeps form edits made while the saved card loads', async () => {
    const presentation = buildFormPresentation();
    let completeSnapshot: (body: unknown) => void = () => {};
    mock.fetchJson.mockReturnValueOnce(new Promise(resolve => { completeSnapshot = resolve; }));
    mock.apiFetch.mockResolvedValueOnce(makeJsonResponse({
      ok: true, surfaceId: presentation.surfaceId, status: 'active', revision: 3,
    }));
    await act(async () => root.render(<A2uiSurfacePanel presentation={presentation} language="en" />));
    const input = container.querySelector<HTMLInputElement>('[data-a2ui-component="TextField"] input')!;
    await act(async () => setNativeInputValue(input, 'v2.1-demo'));
    await act(async () => completeSnapshot({ ok: true, surface: {
      surfaceId: presentation.surfaceId, status: 'active', revision: 2, spec: presentation.messagesV1,
      dataPatches: [{ version: A2UI_PROTOCOL_V1, updateDataModel: {
        surfaceId: presentation.surfaceId, path: '/statusMessage', value: 'Ready for preview',
      } }],
    } }));

    expect(input.value).toBe('v2.1-demo');
    expect(container.textContent).toContain('Ready for preview');
    const submit = container.querySelector<HTMLButtonElement>('[data-a2ui-action="submitLaunch"]')!;
    await act(async () => submit.click());
    expect(JSON.parse(mock.apiFetch.mock.calls[0][1].body).action.context.name).toBe('v2.1-demo');
  });

  it('hydrates persisted patches on mount and applies live useUiSurfaceStore stream updates', async () => {
    const presentation = buildComparisonPresentation('surf_hydrate_1');
    mock.fetchJson.mockResolvedValue({
      ok: true,
      surface: {
        surfaceId: 'surf_hydrate_1',
        status: 'active',
        revision: 3,
        dataPatches: [
          {
            version: A2UI_PROTOCOL_V1,
            updateDataModel: {
              surfaceId: 'surf_hydrate_1',
              path: '/selection',
              value: 'Hydrated from SQLite',
            },
          },
        ],
      },
    });

    await act(async () =>
      root.render(
        <>
          <A2uiSurfacePanel presentation={presentation} conversationId="conv-hydrate" language="en" mode="inline" />
          <A2uiSurfacePanel presentation={presentation} conversationId="conv-hydrate" language="en" mode="sidepane" />
        </>,
      ),
    );

    expect(container.textContent).toContain('Hydrated from SQLite');

    // Push live stream update from store
    await act(async () => {
      useUiSurfaceStore.getState().pushStreamUpdate({
        surfaceId: 'surf_hydrate_1',
        kind: 'a2ui_surface',
        operation: 'patch_data',
        revision: 4,
        status: 'closed',
        messagesV1: [
          {
            version: A2UI_PROTOCOL_V1,
            updateDataModel: {
              surfaceId: 'surf_hydrate_1',
              path: '/selection',
              value: 'Finalized via live stream',
            },
          },
        ],
      });
    });

    expect(container.textContent).toContain('Finalized via live stream');
    expect(container.textContent).toContain('Closed');
    await act(async () => {
      useUiSurfaceStore.getState().pushStreamUpdate({
        surfaceId: 'surf_hydrate_1', kind: 'a2ui_surface', operation: 'patch_data', revision: 3, status: 'active',
        messagesV1: [{
          version: A2UI_PROTOCOL_V1,
          updateDataModel: { surfaceId: 'surf_hydrate_1', path: '/selection', value: 'Stale replay' },
        }],
      });
    });
    const views = [...container.querySelectorAll('[data-a2ui-surface="surf_hydrate_1"]')];
    expect(views).toHaveLength(2);
    for (const view of views) {
      expect(view.textContent).toContain('Finalized via live stream');
      expect(view.getAttribute('data-a2ui-status')).toBe('closed');
    }
  });

  it('rehydrates missed revisions before applying updates to an already mounted surface', async () => {
    const surfaceId = 'surf_reconnect';
    const patch = (value: string) => ({ version: A2UI_PROTOCOL_V1, updateDataModel: { surfaceId, path: '/selection', value } });
    mock.fetchJson.mockResolvedValueOnce({ ok: true, surface: { surfaceId, status: 'active', revision: 1 } })
      .mockResolvedValueOnce({ ok: true, surface: { surfaceId, status: 'active', revision: 4, dataPatches: [patch('Recovered from snapshot')] } });
    await act(async () => root.render(<A2uiSurfacePanel presentation={buildComparisonPresentation(surfaceId)} language="en" />));

    await act(async () => {
      useUiSurfaceStore.getState().pushStreamUpdate({ surfaceId, kind: 'a2ui_surface', operation: 'status', revision: 4, status: 'active' });
    });
    expect(mock.fetchJson).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Recovered from snapshot');
  });

  it('renders Tabs, List templates, single-select ChoicePicker, and dispatches open_product from XopcResourceChip', async () => {
    const surfaceId = 'surf_tabs_list';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_XOPC_CATALOG_ID,
      title: 'Workspace Overview',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_XOPC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['tabs', 'picker', 'chip'] },
              {
                id: 'tabs',
                component: 'Tabs',
                tabItems: [
                  { title: 'Items', child: 'item_list' },
                  { title: 'Notes', child: 'notes_card' },
                ],
              },
              {
                id: 'item_list',
                component: 'List',
                children: { template: { componentId: 'item_label', dataBinding: '/items' } },
              },
              { id: 'item_label', component: 'Text', text: { '@path': 'name' } },
              { id: 'notes_card', component: 'Card', title: 'Release Notes', child: 'notes_text' },
              { id: 'notes_text', component: 'Text', text: 'Shipped A2UI renderer' },
              {
                id: 'picker',
                component: 'ChoicePicker',
                label: 'Environment',
                variant: 'single',
                value: { '@path': '/env' },
                options: [
                  { value: 'dev', label: 'Development' },
                  { value: 'prod', label: 'Production' },
                ],
              },
              {
                id: 'chip',
                component: 'XopcResourceChip',
                label: 'Open Session',
                locator: { kind: 'session', id: 'conv-target-9' },
              },
            ],
            dataModel: {
              items: [{ name: 'Alpha' }, { name: 'Beta' }],
              env: 'dev',
            },
          },
        },
      ],
      fallbackMarkdown: 'Workspace Overview',
    };

    const navListener = vi.fn();
    window.addEventListener('navigate-to-chat', navListener);

    try {
      await act(async () =>
        root.render(
          <A2uiSurfacePanel
            presentation={presentation}
            conversationId="conv-1"
            language="en"
            mode="inline"
          />,
        ),
      );

      // List template renders both items on Tab 1
      expect(container.textContent).toContain('Alpha');
      expect(container.textContent).toContain('Beta');
      expect(container.textContent).toContain('Development');

      // Switch to Tab 2
      const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
      expect(tabs).toHaveLength(2);
      await act(async () => {
        tabs[1]?.click();
      });
      expect(container.textContent).toContain('Shipped A2UI renderer');

      // Click XopcResourceChip -> dispatches open_product -> navigate-to-chat event
      const chip = container.querySelector('[data-a2ui-component="XopcResourceChip"]') as HTMLButtonElement;
      await act(async () => {
        chip.click();
      });
      expect(navListener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('navigate-to-chat', navListener);
    }
  });

  it('guards prototype keys in Icon/XopcBadge/XopcProgress and blocks backslash-prefixed image URLs', async () => {
    const surfaceId = 'surf_sec_proto';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_XOPC_CATALOG_ID,
      title: 'Security Guard Test',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_XOPC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['proto_icon', 'proto_badge', 'proto_progress', 'evil_img'] },
              { id: 'proto_icon', component: 'Icon', name: 'constructor' },
              { id: 'proto_badge', component: 'XopcBadge', label: 'Safe Badge', tone: 'constructor' },
              { id: 'proto_progress', component: 'XopcProgress', label: 'Safe Progress', value: 40, tone: 'toString' },
              { id: 'evil_img', component: 'Image', url: '/\\evil.com/x.png', alt: 'Backslash URL' },
            ],
            dataModel: {},
          },
        },
      ],
      fallbackMarkdown: 'Security Guard Test',
    };

    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-sec"
          language="en"
          mode="inline"
        />,
      ),
    );

    expect(container.querySelector('[data-a2ui-component="Icon"]')).toBeNull();
    const badge = container.querySelector('[data-a2ui-component="XopcBadge"]');
    expect(badge?.textContent).toBe('Safe Badge');
    expect(badge?.className).toContain('bg-surface-inset');
    expect(container.querySelector('[data-a2ui-component="XopcProgress"]')).not.toBeNull();
    expect(container.querySelector('[data-a2ui-blocked-url="true"]')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('dispatches open_permission_review host effect on 403 APPROVAL_REQUIRED action response', async () => {
    const reviewListener = vi.fn();
    window.addEventListener(UI_SURFACE_PERMISSION_REVIEW_EVENT, reviewListener);

    const presentation = buildComparisonPresentation('surf_approval_1');
    mock.apiFetch.mockResolvedValueOnce(
      makeJsonResponse(
        {
          ok: false,
          code: 'APPROVAL_REQUIRED',
          error: 'Action "inspectProject" requires user approval',
          effects: [{ kind: 'open_permission_review', requestId: 'req_approve_7' }],
        },
        403,
      ),
    );

    try {
      await act(async () =>
        root.render(
          <A2uiSurfacePanel
            presentation={presentation}
            conversationId="conv-approval"
            language="en"
            mode="inline"
          />,
        ),
      );

      const inspectBtn = container.querySelector('button[data-a2ui-action="inspectProject"]') as HTMLButtonElement;
      await act(async () => {
        inspectBtn.click();
      });

      expect(reviewListener).toHaveBeenCalledTimes(1);
      const detail = (reviewListener.mock.calls[0]?.[0] as CustomEvent<{ requestId?: string }>).detail;
      expect(detail).toEqual({ requestId: 'req_approve_7' });
    } finally {
      window.removeEventListener(UI_SURFACE_PERMISSION_REVIEW_EVENT, reviewListener);
    }
  });

  it('does not double-apply array append patches across remounts when serverRevision is unchanged', async () => {
    const surfaceId = 'surf_append_once';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_V1_BASIC_CATALOG_ID,
      title: 'Append Test',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_V1_BASIC_CATALOG_ID,
            components: [
              {
                id: 'root',
                component: 'List',
                children: { template: { componentId: 'item_text', dataBinding: '/items' } },
              },
              { id: 'item_text', component: 'Text', text: { '@path': 'label' } },
            ],
            dataModel: { items: [{ label: 'Initial' }] },
          },
        },
      ],
      fallbackMarkdown: 'Append Test',
    };

    const hydratedPayload = {
      ok: true,
      surface: {
        surfaceId,
        status: 'active',
        revision: 2,
        spec: presentation.messagesV1,
        dataPatches: [
          {
            version: A2UI_PROTOCOL_V1,
            updateDataModel: {
              surfaceId,
              path: '/items/-',
              value: { label: 'AppendedOnce' },
            },
          },
        ],
      },
    };
    mock.fetchJson.mockResolvedValue(hydratedPayload);

    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-append"
          language="en"
          mode="inline"
        />,
      ),
    );
    expect(container.textContent?.match(/AppendedOnce/g)).toHaveLength(1);

    // Unmount and remount in sidepane mode — hydration returns the same revision 2.
    await act(async () => root.render(<div />));
    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-append"
          language="en"
          mode="sidepane"
        />,
      ),
    );
    expect(container.textContent?.match(/AppendedOnce/g)).toHaveLength(1);
  });

  it('reuses clientActionId across 5xx retries, self-heals on 409 SURFACE_LOCKED, and keeps host_effect buttons active', async () => {
    const surfaceId = 'surf_idempotency_ui';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_V1_BASIC_CATALOG_ID,
      title: 'Choice Card',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_V1_BASIC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['btn_choose_a', 'btn_open_doc'] },
              {
                id: 'btn_choose_a',
                component: 'Button',
                variant: 'primary',
                label: 'Select Option A',
                action: { event: { name: 'chooseOption', context: { option: 'A' } } },
              },
              {
                id: 'btn_open_doc',
                component: 'Button',
                variant: 'secondary',
                label: 'View Details',
                action: { event: { name: 'openDoc', context: {} } },
              },
            ],
            dataModel: {},
          },
        },
      ],
      fallbackMarkdown: 'Choice Card',
    };

    mock.fetchJson.mockResolvedValue({
      ok: true,
      surface: {
        surfaceId,
        status: 'active',
        revision: 1,
        spec: presentation.messagesV1,
        dataPatches: [],
        actionDescriptors: {
          chooseOption: { kind: 'agent_turn', submissionPolicy: 'once_per_surface' },
          openDoc: { kind: 'host_effect', submissionPolicy: 'repeatable' },
        },
      },
    });

    const sentActionIds: string[] = [];
    let attempt = 0;
    mock.apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) ?? '{}') as { clientActionId?: string };
      if (body.clientActionId) sentActionIds.push(body.clientActionId);
      attempt += 1;
      if (attempt === 1) {
        return makeJsonResponse({ ok: false, code: 'TURN_NOT_ACCEPTED', error: 'Transient' }, 503);
      }
      return makeJsonResponse(
        {
          ok: false,
          code: 'SURFACE_LOCKED',
          error: 'Already submitted elsewhere',
          status: 'submitted',
          surfaceSnapshot: {
            surfaceId,
            status: 'submitted',
            closeReason: null,
            revision: 2,
            dataPatches: [],
            lastSubmission: {
              actionId: 'act_other_tab',
              actionName: 'chooseOption',
              sourceComponentId: 'btn_choose_a',
              summaryText: 'User selected Option A',
              submittedAtMs: 1_700_000_000_000,
            },
          },
        },
        409,
      );
    });

    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-idem"
          language="en"
          mode="inline"
        />,
      ),
    );

    const chooseBtn = container.querySelector('button[data-a2ui-action="chooseOption"]') as HTMLButtonElement;
    const openDocBtn = container.querySelector('button[data-a2ui-action="openDoc"]') as HTMLButtonElement;

    // 1st click fails with 503 -> retry keeps same clientActionId.
    await act(async () => chooseBtn.click());
    expect(chooseBtn.disabled).toBe(false);

    // 2nd click gets 409 SURFACE_LOCKED -> reuses clientActionId, self-heals to submitted, shows receipt, highlights button.
    await act(async () => chooseBtn.click());
    expect(sentActionIds).toHaveLength(2);
    expect(sentActionIds[0]).toBe(sentActionIds[1]);
    expect(container.textContent).toContain('Submitted');
    expect(container.textContent).toContain('User selected Option A');
    expect(chooseBtn.disabled).toBe(true);
    expect(chooseBtn.getAttribute('data-a2ui-selected')).toBe('true');
    // Host effect button stays enabled on a submitted surface!
    expect(openDocBtn.disabled).toBe(false);
  });

  it('reacts to realtime superseded snapshots pushed into useUiSurfaceStore', async () => {
    const surfaceId = 'surf_superseded_rt';
    const presentation = buildComparisonPresentation(surfaceId);

    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-sup"
          language="en"
          mode="inline"
        />,
      ),
    );

    await act(async () => {
      useUiSurfaceStore.getState().applyServerSnapshot({
        surfaceId,
        status: 'closed',
        closeReason: 'superseded',
        revision: 3,
        hydrated: true,
      });
    });

    expect(container.textContent).toContain('Superseded');
    const inspectBtn = container.querySelector('button[data-a2ui-action="inspectProject"]') as HTMLButtonElement;
    expect(inspectBtn.disabled).toBe(true);
  });

  it('updates card title and superseded status live from stream updates without page reload', async () => {
    const surfaceId = 'surf_stream_title_close';
    const presentation = buildComparisonPresentation(surfaceId);

    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-stream-live"
          language="en"
          mode="inline"
        />,
      ),
    );

    expect(container.textContent).toContain('Active Projects');

    await act(async () => {
      useUiSurfaceStore.getState().pushStreamUpdate({
        surfaceId,
        kind: 'a2ui_surface',
        operation: 'status',
        revision: 2,
        title: 'Active Projects (Refreshed)',
        status: 'active',
      });
    });

    expect(container.textContent).toContain('Active Projects (Refreshed)');

    await act(async () => {
      useUiSurfaceStore.getState().pushStreamUpdate({
        surfaceId,
        kind: 'a2ui_surface',
        operation: 'close',
        revision: 3,
        title: 'Active Projects (Replaced)',
        status: 'closed',
        closeReason: 'superseded',
      });
    });

    expect(container.textContent).toContain('Active Projects (Replaced)');
    expect(container.textContent).toContain('Superseded');
    const inspectBtn = container.querySelector('button[data-a2ui-action="inspectProject"]') as HTMLButtonElement;
    expect(inspectBtn.disabled).toBe(true);
  });

  it('renders single-select ChoicePicker with <=4 options as radio option cards and equal-width comparison Card grids', async () => {
    const surfaceId = 'surf_choice_cards_grid';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_XOPC_CATALOG_ID,
      title: 'Account & Plan',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_XOPC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['account_picker', 'plans_row', 'submit_btn'] },
              {
                id: 'account_picker',
                component: 'ChoicePicker',
                label: 'Account',
                variant: 'mutuallyExclusive',
                value: { '@path': '/account' },
                options: [
                  { value: 'personal', label: 'Personal Gmail', description: 'Primary inbox' },
                  { value: 'work', label: 'Work Mail' },
                  { value: 'both', label: 'Both Accounts' },
                ],
              },
              { id: 'plans_row', component: 'Row', children: ['card_a', 'card_b'] },
              { id: 'card_a', component: 'Card', title: 'Standard', highlighted: true, children: ['card_a_text'] },
              { id: 'card_a_text', component: 'Text', text: 'Fast setup' },
              { id: 'card_b', component: 'Card', title: 'Pro', children: ['card_b_text'] },
              { id: 'card_b_text', component: 'Text', text: 'Team controls' },
              {
                id: 'submit_btn',
                component: 'Button',
                variant: 'primary',
                label: 'Continue',
                action: { event: { name: 'confirmAccount', context: { account: { '@path': '/account' } } } },
              },
            ],
            dataModel: { account: ['personal'] },
          },
        },
      ],
      fallbackMarkdown: 'Account & Plan',
    };

    mock.apiFetch.mockResolvedValueOnce(
      makeJsonResponse({ ok: true, surfaceId, status: 'submitted', revision: 2, messages: [], effects: [] }),
    );

    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-cards"
          language="en"
          mode="inline"
        />,
      ),
    );

    const radios = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios).toHaveLength(3);
    expect(radios[0]?.getAttribute('aria-checked')).toBe('true');
    expect(container.textContent).toContain('Primary inbox');

    // Select second option card
    await act(async () => {
      radios[1]?.click();
    });
    expect(radios[1]?.getAttribute('aria-checked')).toBe('true');

    // Comparison Row of 2 Cards renders a responsive 2-column grid
    const plansRow = container.querySelector('[data-a2ui-component="Row"]');
    expect(plansRow?.className).toContain('sm:grid-cols-2');

    // Submit preserves the updated array-bound choice value
    const submitBtn = container.querySelector('button[data-a2ui-action="confirmAccount"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    const body = JSON.parse((mock.apiFetch.mock.calls[0]?.[1] as RequestInit).body as string) as {
      action: { context: { account: string[] } };
    };
    expect(body.action.context.account).toEqual(['work']);
  });

  it('renders XopcKeyValue, XopcStepList (including reactive patches), and Card header badge', async () => {
    const surfaceId = 'surf_kv_steps';
    const presentation: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId,
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_XOPC_CATALOG_ID,
      title: 'Deployment Summary',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId,
            catalogId: A2UI_XOPC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['summary_card', 'step_list'] },
              {
                id: 'summary_card',
                component: 'Card',
                title: 'Managed Postgres',
                badge: { label: 'Recommended', tone: 'accent' },
                highlighted: true,
                children: ['specs_kv'],
              },
              {
                id: 'specs_kv',
                component: 'XopcKeyValue',
                variant: 'plain',
                items: [
                  { label: 'Monthly cost', value: '$45 / mo', tone: 'accent' },
                  { label: 'Region', value: 'us-east-1', mono: true },
                ],
              },
              {
                id: 'step_list',
                component: 'XopcStepList',
                steps: { '@path': '/steps' },
              },
            ],
            dataModel: {
              steps: [
                { label: 'Snapshot DB', detail: 'Backup verified', status: 'done' },
                { label: 'Run migrations', status: 'running' },
                { label: 'Health check', status: 'pending' },
              ],
            },
          },
        },
      ],
      fallbackMarkdown: 'Deployment Summary',
    };

    await act(async () =>
      root.render(
        <A2uiSurfacePanel
          presentation={presentation}
          conversationId="conv-kv"
          language="en"
          mode="inline"
        />,
      ),
    );

    expect(container.querySelector('[data-a2ui-component="Card"]')?.getAttribute('data-a2ui-highlighted')).toBe('true');
    expect(container.textContent).toContain('Recommended');
    expect(container.querySelector('[data-a2ui-component="XopcKeyValue"]')?.textContent).toContain('Monthly cost');
    expect(container.querySelector('[data-a2ui-component="XopcKeyValue"]')?.textContent).toContain('$45 / mo');
    expect(container.querySelector('[data-a2ui-component="XopcKeyValue"]')?.textContent).toContain('us-east-1');

    const stepItems = [...container.querySelectorAll('[data-a2ui-component="XopcStepList"] li')];
    expect(stepItems).toHaveLength(3);
    expect(stepItems.map((el) => el.getAttribute('data-a2ui-step-status'))).toEqual(['done', 'running', 'pending']);
    expect(container.textContent).toContain('Backup verified');
  });
});
