import {
  A2UI_PROTOCOL_V09,
  A2UI_PROTOCOL_V1,
  A2UI_V09_BASIC_CATALOG_ID,
  A2UI_V1_BASIC_CATALOG_ID,
  UI_SURFACE_MAX_COMPONENTS,
} from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import {
  applyA2uiMessages,
  createA2uiSurfaceState,
  getA2uiDataPointer,
  MAX_A2UI_ARRAY_LENGTH,
  resolveA2uiActionContext,
  resolveA2uiValue,
  setA2uiDataPointer,
  validateA2uiTree,
  type A2uiComponentRecord,
  type A2uiJsonValue,
} from '../processor';

describe('A2UI processor', () => {
  it('parses a v1.0 single-message createSurface with inline components and dataModel', () => {
    const state = createA2uiSurfaceState({
      surfaceId: 'surf-v1',
      messages: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId: 'surf-v1',
            catalogId: A2UI_V1_BASIC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['title', 'body'] },
              { id: 'title', component: 'Text', text: '#### Project Summary', variant: 'body' },
              { id: 'body', component: 'Text', text: { '@path': '/summary' } },
            ],
            dataModel: {
              summary: 'All milestones are on track.',
            },
          },
        },
      ],
    });

    expect(state.protocolVersion).toBe(A2UI_PROTOCOL_V1);
    expect(state.components.size).toBe(3);
    expect(state.closed).toBe(false);
    expect(resolveA2uiValue({ '@path': '/summary' }, state.dataModel)).toBe(
      'All milestones are on track.',
    );

    const validation = validateA2uiTree(state.components, { requireAllReachable: true });
    expect(validation.valid).toBe(true);
    expect(validation.rootId).toBe('root');
    expect(validation.reachableIds.size).toBe(3);
    expect(validation.unreachableIds).toEqual([]);
  });

  it('parses a v0.9 multi-message sequence (createSurface + updateComponents + updateDataModel)', () => {
    const state = createA2uiSurfaceState({
      surfaceId: 'surf-v09',
      messages: [
        {
          version: A2UI_PROTOCOL_V09,
          createSurface: {
            surfaceId: 'surf-v09',
            catalogId: A2UI_V09_BASIC_CATALOG_ID,
          },
        },
        {
          version: A2UI_PROTOCOL_V09,
          updateComponents: {
            surfaceId: 'surf-v09',
            components: [
              { id: 'root', component: 'Column', children: ['heading', 'status'] },
              { id: 'heading', component: 'Text', text: 'Release Readiness', variant: 'h4' },
              { id: 'status', component: 'Text', text: { path: '/release/status' } },
            ],
          },
        },
        {
          version: A2UI_PROTOCOL_V09,
          updateDataModel: {
            surfaceId: 'surf-v09',
            path: '/',
            value: { release: { status: 'green', owner: 'Ada' } },
          },
        },
      ],
    });

    expect(state.protocolVersion).toBe(A2UI_PROTOCOL_V09);
    expect(state.components.size).toBe(3);
    expect(resolveA2uiValue({ path: '/release/status' }, state.dataModel)).toBe('green');
    expect(resolveA2uiValue({ '@path': '/release/owner' }, state.dataModel)).toBe('Ada');
  });

  it('supports RFC 6901 JSON Pointer get/set immutably including escaping, arrays, and root replace', () => {
    const initial: A2uiJsonValue = {
      user: { name: 'Grace', tags: ['core', 'ui'] },
      'a/b': { 'c~d': 42 },
    };

    expect(getA2uiDataPointer(initial, '/user/name')).toBe('Grace');
    expect(getA2uiDataPointer(initial, '/user/tags/1')).toBe('ui');
    expect(getA2uiDataPointer(initial, '/a~1b/c~0d')).toBe(42);
    expect(getA2uiDataPointer(initial, '/')).toEqual(initial);
    expect(getA2uiDataPointer(initial, '/missing/deep')).toBeUndefined();

    const updatedName = setA2uiDataPointer(initial, '/user/name', 'Ada');
    expect(getA2uiDataPointer(updatedName, '/user/name')).toBe('Ada');
    expect(getA2uiDataPointer(initial, '/user/name')).toBe('Grace');

    const appended = setA2uiDataPointer(updatedName, '/user/tags/-', 'a2ui');
    expect(getA2uiDataPointer(appended, '/user/tags')).toEqual(['core', 'ui', 'a2ui']);

    const indexed = setA2uiDataPointer(appended, '/user/tags/0', 'platform');
    expect(getA2uiDataPointer(indexed, '/user/tags')).toEqual(['platform', 'ui', 'a2ui']);

    const createdNested = setA2uiDataPointer(indexed, '/form/preferences/theme', 'dark');
    expect(getA2uiDataPointer(createdNested, '/form/preferences/theme')).toBe('dark');

    const replacedRoot = setA2uiDataPointer(createdNested, '/', { fresh: true });
    expect(replacedRoot).toEqual({ fresh: true });

    // Rejects prototype-pollution pointers without mutating anything.
    const safeResult = setA2uiDataPointer(initial, '/__proto__/polluted', 'yes');
    expect(safeResult).toBe(initial);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('bounds numeric array writes and rejects out-of-bounds indices without creating sparse arrays', () => {
    const initial: A2uiJsonValue = { items: ['a', 'b'] };

    const hugeIndex = setA2uiDataPointer(initial, '/items/99999999', 'boom');
    const hugeItems = getA2uiDataPointer(hugeIndex, '/items') as A2uiJsonValue[];
    expect(hugeItems).toEqual(['a', 'b']);
    expect(hugeItems.length).toBe(2);

    // Rejects sparse hole just past current length
    const sparseIndex = setA2uiDataPointer(initial, '/items/5', 'hole');
    expect(getA2uiDataPointer(sparseIndex, '/items')).toEqual(['a', 'b']);

    // Allows contiguous append at current.length when under MAX_A2UI_ARRAY_LENGTH
    const contiguous = setA2uiDataPointer(initial, '/items/2', 'c');
    expect(getA2uiDataPointer(contiguous, '/items')).toEqual(['a', 'b', 'c']);

    // Rejects writes at or beyond MAX_A2UI_ARRAY_LENGTH
    const fullItems = Array.from({ length: MAX_A2UI_ARRAY_LENGTH }, (_, idx) => idx);
    const fullModel: A2uiJsonValue = { items: fullItems };
    const overIndex = setA2uiDataPointer(fullModel, `/items/${MAX_A2UI_ARRAY_LENGTH}`, 'overflow');
    expect((getA2uiDataPointer(overIndex, '/items') as A2uiJsonValue[]).length).toBe(
      MAX_A2UI_ARRAY_LENGTH,
    );
    const overDash = setA2uiDataPointer(fullModel, '/items/-', 'overflow');
    expect((getA2uiDataPointer(overDash, '/items') as A2uiJsonValue[]).length).toBe(
      MAX_A2UI_ARRAY_LENGTH,
    );
  });

  it('applies incremental updateComponents, updateDataModel, and deleteSurface while ignoring mismatched surfaceId', () => {
    let state = createA2uiSurfaceState({
      surfaceId: 'surf-inc',
      messages: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId: 'surf-inc',
            catalogId: A2UI_V1_BASIC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Column', children: ['label'] },
              { id: 'label', component: 'Text', text: { '@path': '/status' } },
            ],
            dataModel: { status: 'draft' },
          },
        },
      ],
    });

    state = applyA2uiMessages(state, [
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: {
          surfaceId: 'other-surface',
          path: '/status',
          value: 'should-be-ignored',
        },
      },
      {
        version: A2UI_PROTOCOL_V1,
        updateComponents: {
          surfaceId: 'surf-inc',
          components: [
            { id: 'root', component: 'Column', children: ['label', 'badge'] },
            { id: 'badge', component: 'XopcBadge', label: 'Ready', tone: 'success' },
          ],
        },
      },
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: {
          surfaceId: 'surf-inc',
          path: '/status',
          value: 'published',
        },
      },
    ]);

    expect(state.components.size).toBe(3);
    expect(getA2uiDataPointer(state.dataModel, '/status')).toBe('published');
    expect(validateA2uiTree(state.components).valid).toBe(true);

    const closed = applyA2uiMessages(state, [
      {
        version: A2UI_PROTOCOL_V1,
        deleteSurface: { surfaceId: 'surf-inc' },
      },
    ]);
    expect(closed.closed).toBe(true);
    expect(state.closed).toBe(false);
  });

  it('rejects cycles, missing root, missing child references, and component counts exceeding 120', () => {
    const cycleMap = new Map<string, A2uiComponentRecord>([
      ['root', { id: 'root', component: 'Column', children: ['a'] }],
      ['a', { id: 'a', component: 'Column', children: ['b'] }],
      ['b', { id: 'b', component: 'Column', children: ['a'] }],
    ]);
    const cycleResult = validateA2uiTree(cycleMap);
    expect(cycleResult.valid).toBe(false);
    expect(cycleResult.error).toMatch(/cycle/i);

    const selfLoopMap = new Map<string, A2uiComponentRecord>([
      ['root', { id: 'root', component: 'Card', child: 'root' }],
    ]);
    expect(validateA2uiTree(selfLoopMap).valid).toBe(false);

    const missingRootMap = new Map<string, A2uiComponentRecord>([
      ['other', { id: 'other', component: 'Text', text: 'hello' }],
    ]);
    expect(validateA2uiTree(missingRootMap).valid).toBe(false);

    const danglingChildMap = new Map<string, A2uiComponentRecord>([
      ['root', { id: 'root', component: 'Column', children: ['ghost'] }],
    ]);
    const danglingResult = validateA2uiTree(danglingChildMap);
    expect(danglingResult.valid).toBe(false);
    expect(danglingResult.missingChildIds).toEqual(['ghost']);

    const hugeMap = new Map<string, A2uiComponentRecord>();
    const childIds: string[] = [];
    for (let i = 0; i < UI_SURFACE_MAX_COMPONENTS; i += 1) {
      const id = `node_${i}`;
      childIds.push(id);
      hugeMap.set(id, { id, component: 'Text', text: `Item ${i}` });
    }
    hugeMap.set('root', { id: 'root', component: 'Column', children: childIds });
    expect(hugeMap.size).toBe(UI_SURFACE_MAX_COMPONENTS + 1);
    const limitResult = validateA2uiTree(hugeMap);
    expect(limitResult.valid).toBe(false);
    expect(limitResult.error).toMatch(/120/);
  });

  it('resolves both record-style and entry-array action context against dataModel and scopePath', () => {
    const dataModel: A2uiJsonValue = {
      form: {
        title: 'Launch Plan',
        budget: 1200,
        approved: true,
        tags: ['q4', 'web'],
      },
      items: [{ id: 'proj-1', status: 'active' }],
    };

    expect(
      resolveA2uiActionContext(
        {
          title: { '@path': '/form/title' },
          budget: { path: '/form/budget' },
          approved: { '@path': '/form/approved' },
          tags: { '@path': '/form/tags' },
          source: 'inline-card',
          missing: { '@path': '/does/not/exist' },
        },
        dataModel,
      ),
    ).toEqual({
      title: 'Launch Plan',
      budget: 1200,
      approved: true,
      tags: ['q4', 'web'],
      source: 'inline-card',
    });

    expect(
      resolveA2uiActionContext(
        [
          { key: 'projectId', value: { '@path': 'id' } },
          { key: 'status', value: { path: 'status' } },
        ],
        dataModel,
        '/items/0',
      ),
    ).toEqual({
      projectId: 'proj-1',
      status: 'active',
    });
  });
});
