// Trial: what in the workshop's prompt pulls the gamemaster off the land plan (2h) once it has land verbs.
//
// The tasks, land, verbs, play and score are `land-verbs-trial.mjs`'s, in its `at` arm's words: `zone(name, kind=, at=,
// size=, border=)` and `road(a, b)`. Every arm shows that land; each takes one thing out of the way of it:
//
// - `base`: the workshop's prompt as it is, the land after it.
// - `noSpots`: no Spots and no Points (the places of the map round the player), so the landmarks are the only places.
// - `noSkills`: no skill (how-tos that build a town, farm or castle house by house with spawn and dig), nor their names.
// - `kindsWorded`: each land kind's ground worded as where it may go (`only on flat land`), so it cannot read as a kind.
// - `all`: all three.
// - `allKeepPoints`: `all` with the Points kept, named off a thing or a landmark (as the game shows them beside its land).
//
// Counted: as `land-verbs-trial.mjs` counts its `at` arm.
//
//   node scripts/trial.mjs scripts/trials/land-prompt-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/land-prompt-trial.mjs --models google/gemma-4-12b-qat --samples 4 --reasoning 512 --cap 4 --budget 600 --progress 10,50
import land, { KINDS, LAND, VERBS } from './land-verbs-trial.mjs';

/** Where each ground lets a kind go. */
const WHERE = { flat: 'flat land', high: 'high land', low: 'low land', coast: 'the coast' };

/** The land with its kinds worded as where each may go. */
const LAND_WORDED = LAND.replace(/Land kinds[\s\S]*$/, [
	'Land kinds (the only words zone kind= takes):',
	...Object.entries(KINDS).map(([kind, [what, needs]]) => `- ${kind}: ${what}${needs ? `, only on ${WHERE[needs]}` : ''}`),
].join('\n'));

const NO_SPOTS = { in: 'user', replace: [/\nSpots \(a spot[\s\S]*?(?=\nspawn puts it exactly)/, ''] };
const ONLY_POINTS = [
	{ in: 'user', replace: [/\nSpots \(a spot[\s\S]*?(?=\nPoints \(a point)/, ''] },
	{ in: 'user', replace: [/named by its paces from a thing or a spot\)/, 'named by its paces from a thing or a landmark)'] },
];
/** The skills out of the first user message, where it has any: an ask no skill fits (the volcano's) has none to take out. */
const NO_SKILLS = {
	rewrite: (messages) => {
		const at = messages.findIndex((m) => m.role === 'user');
		return messages.with(at, { ...messages[at], content: messages[at].content.replace(/\nSkill, [\s\S]*?recall one to read it\./, '') });
	},
};

/** An arm: the `at` verbs, `text` as the land, and `patches`. */
const arm = (text, ...patches) => [{ verbs: VERBS.at }, ...patches, { in: 'user', at: 0, append: text }];

export default {
	models: ['google/gemma-4-12b-qat'],
	play: (scene, settings) => land.play({ ...scene, variant: 'at' }, settings),
	variants: {
		base: arm(LAND),
		noSpots: arm(LAND, NO_SPOTS),
		noSkills: arm(LAND, NO_SKILLS),
		kindsWorded: arm(LAND_WORDED),
		all: arm(LAND_WORDED, NO_SPOTS, NO_SKILLS),
		allKeepPoints: arm(LAND_WORDED, ...ONLY_POINTS, NO_SKILLS),
	},
	tasks: Object.entries(land.TASKS).map(([id, task]) => ({ id, scene: { ask: task.ask }, fake: [task.fake.join('\n')] })),
	score: (run, task) => land.score({ ...run, variant: 'at' }, task),
	TASKS: land.TASKS,
};
