<script lang="ts">
  import type { Snippet } from 'svelte';

  import { getAislesContext } from './context.js';
  import { selectZone } from './selection.js';

  // children is today's markup; a zone whose manifest default is 'none' has none, and is written <Zone id="..." />.
  let { id, children }: { id: string; children?: Snippet } = $props();
  const context = getAislesContext();
  const selection = selectZone(context, id);
  context?.report.record(selection.zoneId, selection.fact);

  // A candidate that throws while rendering falls back to today's markup (03, step 10), and the report must then
  // say so (step 11 reports facts true of the stored bytes). Svelte runs a boundary's `failed` snippet on the client,
  // and on the server only when render() is given transformError (Svelte 5.51+); SvelteKit does not pass it yet
  // (checked 2026-09-27), so on a SvelteKit server a throwing candidate still fails the page. See 04, wrapper rule.
  function recordRenderError(): string {
    if (selection.kind === 'candidate') context?.report.record(selection.zoneId, selection.renderErrorFact);
    return '';
  }
</script>

{#if selection.kind === 'candidate'}
  {@const Candidate = selection.component}
  <svelte:boundary>
    <Candidate {...selection.props} />
    {#snippet failed()}{recordRenderError()}{@render children?.()}{/snippet}
  </svelte:boundary>
{:else}
  {@render children?.()}
{/if}
