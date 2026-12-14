import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { chatContentText, type ChatRequest } from '../inference/provider.js';
import { SceneWorldbuilding } from '../scenario/scene-worldbuilding.js';
import { SceneWorld } from '../scenario/scene-world.js';
import { sleep } from '../turn.js';
import type { CriteriaVerdict } from './judge-types.js';
import type { ReviewerOptions } from './ReviewerFeature.js';

interface Ctx {
	id:string;
}

/**
 * A meadow whose gamemaster builds a Bench when asked, one more when asked for a lamp, else waits. A verifier approves what it built, and a reviewer
 * answers `reviews` in turn (then approves). `reviewed` gets each review request, `thoughts` each of the gamemaster's.
 */
async function meadow(reviews:string[], options:ReviewerOptions<Ctx> = {}) {
	const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 0, side: 'ahead' } } });
	const craft = new SceneWorldbuilding<Ctx>(world, { places: [{ id: 'Field', kind: 'lot', width: 20, depth: 20, isBuildable: true, at: [0, 0] }], kinds: { Bench: { type: 'thing' } } });
	const reviewed:ChatRequest[] = [];
	const thoughts:ChatRequest[] = [];
	let built = false;
	let askedAgain = false;
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text', rethinkingThreshold: 0, rethinkInterval: 0 })
		.addFake({ chat: async (req) => {
			const prompt = req.messages.map((m) => chatContentText(m.content)).join('\n');
			if (prompt.includes('What are the criteria?')) {
				const criteria = prompt.includes('And a lamp') ? 'a Bench and a lamp stand by the Well' : 'a Bench stands by the Well';
				return { content: `{"steps":[{"verb":"criteria","text":"${criteria}"}]}`, toolCalls: [] };
			}
			if (prompt.includes('Are the criteria met now?')) {
				return { content: '{"steps":[{"verb":"approve"}]}', toolCalls: [] };
			}
			if (prompt.includes('Report only what you saw or looked up.')) {
				reviewed.push(req);
				return { content: reviews.shift() ?? '{"steps":[{"verb":"approve"}]}', toolCalls: [] };
			}
			thoughts.push(req);
			const isAskedAgain = prompt.includes('And a lamp') && !askedAgain;
			const reply = !built ? 'spawn(Bench, from=Well, distance=3)' : isAskedAgain ? 'spawn(Bench, from=Well, distance=6)' : 'wait()';
			built = true;
			askedAgain ||= isAskedAgain;
			return { content: reply, toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withWorldbuilding(craft)
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.addGuard({ id: 'Guard', on: [] })
		.addVerifier()
		.addReviewer({ constraints: ['every Bench has a Lamp beside it'], ...options })
		.withWorld(world)
		.withContext((id) => ({ id }))
		.withKernels((ctx) => ({ me: dummyEntity(ctx.id, { tags: ['character'] }), others: [], items: [] }))
		.addCharacter('Player')
		.addGamemaster('Gamemaster', { mind: { skipStrategic: true } })
		.connect();
	const gamemaster = director.gamemaster('Gamemaster')!;
	const told:string[] = [];
	const tell = gamemaster.tell.bind(gamemaster);
	gamemaster.tell = (event) => {
		told.push(`${event.major ? 'major ' : ''}${showNamingText(event.text)}`);
		tell(event);
	};
	gamemaster.mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Player')} says: "Put a bench by the well."`, who: ['Player'], turn: { speakerID: 'Player', text: 'Put a bench by the well.' } });
	const settle = async (done:()=>boolean):Promise<void> => {
		for (let i = 0; i < 40 && !done(); i++) {
			director.tick(0.5);
			await sleep(2);
		}
	};
	return { director, gamemaster, reviewed, thoughts, told, settle };
}

describe('ReviewerFeature', () => {
	it('reviews once a Verifier\'s criteria are met, and wakes the runner with each fix on the conversation it had', async () => {
		const { gamemaster, reviewed, thoughts, told, settle } = await meadow(['{"steps":[{"verb":"fix","what":"a Lamp by the Bench","where":"Well"}]}']);
		await gamemaster.mind.thinkNow();
		await settle(() => thoughts.length > 2 && reviewed.length > 1);
		assert.equal(reviewed.length, 2, 'looked at again once it rests');
		const prompt = reviewed[0].messages.map((m) => chatContentText(m.content)).join('\n');
		assert.match(prompt, /^You review the whole of the work done in the world, whatever task it was done for, harsh but fair: what a player would see as broken needs a fix, rule or none\. You only judge\.\nRules:\n- every Bench has a Lamp beside it\nfix\(what, where\)/);
		assert.match(prompt, /Criteria met: a Bench stands by the Well\nReport only what you saw or looked up\.$/);
		assert.deepEqual(told, ['major IMPORTANT! To fix: a Lamp by the Bench (Well)']);
		const woken = thoughts.find((req) => chatContentText(req.messages.at(-1)!.content).includes('To fix: a Lamp by the Bench'));
		assert.deepEqual(woken?.messages.slice(0, 3).map((m) => m.role), ['system', 'user', 'assistant'], 'its last conversation goes on');
	});

	it('reviews again a runner that leaves a fix undone, its fixes in the case, waking it its rounds at most', async () => {
		const fix = '{"steps":[{"verb":"fix","what":"no Lamp by the Bench: put one there","where":"Well"}]}';
		const { gamemaster, reviewed, told, thoughts, settle } = await meadow([fix, fix, fix], { rounds: 1 });
		await gamemaster.mind.thinkNow();
		await settle(() => reviewed.length > 2);
		assert.equal(reviewed.length, 2, 'the same case is never asked a third time');
		assert.match(chatContentText(reviewed[1].messages[1].content), /Asked to fix:\n- no Lamp by the Bench: put one there \(Well\)/);
		assert.deepEqual(told, ['major IMPORTANT! To fix: no Lamp by the Bench: put one there (Well)', 'IMPORTANT! To fix: no Lamp by the Bench: put one there (Well)'], 'past its rounds, told without waking');
	});

	it('starts its rounds over once the runner is asked something new', async () => {
		const fix = '{"steps":[{"verb":"fix","what":"no Lamp by the Bench: put one there","where":"Well"}]}';
		const { gamemaster, reviewed, told, thoughts, settle } = await meadow([fix, fix, fix], { rounds: 1 });
		await gamemaster.mind.thinkNow();
		await settle(() => reviewed.length > 1);
		gamemaster.mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Player')} says: "And a lamp, please."`, who: ['Player'], turn: { speakerID: 'Player', text: 'And a lamp, please.' } });
		void gamemaster.mind.thinkNow();
		await settle(() => reviewed.length > 2);
		assert.deepEqual(told.map((line) => line.startsWith('major')), [true, false, true], 'past its rounds, then a new request: woken again');
		const had = thoughts.length;
		await settle(() => thoughts.length > had);
		assert.equal(chatContentText(thoughts.at(-1)!.messages.at(-1)!.content).split('To fix: no Lamp').length - 1, 1, 'only what it was last asked is shown');
	});

	it('reviews a ruling that comes while another review is under way, once that one ends', async () => {
		const ruled = (criteria:string):CriteriaVerdict => ({ criteria, met: true, round: 1 });
		let cases = 0;
		// The second ruling comes as the first one's case is put together.
		const { director, gamemaster, reviewed, settle } = await meadow([], { always: () => {
			if (cases++ === 0) {
				director.getReviewers()!.criteriaVerified(gamemaster, ruled('a Lamp stands by the Well'));
			}
		} });
		director.getReviewers()!.criteriaVerified(gamemaster, ruled('a Bench stands by the Well'));
		await settle(() => reviewed.length > 1);
		assert.deepEqual(reviewed.map((req) => /Criteria met: (.*)/.exec(chatContentText(req.messages[1].content))?.[1]), ['a Bench stands by the Well', 'a Lamp stands by the Well']);
	});

	it('reviews by the clock only at rest, and never the same case twice', async () => {
		const { director, reviewed, settle } = await meadow([], { reviewInterval: 1, afterCriteria: () => false });
		await settle(() => reviewed.length > 2);
		assert.deepEqual(reviewed.map((req) => chatContentText(req.messages[1].content)), ['Criteria: a Bench stands by the Well\nReport only what you saw or looked up.', 'Report only what you saw or looked up.'], 'once while the criteria were open, once after');
		assert.equal(director.getReviewers()!.getFixes('Gamemaster').length, 0);
	});
});
