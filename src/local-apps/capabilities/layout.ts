import { z } from 'zod';

import {
  SpacesLayoutPatchSchema,
  SpacesLayoutSchema,
} from '@xopcai/gateway-contract';

import {
  defineAtomicCapability,
  defineReadCapability,
  type CapabilityDispatcher,
} from '../../capabilities/runtime/dispatcher.js';
import type { LocalAppService } from '../service.js';

const InstalledSpaceSummarySchema = z.strictObject({
  id: z.string().min(1),
  extensionId: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  installationState: z.string().min(1),
});

const LayoutGetOutputSchema = z.strictObject({
  layout: SpacesLayoutSchema,
  installedSpaces: z.array(InstalledSpaceSummarySchema),
});

const LayoutPatchInputSchema = SpacesLayoutPatchSchema.extend({
  resetMobile: z.boolean().optional(),
});

const LayoutPatchOutputSchema = z.strictObject({
  layout: SpacesLayoutSchema,
});

export function registerLocalAppLayoutCapabilities(
  dispatcher: CapabilityDispatcher,
  getLocalApps: () => LocalAppService,
): void {
  dispatcher.register(defineReadCapability({
    id: 'xopc.local_apps.layout_get',
    majorVersion: 1,
    effect: 'read',
    description: 'Read desktop sidebar pins, mobile bottom bar pins (max 2 custom apps), replaced native mobile tabs, visibility schedules, and installed spaces.',
    surfaces: ['agent', 'extension', 'http'],
    scopes: ['workspace.read'],
    input: z.strictObject({}),
    output: LayoutGetOutputSchema,
    execute() {
      const service = getLocalApps();
      const layout = service.layout.getLayout();
      const installedSpaces = service.list()
        .filter((app) => app.enabled && app.installationState === 'installed')
        .map((app) => ({
          id: app.id,
          extensionId: app.extensionId,
          name: app.name,
          enabled: app.enabled,
          installationState: app.installationState,
        }));
      return { layout, installedSpaces };
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.local_apps.layout_patch',
    majorVersion: 1,
    effect: 'local-write',
    description: 'Update mobile bottom bar pins (slots 0..1), replaced native mobile tabs (library|notes|workbench|conversations), desktop pins, or schedules, and broadcast the update to connected devices.',
    surfaces: ['agent', 'extension', 'http'],
    scopes: ['workspace.write'],
    input: LayoutPatchInputSchema,
    output: LayoutPatchOutputSchema,
    execute(input) {
      const service = getLocalApps();
      const { resetMobile, ...patch } = input;
      const effectivePatch = resetMobile
        ? { ...patch, mobilePins: [], replacedMobileTabs: [], mobileTabOrder: [] }
        : patch;
      const layout = service.patchSpacesLayout(effectivePatch);
      return { layout };
    },
  }));
}
