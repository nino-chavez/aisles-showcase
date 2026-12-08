<script lang="ts">
	type Props = {
		kind: 'empty' | 'failure' | 'not-found';
		message?: string;
	};

	let { kind, message }: Props = $props();
	const copy = $derived({
		empty: {
			title: 'No layout table has been compiled for this store yet.',
			body: 'When one is compiled and passes rendered validation, its pages appear here.'
		},
		failure: { title: 'Preview unavailable', body: message ?? 'The preview could not be loaded.' },
		'not-found': { title: 'This store is not available to you.', body: '' }
	}[kind]);
</script>

<main id="preview" class:failure={kind !== 'empty'}>
	<h2>{copy.title}</h2>
	{#if copy.body}
		<p>{copy.body}</p>
	{/if}
</main>

<style>
	main {
		display: block;
		max-width: 42.5rem;
		margin: 8vh auto;
		background: var(--paper);
		border-top: 3px solid var(--pine);
		padding: 1.75rem;
	}

	h2 {
		margin: 0;
		font-family: Barlow Condensed, Arial, sans-serif;
		font-size: 2rem;
		line-height: 1;
	}

	p {
		margin: 0.625rem 0 0;
	}

	.failure {
		border-top-color: var(--warn);
	}
</style>
