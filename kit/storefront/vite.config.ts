import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';

const renderedValidationCommand = Boolean(process.env.VALIDATE_TABLE || process.env.VALIDATE_OUT);

export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) => filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter()
		})
	],
	// Local previews of each brand: the browser maps <brand>.signalx.studio to this machine, and the brand resolver
	// reads the Host header (src/lib/brands/registry.server.ts). Dev server only; production is Cloudflare's.
	server: { allowedHosts: ['.signalx.studio'] },
	test: {
		expect: { requireAssertions: true },
		environment: 'node',
		include: renderedValidationCommand
			? ['src/lib/validation/validate.run.ts']
			: ['src/**/*.{test,spec}.{js,ts}', 'simulator/**/*.{test,spec}.{js,ts}']
	}
});
