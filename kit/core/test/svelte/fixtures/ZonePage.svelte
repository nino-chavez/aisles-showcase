<script lang="ts">
  import type { AislesContextInput } from '../../../src/adapter/sveltekit/context.js';
  import { setAislesContext } from '../../../src/adapter/sveltekit/context.js';
  import Zone from '../../../src/adapter/sveltekit/Zone.svelte';

  let {
    context,
    zoneId = 'home.hero',
  }: {
    context?: AislesContextInput;
    zoneId?: string;
  } = $props();

  if (context) setAislesContext(context);
</script>

<Zone id={zoneId}><section class="hero"><h1>Today</h1></section></Zone>
