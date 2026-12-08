import type { PageManifest } from '../contracts/page-manifest.js';

export type RenderSetEntry =
  | { kind: 'page'; pageTypeId: string }
  | { kind: 'fixed-chrome'; mount: 'header' | 'footer'; componentId: string }
  | { kind: 'fixed-scaffold'; pageTypeId: string; componentId: string }
  | { kind: 'conditional-region'; pageTypeId: string; regionId: string; branch: 'gt' | 'eq'; componentId: string };

// 04-contracts.md §1 makes these fixed layouts a pre-publish render obligation.
// Rendering itself belongs to the host, so this compiler only enumerates it.
export function enumerateRenderSet(manifest: PageManifest): RenderSetEntry[] {
  const entries: RenderSetEntry[] = manifest.pageTypes.map(({ id }) => ({ kind: 'page', pageTypeId: id }));
  if (manifest.fixedChrome) {
    entries.push(
      { kind: 'fixed-chrome', mount: 'header', componentId: manifest.fixedChrome.header.component },
      { kind: 'fixed-chrome', mount: 'footer', componentId: manifest.fixedChrome.footer.component },
    );
  }
  for (const pageType of manifest.pageTypes) {
    if (pageType.fixedScaffold) {
      entries.push({ kind: 'fixed-scaffold', pageTypeId: pageType.id, componentId: pageType.fixedScaffold.component });
    }
    for (const region of pageType.conditionalRegions ?? []) {
      for (const branch of region.branches) {
        entries.push({
          kind: 'conditional-region',
          pageTypeId: pageType.id,
          regionId: region.id,
          branch: branch.when.op,
          componentId: branch.region.component,
        });
      }
    }
  }
  return entries;
}
