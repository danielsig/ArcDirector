import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { ControlValue, type ControlsOptions, type Operated } from './ControlsFeature.js';

/** A smithy: Mira by the Forge, and a gamemaster that puts controls on things. */
async function smithy(kinds:ControlsOptions['kinds'] = {}) {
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
		.withControls({ kinds })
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
		assert.equal(reason(await run('Mira', 'operate(Forge, heat, to=12)')), 'heat takes 0 to 10');
		assert.equal(reason(await run('Mira', 'operate(Forge, heat)')), 'heat is a slider: give to= 0 to 10');
		assert.equal(reason(await run('Mira', 'operate(Forge, Bellows)')), 'Forge has no Bellows: heat, Stoke');
		assert.throws(() => run('Gamemaster', 'add_control(Forge) {\n\tsay("Hot")\n}'), { message: 'say does not stand in add_control\'s block: slider, button and label do; what a button runs goes in its own { }' });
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

	it('takes the game\'s own kinds as rows: one number reads by the row\'s name, more each by its own, and one that returns goes back once let go', async () => {
		const { director, run } = await smithy({
			dial: { holds: ControlValue.Number, help: 'a round dial' },
			stick: { holds: ControlValue.Number, values: ['x', 'y'], returns: true, help: 'held while used; springs back to the middle' },
		});
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tdial(draft, min=0, max=4)\n\tstick(aim, min=-1, max=1, start=0)\n}')).status, 'ok');
		assert.equal((await run('Mira', 'operate(Forge, draft, to=3)')).status, 'ok');
		const controls = director.getControls()!;
		assert.deepEqual(controls.getValues('Forge'), { draft: 3, aim_x: 0, aim_y: 0 });
		assert.equal(reason(await run('Mira', 'operate(Forge, aim, to=1)')), 'aim holds 2 numbers: it is worked by hand');
		director.tick(0.1);
		assert.deepEqual(director.evaluate('Mira', 'Forge.aim_y').value, { kind: 'number', value: 0 });
		controls.release('Forge', 'draft', 'Mira');
		assert.equal(controls.getValue('Forge', 'draft'), 3, 'a dial stays where it is set');
		director.dispose();
	});

	it('takes a switch, a choice of named options and a line of text, each read as the row says and refused for what it does not take', async () => {
		const { director, run } = await smithy({
			toggle: { holds: ControlValue.Switch, help: 'a toggle, on or off' },
			switch3: { holds: ControlValue.Options, help: 'a switch of three ways' },
			sign: { holds: ControlValue.Text, help: 'a board one writes on' },
		});
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\ttoggle(bellows)\n\tswitch3(draft, options=[off, low, high])\n\tsign(board, start="Open")\n}')).status, 'ok');
		for (const arc of ['operate(Forge, bellows, to=on)', 'operate(Forge, draft, to=high)', 'operate(Forge, board, to="Closed for the night")']) {
			assert.equal((await run('Mira', arc)).status, 'ok', arc);
		}
		assert.deepEqual(director.getControls()!.getValues('Forge'), { bellows: true, draft: 'high', board: 'Closed for the night' });
		assert.equal(reason(await run('Mira', 'operate(Forge, draft, to=medium)')), 'draft takes off, low or high');
		assert.equal(reason(await run('Mira', 'operate(Forge, bellows, to=maybe)')), 'bellows takes on or off');
		director.dispose();
	});

	it('reads a kind the game adds once connected as a row of add_control\'s block, and as no verb anywhere else', async () => {
		const { director, run } = await smithy();
		director.withControls({ kinds: { dial: { holds: ControlValue.Number, help: 'a round dial' } } });
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tdial(draft, min=0, max=4)\n}')).status, 'ok');
		assert.throws(() => run('Gamemaster', 'dial(draft, min=0, max=4)'), /unknown verb 'dial'/);
		assert.throws(() => run('Gamemaster', 'add_control(Forge) {\n\tsay("Hot")\n}'), { message: 'say does not stand in add_control\'s block: slider, button, label and dial do; what a button runs goes in its own { }' });
		director.dispose();
	});
});
