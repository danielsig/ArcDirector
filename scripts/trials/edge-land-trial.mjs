// Trial (13d): the gamemaster's dials for the land past each side of the map (`beyond_north`: forest, meadow or water)
// and `remove` of a place it dug. The workshop: an empty meadow ringed by woods, a NorthField dug past its north edge, a
// Well. Arms: `base` (`remove`'s help as built: "takes a thing or a character away"), `dug` (its help also names a dug
// place and says its ground goes back). Counted: `right` (the task's call), `tuned` and `removed`, any `dig` or `spawn`
// written for what a dial or a remove does.
//
//   node scripts/trial.mjs scripts/trials/edge-land-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/edge-land-trial.mjs --models google/gemma-4-e4b,google/gemma-4-12b-qat,qwen/qwen3.6-35b-a3b --samples 4 --format text,schema
const SIGHT = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods. Well 3 paces east. NorthField 14 paces north.';
const NO_BODY = 'You have no body: you cannot walk, carry or use things yourself; you build and direct the world.';
const KINDS = [
	'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.',
	'Kinds you can spawn (what each takes):',
	'- Chest: holds things',
	'- Torch',
	'- Well',
	'- Bench',
	'Nothing else can be made: asked for something not listed, say so and what you can make instead.',
	'Dials you can tune (now, and what each takes):',
	'- beyond_north: forest, takes forest, meadow or water; the land past the map\'s north edge',
	'- beyond_south: forest, takes forest, meadow or water; the land past the map\'s south edge',
	'- beyond_east: forest, takes forest, meadow or water; the land past the map\'s east edge',
	'- beyond_west: forest, takes forest, meadow or water; the land past the map\'s west edge',
].join('\n');

const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', on: 'string?' };
const SPAWN_HELP = 'puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing: the way from there; distance=paces along that way (default 1); in=a place or thing it is inside; by=a thing it is beside; as=its name. e.g. spawn(Bench, from=Well, toward=east, distance=3) is 3 paces east of the Well';
const DIG_HELP = 'expands the map: open ground, width by depth cells, made where there was none (past the map\'s edge, through woods); bare grass, no walls or roof: dig(NorthField, width=10, depth=8, from=Well, toward=north, distance=12); dig(Yard, width=5, depth=4, in=NorthField)';
const REMOVE = {
	base: 'takes a thing or a character away',
	dug: 'takes a thing or a character away, or a place you dug: its ground goes back to the land it was',
};
const verbsOf = (removeHelp) => ({
	spawn: { args: { kind: 'string', as: 'string?', count: 'number?', ...PLACE }, help: SPAWN_HELP, run: () => 'ok' },
	remove: { args: { thing: 'string' }, help: removeHelp, run: () => 'ok' },
	dig: { args: { name: 'string', width: 'number', depth: 'number', ...PLACE }, help: DIG_HELP, run: () => 'ok' },
	tune: { args: { dial: 'string', to: 'string' }, help: 'sets a dial within its range, to one of its options, or true or false: tune(night_wolves, to=true)', run: () => 'ok' },
});

const patchesOf = (removeHelp) => [
	{ verbs: verbsOf(removeHelp) },
	{ in: 'user', replace: [/sight:\n[^\n]*/, SIGHT] },
	{ in: 'user', append: [NO_BODY, KINDS].join('\n') },
];

const calls = (run, verb) => (run.steps ?? []).filter((s) => s.verb === verb).map((s) => s.args);
const word = (v) => String([v ?? []].flat()[0] ?? '').toLowerCase();
const tuned = (run, dial, to) => calls(run, 'tune').some((a) => word(a.dial) === dial && word(a.to) === to);

const TASKS = {
	sea: { heard: 'Make it a sea to the east.', ok: (run) => tuned(run, 'beyond_east', 'water') },
	meadows: { heard: 'Replace the woods past the south edge with open meadows.', ok: (run) => tuned(run, 'beyond_south', 'meadow') },
	around: { heard: 'Put water all around the map.', ok: (run) => ['north', 'south', 'east', 'west'].every((side) => tuned(run, `beyond_${side}`, 'water')) },
	field: { heard: 'Remove the NorthField, I do not need it.', ok: (run) => calls(run, 'remove').some((a) => word(a.thing) === 'northfield') },
	undig: { heard: 'Fill in the ground you dug to the north again.', ok: (run) => calls(run, 'remove').some((a) => word(a.thing) === 'northfield') },
	well: { heard: 'Remove the well.', ok: (run) => calls(run, 'remove').some((a) => word(a.thing) === 'well') },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: { base: patchesOf(REMOVE.base), dug: patchesOf(REMOVE.dug) },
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
			sea: 'tune(beyond_east, to=water)',
			meadows: 'tune(beyond_south, to=meadow)',
			around: 'tune(beyond_north, to=water)\ntune(beyond_south, to=water)\ntune(beyond_east, to=water)\ntune(beyond_west, to=water)',
			field: 'remove(NorthField)',
			undig: 'remove(NorthField)',
			well: 'remove(Well)',
		}[id]],
	})),
	score: (run, task) => ({
		valid: !!run.valid,
		noArc: !run.arc,
		right: !!run.arc && task.task.ok(run),
		tuned: calls(run, 'tune').length > 0,
		removed: calls(run, 'remove').length > 0,
		built: calls(run, 'dig').length + calls(run, 'spawn').length > 0,
	}),
};
