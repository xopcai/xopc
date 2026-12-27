import { describe, expect, it } from 'vitest';
import {
  isValidSpaceCollaboratorEmail,
  normalizeSpaceRemixBlueprintUrl,
} from '../entry/src/main/ets/common/spaceShareModels.ets';

describe('HarmonyOS Space share URL normalization', () => {
  it('normalizes standard, subpath, and bare *.xopc.space links', () => {
    expect(normalizeSpaceRemixBlueprintUrl('https://tokyo-trip.xopc.space'))
      .toBe('https://tokyo-trip.xopc.space/__space_api__/blueprint');
    expect(normalizeSpaceRemixBlueprintUrl('https://tokyo-trip.xopc.space/overview?tab=1'))
      .toBe('https://tokyo-trip.xopc.space/__space_api__/blueprint');
    expect(normalizeSpaceRemixBlueprintUrl('tokyo-trip.xopc.space'))
      .toBe('https://tokyo-trip.xopc.space/__space_api__/blueprint');
    expect(normalizeSpaceRemixBlueprintUrl('https://TOKYO-TRIP.XOPC.SPACE/__space_api__/blueprint'))
      .toBe('https://tokyo-trip.xopc.space/__space_api__/blueprint');
  });

  it('unwraps only Remix import wrapper links', () => {
    const hashUrl = 'https://app.xopc.ai/#/spaces/import?url=https%3A%2F%2Fbudget.xopc.space%2F__space_api__%2Fblueprint&title=Budget';
    expect(normalizeSpaceRemixBlueprintUrl(hashUrl))
      .toBe('https://budget.xopc.space/__space_api__/blueprint');

    const pathUrl = 'https://app.xopc.ai/spaces/import?url=https%3A%2F%2Fplanner.xopc.space';
    expect(normalizeSpaceRemixBlueprintUrl(pathUrl))
      .toBe('https://planner.xopc.space/__space_api__/blueprint');

    const deepLink = 'xopc://spaces/import?url=https%3A%2F%2Fhabits.xopc.space';
    expect(normalizeSpaceRemixBlueprintUrl(deepLink))
      .toBe('https://habits.xopc.space/__space_api__/blueprint');

    expect(normalizeSpaceRemixBlueprintUrl('https://tokyo.xopc.space/?url=https%3A%2F%2Fevil.example'))
      .toBe('https://tokyo.xopc.space/__space_api__/blueprint');
  });

  it('rejects empty, non-HTTPS, userinfo, and untrusted hosts', () => {
    expect(() => normalizeSpaceRemixBlueprintUrl('   ')).toThrow();
    expect(() => normalizeSpaceRemixBlueprintUrl('http://tokyo-trip.xopc.space')).toThrow();
    expect(() => normalizeSpaceRemixBlueprintUrl('https://evil.com@tokyo-trip.xopc.space')).toThrow();
    expect(() => normalizeSpaceRemixBlueprintUrl('https://user:pass@tokyo-trip.xopc.space')).toThrow();
    expect(() => normalizeSpaceRemixBlueprintUrl('https://evil.example.com/__space_api__/blueprint')).toThrow();
    expect(() => normalizeSpaceRemixBlueprintUrl('https://fake-xopc.space')).toThrow();
  });

  it('validates collaborator email addresses', () => {
    expect(isValidSpaceCollaboratorEmail('alice+work@example.com')).toBe(true);
    expect(isValidSpaceCollaboratorEmail('bob@sub.company.co')).toBe(true);
    expect(isValidSpaceCollaboratorEmail('')).toBe(false);
    expect(isValidSpaceCollaboratorEmail('not-an-email')).toBe(false);
    expect(isValidSpaceCollaboratorEmail('alice@localhost')).toBe(false);
    expect(isValidSpaceCollaboratorEmail('alice @example.com')).toBe(false);
  });
});
