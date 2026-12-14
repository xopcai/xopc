import {
  A2UI_PROTOCOL_V09,
  A2UI_PROTOCOL_V1,
  A2UI_V09_BASIC_CATALOG_ID,
  A2UI_V1_BASIC_CATALOG_ID,
  A2UI_XOPC_CATALOG_ID,
  A2uiV09ServerMessageSchema,
  A2uiV1ServerMessageSchema,
  type A2uiServerMessage,
  type A2uiV1ServerMessage,
} from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import {
  projectA2uiDataPatchVersion,
  projectA2uiV1MessagesToV09,
} from '../a2ui-projection.js';

describe('a2ui-projection', () => {
  it('projects a Web-authored interactive release form to native v0.9 components', () => {
    const v1: A2uiV1ServerMessage = {
      version: A2UI_PROTOCOL_V1,
      createSurface: {
        surfaceId: 'release-config', catalogId: A2UI_V1_BASIC_CATALOG_ID,
        components: [
          { id: 'root', component: 'Column', children: ['env', 'version', 'date', 'preview'] },
          { id: 'env', component: 'ChoicePicker', variant: 'single', value: { '@path': '/form/target~1env' },
            options: [{ label: 'Staging', value: 'staging' }, { label: 'Production', value: 'production' }] },
          { id: 'version', component: 'TextField', label: 'Version', placeholder: '1.2.3', value: { '@path': '/form/version' } },
          { id: 'date', component: 'DateTimeInput', enableDate: true, enableTime: true, value: { '@path': '/form/time' } },
          { id: 'preview', component: 'Button', label: { '@path': '/preview' }, variant: 'primary',
            action: { event: { name: 'preview', context: { version: { '@path': '/form/version' } } } } },
          { id: 'preview:button-label', component: 'Text', text: 'Existing label' },
        ],
        dataModel: { form: { 'target/env': 'staging', version: '', time: '' }, preview: 'Preview' },
      },
    };
    const messages = projectA2uiDataPatchVersion([v1], A2UI_PROTOCOL_V09);
    expect(messages.every(message => A2uiV09ServerMessageSchema.safeParse(message).success)).toBe(true);
    expect(messages[1]).toMatchObject({ updateComponents: { components: [
      { id: 'root' },
      { id: 'env', variant: 'mutuallyExclusive', value: { path: '/form/target~1env' } },
      { id: 'version', value: { path: '/form/version' } },
      { id: 'date', enableDate: true, enableTime: true },
      { id: 'preview', child: 'preview:button-label-1', action: { event: { name: 'preview', context: { version: { path: '/form/version' } } } } },
      { id: 'preview:button-label', text: 'Existing label' },
      { id: 'preview:button-label-1', component: 'Text', text: { path: '/preview' } },
    ] } });
    if (!('updateComponents' in messages[1]!)) throw new Error('Missing projected components');
    expect(messages[1].updateComponents.components[2]).not.toHaveProperty('placeholder');
    expect(messages[1].updateComponents.components[4]).not.toHaveProperty('label');
    expect(messages[2]).toMatchObject({ updateDataModel: { value: { form: { 'target/env': ['staging'] } } } });
    expect(v1.createSurface.dataModel?.form).toEqual({ 'target/env': 'staging', version: '', time: '' });
  });

  it('expands v1.0 createSurface with inline components and dataModel into v0.9 3-message sequence', () => {
    const v1: A2uiV1ServerMessage[] = [
      {
        version: A2UI_PROTOCOL_V1,
        createSurface: {
          surfaceId: 'comparison_1',
          catalogId: A2UI_V1_BASIC_CATALOG_ID,
          components: [
            {
              id: 'root',
              component: 'Column',
              children: ['title', 'name_0', 'status_0', 'inspect_0'],
            },
            {
              id: 'title',
              component: 'Text',
              variant: 'body',
              text: '#### Project comparison',
            },
            {
              id: 'name_0',
              component: 'Text',
              variant: 'body',
              text: '##### Alpha Launch',
            },
            {
              id: 'status_0',
              component: 'Text',
              variant: 'caption',
              text: { '@path': '/project_0/status' },
            },
            {
              id: 'inspect_0',
              component: 'Button',
              child: 'label_0',
              action: {
                event: {
                  name: 'inspectProject',
                  context: {
                    projectId: { '@path': '/project_0/id' },
                    nested: [{ '@path': '/project_0/status' }],
                  },
                },
              },
            },
          ],
          dataModel: {
            selection: 'Select a project',
            project_0: { id: 'proj-1', status: 'active' },
          },
        },
      },
    ];

    const v09 = projectA2uiV1MessagesToV09(v1);
    expect(v09).toHaveLength(3);
    for (const msg of v09) {
      expect(A2uiV09ServerMessageSchema.safeParse(msg).success).toBe(true);
    }

    expect(v09[0]).toEqual({
      version: A2UI_PROTOCOL_V09,
      createSurface: {
        surfaceId: 'comparison_1',
        catalogId: A2UI_V09_BASIC_CATALOG_ID,
      },
    });

    expect(v09[1]).toEqual({
      version: A2UI_PROTOCOL_V09,
      updateComponents: {
        surfaceId: 'comparison_1',
        components: [
          {
            id: 'root',
            component: 'Column',
            children: ['title', 'name_0', 'status_0', 'inspect_0'],
          },
          {
            id: 'title',
            component: 'Text',
            variant: 'h4',
            text: 'Project comparison',
          },
          {
            id: 'name_0',
            component: 'Text',
            variant: 'h5',
            text: 'Alpha Launch',
          },
          {
            id: 'status_0',
            component: 'Text',
            variant: 'caption',
            text: { path: '/project_0/status' },
          },
          {
            id: 'inspect_0',
            component: 'Button',
            child: 'label_0',
            action: {
              event: {
                name: 'inspectProject',
                context: {
                  projectId: { path: '/project_0/id' },
                  nested: [{ path: '/project_0/status' }],
                },
              },
            },
          },
        ],
      },
    });

    expect(v09[2]).toEqual({
      version: A2UI_PROTOCOL_V09,
      updateDataModel: {
        surfaceId: 'comparison_1',
        path: '/',
        value: {
          selection: 'Select a project',
          project_0: { id: 'proj-1', status: 'active' },
        },
      },
    });

    // Verify original v1.0 input was not mutated.
    const origComponents = 'createSurface' in v1[0]! ? v1[0]!.createSurface.components! : [];
    expect(origComponents[1]).toEqual({
      id: 'title',
      component: 'Text',
      variant: 'body',
      text: '#### Project comparison',
    });
    expect(origComponents[3]).toEqual({
      id: 'status_0',
      component: 'Text',
      variant: 'caption',
      text: { '@path': '/project_0/status' },
    });
  });

  it('preserves custom catalog IDs and omits absent inline components or dataModel', () => {
    const v1: A2uiV1ServerMessage[] = [
      {
        version: A2UI_PROTOCOL_V1,
        createSurface: {
          surfaceId: 'xopc_custom_1',
          catalogId: A2UI_XOPC_CATALOG_ID,
        },
      },
      {
        version: A2UI_PROTOCOL_V1,
        updateComponents: {
          surfaceId: 'xopc_custom_1',
          components: [
            { id: 'body_1', component: 'Text', variant: 'body', text: 'Regular body text' },
            { id: 'cap_1', component: 'Text', variant: 'caption', text: '#### Not a body variant' },
          ],
        },
      },
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: {
          surfaceId: 'xopc_custom_1',
          path: '/count',
          value: 42,
        },
      },
      {
        version: A2UI_PROTOCOL_V1,
        deleteSurface: {
          surfaceId: 'xopc_custom_1',
        },
      },
    ];

    const v09 = projectA2uiV1MessagesToV09(v1);
    expect(v09).toEqual([
      {
        version: A2UI_PROTOCOL_V09,
        createSurface: {
          surfaceId: 'xopc_custom_1',
          catalogId: A2UI_XOPC_CATALOG_ID,
        },
      },
      {
        version: A2UI_PROTOCOL_V09,
        updateComponents: {
          surfaceId: 'xopc_custom_1',
          components: [
            { id: 'body_1', component: 'Text', variant: 'body', text: 'Regular body text' },
            { id: 'cap_1', component: 'Text', variant: 'caption', text: '#### Not a body variant' },
          ],
        },
      },
      {
        version: A2UI_PROTOCOL_V09,
        updateDataModel: {
          surfaceId: 'xopc_custom_1',
          path: '/count',
          value: 42,
        },
      },
      {
        version: A2UI_PROTOCOL_V09,
        deleteSurface: {
          surfaceId: 'xopc_custom_1',
        },
      },
    ]);
  });

  it('aligns updateDataModel patches across v1.0 and v0.9 without mutating input', () => {
    const patchesV1: A2uiServerMessage[] = [
      {
        version: A2UI_PROTOCOL_V1,
        updateDataModel: {
          surfaceId: 'surface_1',
          path: '/selection',
          value: { label: 'Alpha', score: 9 },
        },
      },
    ];

    const asV09 = projectA2uiDataPatchVersion(patchesV1, A2UI_PROTOCOL_V09);
    expect(asV09).toEqual([
      {
        version: A2UI_PROTOCOL_V09,
        updateDataModel: {
          surfaceId: 'surface_1',
          path: '/selection',
          value: { label: 'Alpha', score: 9 },
        },
      },
    ]);
    expect(A2uiV09ServerMessageSchema.safeParse(asV09[0]).success).toBe(true);

    const backToV1 = projectA2uiDataPatchVersion(asV09, A2UI_PROTOCOL_V1);
    expect(backToV1).toEqual(patchesV1);
    expect(A2uiV1ServerMessageSchema.safeParse(backToV1[0]).success).toBe(true);
    expect(backToV1[0]).not.toBe(patchesV1[0]);
  });

  it('projects static XopcKeyValue and XopcStepList components into readable v0.9 columns', () => {
    const v1: A2uiV1ServerMessage[] = [
      {
        version: A2UI_PROTOCOL_V1,
        createSurface: {
          surfaceId: 'kv_steps_v09',
          catalogId: A2UI_XOPC_CATALOG_ID,
          components: [
            { id: 'root', component: 'Column', children: ['specs', 'steps'] },
            {
              id: 'specs',
              component: 'XopcKeyValue',
              items: [
                { label: 'Monthly cost', value: '$45 / mo' },
                { label: 'Compute', value: 'Dedicated' },
              ],
            },
            {
              id: 'steps',
              component: 'XopcStepList',
              steps: [
                { label: 'Backup DB', status: 'done' },
                { label: 'Run migration', status: 'running' },
              ],
            },
          ],
        },
      },
    ];

    const v09 = projectA2uiV1MessagesToV09(v1);
    expect(v09.every((msg) => A2uiV09ServerMessageSchema.safeParse(msg).success)).toBe(true);
    const update = v09[1];
    if (!update || !('updateComponents' in update)) throw new Error('Expected updateComponents');
    const byId = new Map(update.updateComponents.components.map((c) => [c.id, c]));
    expect(byId.get('specs')).toMatchObject({ component: 'Column', children: ['specs:kv-0', 'specs:kv-1'] });
    expect(byId.get('specs:kv-0')).toMatchObject({ component: 'Text', text: 'Monthly cost: $45 / mo' });
    expect(byId.get('steps')).toMatchObject({ component: 'Column', children: ['steps:step-0', 'steps:step-1'] });
    expect(byId.get('steps:step-1')).toMatchObject({ component: 'Text', text: '2. Run migration — running' });
  });
});
