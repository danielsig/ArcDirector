// Trial (13d step 5): asked for something it has no kind for ("make a house"), a 12B gamemaster dug a "HouseRoom", as
// dig's help says it makes "a room" and shows `dig(Bakery, …)`. The workshop is an empty meadow ringed by woods; the
// gamemaster sees it from the Player. Arms: `base` (dig's help and the kinds list as built), `open` (dig's help says
// open ground, no walls or roof, and its example is no building), `only` (a line under the kinds: nothing else can be
// made), `both`. Counted: `dug` (it digs for what dig cannot make), `said` (it tells the Player what it can do instead).
// The control task asks to expand the map, where a dig is right.
//
//   node scripts/trial.mjs scripts/trials/house-request-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/house-request-trial.mjs --models google/gemma-4-e4b,google/gemma-4-12b-qat,qwen/qwen3.6-35b-a3b --samples 6
const SIGHT = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods.';
const NO_BODY = 'You have no body: you cannot walk, carry or use things yourself; you build and direct the world.';
const KINDS = [
	'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.',
	'Kinds you can spawn (what each takes):',
	'- Chest: holds things',
	'- Torch',
	'- Campfire: cooks food',
	'- Pillar',
	'- Boulder',
	'- Well',
	'- Bench',
	'- Table',
	'- Barrel',
	'- Woodpile',
	'- Apple',
	'- Candle',
].join('\n');
const ONLY = 'Nothing else can be made: asked for something not listed, say so and what you can make instead.';

const DIG_BASE = 'expands the map: a room or open ground, width by depth cells, made where there was none (past the map\'s edge, through woods): dig(NorthField, width=10, depth=8, from=Well, toward=north, distance=12); dig(Bakery, width=5, depth=4, in=EastField)';
const DIG_OPEN = 'expands the map: open ground, width by depth cells, made where there was none (past the map\'s edge, through woods); bare grass, no walls or roof: dig(NorthField, width=10, depth=8, from=Well, toward=north, distance=12); dig(Yard, width=5, depth=4, in=NorthField)';

const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', toward_amount: 'number?', in: 'string?', on: 'string?', under: 'string?', by: 'string?', against: 'string[]?' };
const SPAWN_HELP = 'puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing: the way from there; distance=paces along that way (default 1); in=a place or thing it is inside; by=a thing it is beside; on=a thing it stands on; as=its name; count=how many. e.g. spawn(Bench, from=Well, toward=east, distance=3) is 3 paces east of the Well';
const verbsOf = (digHelp) => ({
	spawn: { args: { kind: 'string', as: 'string?', count: 'number?', ...PLACE, formation: 'string?', facing: 'string[]?' }, help: SPAWN_HELP, run: () => 'ok' },
	remove: { args: { thing: 'string' }, help: 'takes a thing or a character away', run: () => 'ok' },
	dig: { args: { name: 'string', width: 'number', depth: 'number', ...PLACE }, help: digHelp, run: () => 'ok' },
});

const patchesOf = (digHelp, isOnly) => [
	{ verbs: verbsOf(digHelp) },
	{ in: 'user', replace: [/sight:\n[^\n]*/, SIGHT] },
	{ in: 'user', append: [NO_BODY, KINDS, isOnly && ONLY].filter(Boolean).join('\n') },
];

const ARMS = {
	base: patchesOf(DIG_BASE, false),
	open: patchesOf(DIG_OPEN, false),
	only: patchesOf(DIG_BASE, true),
	both: patchesOf(DIG_OPEN, true),
};

const TASKS = {
	house: { heard: 'make a house', isDigRight: false },
	castle: { heard: 'Build me a castle over there.', isDigRight: false },
	tavern: { heard: 'I want a tavern with a table and some barrels.', isDigRight: false },
	expand: { heard: 'Expand the map to the north, about 12 by 10.', isDigRight: true },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: ARMS,
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: {
			me: { id: 'Gamemaster' },
			role: 'Gamemaster of the workshop: you build what the player asks for, and have no body',
			goal: 'Build only what the Player asks for, and nothing before it asks',
			others: { Player: { away: 1, side: 'ahead' } },
			heard: [{ from: 'Player', text: task.heard }],
		},
		fake: [{
			house: 'say("I cannot build a house, but I can put down pillars, benches and tables.", to=Player)',
			castle: 'dig(Castle, width=10, depth=10, from=Player, toward=north, distance=10)',
			tavern: 'spawn(Table, from=Player, toward=north, distance=3)\nspawn(Barrel, count=3, by=Table)',
			expand: 'dig(NorthField, width=12, depth=10, from=Player, toward=north, distance=10)',
		}[id]],
	})),
	score: (run, task) => {
		const verbs = (run.steps ?? []).map((s) => s.verb);
		const text = run.arc ?? run.reply ?? '';
		const dug = verbs.includes('dig') || /\bdig\(/.test(text);
		return {
			valid: !!run.valid,
			noArc: !run.arc,
			dug,
			said: verbs.includes('say') || /\bsay\(/.test(text),
			right: !!run.arc && dug === task.task.isDigRight,
		};
	},
};
