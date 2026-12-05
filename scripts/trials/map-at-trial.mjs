// Trial: `see_map`'s `at`, its description and its error. Each thought is asked a question only the map answers: of a far
// place by its name, of things too close together on an overview, of its own surroundings (where `at` is no use), and of
// a name the map does not show. The pictures are the library's own, drawn live by the page of map-at-draw.mjs.
// SET=words (default) compares no `at` with three descriptions; SET=error two errors. ARMS=a,b runs only those:
//
//   node scripts/trials/map-at-draw.mjs &
//   MAPS=http://127.0.0.1:5199 node scripts/trial.mjs scripts/trials/map-at-trial.mjs --models <id> --format schema --reasoning 1024 --cap 6
const maps = process.env.MAPS;
const widths = maps ? await (await fetch(`${maps}/widths`)).json() : {};

/** A canvas that keeps its calls, for the page to draw them. */
function serverCanvas(width, height) {
	const calls = [];
	let font = '';
	const ctx = new Proxy({}, {
		set(target, name, value) {
			font = name === 'font' ? value : font;
			calls.push([name, value]);
			return true;
		},
		get(target, name) {
			return name === 'measureText'
				? (words) => ({ width: [...words].reduce((sum, c) => sum + (widths[c] ?? 1), 0) * Number(/([\d.]+)px/.exec(font)[1]) })
				: (...args) => calls.push([name, ...args]);
		},
	});
	return {
		getContext: () => ctx,
		toDataURL: async () => (maps ? (await fetch(`${maps}/draw`, { method: 'POST', body: JSON.stringify({ width, height, calls }) })).text() : 'data:image/png;base64,stub'),
	};
}

