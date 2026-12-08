<script lang="ts">
	import type { RecentSession, RecentSessionsLoad, SessionWindow } from './types';
	import { SESSION_WINDOWS } from './types';
	import { certaintyBand, humanizeId, landingOutcomeWords } from './words';

	type Props = {
		sessions: RecentSessionsLoad;
		clientId: string;
	};

	let { sessions, clientId }: Props = $props();

	const dateTime = new Intl.DateTimeFormat(undefined, {
		dateStyle: 'medium',
		timeStyle: 'short'
	});

	function startedAt(row: RecentSession): string {
		const date = new Date(row.startedAt);
		return Number.isNaN(date.getTime()) ? 'Time unavailable' : dateTime.format(date);
	}

	function landing(row: RecentSession): string {
		if (row.landingState !== null && row.certainty !== null) {
			return `${humanizeId(row.landingState)}, ${certaintyBand(row.certainty)} (${row.certainty.toFixed(2)})`;
		}
		if (row.landingOutcome !== null) return `Not classified — ${landingOutcomeWords(row.landingOutcome)}`;
		return row.classified ? 'Not classified — no usable result' : 'No classification ran';
	}

	function group(row: RecentSession): string {
		if (row.group === 'kit') return 'Kit group';
		if (row.group === 'control') return 'Control group';
		return 'Group unavailable';
	}
</script>

<svelte:head>
	<title>Sessions | Aisles</title>
</svelte:head>

<a class="skip" href="#sessions">Skip to sessions</a>
<div class="shell">
	<header>
		<p class="eyebrow">Aisles / Sessions</p>
		<h1>Sessions</h1>
		<p class="subhead">Open a visit to see its landing decision and each page it rendered.</p>
	</header>

	{#if sessions.kind === 'ready'}
		<nav class="window" aria-label="Session window">
			<span>Started in the last</span>
			{#each Object.entries(SESSION_WINDOWS) as [value, choice]}
				<a href={`?since=${value}`} aria-current={sessions.window === value ? 'page' : undefined}>
					{choice.label}
				</a>
			{/each}
		</nav>

		<main id="sessions">
			{#if sessions.rows.length === 0}
				<section class="message" aria-labelledby="empty-heading">
					<h2 id="empty-heading">No sessions in this window</h2>
					<p>Choose a longer window to look further back.</p>
				</section>
			{:else}
				<div class="table-wrap">
					<table>
						<thead>
							<tr>
								<th scope="col">Started</th>
								<th scope="col">Group</th>
								<th scope="col">Landing</th>
								<th scope="col">Page views</th>
								<th scope="col"><span class="visually-hidden">Trace</span></th>
							</tr>
						</thead>
						<tbody>
							{#each sessions.rows as row}
								<tr>
									<td><time datetime={row.startedAt}>{startedAt(row)}</time></td>
									<td>
										{group(row)}
										{#if row.traffic === 'simulated'}<span class="badge">Simulated</span>{/if}{#if row.traffic === 'synthetic'}<span class="badge">Synthetic</span>{/if}
									</td>
									<td>{landing(row)}</td>
									<td>{row.pageViews}</td>
									<td><a class="trace" href={`/stores/${clientId}/sessions/${encodeURIComponent(row.sessionId)}`}>Open trace</a></td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</main>
	{:else if sessions.kind === 'failure'}
		<section class="message" aria-labelledby="failure-heading">
			<h2 id="failure-heading">Sessions are unavailable</h2>
			<p>{sessions.message}</p>
		</section>
	{:else}
		<section class="message" aria-labelledby="missing-heading">
			<h2 id="missing-heading">Store not available</h2>
			<p>This store is not available to you.</p>
		</section>
	{/if}
</div>

<style>
	:global(:root) {
		--ground: #f4f5f7;
		--paper: #fff;
		--ink: #1a1f25;
		--muted: #59626d;
		--line: #e1e4e9;
		--pine: #176b4f;
	}

	:global(*) { box-sizing: border-box; }
	:global(body) {
		margin: 0;
		background: var(--ground);
		color: var(--ink);
		font: 1rem/1.45 Barlow, Arial, sans-serif;
	}

	.skip { position: absolute; left: -62.4375rem; }
	.skip:focus { left: 1rem; top: 1rem; background: white; padding: 0.5rem; }
	.shell { max-width: 90rem; margin: auto; padding: 1.375rem 1.75rem; }
	header { border-bottom: 1px solid var(--line); padding-bottom: 0.875rem; }
	p, h1, h2 { margin: 0; }
	.eyebrow {
		color: var(--pine);
		font: 600 0.75rem/1 Barlow Condensed, Arial, sans-serif;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	h1, h2 { font-family: Barlow Condensed, Arial, sans-serif; line-height: 1; }
	h1 { margin-top: 0.25rem; font-size: 2rem; }
	h2 { font-size: 1.5rem; }
	.subhead { margin-top: 0.3125rem; color: var(--muted); }
	.window { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; padding: 1rem 0; }
	.window span { color: var(--muted); margin-right: 0.25rem; }
	.window a, .trace {
		color: var(--pine);
		font-weight: 600;
		text-decoration-thickness: 0.08em;
		text-underline-offset: 0.16em;
	}
	.window a { border: 1px solid var(--line); background: var(--paper); padding: 0.35rem 0.65rem; text-decoration: none; }
	.window a[aria-current='page'] { border-color: var(--pine); box-shadow: inset 0 -0.18rem var(--pine); }
	.table-wrap { overflow-x: auto; background: var(--paper); border: 1px solid var(--line); }
	table { width: 100%; border-collapse: collapse; min-width: 46rem; }
	th, td { padding: 0.8rem 0.9rem; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
	th { color: var(--muted); font: 600 0.76rem/1 Barlow Condensed, Arial, sans-serif; letter-spacing: 0.06em; text-transform: uppercase; }
	tbody tr:last-child td { border-bottom: 0; }
	td:nth-child(1), td:nth-child(4), td:nth-child(5) { white-space: nowrap; }
	.badge { display: inline-block; margin-left: 0.45rem; border: 1px solid var(--pine); color: var(--pine); padding: 0.05rem 0.35rem; font: 600 0.7rem/1.4 Barlow Condensed, Arial, sans-serif; letter-spacing: 0.04em; text-transform: uppercase; }
	.message { margin-top: 1rem; max-width: 42rem; border: 1px solid var(--line); background: var(--paper); padding: 1rem; }
	.message p { margin-top: 0.35rem; color: var(--muted); }
	.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

	@media (max-width: 40rem) {
		.shell { padding: 1rem; }
		.window span { flex-basis: 100%; }
	}
</style>

