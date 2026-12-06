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
});
