export interface R2PutOptionsLike {
  onlyIf?: Headers;
  httpMetadata?: {
    contentType?: string;
  };
}

export interface R2ObjectBodyLike {
  text(): Promise<string>;
}

export interface R2BucketLike {
  put(key: string, body: string, options?: R2PutOptionsLike): Promise<object | null>;
  get(key: string): Promise<R2ObjectBodyLike | null>;
}

export function createMemoryBucket(): R2BucketLike {
  const objects = new Map<string, string>();

  return {
    async put(key, body, options) {
      if (options?.onlyIf?.get('If-None-Match') === '*' && objects.has(key)) {
        return null;
      }
      objects.set(key, body);
      return { key };
    },
    async get(key) {
      const body = objects.get(key);
      return body === undefined ? null : { text: async () => body };
    },
  };
}
