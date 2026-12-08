export interface ReplayGuard {
  claim(clientId: string, requestId: string, expiresAt: number): Promise<boolean>;
}

export class InMemoryReplayGuard implements ReplayGuard {
  readonly #claims = new Map<string, Map<string, number>>();

  constructor(private readonly now: () => number = Date.now) {}

  async claim(clientId: string, requestId: string, expiresAt: number): Promise<boolean> {
    this.dropExpired(this.now());

    const clientClaims = this.#claims.get(clientId);
    if (clientClaims?.has(requestId)) return false;

    (clientClaims ?? this.createClientClaims(clientId)).set(requestId, expiresAt);
    return true;
  }

  private createClientClaims(clientId: string): Map<string, number> {
    const clientClaims = new Map<string, number>();
    this.#claims.set(clientId, clientClaims);
    return clientClaims;
  }

  private dropExpired(now: number): void {
    for (const [clientId, clientClaims] of this.#claims) {
      for (const [requestId, expiresAt] of clientClaims) {
        if (expiresAt <= now) clientClaims.delete(requestId);
      }
      if (clientClaims.size === 0) this.#claims.delete(clientId);
    }
  }
}
