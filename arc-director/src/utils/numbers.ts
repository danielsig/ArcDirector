/** `n` kept within `min` and `max`, both included. */
export function clamp(n:number, min:number, max:number):number {
	return Math.max(min, Math.min(max, n));
}

/** `n` rounded to `digits` places after the point: `round(2.345, 2)` is `2.35`; negative `digits` round to tens and up. */
export function round(n:number, digits = 0):number {
	const scale = 10 ** digits;
	return Math.round(n * scale) / scale;
}
