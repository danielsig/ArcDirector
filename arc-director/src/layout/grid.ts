/** A cell of a grid: `[x, y]`, whole numbers, and its height `h` in steps where it is off the ground (surfaces over each other share `x` and `y`); as a step or a facing, one cell along it. */
export type Cell = readonly [x:number, y:number, h?:number];

/** A step to each cell beside one. */
export const STEPS:readonly Cell[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** The cell at `x`, `y`, as high as `h`. */
export function cellAt(x:number, y:number, h = 0):Cell {
	return h ? [x, y, h] : [x, y];
}

/** `cell` moved `n` times by `by`, at its own height. */
export function step([x, y, h]:Cell, [dx, dy]:Cell, n = 1):Cell {
	return cellAt(x + dx * n, y + dy * n, h);
}
