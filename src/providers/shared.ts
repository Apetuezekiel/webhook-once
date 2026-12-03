import { WebhookError } from '../errors.js';

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseBody(body: Buffer): {
	payload: JsonObject;
	type: string;
	data: JsonObject;
	id: string;
} {
	let payload: unknown;
	try {
		payload = JSON.parse(body.toString('utf8'));
	} catch {
		throw new WebhookError('malformed', 'Body is not valid JSON');
	}
	if (!isObject(payload)) throw new WebhookError('malformed', 'Body is not a JSON object');
	const type = payload.event;
	if (typeof type !== 'string' || type === '')
		throw new WebhookError('malformed', 'Missing "event"');
	const data = payload.data;
	if (!isObject(data)) throw new WebhookError('malformed', 'Missing "data" object');
	const id = data.id;
	if ((typeof id !== 'number' && typeof id !== 'string') || id === '') {
		throw new WebhookError('malformed', 'Missing "data.id"');
	}
	return { payload, type, data, id: String(id) };
}

export function stringOrNull(value: unknown): string | null {
	return typeof value === 'string' && value !== '' ? value : null;
}

export function dateOrNull(...values: unknown[]): Date | null {
	for (const value of values) {
		if (typeof value !== 'string' || value === '') continue;
		const date = new Date(value);
		if (!Number.isNaN(date.getTime())) return date;
	}
	return null;
}
