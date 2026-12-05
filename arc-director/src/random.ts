/** A random number source (Mulberry32): each call gives a number from 0 up to 1, the same ones in the same order for the same `seed`. */
export function seeded(seed:number):()=>number {
	let a = seed;
	return () => {
		a = (a + 0x6D2B79F5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** A seed made of `seed` and the whole numbers `i` and `j`, so each square of a lattice draws its own numbers. */
export function seedAt(seed:number, i:number, j:number):number {
	return (seed ^ Math.imul(i, 0x9E3779B1) ^ Math.imul(j, 0x85EBCA77)) >>> 0;
}

/** A seed made of `text` and `n` (FNV-1a): the same for the same pair, so each runner draws its own numbers at each moment. */
export function seedOf(text:string, n = 0):number {
	let hash = 0x811c9dc5 ^ n;
	for (const char of text) {
		hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
	}
	return hash >>> 0;
}
