import { z } from 'zod';

import { ZoneTestRunSchema } from './layout-table-and-pointer.js';
import { ZoneTestResultSchema } from './zone-test-lifecycle.js';
import type { OperatorControlContext } from './operator-control.js';

export const ZONE_TEST_RUN_READ_MAX_BYTES = 65_536;

const PathSafeIdentifierSchema = z.string()
  .min(1)
  .max(128)
  .refine((value) => value.trim() === value, 'identifier must not have surrounding whitespace')
  .refine((value) => !['.', '..', '__proto__', 'prototype', 'constructor'].includes(value), 'reserved identifier')
  .refine((value) => !/[\\/\u0000-\u001f\u007f]/.test(value), 'identifier must be path-safe');

export const ZoneTestRunReadRequestSchema = z.object({
  runId: PathSafeIdentifierSchema,
}).strict();
export type ZoneTestRunReadRequest = z.infer<typeof ZoneTestRunReadRequestSchema>;

const ZoneTestRunReadSuccessSchema = z.object({
  ok: z.literal(true),
  clientId: PathSafeIdentifierSchema,
  run: ZoneTestRunSchema,
  result: z.union([
    z.object({ state: z.literal('unavailable'), reason: z.literal('result_service_unavailable') }).strict(),
    z.object({ state: z.literal('stored'), value: ZoneTestResultSchema }).strict(),
  ]),
}).strict();

const ZoneTestRunReadFailureSchema = z.object({
  ok: z.literal(false),
  reason: z.enum(['forbidden', 'not_found', 'unavailable', 'invalid_request']),
}).strict();

export const ZoneTestRunReadResultSchema = z.union([
  ZoneTestRunReadSuccessSchema,
  ZoneTestRunReadFailureSchema,
]).superRefine((value, ctx) => {
  if (value.ok && value.run.clientId !== value.clientId) {
    ctx.addIssue({
      code: 'custom',
      path: ['run', 'clientId'],
      message: 'run client must match result client',
    });
  }
  if (value.ok && value.result.state === 'stored'
    && (value.result.value.clientId !== value.clientId || value.result.value.run.runId !== value.run.runId
      || value.result.value.run.clientId !== value.clientId)) {
    ctx.addIssue({ code: 'custom', path: ['result'], message: 'stored result must exactly match returned run identity' });
  }
});
export type ZoneTestRunReadResult = z.infer<typeof ZoneTestRunReadResultSchema>;

export const ZoneTestReadClientIdSchema = PathSafeIdentifierSchema;

export interface OperatorZoneTestReadBinding {
  readZoneTestRun(context: OperatorControlContext, request: ZoneTestRunReadRequest): Promise<ZoneTestRunReadResult>;
}
