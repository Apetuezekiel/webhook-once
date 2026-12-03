/** ISO 4217 currencies whose minor unit is not 1/100. Everything else uses two decimals. */
const EXPONENTS: Record<string, number> = {
	BIF: 0,
	CLP: 0,
	DJF: 0,
	GNF: 0,
	ISK: 0,
	JPY: 0,
	KMF: 0,
	KRW: 0,
	PYG: 0,
	RWF: 0,
	UGX: 0,
	VND: 0,
	VUV: 0,
	XAF: 0,
	XOF: 0,
	XPF: 0,
	BHD: 3,
	IQD: 3,
	JOD: 3,
	KWD: 3,
	LYD: 3,
	OMR: 3,
	TND: 3,
};

export function currencyExponent(currency: string): number {
	return EXPONENTS[currency.toUpperCase()] ?? 2;
}

/**
 * Converts a major-unit amount (e.g. Flutterwave's `1500.5` NGN) to integer minor units
 * (`150050` kobo) without floating-point drift: the decimal is split as text, not multiplied.
 * Rounds half away from zero at the currency's precision. Returns null for non-numeric input.
 */
export function toMinorUnits(amount: number | string, currency: string): number | null {
	const exp = currencyExponent(currency);
	const text = typeof amount === 'number' ? numberToPlain(amount) : amount.trim();
	const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text ?? '');
	if (!match) return null;
	const [, sign, whole = '0', frac = ''] = match;
	const kept = frac.slice(0, exp).padEnd(exp, '0');
	const next = frac.charCodeAt(exp) - 48;
	let minor = Number(whole) * 10 ** exp + Number(kept || '0');
	if (next >= 5) minor += 1;
	if (!Number.isSafeInteger(minor)) return null;
	return sign === '-' ? -minor : minor;
}

function numberToPlain(n: number): string | null {
	if (!Number.isFinite(n)) return null;
	const s = String(n);
	if (!s.includes('e')) return s;
	// Exponent form only appears for very large or very small numbers; toFixed(20) is exact enough
	// to recover the digits that matter at three decimals or fewer.
	return n.toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
}
