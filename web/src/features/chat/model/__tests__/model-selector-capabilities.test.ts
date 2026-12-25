// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { buildPickerModels } from '../model-selector.utils';
import type { ConfiguredModel } from '@/features/chat/api/registry-api';

const models: ConfiguredModel[] = [
  { id: 'xopc-cloud/advanced', name: 'Advanced', provider: 'xopc-cloud', vision: true },
  { id: 'custom/text', name: 'Text', provider: 'custom', vision: false },
];

it('filters vision models while keeping all configured models for ordinary choices', () => {
  expect(buildPickerModels(models, undefined, '').map(m => m.id)).toEqual(['xopc-cloud/advanced', 'custom/text']);
  expect(buildPickerModels(models, 'vision', '').map(m => m.id)).toEqual(['xopc-cloud/advanced']);
});
