<script lang="ts">
	import type { ReadyPreview } from './preview-view';
	import { formatBuildDate } from './build-facts';

	type Props = {
		preview: ReadyPreview;
	};

	let { preview }: Props = $props();
	const statusLabel = (status: ReadyPreview['status']) => ({
		live: 'Live',
		published: 'Published table',
		draft: 'Draft',
		rendered: 'Saved render; publication not confirmed'
	})[status];
</script>

<section class="facts">
	<h2>Build facts</h2>
	<dl>
		<div>
			<dt>Table version</dt>
			<dd>{preview.table.tableVersion}</dd>
		</div>
		<div>
			<dt>Status</dt>
			<dd>{statusLabel(preview.status)}</dd>
		</div>
		<div>
			<dt>Rendered validation</dt>
			<dd>{formatBuildDate(preview.renderRequestId ? preview.index.renderedAt : preview.table.validation.rendered?.passedAt)}</dd>
		</div>
		<div>
			<dt>Rendered at</dt>
			<dd>{formatBuildDate(preview.index.renderedAt)}</dd>
		</div>
		<div>
			<dt>Model</dt>
			<dd>{preview.table.builtFrom.provider.version}</dd>
		</div>
	</dl>
</section>

<style>
	.facts {
		margin-top: 1rem;
		border-top: 1px solid var(--line);
		padding-top: 0.75rem;
	}

	h2 {
		margin: 0;
		font-family: Barlow Condensed, Arial, sans-serif;
		font-size: 1.5rem;
		line-height: 1;
	}

	dl {
		display: flex;
		flex-wrap: wrap;
		gap: 0.625rem 1.75rem;
		margin: 0.75rem 0 0;
	}

	dl div {
		display: flex;
		gap: 0.3125rem;
		font-size: 0.86rem;
	}

	dt {
		color: var(--muted);
	}

	dd {
		margin: 0;
	}
</style>
