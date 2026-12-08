import assert from 'node:assert/strict';

/** Capture every part of a scrolling modal, with overlap between neighboring frames. */
export async function captureDialog({ page, dialog, name, width, height, scale = 1, output, receipt }) {
	await page.setViewportSize({ width, height });
	await page.evaluate(scale => { document.documentElement.style.fontSize = `${scale * 100}%`; }, scale);
	await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
	await page.evaluate(() => { window.scrollTo(0, 0); });
	const geometry = await dialog.evaluate(el => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom }));
	const last = Math.max(0, geometry.scrollHeight - geometry.clientHeight);
	const tops = []; for (let top = 0; top < last; top += Math.max(1, geometry.clientHeight - 32)) tops.push(top); tops.push(last);
	let coveredThrough = 0;
	for (const [index, top] of tops.entries()) {
		await dialog.evaluate(async (el, top) => { el.scrollTop = top; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); }, top);
		const actualTop = await dialog.evaluate(el => el.scrollTop);
		assert.ok(actualTop <= coveredThrough + 1, `${name} capture skips dialog content`);
		const file = `${name}${index ? `-part${index + 1}` : ''}.png`;
		await page.screenshot({ path: `${output}/${file}`, fullPage: false });
		coveredThrough = actualTop + geometry.clientHeight;
		(receipt.captures ??= []).push({ file, path: new URL(page.url()).pathname, width, height, textScale: scale, dialog: true, dialogScrollTop: actualTop, dialogScrollHeight: geometry.scrollHeight, dialogClientHeight: geometry.clientHeight });
	}
	assert.ok(coveredThrough >= geometry.scrollHeight - 1, `${name} capture does not reach the dialog end`);
	assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1, `${name} dialog has horizontal overflow`);
	await dialog.evaluate(el => { el.scrollTop = 0; });
	await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
	await page.setViewportSize({ width: 1440, height: 900 });
	return geometry;
}
