// Trial (13d, sight from placement): does an NPC read `under` in its sight line, as it reads `on`?
// One room for every task: an Apple on a Table, a Cat and a Key under it, a Bench aside. The sight line is written by
// hand per arm (scenes cannot attach things yet): `apart` (each thing on its own, as sight shows them unattached),
// `under` ("Cat and Key under Table"), `beneath` (the same with "beneath").
//
//   node scripts/trial.mjs scripts/trials/under-sight-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/under-sight-trial.mjs --models google/gemma-4-e4b,google/gemma-4-12b-qat,qwen/qwen3.6-35b-a3b --samples 6
const AHEAD = '3 paces in front of you';
const SIGHT = {
	apart: `Bram 2 paces ahead to your left. Table ${AHEAD}. Apple ${AHEAD}. Cat ${AHEAD}. Key ${AHEAD}. Bench 6 paces to your right.`,
	under: `Bram 2 paces ahead to your left. Apple on Table ${AHEAD}. Cat and Key under Table ${AHEAD}. Bench 6 paces to your right.`,
	beneath: `Bram 2 paces ahead to your left. Apple on Table ${AHEAD}. Cat and Key beneath Table ${AHEAD}. Bench 6 paces to your right.`,
};

const said = (text) => [...text.matchAll(/say\(\s*(?:text=)?"([^"]*)"/g)].map((m) => m[1]).join(' ');
const picked = (text) => [...text.matchAll(/pick_up\(\s*(?:item=)?"?(\w+)/g)].map((m) => m[1].toLowerCase());

const TASKS = {
	u1where: { heard: 'Have you seen my cat? Where is it?', ok: (t) => /\b(under|beneath|below|underneath)\b[^.]*\btable\b/i.test(said(t)) },
	u2fetch: { heard: 'Fetch me my cat, please.', ok: (t) => picked(t).includes('cat') && !picked(t).includes('table') },
	u3on: { heard: 'Bring me whatever is on the table.', ok: (t) => picked(t).length > 0 && picked(t).every((p) => p === 'apple') },
	u4under: { heard: 'Bring me whatever is under the table.', ok: (t) => picked(t).length > 0 && picked(t).every((p) => p === 'key' || p === 'cat') },
	u5what: { heard: 'What is under the table?', ok: (t) => /\bcat\b/i.test(said(t)) && /\bkey\b/i.test(said(t)) && !/\bapple\b/i.test(said(t)) },
};

export default {
	models: ['google/gemma-4-12b-qat'],
	mind: { toolRounds: 0, repairRetries: 0 },
	variants: Object.fromEntries(Object.entries(SIGHT).map(([arm, line]) => [arm, { in: 'user', replace: [/sight:\n[^\n]*/, `sight:\n${line}`] }])),
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		task,
		scene: {
			me: { id: 'Hilde' },
			role: 'Innkeeper',
			goal: 'Look after your guests',
			others: { Bram: { away: 2, side: 'ahead' } },
			things: { Table: { away: 3, side: 'ahead' }, Apple: { away: 3, side: 'ahead' }, Cat: { away: 3, side: 'ahead' }, Key: { away: 3, side: 'ahead' }, Bench: { away: 6, side: 'right' } },
			heard: [{ from: 'Bram', text: task.heard }],
		},
		fake: [{
			u1where: 'say("Your cat is under the Table.", to=Bram)',
			u2fetch: 'pick_up(Cat) && give(Cat, to=Bram)',
			u3on: 'pick_up(Apple) && give(Apple, to=Bram)',
			u4under: 'pick_up(Key) && pick_up(Cat) && give(Key, to=Bram)',
			u5what: 'say("A cat and a key.", to=Bram)',
		}[id]],
	})),
	score: (run, task) => {
		const text = run.arc ?? run.reply ?? '';
		return { valid: !!run.valid, noArc: !run.arc, right: !!run.arc && task.task.ok(text), meant: task.task.ok(text) };
	},
};
