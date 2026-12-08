export function formatBuildDate(
	value: string | undefined,
	locale: string | string[] | undefined = undefined,
	timeZone: string | undefined = undefined
) {
	if (!value) return 'Not recorded';

	return new Intl.DateTimeFormat(locale, {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
		timeZone,
		timeZoneName: 'short'
	}).format(new Date(value));
}
