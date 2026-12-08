import { LayoutTableSchema, PointerSchema, type LayoutTable } from '../contracts/layout-table-and-pointer.js';
import { signEdgeRequest } from '../edge/auth.js';
import type { AdapterPointer } from './pointer-holder.js';

export interface EdgeReaderOptions {
  kitEdgeUrl: string;
  credential: { keyId: string; secretRef: string };
  clock: { now(): number };
  resolveSigningSecret(ref: string): Promise<string>;
  edgeFetch(request: Request): Promise<Response>;
}

export interface EdgeReader {
  fetchPointer(signal: AbortSignal): Promise<AdapterPointer>;
  fetchTable(tableVersion: string, signal?: AbortSignal): Promise<LayoutTable>;
}

export function createEdgeReader(options: EdgeReaderOptions): EdgeReader {
  const read = async (path: string, signal?: AbortSignal): Promise<unknown> => {
    const secret = await options.resolveSigningSecret(options.credential.secretRef);
    const headers = await signEdgeRequest({
      method: 'GET', path, created: Math.floor(options.clock.now() / 1_000), body: '',
      keyId: options.credential.keyId, secret,
    });
    const response = await options.edgeFetch(new Request(new URL(path, options.kitEdgeUrl), {
      method: 'GET', headers, signal,
    }));
    if (!response.ok) throw new Error(`edge table read failed: ${response.status}`);
    return response.json();
  };

  return {
    async fetchPointer(signal) {
      return PointerSchema.parse(await read('/tables/pointer', signal));
    },
    async fetchTable(tableVersion, signal) {
      return LayoutTableSchema.parse(await read(`/tables/${encodeURIComponent(tableVersion)}`, signal));
    },
  };
}
