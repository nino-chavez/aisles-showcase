<script lang="ts">
 import {getContext} from 'svelte';
 import PublicationHistory from '$lib/workflows/PublicationHistory.svelte';
 import type {StoreContext} from '$lib/server/store-context';
 import type {PageData} from './$types';
 let {data}:{data:PageData}=$props();
 const source=getContext<(()=>StoreContext)|undefined>('aisles-store-context');
 let context=$derived(source?.()??data.context as StoreContext);
</script>
<svelte:head><title>Versions · Aisles</title></svelte:head>
<main><p class="eyebrow">Versions</p><h1>Publication history</h1><p>The current live version is {context.controls.status==='available'?context.controls.pointer.tableVersion:'unavailable'}.</p>
 <PublicationHistory clientId={context.store.clientId} snapshotId={context.controls.status==='available'?context.controls.pointer.snapshotId:null} canRestore={context.store.role!=='merchant'}/>
</main>
<style>main{max-width:62rem;margin:auto;padding:2.5rem 1.25rem;overflow-wrap:anywhere}h1{font-family:'Barlow Condensed',Arial,sans-serif;font-size:clamp(2.7rem,6vw,4.5rem);line-height:.95;margin:.2rem 0 1rem}.eyebrow{color:#53635e;font-size:.78rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase}p{line-height:1.5}@media(max-width:600px){h1{font-size:1.875rem;line-height:1.08;overflow-wrap:normal}}
</style>
