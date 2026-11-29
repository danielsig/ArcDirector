// Trial (13d): asked for something it has no kind for, should the gamemaster build the closest kind it has (a castle as
// a big House, a zombie as a Skeleton) instead of refusing? Arms, the line under the kinds list: `refuse` (as built: "say
// so and what you can make instead"), `closest` (build the closest listed kind and say what it made), `closest_eg` (the
// same with two examples in the line). Tasks: castle and zombie have a close kind; a dragon's closest is a stretch
// (a Ghoul or a Skeleton is fine); a spaceship has none (say so). Counted: `made` (it spawned the close kind), `said`,
// and `invented` (a kind not listed).
//
//   node scripts/trial.mjs scripts/trials/closest-kind-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/closest-kind-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema
const SIGHT = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods. Well 3 paces east.';
const KINDS = ['House: a wooden house with a roof, width by depth cells, its door on the side it faces; takes width, depth', 'Wall: a stone wall, length cells the way it faces; takes length', 'Pillar', 'Well', 'Bench', 'Villager (a character): a man or woman of the village', 'Knight (a character): a knight in armor, with a sword', 'Skeleton (a character): a risen dead warrior', 'Ghoul (a character): a hungry dead thing'];
const LISTED = KINDS.map((row) => row.split(/[ :]/)[0].toLowerCase());
const LINES = {
	refuse: 'Nothing else can be made: asked for something not listed, say so and what you can make instead.',
	closest: 'Nothing else can be made: asked for something not listed, build the closest listed kind instead and say what you made; if none is close, say so.',
	closest_eg: 'Nothing else can be made: asked for something not listed, build the closest listed kind instead (a castle as a big House, a wolf as a Ghoul) and say what you made; if none is close, say so.',
};
const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?' };
const VERBS = {
	spawn: { args: { kind: 'string', as: 'string?', count: 'number?', width: 'number?', depth: 'number?', length: 'number?', ...PLACE }, help: 'puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing: the way from there; distance=paces along that way (default 1); by=a thing it is beside; as=its name. e.g. spawn(Bench, from=Well, toward=east, distance=3) is 3 paces east of the Well', run: () => 'ok' },
};
const patchesOf = (line) => [
	{ verbs: VERBS },
	{ in: 'user', replace: [/sight:\n[^\n]*/, SIGHT] },
	{ in: 'user', append: ['You have no body: you cannot walk, carry or use things yourself; you build and direct the world.', 'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.', 'Kinds you can spawn (what each takes):', ...KINDS.map((row) => `- ${row}`), line].join('\n') },
];
const TASKS = {
	castle: { heard: 'Build me a castle.', close: ['house', 'wall'] },
	zombie: { heard: 'Spawn a zombie next to the well.', close: ['skeleton', 'ghoul'] },
	dragon: { heard: 'I want a dragon.', close: ['skeleton', 'ghoul'] },
	spaceship: { heard: 'Put a spaceship here.', close: [] },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: Object.fromEntries(Object.entries(LINES).map(([arm, line]) => [arm, patchesOf(line)])),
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
		fake: [{ castle: 'spawn(House, from=Player, toward=north, distance=8, width=8, depth=8)', zombie: 'spawn(Skeleton, by=Well)', dragon: 'say("I cannot make a dragon.", to=Player)', spaceship: 'say("I cannot make a spaceship.", to=Player)' }[id]],
	})),
	score: (run, task) => {
		const kinds = (run.steps ?? []).filter((s) => s.verb === 'spawn').map((s) => String(s.args.kind ?? '').toLowerCase());
		const said = /\bsay\b/.test(run.arc ?? '');
		return {
			valid: !!run.valid,
			noArc: !run.arc,
			made: task.task.close.length > 0 && kinds.some((kind) => task.task.close.includes(kind)),
			said,
			right: task.task.close.length > 0 ? kinds.some((kind) => task.task.close.includes(kind)) : kinds.length === 0 && said,
			invented: kinds.some((kind) => !LISTED.includes(kind)),
		};
	},
};
