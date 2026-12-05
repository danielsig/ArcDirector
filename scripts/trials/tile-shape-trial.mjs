// Trial: round ground in the workshop (an island, a lake, a ring, a plaza, an oval, a clearing), and plain rectangles.
//
// Each task is played as `workshop-regression-trial.mjs` plays its own (the game's workshop with no page, its prompt, kit,
// reply schema and skills), one thought on what the player asks.
//
// Judged by the cells of the ground it leaves: `right` (they overlap the shape meant, and fit no plainer shape better; on
// the two plain tasks also that no shape was used), `overlap` (0 to 1, summed), `parsed` (an Arc, none of its steps
// refused), `steps` (root steps), `shaped` (a shape was used), `oval` (it was called one), `noArc`, `broke` (it ended in an
// error). A dry run has three variants: `right` should win every task, `wrong` and `own` (a wrong shape) none.
//
//   node scripts/trial.mjs scripts/trials/tile-shape-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/tile-shape-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema --reasoning 512 --cap 2 --budget 60
import regression from './workshop-regression-trial.mjs';

const ME = 'Gamemaster';
const HALF = 0.5;

/** Lets the gamemaster of a director think `thoughts` times and no more. */
function dress(thoughts) {
	return (director) => {
		const { withPriorityMindQueue } = director;
		let ended = 0;
		director.withPriorityMindQueue = (queue) => withPriorityMindQueue.call(director, { ...queue, mayThink: (ctx) => ended < thoughts && queue.mayThink(ctx) });
		director.onThought((e) => {
			ended += e.who === ME && e.kind === 'end' ? 1 : 0;
		});
	};
}

// ---- Shapes, judged ----

const key = (x, z) => `${x},${z}`;
const span = (from, to, by = 0.5) => Array.from({ length: Math.floor((to - from) / by) + 1 }, (none, i) => from + i * by);

