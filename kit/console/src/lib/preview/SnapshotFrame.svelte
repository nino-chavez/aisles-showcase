<script lang="ts">
	type Props = {
		title: string;
		src: string;
	};

	const sourceWidth = 1280;
	const sourceHeight = 1100;
	let { title, src }: Props = $props();
	let frame = $state<HTMLDivElement>();
	let scale = $state(1);

	$effect(() => {
		if (!frame || typeof ResizeObserver === 'undefined') return;
		// The frame's height follows the scale, and that can toggle the page's scrollbar and so the width again.
		// Applying the scale on the next frame keeps the observer out of that loop ("ResizeObserver loop completed
		// with undelivered notifications"); an unchanged width is ignored.
		let width = -1;
		let pending = 0;
		const observer = new ResizeObserver(([entry]) => {
			if (entry.contentRect.width === width) return;
			width = entry.contentRect.width;
			cancelAnimationFrame(pending);
			pending = requestAnimationFrame(() => {
				scale = Math.min(1, width / sourceWidth);
			});
		});
		observer.observe(frame);
		return () => {
			cancelAnimationFrame(pending);
			observer.disconnect();
		};
	});
</script>

<div
	class="frame"
	bind:this={frame}
	style={`--scale: ${scale}; --frame-height: ${Math.min(650, sourceHeight * scale)}px`}
>
	<div class="scaled-page">
		<iframe sandbox="" name="preview-frame" {title} {src}></iframe>
	</div>
</div>

<style>
	.frame {
		width: 100%;
		height: var(--frame-height, 650px);
		overflow: hidden;
		border: 1px solid var(--line);
		background: var(--paper);
	}

	.scaled-page {
		width: 1280px;
		transform: scale(var(--scale, 1));
		transform-origin: top left;
	}

	iframe {
		display: block;
		width: 1280px;
		height: 1100px;
		border: 0;
	}
</style>
