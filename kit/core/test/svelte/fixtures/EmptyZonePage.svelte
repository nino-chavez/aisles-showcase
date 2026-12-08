<script lang="ts">
  import type { AislesContextInput } from '../../../src/adapter/sveltekit/context.js';
  import { setAislesContext } from '../../../src/adapter/sveltekit/context.js';
  import Zone from '../../../src/adapter/sveltekit/Zone.svelte';

  let { context }: { context?: AislesContextInput } = $props();

  if (context) setAislesContext(context);
</script>

<Zone id="home.hero" />