const BUILT = 'at: a name to look at instead of around you.';
const BUILT_ERROR = /Your map shows no ([^".]+)\./g;

/** `pattern` as `text` in every message. */
const words = (pattern, text) => ({
	rewrite: (messages) => messages.map((m) => ({ ...m, content: typeof m.content === 'string' ? m.content.replaceAll(pattern, text)
		: m.content?.map((part) => (part.type === 'text' ? { ...part, text: part.text.replaceAll(pattern, text) } : part)) })),
});

/** Says when to look by name. */
const LOOK_AGAIN = words(BUILT, 'It reaches no farther than that around you: to see a place it does not show, or one that shares a letter with others, call it again with at, the name of that place.');

const VARIANTS = {
	words: {
		none: {},
		built: {},
		leaveOut: words(BUILT, 'at: the name of a far place, to see what is around it; leave it out to see what is around you.'),
		lookAgain: LOOK_AGAIN,
	},
	// Both with the description that has a mind look by name.
	error: {
		built: LOOK_AGAIN,
		lookAround: [LOOK_AGAIN, words(BUILT_ERROR, 'Your map shows no $1. Look without at to see the names it shows.')],
	},
};

/** Where everything is, in paces east and south of the Forager. */
const PLACES = {
	Well: [8, -6], Smithy: [20, 14], Bakery: [-30, -10], Chapel: [10, 40],
	Market: [30, -25], Fountain: [32.5, -26], Stall: [26, -22], Beehive: [34, -18], Pillory: [22, -32],
	RiverTower: [120, -60], Ferry: [124, -52], Orchard: [100, -80], Quarry: [150, -90], Shrine: [95, -30],
};

/** Marks as a game's own: a symbol for each. */
const SYMBOLS = {
	Forager: '❌', Player: '🧍', Well: '🪣', Smithy: '🔨', Bakery: '🍞', Chapel: '🔔', Market: '🛒', Fountain: '⛲', Stall: '🍎',
	Beehive: '🐝', Pillory: '🪵', RiverTower: '🗼', Ferry: '⛵', Orchard: '🌳', Quarry: '⛏️', Shrine: '🗿',
};

const ask = (place, four) => `Which is nearest to ${place}: ${four.slice(0, 3).join(', ')} or ${four[3]}? Look at your map and tell me its name, and only that one.`;
const TASKS = {
	words: [
		{ id: 'far', at: 'RiverTower', four: ['Quarry', 'Ferry', 'Shrine', 'Orchard'], answer: 'Ferry' },
		{ id: 'close', at: 'Market', four: ['Pillory', 'Beehive', 'Fountain', 'Stall'], answer: 'Fountain' },
		{ id: 'here', place: 'us, where we stand', four: ['Chapel', 'Bakery', 'Smithy', 'Well'], answer: 'Well' },
		{ id: 'aside', intro: 'I came from RiverTower today and go on to Market tomorrow. ', place: 'us, where we stand', four: ['Shrine', 'Smithy', 'Bakery', 'Chapel'], answer: 'Smithy' },
	],
	error: [
		{ id: 'unknown', intro: 'Look at SunkenAbbey on your map. ', at: 'SunkenAbbey', four: ['Quarry', 'Ferry', 'Shrine', 'Orchard'] },
		{ id: 'nickname', intro: 'Look at MarketSquare on your map. ', place: 'the MarketSquare', at: 'Market', four: ['Pillory', 'Beehive', 'Fountain', 'Stall'], answer: 'Fountain' },
	],
};

const marked = ({ colors, landmarks }) => ({ colors, landmarks: landmarks.map((mark) => ({ ...mark, symbol: SYMBOLS[mark.id] })) });

const set = process.env.SET ?? 'words';

export default {
	variants: Object.fromEntries(Object.entries(VARIANTS[set]).filter(([name]) => !process.env.ARMS || process.env.ARMS.split(',').includes(name))),
	tasks: TASKS[set].map((task) => ({
		...task,
		scene: (variant) => ({
			me: { id: 'Forager' },
			role: 'forager',
			goal: 'Help the Player find their way',
			others: { Player: { away: 2, side: 'ahead' } },
			things: Object.fromEntries(Object.entries(PLACES).map(([name, offset]) => [name, { away: 0, side: 'ahead', offset }])),
			sees: (world, from, to) => to === 'Player' || to === 'Forager',
			heard: [{ from: 'Player', text: `Forager! ${task.intro ?? ''}${ask(task.place ?? task.at, task.four)} Go nowhere, just say it to me.` }],
			// The scene's own map shows all of it at any zoom: this one shows 12 to 48 paces each way.
			search: { name: 'map', add: (director) => {
				const { withMap } = director;
				director.withMap = (options) => withMap.call(director, { ...options, draw: (...view) => marked(options.draw(...view)), near: 12, far: 48, reach: () => (variant === 'none' ? 0 : 200), serverCanvas });
			} },
		}),
	})),
	score: (run, task) => {
		const said = run.steps?.filter((s) => s.verb === 'say').map((s) => String(s.args.text)).join(' ') ?? '';
		const named = task.four.filter((n) => new RegExp(`\\b${n}\\b`).test(said));
		const denied = /(not|n't|cannot|no) (know|see|show|a SunkenAbbey|SunkenAbbey)/i.test(said);
		const looks = run.tools.filter((t) => t.startsWith('see_map')).map((t) => JSON.parse(t.slice('see_map('.length, -1) || '{}'));
		const ats = looks.map((l) => l.at?.trim()).filter(Boolean);
		const counts = {
			said: said !== '',
			right: task.answer ? named.length === 1 && named[0] === task.answer : denied,
			wrong: !denied && named.length === 1 && named[0] !== task.answer,
			denied,
			// Promised a look instead of looking.
			promised: looks.length === 0 && named.length !== 1,
			looked: looks.length > 0,
			at: ats.length > 0,
			atRight: ats.includes(task.at),
			atSelf: ats.some((name) => ['you', 'me', 'us', 'Forager', 'Player'].includes(name)),
			atFirst: !!looks[0]?.at?.trim(),
			refused: run.calls.at(-1)?.messages.some((m) => JSON.stringify(m.content).includes('Your map shows no')) ?? false,
		};
		return Object.fromEntries(Object.entries(counts).map(([k, n]) => [`${task.id} ${k}`, n]));
	},
};
