import { z } from 'zod';

import { LayoutTableSchema, ZoneTestRunSchema } from '../contracts/layout-table-and-pointer.js';
import {
  OperatorControlContextSchema,
  PublicationControlCommandSchema,
  type ControlResult,
  type OperatorControlContext,
  type PublicationControlCommand,
  type PublicationRecoveryResult,
} from '../contracts/operator-control.js';
import { PublicationReceiptSchema, PublicationReviewSchema, type PublicationReceipt } from '../contracts/publication.js';
import type { RenderedZoneTest } from '../pointer/operations.js';

/** A completed authority read refused the actor; distinct from an unreadable database. */
export class PublicationActorRefusedError extends Error {
  constructor() { super('publication actor refused'); this.name = 'PublicationActorRefusedError'; }
}

const RenderedZoneTestSchema = z.object({
  testId: z.string(),
  definitionHash: z.string(),
  armHashes: ZoneTestRunSchema.shape.armHashes,
}).strict();

/** Internal proof assembled only after Core has checked SQL authority and exact R2 evidence. */
export const PublicationAdmissionSchema = z.object({
  schemaVersion: z.literal(1),
  command: PublicationControlCommandSchema,
  actor: OperatorControlContextSchema,
  review: PublicationReviewSchema,
  table: LayoutTableSchema,
  renderedZoneTests: z.array(RenderedZoneTestSchema),
}).strict();
export type PublicationAdmission = z.infer<typeof PublicationAdmissionSchema>;

export type PublicationReservation =
  | { ok: true; state: 'reserved'; publicationId: string }
  | { ok: true; state: 'applied'; publicationId: string; receipt: PublicationReceipt; result: ControlResult }
  | Extract<ControlResult, { ok: false }>;

export type PublicationZoneTestEvidence = { ok: true; evidence: RenderedZoneTest[] } | { ok: false; reason: 'missing' | 'invalid' };

export interface PublicationPointerObject {
  readPublicationResult(actor: OperatorControlContext, command: PublicationControlCommand): Promise<ControlResult | null>;
  readPublicationReceipt(publicationId: string): Promise<PublicationReceipt | null>;
  /** Immutable arm proof saved with an applied publication receipt; distinguishes corruption from a missing read. */
  readPublishedZoneTestEvidence(publicationId: string): Promise<PublicationZoneTestEvidence>;
  readControlState(): Promise<import('../contracts/operator-control.js').ControlState>;
  readPublicationRecovery(actor: OperatorControlContext, command: PublicationControlCommand): Promise<PublicationRecoveryResult>;
  /** Records an exact-command terminal refusal before any publication storage attempt. */
  recordPreflightPublicationRefusal(
    actor: OperatorControlContext,
    command: PublicationControlCommand,
    reason: Extract<ControlResult, { ok: false }>['reason'],
  ): Promise<ControlResult | null>;
  reservePublication(admission: PublicationAdmission): Promise<PublicationReservation>;
  /** This durable phase is written before the first R2 write attempt. */
  markPublicationStorageAttempt(actor: OperatorControlContext, command: PublicationControlCommand): Promise<void>;
  markPublicationSaved(actor: OperatorControlContext, command: PublicationControlCommand): Promise<PublicationRecoveryResult>;
  completePublication(actor: OperatorControlContext, command: PublicationControlCommand): Promise<ControlResult>;
  refusePublication(
    actor: OperatorControlContext,
    command: PublicationControlCommand,
    reason: Extract<ControlResult, { ok: false }>['reason'],
  ): Promise<Extract<ControlResult, { ok: false }>>;
}

export function parsePublicationReceipt(value: unknown): PublicationReceipt | null {
  const parsed = PublicationReceiptSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
