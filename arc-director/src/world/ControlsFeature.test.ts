import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { Operated } from './ControlsFeature.js';

/** A smithy: Mira by the Forge, and a gamemaster that puts controls on things. */
async function smithy() {
	const said:string[] = [];
	const used:Operated[] = [];
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: 'text' })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster().add('say', { handler: ({ args }) => {
			said.push(String(args.text));
			return { status: 'ok', verb: 'say' };
		} }))
		.withWorldbuilding({})
		.withControls()
		.withDials()
		.withDefaultKit({ verbs: ['operate', 'say', 'wait'] })
		.withWorld({ ...OPEN_WORLD, getThings: () => ['Mira', 'Forge'], getTags: (id) => (id === 'Mira' ? ['character'] : []) })
		.addCharacter('Mira', { mind: {} })
		.addGamemaster('Gamemaster')
		.connect();
	director.getControls()!.onOperated((one) => used.push(one));
	/** `text` run as `who`'s steps. */
	const run = (who:string, text:string):Promise<ArcResult> => {
		const runner = director.character(who) ?? director.gamemaster(who)!;
		return runner.enact(parseArcText(text, director.verbs));
	};
	return { director, said, used, run };
}

const FORGE = 'add_control(Forge) {\n\tslider(heat, min=0, max=10, start=2)\n\tbutton(Stoke) {\n\t\tsay("The fire roars.")\n\t}\n}';
const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');

describe('ControlsFeature', () => {
	it('puts a slider and a button on a thing: one beside it sets the slider, read by watches as the thing\'s, and a press runs the button\'s block as its step; a gamemaster tunes it from anywhere', async () => {
		const { director, said, used, run } = await smithy();
		assert.equal((await run('Gamemaster', FORGE)).status, 'ok');
		const heat = (id:string) => director.evaluate(id, 'Forge.heat').value;
		assert.equal(director.getControls()!.getValue('Forge', 'heat'), 2);
		assert.equal((await run('Mira', 'operate(Forge, heat, to=7)')).status, 'ok');
		assert.equal(director.getControls()!.getValue('Forge', 'heat'), 7);
		// Watches read the world as it stands each tick.
		director.tick(0.1);
		assert.deepEqual(heat('Mira'), { kind: 'number', value: 7 });
		assert.equal((await run('Mira', 'operate(Forge, Stoke)')).status, 'ok');
		assert.deepEqual(said, ['The fire roars.']);
		assert.deepEqual(used.map((one) => [one.who, one.control, one.value]), [['Mira', 'heat', 7], ['Mira', 'Stoke', undefined]]);
		director.gamemaster('Gamemaster')!.kit = { verbs: ['tune', 'add_control'] };
		assert.equal((await run('Gamemaster', 'tune(heat, on=Forge, to=4)')).status, 'ok');
		assert.equal(director.getControls()!.getValue('Forge', 'heat'), 4);
		director.dispose();
	});

	it('refuses a value out of range, a slider without one, a control the thing has not, and a row outside its block', async () => {
		const { run } = await smithy();
		await run('Gamemaster', FORGE);
		assert.equal(reason(await run('Mira', 'operate(Forge, heat, to=12)')), 'heat goes from 0 to 10');
		assert.equal(reason(await run('Mira', 'operate(Forge, heat)')), 'heat is a slider: give to= a value from 0 to 10');
		assert.equal(reason(await run('Mira', 'operate(Forge, Bellows)')), 'Forge has no Bellows: heat, Stoke');
		assert.equal(reason(await run('Gamemaster', 'add_control(Forge) {\n\tsay("Hot")\n}')), 'say does not stand in add_control\'s block: slider, button and label do; what a button runs goes in its own { }');
	});

	it('keeps slider values in a save, and its controls are journaled and put again on load; remove_control takes them off', async () => {
		const first = await smithy();
		await first.run('Gamemaster', FORGE);
		await first.run('Mira', 'operate(Forge, heat, to=5)');
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		first.director.dispose();
		const second = await smithy();
		second.director.load(saved);
		assert.equal(second.director.getControls()!.getValue('Forge', 'heat'), 5);
		assert.equal((await second.run('Gamemaster', 'remove_control(Forge)')).status, 'ok');
		assert.equal(reason(await second.run('Mira', 'operate(Forge, Stoke)')), 'Forge has no controls');
		second.director.dispose();
	});
});
