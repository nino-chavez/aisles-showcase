// 04, wrapper rule (the owner, 2026-09-27): markup is compared once HTML comments are removed, because Svelte's
// server rendering adds hydration comments around anything that can switch content.
export function withoutComments(html: string): string {
  return html.replaceAll(/<!--[\s\S]*?-->/g, '');
}
