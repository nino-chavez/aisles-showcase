export function stripHtmlComments(html: string): string {
	return html.replace(/<!--[\s\S]*?-->/g, '');
}
