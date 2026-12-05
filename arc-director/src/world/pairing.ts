/**
 * One whole number for a pair of whole numbers: each folded onto the counting numbers (0, -1, 1, -2, … become 0, 1, 2,
 * 3, …) and the two paired (Szudzik), so pairs near `[0, 0]` have low numbers. {@link unpair} undoes it.
 */
export function pairOf(i:number, j:number):number {
	const [a, b] = [fold(i), fold(j)];
	return a >= b ? a * a + a + b : b * b + a;
}

/** The pair {@link pairOf} made `n` of. */
export function unpair(n:number):[number, number] {
	let s = Math.floor(Math.sqrt(n));
	// A square root rounded up past a whole number is brought back, so large numbers undo exactly.
	if (s * s > n) {
		s--;
	}
	const rest = n - s * s;
	return rest < s ? [unfold(rest), unfold(s)] : [unfold(s), unfold(rest - s)];
}

function fold(n:number):number {
	return n >= 0 ? 2 * n : -2 * n - 1;
}

function unfold(n:number):number {
	return n % 2 ? -(n + 1) / 2 : n / 2;
}
