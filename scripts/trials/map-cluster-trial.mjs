// Trial: how a crowded map is best drawn. Each think is asked which of four lone landmarks is nearest to a thing, which
// only the picture answers. Set `overlap`: clusters whose marks overlap, as they are or each merged into a lowercase
// letter the text legend spells out. Set `crowd`: 26 marks apart, all in the legend (two columns) or the closest merged
// first until 12 are left. Draw the maps first, with the library's own `stampMap` (it needs a browser's canvas):
//
//   node scripts/trials/map-cluster-draw.mjs <maps.json>
//   MAPS=<maps.json> SET=overlap node scripts/trial.mjs scripts/trials/map-cluster-trial.mjs --models <id> --format schema --thinking 1024
import { existsSync, readFileSync } from 'node:fs';

/** Marks as a game's own: a name and its symbol, each different. */
export const SYMBOLS = {
	you: '❌', BridgeKeeper: '🚧', Angler: '🎣', Cottage: '🏠', Hearth: '🔥', Lever: '🎚️', Bridge: '🌉', Crank: '⚙️',
	FireMushroom: '🍄', MoonMushroom: '🌙', Campfire: '🐺', Bookshelf: '🦉', Barn: '🐴', Well: '🪣', Bakery: '🍞',
	Smithy: '🔨', Chapel: '🔔', Mill: '🌾', Orchard: '🍎', Dock: '⛵', Beehive: '🐝', Graveyard: '🪦', Tower: '🗼',
	Garden: '🌻', Market: '🛒', Stable: '🐎', Shrine: '🗿',
};
const ALL = Object.keys(SYMBOLS);
/** The map's cells across and down. */
export const CELLS = 25;
/** Cells apart at which two marks stop overlapping. */
const OVERLAP = 2.2;
/** Legend rows a picture 512 pixels high has room for in one column. */
const ROWS = 12;

