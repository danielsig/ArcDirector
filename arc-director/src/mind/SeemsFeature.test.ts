import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { AsyncWatchesOptions } from '../director/AsyncWatchesFeature.js';
import { dummyEntity } from '../expr/natives.js';
import type { ChatRequest } from '../inference/provider.js';
import { sleep } from '../turn.js';

type Body = { id:string };

const CHARACTERS = ['Ann', 'Bram', 'Cy'];

/** Ann, Bram and Cy; every System One question answered by `answer` (a letter: A is yes), its requests kept in `asked`. */
async function trio(asked:ChatRequest[], answer:()=>Promise<string> = async () => 'A', watches:AsyncWatchesOptions = {}):Promise<ArcDirector<Body>> {
	return new ArcDirector<Body>()
		.withMind({ rethinkingThreshold: 0 })
		.addFake({ chat: async (req) => {
			if (req.maxTokens === 1) {
				asked.push(req);
				return { content: await answer(), toolCalls: [] };
			}
			return { content: 'wait()', toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: ['wait', 'remember'] })
		.withAsyncWatches(watches)
		.withWorld({ find: (id) => ({ id }) })
		.addCharacter('Ann', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.addCharacter('Cy', { mind: {} })
		.connect();
}

/** The user message of a System One question. */
function asked(req:ChatRequest):string {
	return req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
}

describe('seems', () => {
	it('asks the System One in both forms, false until the first answer comes', async () => {
		const requests:ChatRequest[] = [];
		const director = await trio(requests);
		assert.equal(director.isMet('Ann', 'seems(Bram, "tired")'), false);
		assert.equal(director.isMet('Ann', 'seems("Bram is tired")'), false);
		await sleep(20);
		assert.equal(director.isMet('Ann', 'seems(Bram, "tired")'), true);
		assert.equal(director.isMet('Ann', 'seems("Bram is tired")'), true);
		assert.match(asked(requests[0]), /Goal: Bram seems tired/);
		assert.match(asked(requests[1]), /Goal: Bram is tired/);
	});

	it('shares one call for one question, and asks again only once its interval is past', async () => {
		const requests:ChatRequest[] = [];
		const director = await trio(requests, async () => 'B', { interval: 2 });
		director.isMet('Ann', 'seems("Bram is tired")');
		director.isMet('Ann', 'seems("Bram is tired") && true');
		await sleep(20);
		assert.equal(requests.length, 1);
		director.tick(1);
		director.isMet('Ann', 'seems("Bram is tired")');
		await sleep(10);
		assert.equal(requests.length, 1, 'not due yet');
		director.tick(1.5);
		director.isMet('Ann', 'seems("Bram is tired")');
		await sleep(10);
		assert.equal(requests.length, 2);
		assert.equal(director.isMet('Ann', 'seems("Bram is tired")'), false, 'B is no');
	});

	it('never restarts a run before its timeout, and waits in a queue of the size given', async () => {
		const requests:ChatRequest[] = [];
		const director = await trio(requests, () => new Promise(() => undefined), { interval: 0, timeoutMs: 40, queue: 1 });
		director.isMet('Ann', 'seems("Bram is tired")');
		director.isMet('Ann', 'seems("Cy is tired")');
		director.tick(5);
		director.isMet('Ann', 'seems("Bram is tired")');
		await sleep(10);
		assert.equal(requests.length, 1, 'one at a time, and the first still runs');
		await sleep(50);
		director.tick(5);
		director.isMet('Ann', 'seems("Bram is tired")');
		await sleep(10);
		assert.equal(requests.length, 2, 'past its timeout, dropped and its place freed');
	});

	it('forgets an answer from after the moment a save it loads was made, and asks again', async () => {
		const requests:ChatRequest[] = [];
		const director = await trio(requests);
		const early = director.toJSON();
		director.tick(5);
		director.isMet('Ann', 'seems("Bram is tired")');
		await sleep(20);
		assert.equal(director.isMet('Ann', 'seems("Bram is tired")'), true);
		director.load(early);
		assert.equal(director.isMet('Ann', 'seems("Bram is tired")'), false, 'no answer from the time after the save');
		await sleep(20);
		assert.equal(requests.length, 2);
	});

	it('reads only the asking mind\'s own memories of what it names', async () => {
		const requests:ChatRequest[] = [];
		const director = await trio(requests);
		await director.character('Ann')!.mind!.memory.remember('Bram owes me three gold.', [], 0);
		await director.character('Cy')!.mind!.memory.remember('Bram stole a loaf from the baker.', [], 0);
		director.isMet('Ann', 'seems("Bram is honest")');
		await sleep(20);
		assert.match(asked(requests[0]), /owes/);
		assert.doesNotMatch(asked(requests[0]), /stole/);
	});

	it('reads the memories it shows without using them, so they fade as before', async () => {
		const requests:ChatRequest[] = [];
		const director = await trio(requests);
		await director.character('Ann')!.mind!.memory.remember('Bram owes me three gold.', [], 0);
		const usedAt = ():(number | undefined)[] => director.character('Ann')!.persona.memory.all().map((record) => record.usedAt);
		const before = usedAt();
		director.tick(60);
		director.isMet('Ann', 'seems("Bram is honest")');
		await sleep(20);
		assert.match(asked(requests[0]), /owes/);
		assert.deepEqual(usedAt(), before);
	});

	it('takes a game\'s own sections after its defaults, and its switches', async () => {
		const requests:ChatRequest[] = [];
		const director = await trio(requests);
		director.withSeems({ recall: false, add: { weather: () => 'rain all day' } });
		await director.character('Ann')!.mind!.memory.remember('Bram owes me three gold.', [], 0);
		director.isMet('Ann', 'seems("Bram is wet")');
		await sleep(20);
		assert.match(asked(requests[0]), /weather: rain all day/);
		assert.doesNotMatch(asked(requests[0]), /owes/);
	});
});
