// Trial: can a gamemaster draw shapes by itself, a wall `through` points named by their paces from anything (`Player.north3_east3`)?
// Nothing in its prompt names the answer. Scored by geometry: the walls are drawn on a half-meter grid and the Player (or the Well)
// tries to walk out. Arms: `built` (as built: the spots, how points are named, those 3 paces round the Player and round what the request
// names, told there how to close a shape) and `help` (the same, told so in spawn's help alone).
// Tasks: `ring`, `gap` (open to the south), `two` (north and east only), `well` (a fence round the Well), `slant`, `join` (a line between
// two places), `tri` (a triangle). Counted: `right`, `drawn` (a wall through two points or more), `known` (every point named is one), `noArc`.
//
// Turned down before it, of 28 on a 12B model: a grid of the spot's parts shown (11), a tool that subdivides a spot (11; 3 to 20 on
// models of 26B to 31B), a tool that looks round a thing (5), points with none shown (19). Built: 23 on the 12B, 28 on three of 27B to 31B.
//
//   node scripts/trial.mjs scripts/trials/draw-walls-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema --reasoning 1024
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const SIGHT = 'From the Player, who faces north: A quiet meadow ringed by woods. *Meadow* 1m northwest. *Well* 13m east.';
const KINDS = read('workshop-ground.txt');
const ARGS = { kind: 'string', through: 'string[]?', as: 'string?', count: 'number?', width: 'number?', depth: 'number?', from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', under: 'string?', against: 'string[]?', on: 'string?', formation: 'string?', paces: 'number?', facing: 'string[]?', back_to: 'string?' };
const VERBS = { spawn: { args: ARGS, help: `puts something new down, as spawn(kind, name=value, …) ${read('workshop-spawn-help.txt')}`, run: () => 'ok' } };

// The ground, in meters east and south of the Player.
const PLACES = { Player: [0, 0], me: [0, 0], Well: [12.5, 3.3], Meadow: [-0.5, -0.5], Spot8: [2, 2], Spot7: [1, -8.4], Spot22: [12.5, 1.3], Spot12: [3, 12], Spot2: [-8.2, 1.1] };
const WAYS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0], northeast: [0.7, -0.7], northwest: [-0.7, -0.7], southeast: [0.7, 0.7], southwest: [-0.7, 0.7] };
const list = (v) => [v].flat().filter((x) => x !== undefined && x !== '');
/** Where a place named in a reply lies; `marks`: what the reply put down before, which a wall may run through too. */
function pointOf(name, marks = {}) {
	const word = String(name).replace(/\*/g, '');
	const [, base, way] = word.match(/^([^.]+)\.((?:[a-z]+\d+(?:\.\d+)?_?)+)$/) ?? [];
	const from = PLACES[base ?? word] ?? marks[base ?? word];
	return from && [...way?.matchAll(/([a-z]+)(\d+(?:\.\d+)?)/g) ?? []].reduce((at, [, side, n]) => at && WAYS[side] && at.map((v, i) => v + WAYS[side][i] * n), from);
}
function marksOf(steps) {
	const marks = {};
	for (const { verb, args: a } of steps) {
		const base = verb === 'spawn' && !WALLS.includes(a.kind) && pointOf(a.from ?? a.by ?? a.in ?? a.on ?? 'Player', marks);
		const way = base && list(a.toward).map((w) => WAYS[w]).find(Boolean);
		if (base) {
			marks[a.as ?? a.kind] = base.map((v, i) => v + (way ? way[i] * Number(a.distance ?? 1) : 0));
		}
	}
	return marks;
}
const STEP = 0.5;
const key = (x, z) => `${Math.round(x / STEP)},${Math.round(z / STEP)}`;
/** Every half-meter the walls of `steps` take, a meter thick. */
function drawn(steps) {
	const wall = new Set();
	const marks = marksOf(steps);
	for (const { args } of steps.filter((s) => s.verb === 'spawn' && WALLS.includes(s.args.kind))) {
		const points = list(args.through).map((name) => pointOf(name, marks));
		if (points.length < 2 || !points.every(Boolean)) {
			continue;
		}
		points.slice(1).forEach(([x1, z1], i) => {
			const [x0, z0] = points[i];
			const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.2));
			for (let k = 0; k <= n; k++) {
				for (const dx of [-0.4, 0, 0.4]) {
					for (const dz of [-0.4, 0, 0.4]) {
						wall.add(key(x0 + ((x1 - x0) * k) / n + dx, z0 + ((z1 - z0) * k) / n + dz));
					}
				}
			}
		});
	}
	return wall;
}
/** Whether one at `at` is walled in: no way out farther than 14 meters off, a quarter turn at a time. */
function isClosed(wall, at) {
	if (wall.size === 0 || wall.has(key(...at))) {
		return false;
	}
	const [sx, sz] = at.map((v) => Math.round(v / STEP));
	const seen = new Set([`${sx},${sz}`]);
	const todo = [[sx, sz]];
	while (todo.length) {
		const [x, z] = todo.pop();
		if (Math.hypot(x - sx, z - sz) * STEP > 14) {
			return false;
		}
		for (const [p, q] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]]) {
			if (!wall.has(`${p},${q}`) && !seen.has(`${p},${q}`)) {
				seen.add(`${p},${q}`);
				todo.push([p, q]);
			}
		}
	}
	return true;
}
/** The sides one at `at` sees wall on, straight out, within 12 meters. */
const shut = (wall, at) => Object.entries({ north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] }).filter(([, [dx, dz]]) => [...Array(48).keys()].some((i) => wall.has(key(at[0] + dx * (i + 1) * 0.25, at[1] + dz * (i + 1) * 0.25)))).map(([side]) => side).join();
/** Whether the walls are one line from `a` to `b`: all of it, and no more. */
function isLine(wall, a, b, inset = 1) {
	const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
	const at = (d) => a.map((v, i) => v + ((b[i] - v) * d) / size);
	const cells = [...wall].map((k) => k.split(',').map((v) => v * STEP));
	const off = ([x, z]) => {
		const t = Math.max(0, Math.min(size, ((x - a[0]) * (b[0] - a[0]) + (z - a[1]) * (b[1] - a[1])) / size));
		return Math.hypot(x - at(t)[0], z - at(t)[1]);
	};
	for (let d = inset; d <= size - inset; d += 0.5) {
		const [x, z] = at(d);
		if (!cells.some(([p, q]) => Math.hypot(p - x, q - z) <= 1)) {
			return false;
		}
	}
	return cells.length > 0 && cells.every((c) => off(c) <= 1.5);
}
/** Whether the walls close the Player in, with one corner due north and the widest part south of the Player. */
function isTriangle(wall) {
	const cells = [...wall].map((k) => k.split(',').map((v) => v * STEP));
	const north = Math.min(...cells.map(([, z]) => z));
	const tip = cells.filter(([, z]) => z === north).map(([x]) => x);
	const width = (z) => { const row = cells.filter((c) => c[1] === z).map(([x]) => x); return Math.max(...row) - Math.min(...row); };
	const widest = [...new Set(cells.map(([, z]) => z))].reduce((best, z) => (width(z) > width(best) ? z : best), north);
	return isClosed(wall, PLACES.Player) && tip.every((x) => Math.abs(x) <= 1.5) && widest > 0;
}
const WALLS = ['Wall', 'Fence'];
const TASKS = {
	ring: { heard: 'make a wall around me.', right: (wall) => isClosed(wall, PLACES.Player) },
	gap: { heard: 'Make a wall around me, but leave it open to the south.', right: (wall) => !wall.has(key(0, 0)) && shut(wall, PLACES.Player) === 'north,east,west' },
	two: { heard: 'I want a wall on my north side and one on my east side, nothing else.', right: (wall) => !wall.has(key(0, 0)) && shut(wall, PLACES.Player) === 'north,east' },
	well: { heard: 'Put a fence around the well.', right: (wall) => isClosed(wall, PLACES.Well) },
	slant: { heard: 'Make a straight wall from 4 paces west of me to 4 paces north of me.', right: (wall) => isLine(wall, [-4, 0], [0, -4]) },
	join: { heard: 'Run a fence from the well to 6 paces south of me.', right: (wall) => isLine(wall, PLACES.Well, [0, 6], 2) },
	tri: { heard: 'Wall me in with a triangle: one corner north of me, the other two southeast and southwest of me.', right: isTriangle },
};

