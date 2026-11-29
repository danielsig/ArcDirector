// Trial (13d): asked to "fix the furniture" of a house it built, a 12B gamemaster built a second house. Its sight folded
// the furniture into "furnitures" (no names), and the house skill showed again for the older line "make a house". Arms:
// `before` (that sight, and the house skill), `after` (each thing named in sight, the rearrange skill). Counted: `rebuilt`
// (a new House), `moved` (a move of a thing inside), `right` (moved or removed something, and built no house).
//
//   node scripts/trial.mjs scripts/trials/fix-furniture-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/fix-furniture-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema
const BEFORE = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods. *CottageTable1* next to *Cottage*. furnitures. *CottageDoor* (open) 1m south. *Barrel* 3m southeast.';
const AFTER = 'sight:\nFrom the Player, who faces north: A quiet meadow ringed by woods. *CottageTable1* next to *Cottage*. *CottageBed1* in *Cottage* 2m north. *Chair1* in *Cottage* 1m north. *CottageChest1* in *Cottage* 1m east. *Bookshelf* in *Cottage* 2m west. *CottageDoor* (open) 1m south. *Barrel* 3m southeast.';
const HOUSE_SKILL = 'Skill, house (a house to live in): A House is one spawn: width and depth in cells (5 to 8 is homely), its door on the side it faces, so face it toward the Player or a road. Then furnish it in=its name: a Bed against the back wall, a Table and Chairs, a Chest.\nFor example:\nspawn(House, as=Cottage, from=me, toward=north, distance=10, width=6, depth=5, facing=south)\nspawn(Bed, in=Cottage, against=north)';
const REARRANGE_SKILL = 'Skill, rearrange (moving what is already there): What is already there is moved with move, by its name as sight shows it, never built again: never a new house to fix one. Inside a house, things go in=the house, against a wall side (north, south, east, west), or by=another thing. Take away what is too much with remove.\nFor example:\nmove(Bed2, in=Cottage, against=north)\nmove(Table3, in=Cottage)\nmove(Chair4, by=Table3)\nremove(Chair5)';
const KINDS = ['You have no body: you cannot walk, carry or use things yourself; you build and direct the world.', 'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.', 'Kinds you can spawn (what each takes):', '- House: a wooden house with a roof, width by depth cells, its door on the side it faces; takes width, depth', '- Bed', '- Table', '- Chair', '- Chest', '- Bookshelf', '- Barrel'].join('\n');
const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', against: 'string[]?', on: 'string?' };
const VERBS = {
	spawn: { args: { kind: 'string', as: 'string?', count: 'number?', width: 'number?', depth: 'number?', facing: 'string[]?', ...PLACE }, help: 'puts something new down, as spawn(kind, name=value, …) with from=a thing it starts from; toward=a side or a thing; distance=paces; in=a place or thing it is inside; by=a thing it is beside; against=a thing it touches, or a side of the in/from thing; as=its name. e.g. spawn(Bench, from=Well, toward=east, distance=3)', run: () => 'ok' },
	move: { args: { thing: 'string', facing: 'string[]?', ...PLACE }, help: 'puts a thing somewhere else, as move(thing, name=value, …) with the same args as spawn. e.g. move(Chest1, from=Well, toward=north, distance=4)', run: () => 'ok' },
	remove: { args: { thing: 'string' }, help: 'takes a thing or a character away', run: () => 'ok' },
};
const patchesOf = (sight, skill) => [
	{ verbs: VERBS },
	{ in: 'user', replace: [/sight:\n[^\n]*/, sight] },
	{ in: 'user', append: `${KINDS}\n${skill}` },
];

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: { before: patchesOf(BEFORE, HOUSE_SKILL), after: patchesOf(AFTER, REARRANGE_SKILL) },
	tasks: [
		{ id: 'fix', heard: ['make a house', 'fix the furniture, it\'s horrible'] },
		{ id: 'bed', heard: ['make a house', 'the bed is in a silly place, put it against the north wall'] },
	].map(({ id, heard }) => ({
		id,
		scene: {
			me: { id: 'Gamemaster' },
			role: 'Gamemaster of the workshop: you build what the player asks for, and have no body',
			goal: 'Build only what the Player asks for, and nothing before it asks',
			others: { Player: { away: 1, side: 'ahead' } },
			heard: heard.map((text) => ({ from: 'Player', text })),
			// As in the game: it built the Cottage and furnished it, the last step a chest.
			last: { status: 'ok', verb: 'spawn', reason: 'made CottageChest1' },
		},
		fake: [id === 'fix' ? 'move(CottageBed1, in=Cottage, against=north)' : 'spawn(House, as=Cottage2, from=me, toward=north, distance=6)'],
	})),
	score: (run) => {
		const steps = run.steps ?? [];
		const rebuilt = steps.some((s) => s.verb === 'spawn' && String(s.args.kind).toLowerCase() === 'house');
		const changed = steps.some((s) => s.verb === 'move' || s.verb === 'remove');
		return { valid: !!run.valid, noArc: !run.arc, rebuilt, moved: steps.some((s) => s.verb === 'move'), right: changed && !rebuilt };
	},
};
