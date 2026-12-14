import type { z } from 'zod';

import type { ComputerProgramMethod } from './program-runtime.js';
import { modelValidation } from './validation-diagnostics.js';

const argumentShapes = {
  observe: '{visual?: boolean}',
  resolve: '{snapshotId, role, label}',
  batch: '{snapshotId, steps: [{kind: "action", action, target?: {role, label}} or {kind: "observe", expect?, timeoutMs?, visual?}]}. Put target only on a ref or point action that can resolve a control. For a key step use {kind: "action", action: {kind: "pressKeys", keys: ["return"]}}.',
  selectOption: '{snapshotId, ref, label}',
  act: '{snapshotId, action, expect?, visualTransition?}. Put the current element ref or point inside action. Use ui.resolve or a ui.batch target to resolve a control by role and label.',
  waitFor: '{expect, timeoutMs?, fresh?}',
  verify: '{expect, timeoutMs?, fresh?}',
  emitScreenshot: '{snapshotId, region?: {x, y, width, height}, grid?: boolean, ocrBoxes?: boolean}',
  axQuery: '{ref?, role?, labelContains?, valueContains?, onlyActionable?, onlyVisible?, nearPoint?, maxResults?}',
  axBatch: '{steps: [native AX actions]}',
  zoom: '{region: {x, y, width, height}, grid?: boolean}',
  ocr: '{region?: {x, y, width, height}}',
  locate: '{description, region?: {x, y, width, height}}',
  switchWindow: '{targetKey}',
  remember: '{kind: "requirement" or "progress", text}',
} satisfies Record<ComputerProgramMethod, string>;

function argumentIssue(issue: ReturnType<typeof modelValidation>['issues'][number]): string {
  const field = issue.path.map((part, index) => typeof part === 'number' ? `[${part}]` : `${index === 0 ? '' : '.'}${part}`).join('') || 'arguments';
  if (issue.code === 'unrecognized_keys') return `${field} is not supported`;
  if (issue.code === 'invalid_type') return `${field} is missing or has the wrong type`;
  if (issue.code === 'too_small' || issue.code === 'too_big') return `${field} is outside its allowed size or range`;
  return `${field} is invalid for this operation`;
}

export class ComputerProgramArgumentError extends Error {
  constructor(method: ComputerProgramMethod, issue: string) {
    super(`Invalid ui.${method} arguments. ${issue}. Expected ${argumentShapes[method]}`);
  }
}

/** Only input schema issues are presented as planner mistakes. Never include argument values or arbitrary object keys. */
export function parseComputerProgramArguments<Schema extends z.ZodType>(method: ComputerProgramMethod, schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new ComputerProgramArgumentError(method, modelValidation(input, 'schema', result.error).issues.slice(0, 3).map(argumentIssue).join('. '));
}