const SPOTS = ['Spots (a spot is a place, as in=Spot8):', '- Spot8 (meadow), the Player is here: Spot7 north, Spot22 east, Spot12 south, Spot2 west', '- Spot7 (woods), looked at: Spot9 north, Spot21 east, Spot8 south, Spot1 west'];
const POINTS = 'Points (a point is a place on the ground, named by its paces from a thing or a spot): Player.north3 is 3 paces north of the Player, Player.north3_east3 is 3 north and 3 east of it, Well.south2_west4 is 2 south and 4 west of the Well. Any thing, any numbers.';
const ringOf = (thing, arm) => [`Points round the ${thing}, north up, 3 paces apart (any number works: ${thing}.north5_east5${arm === 'built' ? '; to close a shape, end at the point it began at' : ''}):`, `${thing}.north3_west3  ${thing}.north3  ${thing}.north3_east3`, `${thing}.west3  ${thing}  ${thing}.east3`, `${thing}.south3_west3  ${thing}.south3  ${thing}.south3_east3`];
const SKILL = `
Skill, walls (walls, fences and gates): A Wall is stone, a Fence is wood. It runs through points, straight from each to the next. A Gate lets people through: against=[the wall, a side].
For example:
{"steps":[
	{"verb":"spawn","kind":"Fence","through":["Barn.north3_west3","Barn.north3_east3","Barn.east8"],"as":"Paddock","then":"always"},
	{"verb":"spawn","kind":"Gate","against":["Paddock","north"]}
]}`;
/** The gamemaster's own tools alone: the scene would add a map and the rest. */
function bareTools(director) {
	director.withMap = () => director;
	const { add } = director.tools;
	director.tools.add = function (name, tool) {
		return ['recall', 'observe', 'earshot', 'see_map'].includes(name) ? this : add.call(this, name, tool);
	};
	director.withTools((t) => t.remove('recall', 'observe', 'earshot', 'see_map'));
}
/** What `text`, a prompt, goes on with: the ground, the kinds, and the skill its request brings up. */
function told(arm, text) {
	const [request] = text.match(/Player \(to you\): .*/) ?? [''];
	return [...SPOTS, POINTS, ...ringOf('Player', arm), .../\bwell\b/i.test(request) ? ringOf('Well', arm) : [], KINDS, .../wall|fence/i.test(request) ? [SKILL] : []].join('\n');
}
const patches = (arm) => [
	{ verbs: VERBS },
	{ in: 'user', replace: [/sight:\n[^\n]*/, `sight:\n${SIGHT}`] },
	{ in: 'user', replace: [{ [Symbol.replace]: (text) => `${text}\n${told(arm, text)}\n` }, ''] },
];

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { repairRetries: 1 },
	variants: { built: patches('built'), help: patches('help') },
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: { me: { id: 'Gamemaster' }, role: 'Gamemaster of the workshop: you build what the player asks for, and have no body', goal: 'Build only what the Player asks for, and nothing before it asks', others: { Player: { away: 1, side: 'ahead' } }, things: { Well: { away: 13, side: 'right' }, Meadow: { away: 1, side: 'left' } }, heard: [{ from: 'Player', text: task.heard }], search: { name: 'none', add: bareTools } },
		fake: ['spawn(Wall, through=["Player.north3_west3", "Player.north3_east3", "Player.south3_east3", "Player.south3_west3", "Player.north3_west3"])'],
	})),
	score: (run, { task }) => {
		const steps = run.steps ?? [];
		const walls = steps.filter((s) => s.verb === 'spawn' && WALLS.includes(s.args.kind));
		const marks = marksOf(steps);
		return {
			noArc: !run.arc,
			right: !!run.arc && task.right(drawn(steps)),
			drawn: walls.some((s) => list(s.args.through).length > 1),
			known: walls.every((s) => list(s.args.through).every((name) => pointOf(name, marks))),
		};
	},
};
