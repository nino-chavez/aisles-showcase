import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';

const isVitest = Boolean((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.VITEST);

export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) => filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter({
				// Tests must neither reach remote bindings nor share Wrangler disk state.
				platformProxy: isVitest ? { remoteBindings: false, persist: false } : undefined
			})
		})
	],
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'client',
					browser: {
						enabled: true,
						provider: playwright(),
						commands: {
                            async servePublicationPreviewFrames({ page }) {
                                const supplied = process.env.AISLES_SCREEN_PREVIEW_FILE;
                                const body = supplied ? await readFile(supplied, 'utf8') : '<!doctype html><html lang="en"><title>Synthetic preview fixture</title><body><p>Mock — synthetic data. HTML delivery is tested separately.</p></body></html>';
                                await page.route('**/stores/*/renders/*/pages/**', route => route.fulfill({ contentType: 'text/html', body }));
                            },
                            async clearPublicationPreviewFrames({ page }) { await page.unroute('**/stores/*/renders/*/pages/**'); },
							async capturePublicationScreen({ page, frame }, name: string) {
                                const output = process.env.AISLES_SCREEN_OUTPUT;
                                if (!output) return;
                                if (!/^[a-z-]+$/.test(name)) throw new Error('invalid screen name');
                                await mkdir(output, { recursive: true });
                                const content = await frame();
                                const size = await content.evaluate(() => ({ width: innerWidth, height: innerHeight }));
                                const previousViewport = page.viewportSize();
                                const element = await content.frameElement();
                                const previousStyles = await element.evaluate(el => {
                                    const styles: (string | null)[] = []; let node: HTMLElement | null = el as HTMLElement;
                                    while (node) { styles.push(node.getAttribute('style')); node = node.parentElement; } return styles;
                                });
                                try {
                                    await page.setViewportSize(size);
                                    await element.evaluate((el, size) => {
                                        let ancestor: HTMLElement | null = el as HTMLElement;
                                        while (ancestor) { ancestor.style.transform = 'none'; ancestor.style.zoom = '1'; ancestor = ancestor.parentElement; }
                                        Object.assign((el as HTMLElement).style, { position: 'fixed', top: '0', left: '0', width: `${size.width}px`, height: `${size.height}px`, zIndex: '2147483647', margin: '0', border: '0' });
                                    }, size);
                                    await element.screenshot({ path: resolve(output, `${name}.png`) });
                                } finally {
                                    await element.evaluate((el, styles) => {
                                        let node: HTMLElement | null = el as HTMLElement; let i = 0;
                                        while (node) { const style = styles[i++]; if (style == null) node.removeAttribute('style'); else node.setAttribute('style', style); node = node.parentElement; }
                                    }, previousStyles);
                                    if (previousViewport) await page.setViewportSize(previousViewport);
                                }
                            },
							async serveSyntheticPreviewFrames({ page }) {
								await page.route('**/stores/kibble-and-co/preview/kibble-draft-*/pages/**', route => route.fulfill({
									contentType: 'text/html',
									body: '<!doctype html><html lang="en"><title>Synthetic preview fixture</title><body><p>Mock — synthetic preview fixture. HTML delivery is tested separately.</p></body></html>'
								}));
							},
                            async captureConsoleScreen({ page, frame }, name: string) {
                                const output = process.env.AISLES_SCREEN_OUTPUT;
                                if (!output) return;
                                if (!/^[a-z0-9-]+$/.test(name)) throw new Error('invalid screen name');
                                await mkdir(output, { recursive: true });
                                const content = await frame();
                                await content.waitForFunction(() => document.querySelector<HTMLLinkElement>('link[href*="fonts.googleapis"]')?.sheet != null, null, { timeout: 10_000 });
                                await content.evaluate(async () => { await document.fonts.load('700 32px "Barlow Condensed"'); await document.fonts.load('400 16px Barlow'); await document.fonts.ready; });
                                const size = await content.evaluate(() => ({ width: innerWidth, height: innerHeight }));
                                const previousViewport = page.viewportSize();
                                const element = await content.frameElement();
                                const previousStyles = await element.evaluate(el => {
                                    const styles: (string | null)[] = []; let node: HTMLElement | null = el as HTMLElement;
                                    while (node) { styles.push(node.getAttribute('style')); node = node.parentElement; } return styles;
                                });
                                try {
                                    await page.setViewportSize(size);
                                    await element.evaluate((el, size) => {
                                        let ancestor: HTMLElement | null = el as HTMLElement;
                                        while (ancestor) { ancestor.style.transform = 'none'; ancestor.style.zoom = '1'; ancestor = ancestor.parentElement; }
                                        Object.assign((el as HTMLElement).style, { position: 'fixed', top: '0', left: '0', width: `${size.width}px`, height: `${size.height}px`, zIndex: '2147483647', margin: '0', border: '0' });
                                    }, size);
                                    await element.screenshot({ path: resolve(output, `${name}.png`) });
                                } finally {
                                    await element.evaluate((el, styles) => {
                                        let node: HTMLElement | null = el as HTMLElement; let i = 0;
                                        while (node) { const style = styles[i++]; if (style == null) node.removeAttribute('style'); else node.setAttribute('style', style); node = node.parentElement; }
                                    }, previousStyles);
                                    if (previousViewport) await page.setViewportSize(previousViewport);
                                }
                            },
							async clearSyntheticPreviewFrames({ page }) {
								await page.unroute('**/stores/kibble-and-co/preview/kibble-draft-*/pages/**');
							}
						},
						instances: [{ browser: 'chromium', headless: true }]
					},
					include: ['src/**/*.svelte.{test,spec}.{js,ts}'],
					exclude: ['src/lib/server/**']
				}
			},

			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
