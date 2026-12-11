import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import type { ChatRequest } from '../inference/provider.js';
import { SceneWorldbuilding } from '../scenario/scene-worldbuilding.js';
import { SceneWorld } from '../scenario/scene-world.js';
import { wayToward } from '../world/formation.js';
import { poseOf } from '../world/lookup.js';
import type { ScreenshotView } from './ScreenshotFeature.js';
import { ShownAnswer } from './ShownAnswer.js';

interface Ctx {
	id:string;
}

/** A meadow with a Well, on a model that sees, whose gamemaster builds a Bench by it each time it is asked; every view shot is kept, with an arg of the host's own, `indoors`. */
async function meadow() {
	const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 6, side: 'ahead' } } });
	const craft = new SceneWorldbuilding<Ctx>(world, { places: [{ id: 'Field', kind: 'lot', width: 30, depth: 30, isBuildable: true, at: [0, 0] }], kinds: { Bench: { type: 'thing' } } });
	const shot:ScreenshotView[] = [];
	const requests:ChatRequest[] = [];
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text', rethinkingThreshold: 0 })
		.addFake({ chat: (req) => {
			requests.push(req as ChatRequest);
			return { content: req.thread === 'Gamemaster' ? 'spawn(Bench, from=Well, distance=3)' : 'say("Hi")', toolCalls: [] };
		}, vision: true })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withWorldbuilding(craft)
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withScreenshot({ shoot: (view) => {
			shot.push(view);
			return 'data:image/png;base64,';
		}, args: { indoors: { type: 'boolean', description: 'true to see inside' } } })
		.withWorld(world)
		.withContext((id) => ({ id }))
		.withKernels((ctx) => ({ me: dummyEntity(ctx.id, { tags: ['character'] }), others: [], items: [] }))
		.addCharacter('Player')
		.addCharacter('Walker', { mind: {}, kit: { verbs: ['say'] } })
		.addCharacter('Looker', { mind: {}, kit: { verbs: ['say'], tools: ['screenshot'] } })
		.addGamemaster('Gamemaster', { vantage: 'Player', mind: { skipStrategic: true } })
		.connect();
	const gamemaster = director.gamemaster('Gamemaster')!;
	const ask = async (text:string):Promise<void> => {
		gamemaster.mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Player')} says: "${text}"`, who: ['Player'], turn: { speakerID: 'Player', text } });
		await gamemaster.mind.thinkNow();
	};
	return { director, world, gamemaster, shot, requests, ask };
}

describe('ScreenshotFeature', () => {
	it('frames what was built since the mind was last asked, else whom it looks from, or what it names, from the side it names', async () => {
		const { director, world, gamemaster, ask } = await meadow();
		const screenshots = director.getScreenshot()!;
		assert.deepEqual(screenshots.view(gamemaster.mind)?.center, poseOf(world, 'Player')!.point, 'nothing built yet: its vantage');
		await ask('Put a bench by the well.');
		const first = screenshots.view(gamemaster.mind)!;
		assert.deepEqual(first.center, poseOf(world, 'Bench1')!.point);
		await ask('And another.');
		assert.deepEqual(screenshots.view(gamemaster.mind)?.center, poseOf(world, 'Bench2')!.point, 'the newest request alone');
		assert.deepEqual(screenshots.view(gamemaster.mind, { at: 'Well' }), { center: poseOf(world, 'Well')!.point, reach: 0 });
		assert.deepEqual(screenshots.view(gamemaster.mind, { at: 'Well', from: 'west' })?.from, wayToward(world, ['west']));
		assert.throws(() => screenshots.view(gamemaster.mind, { from: 'Nowhere' }), /No side or thing called Nowhere/);
		// Told from whom it looks from, the Player, who faces north.
		assert.deepEqual(screenshots.view(gamemaster.mind, { at: 'Well', from: 'behind_left' })?.from, wayToward(world, ['south', 'west']));
		assert.throws(() => screenshots.view(gamemaster.mind, { at: 'Castle' }), /Nothing called Castle/);
	});

	it('hands the host the args of its own the model wrote, and tells the model of them', async () => {
		const { director, gamemaster, shot } = await meadow();
		const tool = director.tools.get('screenshot')!;
		assert.match(typeof tool.description === 'string' ? tool.description : tool.description(gamemaster.mind), / indoors: true to see inside$/);
		const answer = await tool.handler({ id: 'Gamemaster' }, { at: 'Well', indoors: true }, gamemaster.mind, () => Promise.reject(new Error('no chat')));
		assert.ok(answer instanceof ShownAnswer);
		assert.deepEqual(shot.map((view) => view.args), [{ indoors: true }]);
	});

	it('is offered only to a mind whose kit names it', async () => {
		const { director, requests } = await meadow();
		await director.character('Walker')!.mind!.thinkNow();
		await director.character('Looker')!.mind!.thinkNow();
		const toolsOf = (thread:string):string[] => requests.find((req) => req.thread === thread)?.tools?.map((tool) => tool.name) ?? [];
		assert.ok(!toolsOf('Walker').includes('screenshot'));
		assert.ok(toolsOf('Looker').includes('screenshot'));
	});
});
