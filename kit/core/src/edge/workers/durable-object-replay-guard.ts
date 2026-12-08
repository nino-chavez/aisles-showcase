import type { ReplayGuard } from '../replay.js';
import type { ReplayGuardObject } from './replay-guard-object.js';

export class DurableObjectReplayGuard implements ReplayGuard {
  constructor(
    private readonly namespace: DurableObjectNamespace<ReplayGuardObject>,
  ) {}

  claim(clientId: string, requestId: string, expiresAt: number): Promise<boolean> {
    return this.namespace.getByName(clientId).claim(requestId, expiresAt);
  }
}
