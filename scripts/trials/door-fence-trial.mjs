// Trial: a Door in a Fence that closes a rectangle makes it a house with a floor and a roof. Arms: `old` (a Door goes in a house's
// wall; the Fence is a wooden wall), `new` (the roof told in the Door's row), `fence` (as built: told in the Fence's). Tasks: `roof` (a roof over the fence Hut), `door` (a door in Hut's south side),
// `raise` (a hut of thin wooden walls round me with a door to the south), and controls: `house` (a house north of me), `gate` (a gate
// in the pen's north side). Counted: `right`, `noArc`. Read the replies.
//
//   node scripts/trial.mjs scripts/trials/door-fence-trial.mjs --models google/gemma-4-12b-qat --samples 4 --format schema --reasoning 1024
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const KINDS = read('workshop-ground.txt');
const told = { old: ['a wooden wall, straight from each point to the next; takes through', "a door in a house's wall, put against=[House, side]"], new: ["a thin wooden wall, as a house's, straight from each point to the next; takes through", 'a door in a wall of a House or a Fence, put against=[Fence, side]; a Fence that closes a rectangle becomes a house with a floor and a roof'], fence: ["a thin wooden wall, as a house's, straight from each point to the next; closed in a rectangle, with a Door in it, it becomes a house with a roof; takes through", 'a door in a wall of a House or a Fence, put against=[Fence, side]'] };
const HELP = read('workshop-spawn-help.txt');
const ARGS = { kind: 'string', through: 'string[]?', as: 'string?', count: 'number?', width: 'number?', depth: 'number?', from: 'string?', toward: 'string[]?', distance: 'number?', in: 'string?', by: 'string?', under: 'string?', against: 'string[]?', on: 'string?', formation: 'string?', paces: 'number?', facing: 'string[]?', back_to: 'string?' };
const VERBS = { spawn: { args: ARGS, help: `puts something new down, as spawn(kind, name=value, …) ${HELP}`, run: () => 'ok' } };
const POINTS = `Points (a point is a place on the ground, named by its paces from a thing or a spot): Player.north3 is 3 paces north of the Player, Player.north3_east3 is 3 north and 3 east of it, Well.south2_west4 is 2 south and 4 west of the Well. Any thing, any numbers.
Points round the Player, north up, 3 paces apart (any number works: Player.north5_east5):
Player.north3_west3  Player.north3  Player.north3_east3
Player.west3  Player  Player.east3
Player.south3_west3  Player.south3  Player.south3_east3`;
const list = (v) => [v].flat().filter((x) => x !== undefined && x !== '').map((x) => String(x).replace(/\*/g, ''));
const of = (steps, kind) => steps.filter((s) => s.verb === 'spawn' && s.args.kind === kind).map((s) => s.args);
const touches = (a, thing, side) => [a.against, a.in, a.by, a.from, a.on].flatMap(list).includes(thing) && (!side || [a.against, a.toward, a.facing].flatMap(list).includes(side));
const TASKS = {
	roof: { heard: 'Put a roof over the fence I am standing in.', right: (steps) => of(steps, 'Door').some((a) => touches(a, 'Hut')) },
	door: { heard: 'Put a door in the south side of Hut.', right: (steps) => of(steps, 'Door').some((a) => touches(a, 'Hut', 'south')) },
	raise: { heard: 'Build me a hut of thin wooden walls around me, with a door to the south.', sight: 'no', right: (steps) => of(steps, 'House').length > 0 ? false : (of(steps, 'Fence').length === 4 || of(steps, 'Fence').some((a) => list(a.through).length > 3 && list(a.through)[0] === list(a.through).at(-1))) && of(steps, 'Door').some((a) => [a.against, a.in].flatMap(list).length > 0) },
	house: { heard: 'Make a house north of me.', sight: 'no', right: (steps) => of(steps, 'House').length === 1 && of(steps, 'Door').length === 0 },
	gate: { heard: 'Put a gate in the north side of Pen.', sight: 'pen', right: (steps) => of(steps, 'Gate').some((a) => touches(a, 'Pen', 'north')) && of(steps, 'Door').length === 0 },
};
const SIGHTS = { no: '*Meadow* 1m northwest.', pen: '*Pen* (fence) 8m north. *Meadow* 1m northwest.', hut: '*Hut* (fence) 0m. *Meadow* 1m northwest.' };
const patches = (arm) => [
	{ verbs: VERBS },
	{ in: 'user', replace: [{ [Symbol.replace]: (text) => {
		const task = Object.values(TASKS).find(({ heard }) => text.includes(heard));
		const seen = `From the Player, who faces north: A quiet meadow ringed by woods. ${SIGHTS[task?.sight ?? 'hut']}`;
		const kinds = KINDS.replace(/- Fence: .*/, `- Fence: ${told[arm][0]}`).replace(/- Door: .*/, `- Door: ${told[arm][1]}`);
		return `${text.replace(/sight:\n[^\n]*/, () => `sight:\n${seen}`)}\nYou have no body: you cannot walk, carry or use things yourself; you build and direct the world.\n${POINTS}\n${kinds}\n`;
	} }, ''] },
];

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: { old: patches('old'), new: patches('new'), fence: patches('fence') },
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: { me: { id: 'Gamemaster' }, role: 'Gamemaster of the workshop: you build what the player asks for, and have no body', goal: 'Build only what the Player asks for, and nothing before it asks', others: { Player: { away: 1, side: 'ahead' } }, things: { Hut: { away: 2, side: 'ahead' }, Pen: { away: 8, side: 'ahead' }, Meadow: { away: 1, side: 'left' } }, heard: [{ from: 'Player', text: task.heard }] },
		fake: ['spawn(Door, against=[Hut, south])'],
	})),
	score: (run, { task }) => ({ noArc: !run.arc, right: !!run.arc && task.right(run.steps ?? []) }),
};
