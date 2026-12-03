export type WebhookErrorCode = 'invalid_signature' | 'malformed' | 'stale';

export class WebhookError extends Error {
	readonly code: WebhookErrorCode;

	constructor(code: WebhookErrorCode, message: string) {
		super(message);
		this.name = 'WebhookError';
		this.code = code;
	}
}
