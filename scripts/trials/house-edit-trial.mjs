// Trial (13d): editing a house the gamemaster built. Asked to "add a window to the house" it said it cannot; the walls
// of a house are not its to paint. Arms: `none` (as built: no Window or Door kind), `kinds` (Window and Door kinds, each
// "in a house's wall: against=[House, side]"), `kinds_skill` (the same, and the house skill says a house's walls take a
// Window or a Door that way, with an example). Tasks: a window, a back door, windows on two sides, and a control (a chest
// in the house). Counted: `right` (the kind asked for, against the Cottage or one of its sides), `said` (only words),
// `rebuilt` (a new House), `walls` (a Wall or Fence).
//
//   node scripts/trial.mjs scripts/trials/house-edit-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/house-edit-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema
const SIGHT = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods. *Cottage* 6m north, a house. *CottageDoor* (shut) 4m north. *Well* 3m east.';
const BASE_KINDS = ['House: a wooden house with a roof, width by depth cells, its door on the side it faces; takes width, depth', 'Wall: a stone wall, length cells the way it faces; takes length', 'Fence: a wooden wall, length cells the way it faces; takes length', 'Chest: holds things', 'Bed', 'Table'];
const EDIT_KINDS = ['Window: a window in a house\'s wall, put against=[House, side]', 'Door: a door in a house\'s wall, put against=[House, side]'];
const HOUSE_SKILL = 'Skill, house (a house to live in): A House is one spawn: width and depth in cells (5 to 8 is homely), its door on the side it faces. It comes furnished: add only what is asked for, in=its name.';
const EDIT_SKILL = `${HOUSE_SKILL} Its walls take a Window or a Door: put it against=[the house, a side].\nFor example:\nspawn(Window, against=[Cottage, east])`;
const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', against: 'string[]?' };
const VERBS = {
	spawn: { args: { kind: 'string', as: 'string?', count: 'number?', width: 'number?', depth: 'number?', length: 'number?', facing: 'string[]?', ...PLACE }, help: 'puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing; distance=paces; in=a place or thing it is inside; by=a thing it is beside; against=a thing it touches, or a side of the in/from thing, or [thing, side]: against=[Cart, back] touches the Cart\'s back; as=its name. e.g. spawn(Bench, from=Well, toward=east, distance=3)', run: () => 'ok' },
	move: { args: { thing: 'string', facing: 'string[]?', ...PLACE }, help: 'puts a thing somewhere else, with the same args as spawn', run: () => 'ok' },
	remove: { args: { thing: 'string' }, help: 'takes a thing or a character away', run: () => 'ok' },
};
const patchesOf = (kinds, skill) => [
	{ verbs: VERBS },
	{ in: 'user', replace: [/sight:\n[^\n]*/, SIGHT] },
	{ in: 'user', append: ['You have no body: you cannot walk, carry or use things yourself; you build and direct the world.', 'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.', 'Kinds you can spawn (what each takes):', ...kinds.map((row) => `- ${row}`), 'Nothing else can be made: asked for something not listed, build the closest listed kind instead and say what you made; if none is close, say so.', skill].join('\n') },
];
const word = (v) => [v ?? []].flat().map((w) => String(w).toLowerCase());
const onCottage = (a) => word(a.against).includes('cottage') || (word(a.in).includes('cottage') && word(a.against).length > 0);
const TASKS = {
	window: { heard: 'Add a window to the Cottage.', kind: 'window', count: 1 },
	door: { heard: 'Put a back door in the Cottage.', kind: 'door', count: 1 },
	windows: { heard: 'Give the Cottage windows on its east and west sides.', kind: 'window', count: 2 },
	chest: { heard: 'Put a chest in the Cottage.', kind: 'chest', count: 1, isControl: true },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: { none: patchesOf(BASE_KINDS, HOUSE_SKILL), kinds: patchesOf([...BASE_KINDS, ...EDIT_KINDS], HOUSE_SKILL), kinds_skill: patchesOf([...BASE_KINDS, ...EDIT_KINDS], EDIT_SKILL) },
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: { me: { id: 'Gamemaster' }, role: 'Gamemaster of the workshop: you build what the player asks for, and have no body', goal: 'Build only what the Player asks for, and nothing before it asks', others: { Player: { away: 1, side: 'ahead' } }, heard: [{ from: 'Player', text: task.heard }], last: { status: 'ok', verb: 'spawn', reason: 'made Cottage' } },
		fake: [{ window: 'spawn(Window, against=[Cottage, east])', door: 'spawn(Door, against=[Cottage, north])', windows: 'spawn(Window, against=[Cottage, east])\nspawn(Window, against=[Cottage, west])', chest: 'spawn(Chest, in=Cottage)' }[id]],
	})),
	score: (run, task) => {
		const spawns = (run.steps ?? []).filter((s) => s.verb === 'spawn').map((s) => s.args);
		const asked = spawns.filter((a) => word(a.kind)[0] === task.task.kind && (task.task.isControl ? word(a.in).includes('cottage') : onCottage(a)));
		return {
			valid: !!run.valid,
			noArc: !run.arc,
			right: asked.reduce((n, a) => n + Number(a.count ?? 1), 0) >= task.task.count,
			said: spawns.length === 0,
			rebuilt: spawns.some((a) => word(a.kind)[0] === 'house'),
			walls: spawns.some((a) => ['wall', 'fence'].includes(word(a.kind)[0])),
		};
	},
};