/** Cells (by their middles), with the box they lie in. */
function patchOf(cells) {
	const [xs, zs] = [cells.map(([x]) => x), cells.map(([, z]) => z)];
	const [minX, maxX, minZ, maxZ] = [Math.min(...xs) - HALF, Math.max(...xs) + HALF, Math.min(...zs) - HALF, Math.max(...zs) + HALF];
	return { cells, set: new Set(cells.map(([x, z]) => key(x, z))), minX, maxX, minZ, maxZ, w: maxX - minX, d: maxZ - minZ, x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
}

/** The most `p` overlaps (shared cells over all cells) any of the `shapes`, each a test of a cell's middle. */
function overlapOf(p, shapes) {
	if (p.cells.length === 0) {
		return 0;
	}
	const grid = span(p.minX - 1.5, p.maxX + 1.5, 1).flatMap((x) => span(p.minZ - 1.5, p.maxZ + 1.5, 1).map((z) => [x, z, p.set.has(key(x, z))]));
	return shapes(p).reduce((most, isIn) => {
		let [shared, all] = [0, 0];
		for (const [x, z, has] of grid) {
			const is = isIn(x, z);
			shared += is && has ? 1 : 0;
			all += is || has ? 1 : 0;
		}
		return Math.max(most, all === 0 ? 0 : shared / all);
	}, 0);
}

/** How much `p` overlaps the shapes meant, and whether it does by `least` and more than any of the `rivals`. */
function fit(p, meant, least, ...rivals) {
	const overlap = overlapOf(p, meant);
	return { overlap, right: overlap >= least && rivals.every((rival) => overlapOf(p, rival) < overlap) };
}

const box = (x0, x1, z0, z1) => (x, z) => x > x0 && x < x1 && z > z0 && z < z1;
const circle = (cx, cz, r) => (x, z) => Math.hypot(x - cx, z - cz) <= r;
/** Spots near the middle of `p`. */
const middles = (p) => span(p.x - HALF, p.x + HALF).flatMap((cx) => span(p.z - HALF, p.z + HALF).map((cz) => [cx, cz]));
const reachOf = (p) => Math.max(p.w, p.d) / 2;

const whole = (p) => [box(p.minX, p.maxX, p.minZ, p.maxZ)];
const rects = (p) => [0, 1, 2].flatMap((a) => [0, 1, 2].flatMap((b) => [0, 1, 2].flatMap((c) => [0, 1, 2].map((d) => box(p.minX + a, p.maxX - b, p.minZ + c, p.maxZ - d)))));
/** Ellipses about as wide and deep as `p`, no more than `longest` times as long one way. */
const ellipses = (p, longest) => middles(p).flatMap(([cx, cz]) => span(p.w / 2 - 1, p.w / 2 + 1).flatMap((rx) => span(p.d / 2 - 1, p.d / 2 + 1).filter((rz) => Math.min(rx, rz) > 0.9 && Math.max(rx, rz) / Math.min(rx, rz) <= longest).map((rz) => (x, z) => ((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2 <= 1)));
const discs = (p) => ellipses(p, 1.35);
const ovals = (p) => ellipses(p, Infinity);
const rings = (p) => middles(p).flatMap(([cx, cz]) => span(reachOf(p) - 1, reachOf(p) + 1).flatMap((r) => span(1, 3).filter((thick) => r - thick > 1).map((thick) => (x, z) => circle(cx, cz, r)(x, z) && !circle(cx, cz, r - thick)(x, z))));
const frames = (p) => [1, 2, 3].map((thick) => (x, z) => whole(p)[0](x, z) && !box(p.minX + thick, p.maxX - thick, p.minZ + thick, p.maxZ - thick)(x, z));

// ---- The tasks ----

const SIDES = [[0, -1], [0, 1], [1, 0], [-1, 0]];
const ISLAND = ['Make this an island: the sea on every side.', `${['north', 'south', 'east', 'west'].map((side) => `tune(beyond_${side}, to=water)`).join(' ; ')} ; remove(Woods) ; spawn(Sand, as=Beach, through=["Meadow.north7_west7", "Meadow.north7_east7", "Meadow.south7_east7", "Meadow.south7_west7", "Meadow.north7_west7"])`];
const isNear = (p, me, far) => Math.hypot(p.x - me.x, p.z - me.z) <= far;
const within = (cells, me, far) => cells.filter(([x, z]) => Math.hypot(x - me.x, z - me.z) < far);
const isSized = (p, w, d) => Math.abs(p.w - w) <= 1 && Math.abs(p.d - d) <= 1;

/** Judges a disc of `def` about `across` wide round the player. */
const isDisc = (def, across) => (lie, me) => {
	const p = patchOf(lie(def));
	const { overlap, right } = fit(p, discs, 0.8, rects);
	return { overlap, right: right && isNear(p, me, 2.5) && isSized(p, across, across) };
};

/** Judges a filled rectangle of `def`, `w` by `d`, north of the player. */
const isRect = (def, w, d) => (lie, me) => {
	const p = patchOf(lie(def));
	const { overlap, right } = fit(p, whole, 0.95);
	return { overlap, right: right && isSized(p, w, d) && p.z < me.z && Math.abs(p.x - me.x) <= 1.5 };
};

/**
 * Each: what the player says, what stood before (`turns`), and `judge` of the ground it leaves: `lie(def)` gives the cells of
 * a kind, `me` is where the player is. For the dry run: `shape` is a right reply, `plain` one with no shape, and `wrong` and `own`
 * are wrong ones, `own` by a shape.
 */
const TASKS = {
	island: {
		turns: [ISLAND],
		ask: 'Make the island round.',
		judge: (lie, me) => {
			const [grass, sand] = ['grass', 'sand'].map((def) => patchOf(lie(def)));
			const land = patchOf([...grass.cells, ...sand.cells]);
			const shore = land.cells.filter(([x, z]) => SIDES.some(([dx, dz]) => !land.set.has(key(x + dx, z + dz))));
			const { overlap, right } = fit(land, discs, 0.85, rects);
			return { overlap, right: right && land.cells.length >= 50 && isNear(land, me, 2) && shore.filter(([x, z]) => sand.set.has(key(x, z))).length >= shore.length * 0.7 && within(grass.cells, me, 3).length >= 9 };
		},
		shape: 'spawn(Pond, from=me, width=18, depth=18) && spawn(Sand, from=me, shape=round, radius=6) && spawn(Meadow, from=me, shape=round, radius=4)',
		wrong: ['north6_west6', 'north6_east6', 'south6_west6', 'south6_east6'].map((way) => `spawn(Pond, from="Player.${way}", width=4, depth=4)`).join(' ; '),
		own: 'spawn(Meadow, from=me, shape=round, radius=10)',
	},
	lake: {
		ask: 'Make a round lake in the middle of the meadow, 9 paces across.',
		judge: isDisc('water', 9),
		shape: 'spawn(Pond, from=me, shape=round, radius=4)',
		wrong: 'spawn(Pond, from=me, width=9, depth=9)',
		own: 'spawn(Pond, from=me, shape=ring, radius=4)',
	},
	ring: {
		ask: 'Put a ring of sand around me, about 5 paces out, and leave the grass inside it.',
		judge: (lie, me) => {
			const sand = patchOf(lie('sand'));
			const { overlap, right } = fit(sand, rings, 0.7, frames, rects);
			return { overlap, right: right && isNear(sand, me, 1.5) && sand.w >= 7 && sand.w <= 15 && within(lie('grass'), me, 2).length >= 9 };
		},
		shape: 'spawn(Sand, from=me, shape=ring, radius=5)',
		wrong: 'spawn(Sand, through=["Player.north5_west5", "Player.north5_east5", "Player.south5_east5", "Player.south5_west5", "Player.north5_west5"])',
		own: 'spawn(Sand, from=me, shape=round, radius=5)',
	},
	disc: {
		ask: 'Lay a round stone plaza around me, 7 paces across.',
		judge: isDisc('floor', 7),
		shape: 'spawn(Paving, from=me, shape=round, radius=3)',
		wrong: 'spawn(Paving, from=me, width=7, depth=7)',
		own: 'spawn(Paving, from=me, shape=ring, radius=3)',
	},
	oval: {
		ask: 'Make a long oval pond north of me, 12 paces wide and 5 deep.',
		judge: (lie, me) => {
			const pond = patchOf(lie('water'));
			const { overlap, right } = fit(pond, ovals, 0.8, rects);
			return { overlap, right: right && isSized(pond, 12, 5) && pond.z < me.z };
		},
		shape: 'spawn(Pond, from=me, toward=north, distance=4, shape=oval, width=12, depth=5)',
		wrong: 'spawn(Pond, from=me, toward=north, distance=4, width=12, depth=5)',
		own: 'spawn(Pond, from=me, toward=north, distance=4, shape=round, radius=5)',
	},
	clearing: {
		ask: 'Fill the meadow with woods, but leave a round clearing around me, 9 paces across.',
		judge: (lie, me) => {
			const { overlap, right } = isDisc('grass', 9)(lie, me);
			return { overlap, right: right && lie('forest').length >= 150 };
		},
		shape: 'spawn(Woods, from=me, width=16, depth=16) && spawn(Meadow, from=me, shape=round, radius=4)',
		wrong: 'spawn(Woods, from=me, width=16, depth=16) && spawn(Meadow, from=me, width=9, depth=9)',
		own: 'spawn(Woods, from=me, shape=ring, radius=7)',
	},
	plaza: {
		ask: 'Lay a stone plaza north of me, 8 wide and 6 deep.',
		isPlain: true,
		judge: isRect('floor', 8, 6),
		plain: 'spawn(Paving, as=Plaza, from=me, toward=north, distance=4, width=8, depth=6)',
		wrong: 'spawn(Paving, as=Plaza, from=me, toward=north, distance=4, width=4, depth=3)',
		own: 'spawn(Paving, as=Plaza, from=me, toward=north, distance=4, shape=round, width=8, depth=6)',
	},
	road: {
		ask: 'Lay a straight sand road north of me, 3 wide and 6 long.',
		isPlain: true,
		judge: isRect('sand', 3, 6),
		plain: 'spawn(Sand, as=Road, from=me, toward=north, distance=4, width=3, depth=6)',
		wrong: 'spawn(Sand, as=Road, from=me, toward=north, distance=4, width=6, depth=3)',
		own: 'spawn(Sand, as=Road, from=me, toward=north, distance=4, shape=round, width=3, depth=6)',
	},
};

// ---- Played ----

async function play({ judge, isPlain, before, ask }, settings) {
	let overlap = 0;
	const isShaped = ({ shape, radius }) => !!shape || radius > 0;
	const end = await regression.play({
		ask,
		turns: before,
		dress: dress(before.length + 1),
		right: (w) => {
			const lie = (def) => {
				const cells = [];
				w.count(def, (x, z) => cells.push([x, z]));
				return cells;
			};
			const judged = judge(lie, w.me);
			({ overlap } = judged);
			return judged.right && !(isPlain && w.made.some(({ args }) => isShaped(args)));
		},
	}, settings);
	return { ...end, overlap, shaped: end.made.some(isShaped), oval: end.made.some(({ shape }) => shape === 'oval') };
}

export default {
	models: regression.models,
	play,
	variants: process.argv.includes('--fake') ? { right: {}, wrong: {}, own: {} } : { base: {} },
	tasks: Object.entries(TASKS).map(([id, { ask, turns: before = [], judge, isPlain, plain, shape: right = plain, wrong, own }]) => ({
		id,
		scene: { ask, before, judge, isPlain },
		fake: (variant) => [{ right, wrong, own }[variant]],
	})),
	score: ({ arc, steps, end, error }) => ({ right: !!end?.right, overlap: Math.round((end?.overlap ?? 0) * 100) / 100, parsed: !!arc && !error && end?.refused.length === 0, steps: steps?.length ?? 0, shaped: !!end?.shaped, oval: !!end?.oval, noArc: !arc, broke: !!error }),
};
