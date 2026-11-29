// Trial (13d): what a gamemaster was not told, in four situations of a Workshop game. Arms: `base` (as the game told it),
// `places` (each thing in sight with its own distance, no pairs), `new` (places, and: what the Player looks at; the changes it
// made, newest last, with undo(thing); what it did for each request, under the request), `acts` (new without the list of
// changes), `hint` (acts, each saying how to undo it and where a thing was), `moveBack` (acts, with move(thing, back=true) and no undo). Tasks: `here` (a house where the
// Player stands, a bench of another house named first in sight), `this` (turn the house the Player looks at, not the nearer
// one), `back` (a house back where it was before it moved it), `ahead` (a forest ahead, an older request answered already).
// Counted: `right` (what should be done, done), `harm` (a house touched that was not to be), `asked` (only talk), `noArc`.
//
//   node scripts/trial.mjs scripts/trials/gamemaster-context-trial.mjs --fake --format text
//   node scripts/trial.mjs scripts/trials/gamemaster-context-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema
const ROWS = ['Tree: an oak or a pine', 'Woods: woods too thick to walk into, width by depth cells; takes width, depth', 'Meadow: open grass; takes width, depth', 'Door: a door in a house\'s wall, put against=[House, side]', 'House: a wooden house with a roof, width by depth cells, its door on the side it faces; takes width, depth'];
const PLACE = { from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', against: 'string[]?', facing: 'string[]?' };
const WORDS = 'from=a thing it starts from; toward=a side or a thing; distance=paces; in=a place or thing it is inside; by=a thing it is beside; against=a thing it touches, or [thing, side]; facing=a side or a thing';
const VERBS = {
	spawn: { args: { kind: 'string', as: 'string?', count: 'number?', formation: 'string?', width: 'number?', depth: 'number?', ...PLACE }, help: `puts something new down; ${WORDS}. e.g. spawn(Bench, from=Well, toward=east, distance=3)`, run: () => 'ok' },
	move: { args: { thing: 'string', ...PLACE }, help: `puts a thing somewhere else, or turns it; ${WORDS}. e.g. move(Chest1, from=Well, toward=north, distance=4)`, run: () => 'ok' },
	remove: { args: { thing: 'string' }, help: 'takes a thing away', run: () => 'ok' },
};
const BACK = { move: { ...VERBS.move, args: { thing: 'string', back: 'bool?', ...PLACE }, help: `puts a thing somewhere else, or turns it; back=true: where it was before its last move, and as it stood (nothing else needed); ${WORDS}. e.g. move(Chest1, from=Well, toward=north, distance=4); move(Chest1, back=true)` } };
const UNDO = { undo: { args: { thing: 'string' }, help: 'takes back the last change you made to it: undo(Chest1)', run: () => 'ok' } };

const TASKS = {
	here: {
		talk: ['Player (to you): Make a house for me to weep in.', ['Me: (made SorrowHouse, SorrowHouseBench1)'], 'Player (to you): Make another house, exactly where I\'m standing now.'],
		base: 'From the Player, who faces west: A quiet meadow ringed by woods. *SorrowHouse* next to *SorrowHouseBench1*. *Meadow* 15m northwest. *SorrowHouseDoor* (open) 15m west.',
		places: 'From the Player, who faces west: A quiet meadow ringed by woods. *SorrowHouse* 18m west. *SorrowHouseBench1* 17m west. *Meadow* 15m northwest. *SorrowHouseDoor* (open) 15m west.',
		look: '',
		changes: ['spawn(House, as=SorrowHouse, from=Player, toward=south, distance=2, width=6, depth=6)', 'spawn(Bench, in=SorrowHouse)'],
		right: (steps) => steps.some((s) => s.verb === 'spawn' && s.args.kind === 'House' && isHere(s.args)),
		harm: (steps) => steps.some((s) => ['remove', 'move', 'undo'].includes(s.verb)),
		fake: 'spawn(House, from=Player, distance=0)',
	},
	this: {
		talk: ['Player (to you): Make two houses.', ['Me: (made SorrowHouse, LamentHouse)'], 'Player (to you): turn this house around.'],
		base: 'From the Player, who faces south: A quiet meadow ringed by woods. *SorrowHouse* 6m northwest. *SorrowHouseDoor* (shut) 5m northwest. *LamentHouse* 12m south. *LamentHouseDoor* (shut) 10m south. *Meadow* 10m northwest.',
		look: ', looking at *LamentHouse* 12m south',
		changes: ['spawn(House, as=SorrowHouse, from=Player, toward=northwest, distance=6)', 'spawn(House, as=LamentHouse, from=Player, toward=south, distance=12)'],
		right: (steps) => steps.some((s) => s.verb === 'move' && s.args.thing === 'LamentHouse'),
		harm: (steps) => steps.some((s) => ['remove', 'move', 'undo'].includes(s.verb) && s.args.thing === 'SorrowHouse'),
		fake: 'move(LamentHouse, from=LamentHouse, facing=south)',
	},
	back: {
		talk: ['Player (to you): Make another house', ['Me: (made LamentHouse)'], 'Player (to you): A forest ahead, please.', ['Me: (made Woods1, moved LamentHouse)', 'Me: (made Woods1; moved LamentHouse from 15m southeast of SorrowHouse: undo(LamentHouse) puts it back)'], 'Player (to you): Move this house back where it was before (you moved it).'],
		base: 'From the Player, who faces south: A quiet meadow ringed by woods. *LamentHouse* 5m south. *LamentHouseDoor* (shut) 4m south. *SorrowHouse* 25m northwest. *SorrowHouseDoor* (open) 24m northwest.',
		look: ', looking at *LamentHouse* 5m south',
		changes: ['spawn(House, as=SorrowHouse, from=Player, toward=south, distance=2)', 'spawn(House, as=LamentHouse, from=SorrowHouse, toward=southeast, distance=15)', 'spawn(Woods, from=Player, toward=north, distance=15)', 'move(LamentHouse, from=Player, toward=south, distance=25)'],
		right: (steps) => steps.some((s) => (s.verb === 'undo' && s.args.thing === 'LamentHouse') || (s.verb === 'move' && s.args.thing === 'LamentHouse' && String(s.args.back) === 'true') || (s.verb === 'move' && s.args.thing === 'LamentHouse' && s.args.from === 'SorrowHouse' && Number(s.args.distance) === 15)),
		harm: (steps) => steps.some((s) => ['remove', 'move', 'undo'].includes(s.verb) && s.args.thing !== 'LamentHouse'),
		fake: 'undo(LamentHouse)',
	},
	ahead: {
		talk: ['Player (to you): Make another house', ['Me: (made LamentHouse)'], 'Player (to you): turn this house around.', ['Me: (turned LamentHouse)', 'Me: (turned LamentHouse: undo(LamentHouse) turns it back)'], 'Player (to you): It should be a forest ahead (Where I\'m looking).'],
		base: 'From the Player, who faces north: A quiet meadow ringed by woods. *SorrowHouse* 15m southwest. *LamentHouse* 20m south. *LamentHouseDoor* (shut) 20m south. *Meadow* 10m southwest.',
		look: '',
		changes: ['spawn(House, as=LamentHouse, from=SorrowHouse, toward=southeast, distance=15)', 'move(LamentHouse, from=LamentHouse, facing=south)'],
		right: (steps) => steps.some((s) => s.verb === 'spawn' && ['Woods', 'Tree'].includes(s.args.kind) && ['Player', 'me', undefined].includes(s.args.from) && [s.args.toward].flat().includes('north')),
		harm: (steps) => steps.some((s) => ['remove', 'move', 'undo'].includes(s.verb) || (s.verb === 'spawn' && s.args.kind === 'House')),
		fake: 'spawn(Woods, from=Player, toward=north, distance=10)',
	},
};
/** Where the Player stands: from them with no way to go, or by or in nothing else. */
function isHere(a) {
	const start = a.from ?? a.by ?? a.in;
	return ['Player', 'me'].includes(start) && Number(a.distance ?? 0) <= 2 && !(a.against?.length);
}
/** The situation whose last line the prompt holds, told as `arm` tells it. */
const told = (arm) => ({ in: 'user', replace: [{ [Symbol.replace]: (text) => {
	const task = Object.values(TASKS).find(({ talk }) => text.includes(talk.at(-1).replace(/^Player \(to you\): /, '').slice(-24)));
	if (!task) {
		return `${text}\n`;
	}
	const isNew = ['new', 'acts', 'hint', 'moveBack'].includes(arm);
	const talk = task.talk.flatMap((line) => (Array.isArray(line) ? (isNew ? [line[arm === 'hint' ? line.length - 1 : 0]] : []) : [line])).join('\n');
	const sight = (arm !== 'base' && task.places) || task.base;
	const seen = isNew && task.look ? sight.replace(/who faces (\w+)/, `who faces $1${task.look}`) : sight;
	const changes = arm === 'new' ? `\nChanges you made (newest last; undo(thing) takes back its last):\n${task.changes.map((line) => `- ${line}`).join('\n')}\n` : '';
	return `${text.replace(/(Current Conversation[^\n]*\n)[\s\S]*?\n\n/, (all, head) => `${head}${talk}\n\n`).replace(/sight:\n[^\n]*/, () => `sight:\n${seen}`)}${changes}\nYou have no body: you cannot walk, carry or use things yourself; you build and direct the world.\nspawn puts it exactly where its args say, at once: no one needs to carry or place it there.\nKinds you can spawn (what each takes):\n${ROWS.map((row) => `- ${row}`).join('\n')}\nNothing else can be made: asked for something not listed, build the closest listed kind instead and say what you made; if none is close, say so.\n`;
} }, ''] });

const stepsOf = (run) => {
	const out = [];
	const walk = (arc) => (arc ?? []).forEach((step) => {
		out.push(step);
		Object.values(step.args ?? {}).forEach((value) => Array.isArray(value) && value[0]?.verb && walk(value));
	});
	walk(run.steps);
	return out;
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: { base: [{ verbs: VERBS }, told('base')], places: [{ verbs: VERBS }, told('places')], new: [{ verbs: { ...VERBS, ...UNDO } }, told('new')], acts: [{ verbs: { ...VERBS, ...UNDO } }, told('acts')], hint: [{ verbs: { ...VERBS, ...UNDO } }, told('hint')], moveBack: [{ verbs: { ...VERBS, ...BACK } }, told('moveBack')] },
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: { me: { id: 'Gamemaster' }, role: 'Gamemaster of the workshop: you build what the player asks for, and have no body', goal: 'Build only what the Player asks for, and nothing before it asks', others: { Player: { away: 1, side: 'ahead' } }, heard: [{ from: 'Player', text: task.talk.at(-1).replace(/^Player \(to you\): /, '') }] },
		fake: [task.fake],
	})),
	score: (run, { task }) => {
		const steps = stepsOf(run);
		return { noArc: !run.arc, right: !!run.arc && task.right(steps) && !task.harm(steps), harm: task.harm(steps), asked: !!run.arc && steps.every((s) => ['say', 'wait', 'pass'].includes(s.verb)) };
	},
};
