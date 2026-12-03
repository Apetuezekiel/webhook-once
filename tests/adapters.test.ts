import { describe, expect, it } from 'vitest';
import { createExpressHandler, createWebhookHandler, memoryStore } from '../src/index.js';
import { PAYSTACK_SECRET, paystackRequest } from './helpers.js';

const options = () => ({
	provider: 'paystack' as const,
	secret: PAYSTACK_SECRET,
	store: memoryStore(),
	onEvent: () => {},
});

describe('createWebhookHandler', () => {
	it('returns 200 then 200 duplicate for a Web Request', async () => {
		const handler = createWebhookHandler(options());
		const { body, headers } = paystackRequest();
		const make = () =>
			new Request('https://example.test/webhooks/paystack', { method: 'POST', body, headers });
		const first = await handler(make());
		expect(first.status).toBe(200);
		expect(await first.json()).toEqual({ ok: true, outcome: 'processed' });
		expect(await (await handler(make())).json()).toEqual({ ok: true, outcome: 'duplicate' });
	});

	it('rejects non-POST and oversized bodies', async () => {
		const handler = createWebhookHandler({ ...options(), maxBodyBytes: 10 });
		expect((await handler(new Request('https://example.test/', { method: 'GET' }))).status).toBe(
			405,
		);
		const { body, headers } = paystackRequest();
		const big = await handler(
			new Request('https://example.test/', { method: 'POST', body, headers }),
		);
		expect(big.status).toBe(413);
	});
});

describe('createExpressHandler', () => {
	function mockRes() {
		const res = {
			code: 0,
			body: undefined as unknown,
			status(c: number) {
				res.code = c;
				return res;
			},
			json(b: unknown) {
				res.body = b;
				return res;
			},
		};
		return res;
	}

	it('processes a raw Buffer body', async () => {
		const handler = createExpressHandler(options());
		const { body, headers } = paystackRequest();
		const res = mockRes();
		await handler({ body: Buffer.from(body), headers }, res);
		expect(res.code).toBe(200);
		expect(res.body).toEqual({ ok: true, outcome: 'processed' });
	});

	it('explains the fix when express.json() already parsed the body', async () => {
		const handler = createExpressHandler(options());
		const { body, headers } = paystackRequest();
		const res = mockRes();
		await handler({ body: JSON.parse(body), headers }, res);
		expect(res.code).toBe(500);
		expect(res.body).toMatchObject({ outcome: 'misconfigured' });
	});
});
