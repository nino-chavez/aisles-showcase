<script lang="ts">
	import '../kibble-reference.css';
	type RoutineEntry = { title: string; body: string; categories: string[] };
	let { eyebrow, title, entries }: { eyebrow: string; title: string; entries: RoutineEntry[] } = $props();
	const hrefs = ['/category/dog-food', '/category/wellness', '/category/gear', '/category/gear'];
</script>

<section id="aisles-zone-routine-entry" class="kc-reference-section kc-reference-section--muted" aria-labelledby="routine-entry-heading">
	<div class="kc-reference-container">
		<p class="kc-reference-eyebrow">{eyebrow}</p><h2 id="routine-entry-heading">{title}</h2>
		<div class="kc-reference-visual-grid">{#each entries as entry, index (entry.title)}<a class="kc-reference-visual-card" href={hrefs[index] ?? '/'}><div class="kc-reference-visual-card__body"><p class="kc-reference-eyebrow">{String(index + 1).padStart(2, '0')}</p><h3>{entry.title}</h3><span>{entry.body}</span><span class="kc-reference-visual-card__cue" aria-hidden="true">→</span></div></a>{/each}</div>
	</div>
</section>
