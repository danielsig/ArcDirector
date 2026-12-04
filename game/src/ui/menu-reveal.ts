/** Seconds the hovered card's still takes to spread from the card over the main menu. */
export const REVEAL = 0.8;
/** The easing of the still's spread (a CSS `cubic-bezier`). */
export const REVEAL_EASE = [0.55, 0, 0.25, 1] as const;
/** How far the still's circle grows, in `vmax`: past every corner, so its easing's slow end happens off screen. */
export const REVEAL_REACH = 200;
/** Pixels the circle's edge fades over. */
export const REVEAL_FEATHER = 160;

/** Where along `ease` (`cubic-bezier` points) the eased value reaches `share`, as a share of the time. */
export function easeTime([x1, y1, x2, y2]:readonly number[], share:number):number {
	const at = (a:number, b:number, t:number):number => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
	let lo = 0;
	let hi = 1;
	for (let i = 0; i < 24; i++) {
		const mid = (lo + hi) / 2;
		if (at(y1!, y2!, mid) < share) {
			lo = mid;
		}
		else {
			hi = mid;
		}
	}
	return at(x1!, x2!, (lo + hi) / 2);
}

/** Seconds until a still spreading from `x`, `y` covers a `w` by `h` screen, its soft edge past the farthest corner. */
export function revealCovers(x:number, y:number, w = window.innerWidth, h = window.innerHeight):number {
	const far = Math.max(Math.hypot(x, y), Math.hypot(w - x, y), Math.hypot(x, h - y), Math.hypot(w - x, h - y));
	const reach = REVEAL_REACH / 100 * Math.max(w, h);
	return REVEAL * easeTime(REVEAL_EASE, Math.min(1, (far + REVEAL_FEATHER) / reach));
}
