import type { Traffic } from '../contracts/events.js';

export interface StoredSessionResult {
  state: string;
  certainty: number;
  probabilities: Record<string, number>;
  configVersion: string;
  provider: { id: string; version: string };
  traffic: Traffic;
  classifiedAt: number;
}

export interface StoredClassificationFailure {
  classificationFailed: true;
  failedAt: number;
}

export type StoredSessionOutcome = StoredSessionResult | StoredClassificationFailure;

export type ClaimedSessionRead =
  | { replayed: true }
  | { replayed: false; result: StoredSessionOutcome | null };

export type ClaimedSessionSnapshot =
  | { replayed: true }
  | { replayed: false; snapshot: StoredSessionSnapshot };

export interface StoredSessionSnapshot {
  landing: StoredSessionOutcome | null;
  current: StoredSessionOutcome | null;
  landingSignals: { id: string; value: string }[];
  facts: PageFact[];
  factCount: number;
  lastBands: { id: string; value: string }[];
  lastReclassificationFactCount: number;
  reclassificationCount: number;
  group: 'kit' | 'control' | null;
  traffic: Traffic | null;
}

export interface ReclassificationInput {
  claimToken: string;
  landingSignals: { id: string; value: string }[];
  current: StoredSessionResult;
  group: 'kit' | 'control';
  traffic: Traffic;
}

export function isStoredClassificationFailure(
  outcome: StoredSessionOutcome,
): outcome is StoredClassificationFailure {
  return 'classificationFailed' in outcome && outcome.classificationFailed === true;
}

export interface SessionStateStub {
  claimLanding(): boolean | Promise<boolean>;
  store(result: StoredSessionResult, context?: {
    landingSignals: { id: string; value: string }[];
    group: 'kit' | 'control';
    traffic: Traffic;
  }): void | Promise<void>;
  storeFailed(failedAt: number): void | Promise<void>;
  read(): StoredSessionOutcome | null | Promise<StoredSessionOutcome | null>;
  claimAndRead(requestId: string, expiresAt: number): ClaimedSessionRead | Promise<ClaimedSessionRead>;
  claimAndReadSnapshot(requestId: string, expiresAt: number): ClaimedSessionSnapshot | Promise<ClaimedSessionSnapshot>;
  readSnapshot(): StoredSessionSnapshot | Promise<StoredSessionSnapshot>;
  appendFact(fact: PageFact): StoredSessionSnapshot | Promise<StoredSessionSnapshot>;
  beginReclassification(bands: { id: string; value: string }[]): ReclassificationInput | null | Promise<ReclassificationInput | null>;
  completeReclassification(result: StoredSessionResult, claimToken: string): void | Promise<void>;
}

export interface SessionStateNamespace {
  getByName(name: string): SessionStateStub;
}
import type { PageFact } from '../signals/in-session.js';
