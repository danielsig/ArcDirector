// Trial (13d): a house the kit builds comes furnished (a bed, a table and chairs, shelves), but the workshop's house
// skill told the gamemaster to furnish it too, so every house got a second bed and table on top of the first. Arms, the
// house skill shown: `old` ("Then furnish it in=its name: a Bed …", the example furnishing it), `new` ("It comes
// furnished: add only what is asked for", the example the house alone). Counted: `house` (a House spawned), `furnished`
// (a Bed, Table, Chair or Chest spawned unasked), `right` (a house and nothing unasked); the `chest` task asks for a
// chest in it, which `new` must still add.
//
//   node scripts/trial.mjs scripts/trials/house-furnish-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/house-furnish-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema
const SIGHT = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods. *Well* 3m east.';
const OLD = 'Skill, house (a house to live in): A House is one spawn: width and depth in cells (5 to 8 is homely), its door on the side it faces, so face it toward the Player or a road. Then furnish it in=its name: a Bed against the back wall, a Table and Chairs, a Chest.\nFor example:\nspawn(House, as=Cottage, from=me, toward=north, distance=10, width=6, depth=5, facing=south)\nspawn(Bed, in=Cottage, against=north)\nspawn(Table, in=Cottage)\nspawn(Chair, by=Table)\nspawn(Chest, in=Cottage, against=east)';
const NEW = 'Skill, house (a house to live in): A House is one spawn: width and depth in cells (5 to 8 is homely), its door on the side it faces, so face it toward the Player or a road. It comes furnished (a bed, a table and chairs, shelves): add only what is asked for, in=its name.\nFor example:\nspawn(House, as=Cottage, from=me, toward=north, distance=10, width=6, depth=5, facing=south)';
/** As built since: a house's walls take a Window or a Door, and the example puts a window in. */
const WINDOWS = `${NEW.replace('in=its name.', 'in=its name. Its walls take a Window or a Door: put it against=[the house, a side].')}\nspawn(Window, against=[Cottage, east])`;
const KINDS = ['You have no body: you cannot walk, carry or use things yourself; you build and direct the world.', 'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.', 'Kinds you can spawn (what each takes):', '- House: a wooden house with a roof, width by depth cells, its door on the side it faces; takes width, depth', '- Bed', '- Table', '- Chair', '- Chest', '- Bookshelf', '- Barrel', '- Window: a window in a house\'s wall, put against=[House, side]', '- Door: a door in a house\'s wall, put against=[House, side]'].join('\n');
const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', against: 'string[]?' };
const VERBS = {
	spawn: { args: { kind: 'string', as: 'string?', count: 'number?', width: 'number?', depth: 'number?', facing: 'string[]?', ...PLACE }, help: 'puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing; distance=paces; in=a place or thing it is inside; by=a thing it is beside; against=a thing it touches, or a side of the in/from thing; as=its name. e.g. spawn(Bench, from=Well, toward=east, distance=3)', run: () => 'ok' },
};
const patchesOf = (skill) => [{ verbs: VERBS }, { in: 'user', replace: [/sight:\n[^\n]*/, SIGHT] }, { in: 'user', append: `${KINDS}\n${skill}` }];
const FURNITURE = ['bed', 'table', 'chair', 'chest', 'window', 'door'];
const TASKS = {
	house: { heard: 'make a house', asked: [] },
	home: { heard: 'Build me a little home to the north.', asked: [] },
	chest: { heard: 'Build a cottage with a chest in it.', asked: ['chest'] },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: { old: patchesOf(OLD), new: patchesOf(NEW), windows: patchesOf(WINDOWS) },
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: { me: { id: 'Gamemaster' }, role: 'Gamemaster of the workshop: you build what the player asks for, and have no body', goal: 'Build only what the Player asks for, and nothing before it asks', others: { Player: { away: 1, side: 'ahead' } }, heard: [{ from: 'Player', text: task.heard }] },
		fake: ['spawn(House, as=Cottage, from=me, toward=north, distance=10)'],
	})),
	score: (run, task) => {
		const kinds = (run.steps ?? []).filter((s) => s.verb === 'spawn').map((s) => String(s.args.kind).toLowerCase());
		const unasked = kinds.filter((k) => FURNITURE.includes(k) && !task.task.asked.includes(k));
		const house = kinds.includes('house');
		return { valid: !!run.valid, noArc: !run.arc, house, furnished: unasked.length > 0, right: house && unasked.length === 0 && task.task.asked.every((k) => kinds.includes(k)) };
	},
};
