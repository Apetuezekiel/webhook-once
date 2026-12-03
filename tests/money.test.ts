import { describe, expect, it } from 'vitest';
import { currencyExponent, toMinorUnits } from '../src/index.js';

describe('toMinorUnits', () => {
	it.each([
		[1500.5, 'NGN', 150050],
		['1500.50', 'NGN', 150050],
		[19.99, 'USD', 1999],
		// 1.005 * 100 is 100.49999999999999 in floating point; splitting the text gets 101.
		[1.005, 'USD', 101],
		[0.1 + 0.2, 'USD', 30],
		[2500, 'XOF', 2500],
		[2500.6, 'UGX', 2501],
		[1.2345, 'KWD', 1235],
		[-12.5, 'GHS', -1250],
		[0, 'NGN', 0],
		[1e21, 'NGN', null],
	])('%s %s -> %s', (amount, currency, expected) => {
		expect(toMinorUnits(amount, currency)).toBe(expected);
	});

	it('returns null for non-numeric input', () => {
		expect(toMinorUnits('12,000', 'NGN')).toBeNull();
		expect(toMinorUnits(Number.NaN, 'NGN')).toBeNull();
		expect(toMinorUnits('', 'NGN')).toBeNull();
	});

	it('defaults unknown currencies to two decimals', () => {
		expect(currencyExponent('ngn')).toBe(2);
		expect(currencyExponent('JPY')).toBe(0);
		expect(currencyExponent('BHD')).toBe(3);
	});
});
