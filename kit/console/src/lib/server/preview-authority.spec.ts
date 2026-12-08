import { describe, expect, it, vi } from 'vitest';
import { resolveOperatorAuthority } from './operator-authority';
import { load as preview } from '../../routes/stores/[clientId]/preview/+page.server';
import { load as render } from '../../routes/stores/[clientId]/renders/[jobId]/+page.server';
vi.mock('./operator-authority', () => ({ resolveOperatorAuthority: vi.fn() }));

describe('preview page access failures', () => {
  it.each([['unauthorized', 401], ['unavailable', 503], ['invalid-response', 503], ['refused', 403]] as const)('maps %s to %s in both loaders', async (code, status) => {
    vi.mocked(resolveOperatorAuthority).mockResolvedValue({ ok: false, code, reason: 'synthetic access failure' });
    const event = { locals: { supabase: {} }, params: { clientId: 'synthetic', jobId: 'synthetic' }, platform: { env: {} }, url: new URL('https://console.example/') };
    await expect(preview(event as unknown as Parameters<typeof preview>[0])).rejects.toMatchObject({ status });
    await expect(render(event as unknown as Parameters<typeof render>[0])).rejects.toMatchObject({ status });
  });
});