function random(seed) {
	let s = seed * 7919 + 1;
	return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

const away = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (spots) => ({ x: spots.reduce((n, s) => n + s.x, 0) / spots.length, y: spots.reduce((n, s) => n + s.y, 0) / spots.length });

/** `at` with the two closest groups merged over and over while `until` says to: each a list of names, `you` never. */
function merge(at, until) {
	let groups = Object.keys(at).filter((n) => n !== 'you').map((n) => [n]);
	for (;;) {
		let best;
		groups.forEach((a, i) => groups.slice(i + 1).forEach((b) => {
			const d = away(middle(a.map((n) => at[n])), middle(b.map((n) => at[n])));
			best = !best || d < best.d ? { d, a, b } : best;
		}));
		if (!best || !until(best.d, groups.length)) {
			return groups;
		}
		groups = [...groups.filter((g) => g !== best.a && g !== best.b), [...best.a, ...best.b]];
	}
}

const LETTERS = 'abcdefghijklmnop';

/** What each way draws: its marks (those with a legend row), its letters, and the text legend. */
function ways(at, names) {
	const draw = (groups) => {
		const letters = groups.filter((g) => g.length > 1).map((g, i) => ({ letter: LETTERS[i], names: g, ...middle(g.map((n) => at[n])) }));
		const lone = ['you', ...groups.filter((g) => g.length === 1).flat()];
		return { marks: lone, letters, legend: [...lone, ...letters.map((l) => `${l.letter} = ${l.names.join(' and ')}`)].join(', ') };
	};
	return {
		asIs: { marks: names, letters: [], legend: names.join(', ') },
		merged: draw(merge(at, names.length > 20 ? (d, n) => n > ROWS - 1 : (d) => d < OVERLAP)),
	};
}

/** A layout of `lone` marks apart and `clusters` of three or four overlapping ones, with its questions. */
function layout(seed, lone, clusters, apart) {
	const next = random(seed);
	for (;;) {
		const names = ['you', ...ALL.filter((n) => n !== 'you').map((n) => [next(), n]).sort(([a], [b]) => a - b).map(([, n]) => n)];
		const at = {};
		const put = (name, near, far) => {
			for (let tries = 0; tries < 300; tries++) {
				const spot = name === 'you' ? { x: CELLS / 2, y: CELLS / 2 } : { x: 2 + next() * (CELLS - 4), y: 2 + next() * (CELLS - 4) };
				if (Object.values(at).every((o) => away(o, spot) >= apart)) {
					at[name] = spot;
					return true;
				}
			}
			return false;
		};
		const used = names.slice(0, 1 + lone + clusters);
		if (!used.every((n) => put(n))) {
			continue;
		}
		const members = {};
		let k = used.length;
		used.slice(1 + lone).forEach((seedName, i) => {
			members[seedName] = [seedName];
			for (let m = 0; m < 2 + (i % 2); m++) {
				const angle = next() * Math.PI * 2;
				const r = 0.7 + next() * 0.5;
				at[names[k]] = { x: at[seedName].x + Math.cos(angle) * r, y: at[seedName].y + Math.sin(angle) * r };
				members[seedName].push(names[k++]);
			}
		});
		const present = Object.keys(at);
		const alone = used.slice(1, 1 + lone);
		// Which marks merge, so no question is answered by two of its things sharing a letter.
		const groups = ways(at, present).merged.letters.map((l) => l.names);
		const groupOf = (n) => groups.find((g) => g.includes(n)) ?? n;
		const isDistinct = (list) => new Set(list.map(groupOf)).size === list.length;
		// A thing to ask about (clustered where there are clusters) and four lone ones, one clearly nearest.
		const pool = clusters ? Object.values(members).flat() : alone;
		const asks = {};
		for (const target of pool.map((n) => [next(), n]).sort(([a], [b]) => a - b).map(([, n]) => n)) {
			const sorted = alone.filter((n) => n !== target && away(at[n], at[target]) > 3).sort((a, b) => away(at[a], at[target]) - away(at[b], at[target]));
			const far = sorted.filter((n) => away(at[n], at[target]) >= 1.7 * away(at[sorted[0]], at[target]));
			const chosen = [];
			for (const n of far) {
				if (chosen.length < 3 && isDistinct([target, sorted[0], ...chosen, n])) {
					chosen.push(n);
				}
			}
			if (chosen.length >= 3 && isDistinct([target, sorted[0], ...chosen]) && Object.keys(asks).length < 2) {
				const four = [sorted[0], ...chosen].map((n) => [next(), n]).sort(([a], [b]) => a - b).map(([, n]) => n);
				asks[`near${Object.keys(asks).length}`] = { answer: sorted[0], not: target, four, text: `Which is nearest to ${target}: ${four.slice(0, 3).join(', ')} or ${four[3]}? Look at your map and tell me its name, and only that one.` };
			}
		}
		if (Object.keys(asks).length === 2) {
			return { at, asks, ways: ways(at, present) };
		}
	}
}

/** Each set: its layouts. In `crowd` the asked-about thing and its four choices may be merged too. */
export const SETS = {
	overlap: [51, 52, 53, 54, 55, 56].map((seed) => layout(seed, 7, 3, 3.6)),
	crowd: [61, 62, 63, 64, 65, 66].map((seed) => layout(seed, 25, 0, 2.6)),
};

// The library draws a picture only where there is a canvas: this one is swapped for the trial's own.
globalThis.OffscreenCanvas ??= class {
	getContext() {
		const nothing = () => undefined;
		return { canvas: { toDataURL: () => 'data:image/png;base64,stub' }, beginPath: nothing, arc: nothing, fill: nothing, fillRect: nothing, fillText: nothing, measureText: () => ({ width: 0 }) };
	}
};

const setName = process.env.SET ?? 'overlap';
const layouts = SETS[setName];
const maps = process.env.MAPS && existsSync(process.env.MAPS) ? JSON.parse(readFileSync(process.env.MAPS, 'utf8')) : {};

/** The picture swapped for the variant's, with its text legend and, where it has letters, what they are. */
function rewrite(variant) {
	return (messages, task) => {
		const way = layouts[task.layout].ways[variant];
		const text = (t) => t.replace(/("legend":\s*")[^"]*(")/g, (match, a, b) => a + way.legend + b)
			.replace('The map. Its legend is drawn beside it; names only, no coordinates.', (line) => (way.letters.length ? 'The map. Its legend is drawn beside it; a lowercase letter marks several things close together, listed in the tool result. Names only, no coordinates.' : line));
		return messages.map((m) => ({ ...m, content: typeof m.content === 'string' ? text(m.content)
			: m.content?.map((p) => (p.type === 'text' ? { ...p, text: text(p.text) }
				: p.type === 'image_url' ? { ...p, image_url: { ...p.image_url, url: maps[`${setName}-${variant}-${task.layout}`] ?? p.image_url.url } } : p)) }));
	};
}

const SIDES = ['ahead', 'behind', 'left', 'right'];
/** Far out of sight, so nothing but the map tells where they are. */
const far = (at) => Object.fromEntries(Object.keys(at).filter((n) => n !== 'you').map((n, i) => [n, { away: 200 + 10 * i, side: SIDES[i % 4] }]));

export default {
	variants: { asIs: { rewrite: rewrite('asIs') }, merged: { rewrite: rewrite('merged') } },
	tasks: layouts.flatMap(({ at, asks }, i) => Object.entries(asks).map(([kind, ask]) => ({
		id: `${kind}-${i}`,
		layout: i,
		ask,
		scene: {
			me: { id: 'Forager' },
			role: 'forager',
			goal: 'Help the Player find their way',
			others: { Player: { away: 2, side: 'ahead' } },
			things: far(at),
			heard: [{ from: 'Player', text: `Forager! ${ask.text} Go nowhere, just say it to me.` }],
		},
	}))),
	score: (run, task) => {
		const said = run.steps?.filter((s) => s.verb === 'say').map((s) => String(s.args.text)).join(' ') ?? '';
		const named = task.ask.four.filter((n) => new RegExp(`\\b${n}\\b`).test(said));
		const right = named.length === 1 && named[0] === task.ask.answer;
		return { right, wrong: named.length === 1 && !right, noAnswer: named.length !== 1, looks: run.tools.filter((t) => t.startsWith('see_map')).length };
	},
};
