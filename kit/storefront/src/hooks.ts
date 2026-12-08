import type { Transport } from '@sveltejs/kit';
import { createRenderReportCollector, type RenderReportCollector } from 'aisles-core/sveltekit';

// The SvelteKit handle puts the request's render report collector in the layout's data, so zone facts recorded
// during the server render reach the report the handle sends. A collector holds functions and cannot be
// serialized into the page; the browser gets a fresh one, since only the server render is reported.
function isRenderReportCollector(value: unknown): value is RenderReportCollector {
	return typeof value === 'object' && value !== null
		&& typeof (value as Partial<RenderReportCollector>).record === 'function'
		&& typeof (value as Partial<RenderReportCollector>).zones === 'function';
}

export const transport: Transport = {
	RenderReportCollector: {
		encode: (value) => isRenderReportCollector(value) && 1,
		decode: () => createRenderReportCollector()
	}
};
