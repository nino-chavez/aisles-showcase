<script lang="ts">
	import './kettlewick-editorial-pantry.css';
	import type { KettlewickCategory } from '../catalog.js';
	let { categories, bagCount = 0 }: { categories: KettlewickCategory[]; bagCount?: number } = $props();
</script>
<header class="kw kw-header"><div class="kw-shell kw-header__row"><nav class="kw-nav" aria-label="Shop categories">{#each categories as category}<a href={`/category/${category.slug}`}>{category.name}</a>{/each}</nav><a class="kw-wordmark" href="/" aria-label="Kettlewick home">Kettle<span>·</span>wick</a><nav class="kw-account" aria-label="Account and bag"><a href="/search">Search</a><a href="/bag">Bag ({bagCount})</a></nav></div><nav class="kw-nav kw-nav--mobile" aria-label="Mobile category navigation">{#each categories as category}<a href={`/category/${category.slug}`}>{category.name}</a>{/each}</nav></header>
