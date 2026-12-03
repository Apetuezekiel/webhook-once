import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export function toBytes(body: string | Uint8Array): Buffer {
	return typeof body === 'string'
		? Buffer.from(body, 'utf8')
		: Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}

export function hmacHex(algorithm: 'sha512' | 'sha256', secret: string, body: Buffer): string {
	return createHmac(algorithm, secret).update(body).digest('hex');
}

/**
 * Constant-time string comparison. Both sides are hashed first so the comparison
 * never short-circuits on length, which would leak the expected value's length.
 */
export function safeEqual(a: string, b: string): boolean {
	const ha = createHash('sha256').update(a, 'utf8').digest();
	const hb = createHash('sha256').update(b, 'utf8').digest();
	return timingSafeEqual(ha, hb);
}

export function newToken(): string {
	return randomUUID();
}
