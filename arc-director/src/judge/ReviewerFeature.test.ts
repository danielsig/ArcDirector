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
import type { ReviewerOptions } from './ReviewerFeature.js';

interface Ctx {
	id:string;
}

/**
 * A meadow whose gamemaster builds a Bench when asked, then waits; a verifier approves what it built, and a reviewer
 * answers `reviews` in turn (then approves). `reviewed` gets each review request, `thoughts` each of the gamemaster's.
 */
async function meadow(reviews:string[], options:ReviewerOptions<Ctx> = {}) {
	const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 0, side: 'ahead' } } });
	const craft = new SceneWorldbuilding<Ctx>(world, { places: [{ id: 'Field', kind: 'lot', width: 20, depth: 20, isBuildable: true, at: [0, 0] }], kinds: { Bench: { type: 'thing' } } });
	const reviewed:ChatRequest[] = [];
	const thoughts:ChatRequest[] = [];
	let built = false;
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text', rethinkingThreshold: 0, rethinkInterval: 0 })
		.addFake({ chat: async (req) => {
			const prompt = req.messages.map((m) => chatContentText(m.content)).join('\n');
			if (prompt.includes('What are the criteria?')) {
				return { content: '{"steps":[{"verb":"criteria","text":"a Bench stands by the Well"}]}', toolCalls: [] };
			}
			if (prompt.includes('Are the criteria met now?')) {
				return { content: '{"steps":[{"verb":"approve"}]}', toolCalls: [] };
			}
			if (prompt.includes('Report only what you saw or looked up.')) {
				reviewed.push(req);
				return { content: reviews.shift() ?? '{"steps":[{"verb":"approve"}]}', toolCalls: [] };
			}
			thoughts.push(req);
			const reply = built ? 'wait()' : 'spawn(Bench, from=Well, distance=3)';
			built = true;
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
		await settle(() => thoughts.length > 2);
		assert.equal(reviewed.length, 1);
		const prompt = reviewed[0].messages.map((m) => chatContentText(m.content)).join('\n');
		assert.match(prompt, /^You review work done in the world\. You only judge\.\nRules:\n- every Bench has a Lamp beside it\nfix\(what, where\)/);
		assert.match(prompt, /Criteria met: a Bench stands by the Well\nReport only what you saw or looked up\.$/);
		assert.deepEqual(told, ['major To fix: a Lamp by the Bench (Well)']);
		const woken = thoughts.find((req) => chatContentText(req.messages.at(-1)!.content).includes('To fix: a Lamp by the Bench'));
		assert.deepEqual(woken?.messages.slice(0, 3).map((m) => m.role), ['system', 'user', 'assistant'], 'its last conversation goes on');
	});

	it('reviews by the clock only at rest, and never the same case twice', async () => {
		const { director, reviewed, settle } = await meadow([], { reviewInterval: 1, afterCriteria: () => false });
		await settle(() => reviewed.length > 2);
		assert.deepEqual(reviewed.map((req) => chatContentText(req.messages[1].content)), ['Criteria: a Bench stands by the Well\nReport only what you saw or looked up.', 'Report only what you saw or looked up.'], 'once while the criteria were open, once after');
		assert.equal(director.getReviewers()!.getFixes('Gamemaster').length, 0);
	});
});
