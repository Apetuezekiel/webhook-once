import type { HeadersInput } from './types.js';

export function getHeader(headers: HeadersInput, name: string): string | null {
	if (typeof (headers as Headers).get === 'function') {
		return (headers as Headers).get(name);
	}
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(
		headers as Record<string, string | string[] | undefined>,
	)) {
		if (key.toLowerCase() !== lower || value === undefined) continue;
		return Array.isArray(value) ? (value[0] ?? null) : value;
	}
	return null;
}
