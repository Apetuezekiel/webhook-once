import { type HandleOptions, handleWebhook } from '../handle.js';

/** The slice of Express's request and response this adapter touches. */
export interface ExpressLikeRequest {
	body: unknown;
	headers: Record<string, string | string[] | undefined>;
}
export interface ExpressLikeResponse {
	status(code: number): ExpressLikeResponse;
	json(body: unknown): unknown;
}

/**
 * Express (or Connect-style) handler. Mount it behind `express.raw({ type: 'application/json' })`
 * so `req.body` is the untouched bytes; `express.json()` would re-serialise the body and every
 * Paystack signature would fail.
 */
export function createExpressHandler<Ctx>(options: HandleOptions<Ctx>) {
	return async (req: ExpressLikeRequest, res: ExpressLikeResponse): Promise<void> => {
		if (!(req.body instanceof Uint8Array)) {
			res.status(500).json({
				ok: false,
				outcome: 'misconfigured',
				message:
					'req.body is not raw bytes: mount express.raw({ type: "application/json" }) on this route',
			});
			return;
		}
		const result = await handleWebhook(req.body, req.headers, options);
		res.status(result.status).json({ ok: result.status === 200, outcome: result.outcome });
	};
}
