import { type HandleOptions, type HandleResult, handleWebhook } from '../handle.js';

export interface WebHandlerOptions<Ctx> extends HandleOptions<Ctx> {
	/** Reject bodies larger than this with 413. Default 1 MiB. */
	maxBodyBytes?: number;
}

/**
 * Web-standard handler: `(Request) => Promise<Response>`. Works as a Next.js App Router route
 * (`export const POST = createWebhookHandler({...})`), in Hono, Bun, Deno and Workers.
 */
export function createWebhookHandler<Ctx>(
	options: WebHandlerOptions<Ctx>,
): (request: Request) => Promise<Response> {
	const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
	return async (request) => {
		if (request.method !== 'POST') return json(405, { ok: false, outcome: 'method_not_allowed' });
		const declared = Number(request.headers.get('content-length') ?? '0');
		if (declared > maxBodyBytes) return json(413, { ok: false, outcome: 'too_large' });
		const body = new Uint8Array(await request.arrayBuffer());
		if (body.byteLength > maxBodyBytes) return json(413, { ok: false, outcome: 'too_large' });
		return toResponse(await handleWebhook(body, request.headers, options));
	};
}

export function toResponse(result: HandleResult): Response {
	return json(result.status, { ok: result.status === 200, outcome: result.outcome });
}

function json(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});
}
