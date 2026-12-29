import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import { ReplyReader } from '../arc/compile.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { Character } from '../character/Character.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { JsonValue } from '../json.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { HostWorld } from './world-types.js';
import { ArcRunner } from '../character/arc-runner.js';
import { Feature } from '../director/Feature.js';
import { Automaton } from './Automaton.js';
import { ControlReach, type BlockFailed, type ControlsOptions, type Operated } from './ControlsFeature.js';
import type { SeenObject } from '../perception/perception-types.js';
import { getOrAdd } from '../utils/collections.js';
import { internalsOf } from '../internals.js';
import { ArcFormat } from '../mind/mind-types.js';

/**
 * A smithy: Mira by the Forge, those of `cast` with no mind, and a gamemaster that puts controls on things. A mind
 * that thinks is answered `replies` in turn, then `wait()`; `asked` keeps the last message of each request.
 */
async function smithy(options:ControlsOptions<string> = {}, world:Partial<HostWorld<string>> = {}, cast:readonly string[] = [], replies:string[] = []) {
	const said:string[] = [];
	const used:Operated[] = [];
	const asked:string[] = [];
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async (req) => {
			asked.push(JSON.stringify(req.messages.at(-1)));
			return { content: replies.shift() ?? 'wait()', toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock().addStockGamemaster().add('heal', { args: { target: 'id' }, handler: ({ args, runner }) => {
			said.push(`healed ${args.target === 'me' ? runner.id : args.target}`);
			return { status: 'ok', verb: 'heal' };
		} }).add('bow', { runner: Character, handler: () => ({ status: 'ok', verb: 'bow' }) })
			.add('hurt', { args: { target: 'id' }, handler: () => ({ status: 'ok', verb: 'hurt' }) })
			.add('sheath', { runner: Character, handler: ({ runner }) => {
				said.push(`${runner.id} sheathes`);
				return { status: 'ok', verb: 'sheath' };
			} })
			.add('gallop', { runner: Character, handler: ({ runner }) => {
				said.push(`${runner.id} gallops`);
				return { status: 'ok', verb: 'gallop' };
			} }))
		.withTalk({ inRange: () => true, others: (id) => ['Mira', 'Bram', 'Forge'].filter((o) => o !== id), onSpoke: (line) => said.push(line.text), lasts: () => 0 })
		.withWorldbuilding({})
		.withControls(options)
		.withDials()
		.withDefaultKit({ verbs: ['operate', 'say', 'wait', 'tune'] })
		.withWorld({ ...OPEN_WORLD, getThings: () => ['Mira', 'Bram', 'Forge'], getTags: (id) => (['Mira', 'Bram'].includes(id) ? ['character'] : []), ...world })
		.addCharacter('Mira', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.addGamemaster('Gamemaster')
		.if(cast.length > 0,
			(d) => cast.forEach((id) => d.addCharacter(id)),
		)
		.connect();
	director.getControls()!.onOperated((one) => used.push(one));
	/** `text` run as `who`'s steps. */
	const run = (who:string, text:string):Promise<ArcResult> => {
		const runner = director.character(who) ?? director.gamemaster(who)!;
		return runner.enact(parseArcText(text, runner.activeVerbs()));
	};
	/** `seconds` of game time, a second a tick, each tick's steps let run. */
	const pass = async (seconds:number):Promise<void> => {
		for (let s = 0; s < seconds; s++) {
			director.tick(1);
			await new Promise((resolve) => setImmediate(resolve));
		}
	};
	/** What watches read as `expr` from Mira, once a tick has passed. */
	const watch = (expr:string):unknown => {
		director.tick(0.1);
		return director.evaluate('Mira', expr).value;
	};
	return { director, said, used, asked, run, watch, pass };
}

/** A thing the game runs arcs on itself, with a kit of its own. */
class Cart extends ArcRunner<string> {
	public get mind():undefined {
		return undefined;
	}

	public get voice():ArcRunner<string> {
		return this;
	}

	public get owner():undefined {
		return undefined;
	}

	public get embodied():true {
		return true;
	}
}

const FORGE = 'add_control(Forge) {\n\tslider(heat, min=0, max=10, start=2)\n\tbutton(Stoke) {\n\t\tsay("The fire roars.")\n\t}\n}';
const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');

describe('ControlsFeature', () => {
	it('puts a slider and a button on a thing: one beside it sets the slider, read by watches as the thing\'s, and a press has the thing run the button\'s block; a gamemaster tunes it from anywhere', async () => {
		const { director, said, used, run, watch } = await smithy();
		assert.equal((await run('Gamemaster', FORGE)).status, 'ok');
		assert.equal(director.values.get('Forge', 'heat'), 2);
		assert.equal((await run('Mira', 'operate(Forge, heat, to=7)')).status, 'ok');
		assert.deepEqual(watch('Forge.heat'), { kind: 'number', value: 7 });
		assert.equal((await run('Mira', 'operate(Forge, Stoke)')).status, 'ok');
		director.tick(0.1);
		assert.deepEqual(said, ['The fire roars.']);
		assert.deepEqual(used.map((one) => [one.who, one.control, one.value]), [['Mira', 'heat', 7], ['Mira', 'Stoke', undefined]]);
		director.gamemaster('Gamemaster')!.kit = { verbs: ['tune', 'add_control'] };
		assert.equal((await run('Gamemaster', 'tune(heat, on=Forge, to=4)')).status, 'ok');
		assert.equal(director.values.get('Forge', 'heat'), 4);
		director.dispose();
	});

	it('refuses a value out of range, a slider without one, a control the thing has not, and a row outside its block', async () => {
		const { run } = await smithy();
		await run('Gamemaster', FORGE);
		assert.equal(reason(await run('Mira', 'operate(Forge, heat, to=12)')), 'heat takes 0 to 10');
		assert.equal(reason(await run('Mira', 'operate(Forge, heat)')), 'heat is a slider: give to= 0 to 10');
		assert.equal(reason(await run('Mira', 'operate(Forge, Bellows)')), 'Forge has no Bellows: heat, Stoke');
		assert.throws(() => run('Gamemaster', 'add_control(Forge) {\n\tsay("Hot")\n}'), { message: 'say does not stand in add_control\'s block: slider, button, label, law and section do; what a button runs goes in its own { }' });
	});

	it('keeps slider values in a save, and its controls are journaled and put again on load; remove_control takes them off', async () => {
		const first = await smithy();
		await first.run('Gamemaster', FORGE);
		await first.run('Mira', 'operate(Forge, heat, to=5)');
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		first.director.dispose();
		const second = await smithy();
		second.director.load(saved);
		assert.equal(second.director.values.get('Forge', 'heat'), 5);
		assert.equal((await second.run('Gamemaster', 'remove_control(Forge)')).status, 'ok');
		assert.equal(reason(await second.run('Mira', 'operate(Forge, Stoke)')), 'Forge has no controls');
		second.director.dispose();
	});

	it('takes the game\'s own kinds as rows, and one that returns goes back to rest once let go', async () => {
		const { director, run } = await smithy({ kinds: {
			dial: { holds: 'number', help: 'a round dial' },
			lever: { holds: 'number', returns: true, help: 'springs back to the middle' },
		} });
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tdial(draft, min=0, max=4)\n\tlever(bellows, min=-1, max=1, start=0)\n}')).status, 'ok');
		assert.equal((await run('Mira', 'operate(Forge, draft, to=3)')).status, 'ok');
		const controls = director.getControls()!;
		assert.equal(controls.use('Forge', 'bellows', 1, 'Mira').ok, true);
		assert.deepEqual(director.values.getKept('Forge'), { draft: 3, bellows: 1 });
		controls.release('Forge', 'bellows', 'Mira');
		controls.release('Forge', 'draft', 'Mira');
		assert.deepEqual(director.values.getKept('Forge'), { draft: 3, bellows: 0 }, 'a dial stays where it is set');
		director.dispose();
	});

	it('takes one rider up a lift with one operate of its destination, the lift\'s motion the game\'s and where it is read only', async () => {
		// The Lift's own values: the floor it is called to, and the floor it is at, which goes there as the game moves it.
		const lift = { call: 'bottom', floor: 'bottom' };
		const { director, run, watch } = await smithy({ kinds: { selector: { holds: 'option', help: 'one of its options' } } }, {
			getFields: (id) => (id === 'Lift' ? { ...lift } : undefined),
			getFieldSpecs: (id) => (id === 'Lift' ? { call: { type: 'option', options: ['bottom', 'middle', 'top'] } } : undefined),
			setField: (id, name, value) => {
				lift.call = String(value);
				return { ok: true };
			},
			transfers: { getHolder: (id) => (id === 'Mira' ? 'Lift' : undefined), transfer: () => () => undefined },
		});
		director.getControls()!.addPanel({ on: 'Lift', rows: [{ kind: 'selector', name: 'call' }, { kind: 'selector', name: 'floor' }] });
		assert.equal(reason(await run('Mira', 'operate(Lift, floor, to=top)')), 'floor is read only');
		assert.equal((await run('Mira', 'operate(Lift, call, to=top)')).status, 'ok');
		lift.floor = lift.call;
		assert.deepEqual([director.values.get('Lift', 'floor'), director.world!.transfers!.getHolder!('Mira')], ['top', 'Lift']);
		assert.deepEqual(watch('Lift.floor == "top"'), { kind: 'bool', value: true });
		const problem = (arc:string):string | undefined => internalsOf(director).dispatcher.arcProblem(director.character('Mira')!, parseArcText(arc, director.verbs))?.message;
		assert.equal(problem('wait(until="floor == \\"top\\"")'), 'in wait\'s until: floor is no name: a thing\'s value reads as ThingA.floor', 'a function named bare is told how a value reads');
		director.dispose();
	});

	describe('a control that returns', () => {
		const LEVER = { kinds: { lever: { holds: 'number', returns: true, help: 'springs back to the middle' } } } satisfies ControlsOptions<string>;
		const PANEL = { on: 'Forge', rows: [{ kind: 'lever', name: 'bellows', min: -1, max: 1, start: 0 }] };

		it('is held by whoever sets it off rest: anyone else is refused, and only its holder\'s letting go counts', async () => {
			const { director } = await smithy(LEVER);
			const controls = director.getControls()!.addPanel(PANEL);
			assert.equal(controls.use('Forge', 'bellows', 1, 'Mira').ok, true);
			assert.equal(controls.getView('Forge')!.rows[0]!.heldBy, 'Mira');
			assert.equal(showNamingText(controls.use('Forge', 'bellows', -1, 'Bram').reason ?? ''), 'Mira has the bellows');
			assert.equal(controls.use('Forge', 'bellows', 0, 'Bram').ok, true, 'another\'s hand at rest asks for nothing');
			controls.release('Forge', 'bellows', 'Bram');
			assert.equal(director.values.get('Forge', 'bellows'), 1, 'one who does not hold it lets nothing go');
			controls.release('Forge', 'bellows', 'Mira');
			assert.deepEqual([director.values.get('Forge', 'bellows'), controls.getView('Forge')!.rows[0]!.heldBy], [0, undefined]);
			assert.equal(controls.use('Forge', 'bellows', -1, 'Bram').ok, true);
			assert.equal(controls.use('Forge', 'bellows', 0, 'Bram').ok, true, 'set back to rest, it is let go');
			assert.equal(controls.use('Forge', 'bellows', 1, 'Mira').ok, true);
			director.dispose();
		});

		it('asks nothing for a value it holds already, so a device can hand its state over every frame', async () => {
			const asked:string[] = [];
			const { director } = await smithy({ ...LEVER, refusesUse: (use) => void asked.push(use.by) });
			const controls = director.getControls()!.addPanel(PANEL);
			for (let frame = 0; frame < 5; frame++) {
				controls.use('Forge', 'bellows', 1, 'Mira');
			}
			assert.deepEqual(asked, ['Mira']);
			director.dispose();
		});

		it('is let go as its holder gets out of its thing', async () => {
			const held = new Map<string, string>([['Mira', 'Forge']]);
			const { director, run } = await smithy(LEVER, { transfers: {
				getHolder: (id) => held.get(id),
				transfer: ({ thing }) => {
					held.delete(thing);
					return () => undefined;
				},
			} });
			const controls = director.getControls()!.addPanel(PANEL);
			controls.use('Forge', 'bellows', 1, 'Mira');
			director.character('Mira')!.kit = { verbs: ['leave'] };
			assert.equal((await run('Mira', 'leave()')).status, 'ok');
			assert.deepEqual([director.values.get('Forge', 'bellows'), controls.getView('Forge')!.rows[0]!.heldBy], [0, undefined]);
			director.dispose();
		});

		it('is at rest after a load, held by no one', async () => {
			const first = await smithy(LEVER);
			first.director.getControls()!.addPanel(PANEL).use('Forge', 'bellows', 1, 'Mira');
			const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
			first.director.dispose();
			const second = await smithy(LEVER);
			const controls = second.director.getControls()!.addPanel(PANEL);
			second.director.load(saved);
			assert.deepEqual([second.director.values.get('Forge', 'bellows'), controls.getView('Forge')!.rows[0]!.heldBy], [0, undefined]);
			assert.equal(controls.use('Forge', 'bellows', -1, 'Bram').ok, true);
			second.director.dispose();
		});

		it('is worked by hand: sight says so, and a mind\'s operate of it is refused', async () => {
			const { director, run } = await smithy(LEVER);
			director.getControls()!.addPanel(PANEL);
			const [seen] = director.getControls()!.seen('Mira', 'Mira', [{ id: 'Forge', point: [0, 0], tags: [] }]);
			assert.deepEqual(seen!.controls, [{ name: 'bellows', value: '0', takes: 'worked by hand' }]);
			assert.equal(reason(await run('Mira', 'operate(Forge, bellows, to=1)')), 'bellows is worked by hand');
			director.dispose();
		});
	});

	it('takes a switch, a choice of named options and a line of text, each read as the row says and refused for what it does not take', async () => {
		const { director, run } = await smithy({ kinds: {
			toggle: { holds: 'switch', help: 'a toggle, on or off' },
			switch3: { holds: 'option', help: 'a switch of three ways' },
			sign: { holds: 'text', help: 'a board one writes on' },
		} });
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\ttoggle(bellows)\n\tswitch3(draft, options=[off, low, high])\n\tsign(board, start="Open")\n}')).status, 'ok');
		for (const arc of ['operate(Forge, bellows, to=on)', 'operate(Forge, draft, to=high)', 'operate(Forge, board, to="Closed for the night")']) {
			assert.equal((await run('Mira', arc)).status, 'ok', arc);
		}
		assert.deepEqual(director.values.getKept('Forge'), { bellows: true, draft: 'high', board: 'Closed for the night' });
		assert.equal(reason(await run('Mira', 'operate(Forge, draft, to=medium)')), 'draft takes off, low or high');
		assert.equal(reason(await run('Mira', 'operate(Forge, bellows, to=maybe)')), 'bellows takes on or off');
		director.dispose();
	});

	it('tells sight each control with its value apart from its name, what it takes, a value only read, and a button bare', async () => {
		const { director, run } = await smithy({ kinds: { sign: { holds: 'text', help: 'a board' } } }, {
			getFields: (id) => (id === 'Forge' ? { floor: 2 } : undefined),
		});
		director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'slider', name: 'heat', min: 0, max: 10, start: 3 }, { kind: 'sign', name: 'board', start: 'Open' }, { kind: 'slider', name: 'floor' }, { kind: 'button', name: 'Stoke', arc: [] }, { kind: 'label', args: { text: 'Hot' } }] });
		const [seen] = director.getControls()!.seen('Mira', 'Mira', [{ id: 'Forge', point: [0, 0], tags: [] }]);
		assert.deepEqual(seen!.controls, [{ name: 'heat', value: '3', takes: '0 to 10' }, { name: 'board', value: '"Open"', takes: 'a line of text' }, { name: 'floor', value: '2', takes: 'read only' }, { name: 'Stoke' }]);
		assert.equal(reason(await run('Mira', 'operate(Forge, floor, to=3)')), 'floor is read only');
		director.dispose();
	});

	it('refuses a value the thing has already, and takes a remove_control back with the values it kept', async () => {
		const { director, run } = await smithy({}, { getHealth: (id) => (id === 'Mira' ? { hp: 5, maxHP: 10 } : undefined) });
		assert.equal(reason(await run('Gamemaster', 'add_control(Mira) {\n\tslider(hp, min=0, max=10)\n}')), 'Mira already has hp: give the control another name');
		const building = director.getWorldbuilding()!;
		await run('Gamemaster', FORGE);
		await run('Mira', 'operate(Forge, heat, to=6)');
		building.markUndo();
		await run('Gamemaster', 'remove_control(Forge)');
		assert.equal(director.values.get('Forge', 'heat'), undefined, 'the value goes with its control');
		building.undo();
		assert.equal(director.values.get('Forge', 'heat'), 6);
		director.dispose();
	});

	it('refuses a character\'s own tune on a thing with the way to work it, and journals a gamemaster\'s, which undo takes back', async () => {
		const { director, run } = await smithy();
		await run('Gamemaster', FORGE);
		assert.equal(reason(await run('Mira', 'tune(heat, on=Forge, to=7)')), 'heat is Forge\'s own: operate(Forge, heat, to=7)');
		assert.equal(reason(await run('Gamemaster', 'tune(Stoke, on=Forge, to=7)')), 'Forge has no Stoke: heat');
		const building = director.getWorldbuilding()!;
		building.markUndo();
		assert.equal((await run('Gamemaster', 'tune(heat, on=Forge, to=9)')).status, 'ok');
		assert.equal(director.values.get('Forge', 'heat'), 9);
		building.undo();
		assert.equal(director.values.get('Forge', 'heat'), 2);
		assert.equal(reason(await run('Gamemaster', 'let Forge.heat = 9')), 'heat is Forge\'s own: tune(heat, on=Forge, to=9)');
		director.dispose();
	});

	it('keeps a line of text and a label in ids, each shown in the names of the mind that reads it', async () => {
		const { director, run } = await smithy({ kinds: { sign: { holds: 'text', help: 'a board' } } });
		const gamemaster = director.gamemaster('Gamemaster')!;
		gamemaster.mind.persona.names.name('Mira', 'Smith', { character: true });
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tsign(board)\n\tlabel("Smith keeps it")\n}')).status, 'ok');
		assert.equal((await run('Gamemaster', 'operate(Forge, board, to="Ask Smith")')).status, 'ok');
		assert.equal(director.values.get('Forge', 'board'), 'Ask Mira');
		const view = director.getControls()!.getView('Forge', 'Gamemaster')!;
		assert.deepEqual(view.rows.map((row) => row.shown), ['"Ask Smith"', 'Smith keeps it']);
		assert.equal(director.getControls()!.getView('Forge')!.rows[1]!.shown, 'Mira keeps it');
		director.dispose();
	});

	it('reads a text it does not take as an expression of what its writer sees', async () => {
		const { director, run } = await smithy();
		await run('Gamemaster', FORGE);
		director.tick(0.1);
		assert.equal((await run('Mira', 'operate(Forge, heat, to="Forge.heat + 3")')).status, 'ok');
		assert.equal(director.values.get('Forge', 'heat'), 5);
		director.dispose();
	});

	it('calls the game\'s own action for a row that does one, with no step run, and its refusal reaches the presser', async () => {
		let iron = 1;
		const made:string[] = [];
		const { director, run, said } = await smithy({ actions: { make_gear: { help: 'makes a Gear', run: ({ thing, by }) => {
			if (iron === 0) {
				return { ok: false, reason: 'out of iron' };
			}
			iron--;
			made.push(`${by} at ${thing}`);
			return { ok: true };
		} } } });
		director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'button', name: 'Make', does: 'make_gear', arc: [{ verb: 'say', args: { text: 'never' } }] }] });
		assert.equal((await run('Mira', 'operate(Forge, Make)')).status, 'ok');
		assert.equal(reason(await run('Mira', 'operate(Forge, Make)')), 'out of iron');
		assert.deepEqual([made, said], [['Mira at Forge'], []]);
		assert.throws(() => director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'button', name: 'Melt', does: 'melt' }] }), /no control action 'melt'/);
		director.dispose();
	});

	it('works a value the game owns through its setField, as the game refuses it, and the game\'s own hand through use', async () => {
		const valve = { running: true };
		const { director, run, watch } = await smithy({ kinds: { toggle: { holds: 'switch', help: 'a toggle' } } }, {
			getFields: (id) => (id === 'Forge' ? { ...valve } : undefined),
			getFieldSpecs: (id) => (id === 'Forge' ? { running: { type: 'switch' } } : undefined),
			setField: (id, name, value:JsonValue) => {
				if (value === true && !valve.running && name === 'running') {
					return { ok: false, reason: 'the pipe is frozen' };
				}
				valve.running = value === true;
				return { ok: true };
			},
		});
		const controls = director.getControls()!;
		controls.addPanel({ on: 'Forge', rows: [{ kind: 'toggle', name: 'running' }] });
		assert.equal((await run('Mira', 'operate(Forge, running, to=off)')).status, 'ok');
		assert.deepEqual([valve.running, watch('Forge.running')], [false, { kind: 'bool', value: false }]);
		assert.equal(reason(await run('Mira', 'operate(Forge, running, to=on)')), 'the pipe is frozen');
		assert.equal(showNamingText(controls.use('Forge', 'running', true, 'Mira').reason ?? ''), 'the pipe is frozen');
		assert.deepEqual(controls.getView('Forge')!.rows.map((row) => [row.control.name, row.value, row.shown, row.isReadOnly]), [['running', false, 'off', false]]);
		director.dispose();
	});

	it('lets a character\'s own controls be worked by it alone, and a seat\'s from inside it where the game says so', async () => {
		const { director, run } = await smithy({ reach: (thing) => (thing === 'Forge' ? ControlReach.Inside : ControlReach.Self) });
		director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'button', name: 'Stoke', arc: [] }] }).addPanel({ on: 'Gamemaster', rows: [{ kind: 'button', name: 'Heal', arc: [] }] });
		assert.equal(reason(await run('Mira', 'operate(Forge, Stoke)')), 'Forge\'s controls are worked from inside it');
		assert.equal(reason(await run('Mira', 'operate(Gamemaster, Heal)')), 'Heal is Gamemaster\'s own');
		director.dispose();
	});

	it('reads a kind the game adds once connected as a row of add_control\'s block, and as no verb anywhere else', async () => {
		const { director, run } = await smithy();
		director.withControls({ kinds: { dial: { holds: 'number', help: 'a round dial' } } });
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tdial(draft, min=0, max=4)\n}')).status, 'ok');
		assert.throws(() => run('Gamemaster', 'dial(draft, min=0, max=4)'), /unknown verb 'dial'/);
		assert.throws(() => run('Gamemaster', 'add_control(Forge) {\n\tsay("Hot")\n}'), { message: 'say does not stand in add_control\'s block: slider, button, label, law, dial and section do; what a button runs goes in its own { }' });
		director.dispose();
	});

	it('runs a character\'s own control in place, at the target it is aimed at, and refuses one that needs a target given none', async () => {
		const { director, said, run } = await smithy();
		director.getControls()!.addPanel({ on: 'Mira', rows: [{ kind: 'button', name: 'Heal', arc: parseArcText('heal(target)', director.verbs) }] });
		assert.equal((await run('Mira', 'operate(me, Heal, target=Bram)')).status, 'ok');
		assert.deepEqual(said, ['healed Bram']);
		assert.equal(reason(await run('Mira', 'operate(me, Heal)')), 'Heal needs a target: operate(me, Heal, target=PersonA)');
		assert.equal(director.arcRunner('Mira')!.liveArc, false);
		director.dispose();
	});

	it('refuses a press while its thing is still at a block, and names who pressed it as user', async () => {
		const { director, said, run } = await smithy();
		await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Make) {\n\t\twait(10)\n\t\theal(user)\n\t}\n}');
		assert.equal((await run('Bram', 'operate(Forge, Make)')).status, 'ok');
		assert.equal(reason(await run('Mira', 'operate(Forge, Make)')), 'Forge is still at it');
		for (let s = 0; s < 11; s++) {
			director.tick(1);
			await new Promise((resolve) => setImmediate(resolve));
		}
		assert.deepEqual(said, ['healed Bram']);
		director.dispose();
	});

	it('takes does= on a button a model writes, calling the game\'s action with no step run, and refuses it beside a block', async () => {
		const made:string[] = [];
		const { director, said, run } = await smithy({ actions: { make_gear: { help: 'makes a Gear', run: ({ thing, by }) => {
			made.push(`${by} at ${thing}`);
			return { ok: true };
		} } } });
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Make, does=make_gear)\n}')).status, 'ok');
		assert.equal((await run('Mira', 'operate(Forge, Make)')).status, 'ok');
		assert.deepEqual([made, said, director.arcRunner('Forge')], [['Mira at Forge'], [], undefined]);
		assert.equal(reason(await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Make, does=make_gear) {\n\t\tsay("Clank")\n\t}\n}')), 'button Make does make_gear or runs a block, not both');
		const section = director.getControls()!.promptPart(director.gamemaster('Gamemaster')!.mind)?.section ?? '';
		assert.match(section, /A button can do one of these in place of a block, with does=: make_gear \(makes a Gear\)\. A button that does one has no block, as Make below\./);
		assert.match(section, /\n\tbutton\(name=Make, does=make_gear\)\n\}/);
		director.dispose();
	});

	it('refuses a block with a step its runner cannot run, naming the verbs that act in the world it may use, the game\'s own first', async () => {
		const { director, run } = await smithy();
		director.withVerbs((v) => v.add('chime', { runner: Automaton, handler: () => ({ status: 'ok', verb: 'chime' }) }));
		assert.equal(reason(await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Greet) {\n\t\tbow()\n\t}\n}')), 'Forge cannot bow: its block may use heal, hurt, operate, chime, say');
		assert.equal((await run('Gamemaster', 'add_control(Mira) {\n\tbutton(Greet) {\n\t\tbow()\n\t}\n}')).status, 'ok', 'a character runs its own');
		assert.equal(reason(await run('Gamemaster', 'add_control(Mira) {\n\tbutton(Ring) {\n\t\tchime()\n\t}\n}')), 'Mira cannot chime: its block may use heal, bow, hurt, sheath, gallop, operate, go_to, follow, flee, wander, use, pick_up');
		director.dispose();
	});

	it('reads isReachable in a thing\'s block a bodiless gamemaster writes, as whoever it starts from moves', async () => {
		const { director } = await smithy({}, { find: (id) => (id === 'Gamemaster' ? undefined : id) });
		const gamemaster = director.gamemaster('Gamemaster')!;
		const reader = new ReplyReader({ verbs: director.verbs, catalog: () => gamemaster.catalog?.(), ids: (word) => word, minChoices: 2, explicitThinkAllowedInside: [], repairs: true });
		const shrine = parseArcText('add_control(Forge) {\n\tbutton(Bless) {\n\t\twait(until=isReachable(user, me))\n\t}\n}', director.verbs);
		assert.equal(reader.problem(shrine), undefined);
		assert.deepEqual(director.evaluate('Gamemaster', 'isReachable(Bram, Forge)').value, { kind: 'bool', value: true });
		director.dispose();
	});
	it('has the one who presses take the order its block gives, under its own kit, me the one who takes it, and refuses one it cannot do as the press is made', async () => {
		const { director, said, run, pass } = await smithy();
		director.character('Mira')!.kit = { verbs: ['operate', 'say', 'wait', 'sheath', 'heal'] };
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Oath) {\n\t\tcommand(user) {\n\t\t\tsheath()\n\t\t\theal(me)\n\t\t}\n\t\theal(me)\n\t}\n}')).status, 'ok');
		assert.equal(reason(await run('Bram', 'operate(Forge, Oath)')), 'Forge\'s Oath asks Bram to sheath and heal, which Bram cannot do');
		assert.equal(director.arcRunner('Forge')?.liveArc ?? false, false, 'nothing ran');
		// The order takes over what she runs, her press among it.
		assert.notEqual((await run('Mira', 'operate(Forge, Oath)')).status, 'failed');
		await pass(3);
		assert.deepEqual([...said].sort(), ['Mira sheathes', 'healed Forge', 'healed Mira']);
		director.dispose();
	});

	it('lets one that is no gamemaster press a button it added, its order taken by itself', async () => {
		const { director, said, run, pass } = await smithy();
		director.character('Mira')!.kit = { verbs: ['operate', 'say', 'wait', 'sheath', 'add_control'] };
		assert.equal((await run('Mira', 'add_control(Forge) {\n\tbutton(Oath) {\n\t\tcommand(user) {\n\t\t\tsheath()\n\t\t}\n\t}\n}')).status, 'ok');
		assert.notEqual((await run('Mira', 'operate(Forge, Oath)')).status, 'failed');
		await pass(3);
		assert.deepEqual(said, ['Mira sheathes']);
		director.dispose();
	});

	it('orders those its thing holds as units: a carriage its horse, and refuses where it holds no one, one who cannot, or one it does not hold', async () => {
		const held = new Map<string, string>();
		const { director, said, run, pass } = await smithy({ reach: () => ControlReach.Anywhere }, { transfers: { transfer: () => () => undefined, getHolder: (id) => held.get(id) } }, ['Horse']);
		director.character('Horse')!.kit = { verbs: ['gallop'] };
		await run('Gamemaster', 'add_control(Carriage) {\n\tbutton(Go) {\n\t\tcommand(units) {\n\t\t\tgallop()\n\t\t}\n\t}\n}');
		assert.equal(reason(await run('Mira', 'operate(Carriage, Go)')), 'no one is in Carriage to take Go\'s order');
		await run('Gamemaster', 'add_control(Carriage) {\n\tbutton(Lead) {\n\t\tcommand(first(units)) {\n\t\t\tgallop()\n\t\t}\n\t}\n}');
		assert.equal(reason(await run('Mira', 'operate(Carriage, Lead)')), 'no one is in Carriage to take Lead\'s order', 'an expression over those it holds is theirs too');
		const call = 'add_control(Carriage) {\n\tbutton(Go) {\n\t\tcommand(units) {\n\t\t\tgallop()\n\t\t}\n\t}\n\tbutton(Call) {\n\t\tcommand(Bram) {\n\t\t\tsay("Coming")\n\t\t}\n\t}\n}';
		assert.equal(reason(await run('Gamemaster', call)), 'Carriage orders only whoever uses it and whom it holds, not Bram: command(user) or command(units)');
		held.set('Bram', 'Carriage');
		assert.equal((await run('Gamemaster', call)).status, 'ok', 'one it holds as its controls are added');
		assert.equal(reason(await run('Mira', 'operate(Carriage, Go)')), 'Carriage\'s Go asks Bram to gallop, which Bram cannot do', 'a passenger has no gallop');
		held.delete('Bram');
		assert.equal(reason(await run('Mira', 'operate(Carriage, Call)')), 'Bram takes no orders from Carriage');
		held.set('Horse', 'Carriage');
		assert.equal((await run('Mira', 'operate(Carriage, Go)')).status, 'ok');
		await pass(3);
		assert.deepEqual(said, ['Horse gallops']);
		director.dispose();
	});

	it('orders no target, as the press is made, and refuses an order no character could take as the block is written', async () => {
		const { run } = await smithy();
		await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Oath) {\n\t\tcommand(target) {\n\t\t\tsay("I swear")\n\t\t}\n\t}\n}');
		assert.equal(reason(await run('Mira', 'operate(Forge, Oath, target=Bram)')), 'Bram takes no orders from Forge');
		assert.equal(reason(await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Oath) {\n\t\tcommand(user) {\n\t\t\tgallop()\n\t\t}\n\t}\n}')), 'no character can gallop');
	});

	it('keeps its order for who pressed it through a save, given once its wait is out', async () => {
		const first = await smithy();
		first.director.character('Mira')!.kit = { verbs: ['operate', 'say', 'wait', 'sheath'] };
		await first.run('Gamemaster', 'add_control(Forge) {\n\tbutton(Oath) {\n\t\twait(5)\n\t\tcommand(user) {\n\t\t\tsheath()\n\t\t}\n\t}\n}');
		await first.run('Mira', 'operate(Forge, Oath)');
		await first.pass(2);
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		first.director.dispose();
		const second = await smithy();
		second.director.load(saved);
		second.director.character('Mira')!.kit = { verbs: ['operate', 'say', 'wait', 'sheath'] };
		await second.pass(6);
		assert.deepEqual(second.said, ['Mira sheathes']);
		second.director.dispose();
	});

	it('keeps a law row as its thing\'s law while it stands, seen by its name, off with remove_control and back with undo, and again from a save', async () => {
		const { director, said, run, pass } = await smithy();
		await run('Gamemaster', 'add_control(Forge) {\n\tslider(heat, min=0, max=10, start=2)\n\tlaw(me.heat > 5, name=Alarm) {\n\t\tsay("Too hot!")\n\t}\n}');
		assert.deepEqual(director.arcRunner('Forge')!.laws.map((law) => law.name), ['Alarm']);
		assert.equal(reason(await run('Mira', 'operate(Forge, Alarm)')), 'Forge has no Alarm: heat', 'a law is not worked');
		const [seen] = director.getControls()!.seen('Mira', 'Mira', [{ id: 'Forge', point: [0, 0], tags: [] }]);
		assert.deepEqual(seen!.controls, [{ name: 'heat', value: '2', takes: '0 to 10' }, { name: 'law Alarm' }]);
		await run('Mira', 'operate(Forge, heat, to=7)');
		await pass(2);
		assert.deepEqual(said, ['Too hot!']);
		const saved = JSON.parse(JSON.stringify(director.toJSON()));
		const building = director.getWorldbuilding()!;
		building.markUndo();
		await run('Gamemaster', 'remove_control(Forge)');
		await pass(1);
		assert.equal(director.arcRunner('Forge'), undefined, 'its thing is idle with no law');
		building.undo();
		assert.deepEqual(director.arcRunner('Forge')?.laws.map((law) => law.name), ['Alarm']);
		director.dispose();
		const next = await smithy();
		next.director.load(saved);
		assert.deepEqual(next.director.arcRunner('Forge')?.laws.map((law) => law.name), ['Alarm']);
		next.director.dispose();
	});

	it('refuses a law row on a character, one that names a user, and an unlaw of a thing\'s law, with the way to take it off', async () => {
		const { run } = await smithy();
		assert.equal(reason(await run('Gamemaster', 'add_control(Mira) {\n\tlaw(me.hp < 5, name=Flee) {\n\t\tsay("Run!")\n\t}\n}')), 'law stands only on a thing, not on Mira: watch Mira with a law of your own');
		assert.equal(reason(await run('Gamemaster', 'add_control(Forge) {\n\tlaw(true, name=Greet) {\n\t\theal(user)\n\t}\n}')), 'law Greet names user: a law has no user, only me, the thing');
		await run('Gamemaster', 'add_control(Forge) {\n\tlaw(true, name=Hum) {\n\t\tsay("Hmm")\n\t}\n}');
		assert.equal(reason(await run('Gamemaster', 'unlaw(Hum)')), 'Hum is Forge\'s own law: remove_control(Forge), or add_control(Forge) again without it');
	});

	it('takes a law row off as a save loads that has none, and puts the save\'s own up again', async () => {
		const { director, run } = await smithy();
		await run('Gamemaster', FORGE);
		const saved = JSON.parse(JSON.stringify(director.toJSON()));
		await run('Gamemaster', 'add_control(Bram) {\n\tbutton(Wave) {\n\t\tsay("Hi")\n\t}\n}');
		director.load(saved);
		assert.deepEqual([director.getControls()!.getPanel('Bram'), director.getControls()!.getPanel('Forge')?.rows.length], [undefined, 2]);
		director.dispose();
	});

	it('holds one that is no gamemaster adding controls to what some character can do, and to a character\'s own kit on its controls', async () => {
		const { director, run } = await smithy();
		director.character('Bram')!.kit = { verbs: ['operate', 'say', 'wait', 'add_control'] };
		assert.match(reason(await run('Bram', 'add_control(Forge) {\n\tbutton(Smite) {\n\t\thurt(user)\n\t}\n}')), /^Forge cannot hurt: its block may use /);
		assert.match(reason(await run('Bram', 'add_control(Mira) {\n\tbutton(Bless) {\n\t\theal(target)\n\t}\n}')), /^Mira cannot heal: its block may use /);
		assert.equal((await run('Bram', 'add_control(Forge) {\n\tbutton(Ring) {\n\t\tsay("Ding")\n\t}\n}')).status, 'ok');
		director.dispose();
	});

	it('holds no granted add_control to its runner, which only runs what its writer wrote', async () => {
		const { director, run, pass } = await smithy();
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Arm) {\n\t\tadd_control(Bram) {\n\t\t\tbutton(Smite) {\n\t\t\t\thurt(Mira)\n\t\t\t}\n\t\t}\n\t}\n}')).status, 'ok');
		assert.equal(reason(await run('Mira', 'operate(Forge, Arm)')), 'pressed Arm on Forge');
		await pass(2);
		assert.deepEqual(director.getControls()!.getPanel('Bram')?.rows.map((row) => row.name), ['Smite']);
		director.dispose();
	});

	it('asks the reach of who uses the controls: one from anywhere, another from inside', async () => {
		const { director, run } = await smithy({ reach: (thing, user) => (user === 'Mira' ? ControlReach.Anywhere : ControlReach.Inside) });
		director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'button', name: 'Stoke', arc: [] }] });
		assert.equal((await run('Mira', 'operate(Forge, Stoke)')).status, 'ok');
		assert.equal(reason(await run('Bram', 'operate(Forge, Stoke)')), 'Forge\'s controls are worked from inside it');
		director.dispose();
	});
	it('has a thing\'s block tune any dial, and holds its writer to dials there are, and one that is no gamemaster to those a character\'s kit lists', async () => {
		const { director, run, pass } = await smithy();
		let hour = 6;
		director.dials.add('hour', { min: 0, max: 23, get: () => hour, set: (value) => {
			hour = Number(value);
			return { ok: true };
		} });
		assert.match(reason(await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Dusk) {\n\t\ttune(time, to=0)\n\t}\n}')), /^there is no dial time: .*hour/);
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Dusk) {\n\t\ttune(hour, to=0)\n\t}\n}')).status, 'ok');
		await run('Mira', 'operate(Forge, Dusk)');
		await pass(2);
		assert.equal(hour, 0);
		director.character('Bram')!.kit = { verbs: ['operate', 'say', 'wait', 'add_control'] };
		assert.equal(reason(await run('Bram', 'add_control(Forge) {\n\tbutton(Dawn) {\n\t\ttune(hour, to=6)\n\t}\n}')), 'there is no dial hour');
		assert.equal((await run('Bram', 'add_control(Forge) {\n\tbutton(Dawn) {\n\t\ttune(heat, on=Forge, to=6)\n\t}\n}')).status, 'ok', 'a value on a thing always fits');
		director.character('Mira')!.kit = { verbs: ['operate', 'say', 'wait', 'tune'], dials: ['hour'] };
		assert.equal((await run('Bram', 'add_control(Forge) {\n\tbutton(Dawn) {\n\t\ttune(hour, to=6)\n\t}\n}')).status, 'ok');
		director.dispose();
	});

	it('holds one that is no gamemaster adding controls to the kit of a runner the game gave one', async () => {
		const { director, run } = await smithy();
		director.addArcRunner('Cart', { create: (opts) => new Cart(opts), kit: { verbs: ['say'] } });
		director.character('Bram')!.kit = { verbs: ['operate', 'say', 'wait', 'add_control'] };
		assert.equal(reason(await run('Bram', 'add_control(Cart) {\n\tbutton(Go) {\n\t\toperate(Forge, Stoke)\n\t}\n}')), 'Cart cannot operate: its block may use say');
		assert.equal((await run('Bram', 'add_control(Forge) {\n\tbutton(Go) {\n\t\toperate(Forge, Stoke)\n\t}\n}')).status, 'ok');
		director.dispose();
	});

	it('keeps a thing at work while a verb it ran cools down, and lets go of who set it going as its block ends', async () => {
		const { director, run, pass } = await smithy();
		director.withVerbs((v) => v.cooldown('heal', 5));
		await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Bless) {\n\t\theal(user)\n\t}\n}');
		await run('Mira', 'operate(Forge, Bless)');
		await pass(2);
		const forge = director.arcRunner('Forge') as Automaton<string>;
		assert.deepEqual([forge.isCoolingDown(), forge.user], [true, undefined]);
		await pass(5);
		assert.equal(director.arcRunner('Forge'), undefined);
		director.dispose();
	});

	it('has a stone order whom a game\'s feature lets it, by its law, its watches reading the others there', async () => {
		/** Bram, and no one else, takes the stone's orders. */
		class Charm extends Feature<string> {
			public override canCommand(runner:ArcRunner<string>, character:Character<string>):boolean {
				return runner.id === 'Stone' && character.id === 'Bram';
			}
		}
		const { director, said, run, pass } = await smithy();
		director.addFeature(new Charm());
		director.character('Bram')!.kit = { verbs: ['operate', 'say', 'wait', 'sheath'] };
		assert.equal((await run('Gamemaster', 'add_control(Stone) {\n\tlaw(count(others) > 0, name=Calm) {\n\t\tcommand(others.filter("character")) {\n\t\t\tsheath()\n\t\t}\n\t}\n}')).status, 'ok');
		await pass(3);
		assert.deepEqual(said, ['Bram sheathes']);
		assert.deepEqual(director.evaluate('Stone', 'count(others)').value, { kind: 'number', value: 2 });
		director.dispose();
	});

	it('keeps a law row\'s law while its thing is parked out of the world\'s sight', async () => {
		const parked = new Set<string>();
		const { director, run, pass } = await smithy({}, { find: (id) => (parked.has(id) ? undefined : id) });
		await run('Gamemaster', 'add_control(Forge) {\n\tlaw(false, name=Alarm) {\n\t\tsay("Too hot!")\n\t}\n}');
		parked.add('Forge');
		await pass(2);
		assert.deepEqual(director.arcRunner('Forge')?.laws.map((law) => law.name), ['Alarm']);
		director.dispose();
	});

	it('puts a law row the game put up before there were runners once they are, and keeps a game\'s constraint on add_control through new kinds', async () => {
		const unwired = new ArcDirector<string>().withVerbs((v) => v.addStock()).withControls().withDefaultKit({ verbs: ['say'] }).withWorld(OPEN_WORLD);
		unwired.getControls()!.addPanel({ on: 'Bell', rows: [{ kind: 'law', name: 'Toll', args: { watch: 'false' }, arc: parseArcText('say("Dong")', unwired.verbs) }] });
		const director = await unwired.addCharacter('Mira').connect();
		assert.deepEqual(director.arcRunner('Bell')?.laws.map((law) => law.name), ['Toll']);
		director.dispose();
		const { director: constrained, run } = await smithy();
		constrained.withVerbs((v) => v.constrain('add_control', 'arc', { maxSteps: 1 }));
		constrained.withControls({ kinds: { dial: { holds: 'number', help: 'a round dial' } } });
		assert.throws(() => run('Gamemaster', FORGE), /add_control's arc may contain at most 1 steps/);
		constrained.dispose();
	});


	it('has a kind\'s own press decide, its action or block run only where it runs the row, and refuses a row replaced while it waited', async () => {
		let open:(answer:boolean)=>void = () => undefined;
		const opened:string[] = [];
		const { director, said } = await smithy({
			kinds: { hack: { args: { name: 'string', arc: 'arc' }, help: 'a lock to pick', press: async (press) => (await new Promise<boolean>((done) => {
				open = done;
			}) ? press.run() : { status: 'failed', verb: 'operate', reason: 'the lock holds' }) } },
			actions: { open_vault: { help: 'opens the vault', run: () => {
				opened.push('vault');
				return { ok: true };
			} } },
		});
		const controls = director.getControls()!;
		controls.addPanel({ on: 'Forge', rows: [{ kind: 'hack', name: 'Open', does: 'open_vault' }] });
		const lost = controls.press('Forge', 'Open', 'Mira');
		open(false);
		assert.equal(reason(await lost), 'the lock holds');
		controls.addPanel({ on: 'Bram', rows: [{ kind: 'hack', name: 'Open', arc: parseArcText('say("Open")', director.verbs) }] });
		const late = controls.press('Bram', 'Open', 'Mira');
		controls.addPanel({ on: 'Bram', rows: [{ kind: 'hack', name: 'Open', arc: parseArcText('say("Again")', director.verbs) }] });
		open(true);
		assert.equal(reason(await late), 'Bram has no Open');
		assert.deepEqual([opened, said], [[], []]);
		director.dispose();
	});
});

describe('ControlsFeature\'s gate', () => {
	it('asks the game before every setting and press, a gamemaster\'s too, refusing a mind\'s operate before it walks there, in the mind\'s own names', async () => {
		const asked:string[] = [];
		let answer:ControlsOptions<string>['refusesUse'] = (use, name) => `${name(use.thing ?? use.panel)} is cold`;
		const { director, run, used } = await smithy({ refusesUse: (use, name) => {
			asked.push(`${use.by} ${use.control} ${use.value ?? ''}`.trim());
			return answer!(use, name);
		} });
		const controls = director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'slider', name: 'heat', min: 0, max: 10 }, { kind: 'button', name: 'Stoke', arc: [] }] });
		const mira = director.character('Mira')!;
		const move = mira.move.bind(mira);
		let moves = 0;
		mira.move = (...args) => {
			moves++;
			return move(...args);
		};
		mira.mind!.persona.names.name('Forge', 'the hearth');
		const refused = await run('Mira', 'operate(Forge, Stoke)');
		assert.equal(showNamingText(refused.reason ?? '', (id) => mira.mind!.nameOf(id)), 'the hearth is cold');
		assert.equal(moves, 0, 'no one walks to a refusal');
		assert.equal(reason(await run('Gamemaster', 'operate(Forge, heat, to=3)')), 'Forge is cold');
		assert.equal(showNamingText(controls.use('Forge', 'heat', 4, 'Mira').reason ?? ''), 'Forge is cold');
		assert.equal(reason(await controls.press('Forge', 'Stoke', 'Mira')), 'Forge is cold');
		assert.deepEqual([asked, used], [['Mira Stoke', 'Gamemaster heat 3', 'Mira heat 4', 'Mira Stoke'], []]);
		for (const falsy of [undefined, '']) {
			answer = () => falsy;
			assert.equal((await run('Mira', 'operate(Forge, Stoke)')).status, 'ok');
		}
		assert.equal(moves, 2);
		assert.equal(controls.use('Forge', 'heat', 4, 'Mira').ok, true);
		director.dispose();
	});

	it('is never asked as a control is let go, a law row fires or a value is tuned', async () => {
		const asked:string[] = [];
		const { director, said, run, pass } = await smithy({ kinds: { lever: { holds: 'number', returns: true, help: 'springs back' } }, refusesUse: (use) => {
			asked.push(use.control);
			return 'no';
		} });
		await run('Gamemaster', 'add_control(Forge) {\n\tslider(heat, min=0, max=10, start=2)\n\tlever(bellows, min=-1, max=1, start=0)\n\tlaw(me.heat > 5, name=Alarm) {\n\t\tsay("Too hot!")\n\t}\n}');
		director.gamemaster('Gamemaster')!.kit = { verbs: ['tune'] };
		assert.equal((await run('Gamemaster', 'tune(heat, on=Forge, to=7)')).status, 'ok');
		await pass(2);
		director.getControls()!.release('Forge', 'bellows', 'Mira');
		assert.deepEqual([said, asked], [['Too hot!'], []]);
		director.dispose();
	});

	it('holds a character\'s use by the game\'s hand to the requirements its operate would meet, and a user that is no character to the game\'s alone', async () => {
		const { director } = await smithy();
		director.withRequirements([
			{ verb: 'operate', thing: 'Forge', control: 'Stoke', condition: 'me is "Bram"', reason: 'only Bram stokes it' },
			{ verb: 'operate', thing: 'Forge', control: 'heat', condition: 'me is "Bram"', reason: 'only Bram sets it' },
		]);
		const controls = director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'slider', name: 'heat', min: 0, max: 10 }, { kind: 'button', name: 'Stoke', arc: [] }] });
		assert.equal(reason(await controls.press('Forge', 'Stoke', 'Mira')), 'only Bram stokes it');
		assert.equal(showNamingText(controls.use('Forge', 'heat', 4, 'Mira').reason ?? ''), 'only Bram sets it');
		assert.equal((await controls.press('Forge', 'Stoke', 'Bram')).status, 'ok');
		assert.equal(controls.use('Forge', 'heat', 4, 'Bram').ok, true);
		assert.equal((await controls.press('Forge', 'Stoke', 'Tripwire')).status, 'ok');
		director.dispose();
	});
});

/** A hall Mira looks round: a Forge at hand, an Organ across it, a Bell far off, a Gate and a Pillar no one notices but as the game says; a gamemaster looks from Mira. */
async function hall() {
	const where:{ readonly [id:string]:[number, number] } = { Forge: [0, 2], Organ: [0, 12], Bell: [0, 28], Gate: [3, 0], Pillar: [-3, 0] };
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withSight({
			look: (id) => ({ self: { id, point: [0, 0] }, objects: Object.entries(where).map(([thing, point]) => ({ id: thing, point, tags: ['Gate', 'Pillar'].includes(thing) ? ['pillar'] : ['thing'] })) }),
			notice: { pillar: (body, thing) => thing.id === 'Gate' && body === 'Mira' },
		})
		.withWorldbuilding({})
		.withControls()
		.withDefaultKit({ verbs: ['operate', 'say', 'wait'] })
		.withWorld({ ...OPEN_WORLD, getThings: () => ['Mira', ...Object.keys(where)], getTags: (id) => (id === 'Mira' ? ['character'] : ['thing']) })
		.addCharacter('Mira', { mind: {} })
		.addGamemaster('Gamemaster', { vantage: 'Mira' })
		.connect();
	const buttons = (names:readonly string[]) => names.map((name) => ({ kind: 'button', name, arc: [] }));
	const controls = director.getControls()!;
	controls.addPanel({ on: 'Forge', rows: buttons(['Stoke', 'Quench']) });
	controls.addPanel({ on: 'Organ', rows: [{ kind: 'slider', name: 'volume', min: 0, max: 10 }, ...buttons(['Bellows', 'Stop1', 'Stop2', 'Stop3', 'Stop4'])] });
	controls.addPanel({ on: 'Bell', rows: buttons(['Ring']) });
	/** What `who` sees now. */
	const sight = (who:string):string => {
		const runner = director.character(who) ?? director.gamemaster(who)!;
		return String(director.senses.all.sight(director.bodyOf('Mira'), runner.mind!));
	};
	return { director, sight };
}

describe('ControlsFeature in sight', () => {
	it('keeps in a gamemaster\'s view what it put controls on that its look does not hold at all', async () => {
		const { director, sight } = await hall();
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.equal((await gamemaster.enact(parseArcText('add_control(Tower) {\n\tbutton(Toll) {\n\t\tsay("Dong")\n\t}\n}', gamemaster.activeVerbs()))).status, 'ok');
		assert.match(sight('Gamemaster'), /Tower \(controls: Toll\)/);
		assert.doesNotMatch(sight('Mira'), /Tower/);
		director.dispose();
	});

	it('tells a character\'s own controls to a gamemaster alone', async () => {
		const { director } = await hall();
		director.getControls()!.addPanel({ on: 'Mira', rows: [{ kind: 'button', name: 'Heal', arc: [] }] });
		const row = [{ id: 'Mira', point: [0, 0], tags: ['character'] }];
		assert.equal(director.getControls()!.seen('Bram', 'Bram', row)[0]!.controls, undefined);
		assert.deepEqual(director.getControls()!.seen('Mira', 'Gamemaster', row)[0]!.controls, [{ name: 'Heal' }]);
		director.dispose();
	});

	it('tells a thing\'s controls whole at hand, by their first names across the room, and not at all far off till asked after', async () => {
		const { director, sight } = await hall();
		const seen = sight('Mira');
		assert.match(seen, /Forge \(controls: Stoke, Quench\)/);
		assert.match(seen, /Organ \(controls: volume \(0 to 10\), Bellows, Stop1, Stop2 and 2 more\)/);
		assert.match(seen, /Bell \d+ paces/);
		assert.doesNotMatch(seen, /Ring/);
		director.getSight()!.drawAttention(director.character('Mira')!.mind!, ['Bell'], 'asked');
		assert.match(sight('Mira'), /Bell \(controls: Ring\)/);
		director.dispose();
	});

	it('lets a game\'s notice rule ask after the thing, and keeps in a gamemaster\'s view what it put controls on, with them', async () => {
		const { director, sight } = await hall();
		assert.match(sight('Mira'), /Gate \d+ paces/);
		assert.doesNotMatch(sight('Mira'), /Pillar/);
		assert.doesNotMatch(sight('Gamemaster'), /Gate \d+ paces/);
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.equal((await gamemaster.enact(parseArcText('add_control(Gate) {\n\tlaw(true, name=Alarm) {\n\t\tsay("Halt")\n\t}\n}', gamemaster.activeVerbs()))).status, 'ok');
		assert.match(sight('Gamemaster'), /Gate \(controls: law Alarm\)/);
		director.dispose();
	});

	it('tells no controls of things folded into a crowd', async () => {
		const lamps:{ readonly [id:string]:[number, number] } = { Lamp1: [0, 12], Lamp2: [1, 12], Lamp3: [0, 13], Lamp4: [1, 13] };
		const director = await new ArcDirector<string>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.withPriorityMindQueue({ mayThink: () => false })
			.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withSight({ look: (id) => ({ self: { id, point: [0, 0] }, objects: Object.entries(lamps).map(([thing, point]) => ({ id: thing, point, tags: ['lamp'] })) }) })
			.withControls()
			.withDefaultKit({ verbs: ['say'] })
			.withWorld({ ...OPEN_WORLD, getThings: () => ['Mira', ...Object.keys(lamps)], getTags: (id) => (id === 'Mira' ? ['character'] : ['lamp']) })
			.addCharacter('Mira', { mind: {} })
			.connect();
		Object.keys(lamps).forEach((lamp) => director.getControls()!.addPanel({ on: lamp, rows: [{ kind: 'button', name: 'Light', arc: [] }] }));
		const seen = String(director.senses.all.sight('Mira', director.character('Mira')!.mind!));
		assert.match(seen, /^4 \w+ \d+ paces/);
		assert.doesNotMatch(seen, /controls|Light/);
		director.dispose();
	});
});

describe('ControlsFeature\'s uses', () => {
	/**
	 * A smithy where Bram, no gamemaster, adds controls, and each of `holds` carries or holds items by kind; a row of
	 * Mira's Paper she calls Letterhead.
	 */
	async function stocked(holds:{ readonly [holder:string]:{ readonly [kind:string]:number } }, options:ControlsOptions<string> = {}) {
		const items = new Map(Object.entries(holds).map(([holder, kinds]) => [holder, new Map(Object.entries(kinds))]));
		const bag = (id:string):Map<string, number> => getOrAdd(items, id, () => new Map());
		const move = (from:string | undefined, to:string | undefined, kind:string, count:number):void => {
			if (from !== undefined) {
				bag(from).set(kind, (bag(from).get(kind) ?? 0) - count);
			}
			if (to !== undefined) {
				bag(to).set(kind, (bag(to).get(kind) ?? 0) + count);
			}
		};
		const smith = await smithy(options, {
			getInventory: (id) => ({ pockets: [...bag(id)].filter(([, count]) => count > 0).map(([type, count]) => ({ id: `${id}${type}`, type, count, ...id === 'Mira' && type === 'Paper' ? { name: 'Letterhead' } : {} })) }),
			transfers: { transfer: ({ thing, from, to, quantity = 1 }) => {
				move(from, to, thing, quantity);
				return () => move(to, from, thing, quantity);
			} },
		});
		smith.director.character('Bram')!.kit = { verbs: ['operate', 'say', 'wait', 'add_control', 'remove_control', 'drop'] };
		const count = (holder:string, kind:string):number => bag(holder).get(kind) ?? 0;
		return { ...smith, count };
	}
	const SEND = 'add_control(Cage) {\n\tbutton(Send, uses={"Pigeon":1, "Paper":1}) {\n\t\tsay("Sent")\n\t}\n}';

	it('costs the one who adds controls nothing, and has each press use up what the thing holds first, then what its presser carries', async () => {
		const { run, pass, said, count, director } = await stocked({ Bram: { Pigeon: 1, Paper: 1 }, Cage: { Pigeon: 1 }, Mira: { Paper: 1 } });
		assert.equal((await run('Bram', SEND)).status, 'ok');
		assert.deepEqual([count('Bram', 'Pigeon'), count('Bram', 'Paper')], [1, 1], 'adding controls costs nothing');
		assert.equal((await run('Mira', 'operate(Cage, Send)')).status, 'ok');
		await pass(2);
		assert.deepEqual([count('Cage', 'Pigeon'), count('Mira', 'Paper'), said], [0, 0, ['Sent']]);
		assert.equal(reason(await run('Mira', 'operate(Cage, Send)')), 'Cage\'s Send is short of 1 Pigeon + 1 Paper: put them in Cage or carry them');
		assert.equal((await director.getControls()!.press('Cage', 'Send', 'Bram')).status, 'ok', 'the game\'s press by a character');
		assert.deepEqual([count('Bram', 'Pigeon'), count('Bram', 'Paper')], [0, 0]);
		director.dispose();
	});

	it('takes nothing from a presser who cannot cover the rest, and reads a row its writer names by what its mind calls it as that row\'s kind', async () => {
		const { run, count, director } = await stocked({ Cage: { Pigeon: 1 }, Mira: { Paper: 1 }, Bram: { Paper: 1 } }, { reach: () => ControlReach.Anywhere });
		await run('Bram', 'add_control(Cage) {\n\tbutton(Send, uses={"Pigeon":2, "Paper":1}) {\n\t\tsay("Sent")\n\t}\n}');
		assert.equal(reason(await run('Mira', 'operate(Cage, Send)')), 'Cage\'s Send is short of 1 Pigeon: put it in Cage or carry it');
		assert.deepEqual([count('Cage', 'Pigeon'), count('Mira', 'Paper')], [1, 1], 'all or nothing');
		director.character('Mira')!.kit = { verbs: ['operate', 'say', 'wait', 'add_control'] };
		await run('Mira', 'add_control(Cage) {\n\tbutton(Send, uses={"Letterhead":1}) {\n\t\tsay("Sent")\n\t}\n}');
		assert.deepEqual(director.getControls()!.getPanel('Cage')?.rows[0]?.uses, { Paper: 1 });
		assert.equal((await run('Bram', 'operate(Cage, Send)')).status, 'ok');
		assert.equal(count('Bram', 'Paper'), 0);
		director.dispose();
	});

	it('counts and takes what its presser carries in a pack, and knows what a thing named otherwise is stocked with', async () => {
		const moved:string[] = [];
		const { director, run } = await smithy({}, {
			find: (id) => (id === 'Wicker' ? 'Basket' : id),
			getInventory: (id) => (id === 'Mira' ? { pack: { name: 'Satchel', items: [{ id: 'MiraPaper', type: 'Paper', count: 1 }] } } : {}),
			transfers: { transfer: ({ thing, from }) => {
				moved.push(`${String(from)} ${thing}`);
				return () => undefined;
			} },
		});
		director.getControls()!.addPanel({ on: 'Wicker', rows: [{ kind: 'button', name: 'Send', arc: [], uses: { Paper: 1 } }] });
		assert.deepEqual(director.getControls()!.getUsedItems('Basket'), ['Paper']);
		assert.equal((await run('Mira', 'operate(Wicker, Send)')).status, 'ok');
		assert.deepEqual(moved, ['Mira Paper']);
		director.dispose();
	});

	it('gives back what a press used up where what it does is refused', async () => {
		const { director, count } = await stocked({ Cage: { Paper: 1 } }, { actions: { fly: { help: 'sends a bird', run: () => ({ ok: false, reason: 'no wind' }) } } });
		const controls = director.getControls()!.addPanel({ on: 'Cage', rows: [{ kind: 'button', name: 'Fly', does: 'fly', uses: { Paper: 1 } }] });
		assert.equal(reason(await controls.press('Cage', 'Fly', 'Mira')), 'no wind');
		assert.equal(count('Cage', 'Paper'), 1);
		director.dispose();
	});

	it('refuses a press whose block tells one who takes no orders from its thing, before anything is used', async () => {
		const { director, run, count } = await stocked({ Cage: { Pigeon: 1, Paper: 1 } });
		await run('Gamemaster', 'add_control(Cage) {\n\tbutton(Send, uses={"Pigeon":1, "Paper":1}) {\n\t\ttell(target, "Come home")\n\t}\n}');
		assert.equal(reason(await run('Mira', 'operate(Cage, Send, target=Bram)')), 'Bram takes no orders from Cage');
		assert.deepEqual([count('Cage', 'Pigeon'), count('Cage', 'Paper')], [1, 1]);
		director.dispose();
	});

	it('refuses controls whose block orders one named outright who takes no orders from its thing as they are added, saying whom it orders, and leaves user and units to the press', async () => {
		/** Bram, and no one else, takes the cage's orders. */
		class Post extends Feature<string> {
			public override canCommand(runner:ArcRunner<string>, character:Character<string>):boolean {
				return runner.id === 'Cage' && character.id === 'Bram';
			}
		}
		const { director, run } = await stocked({});
		const send = 'add_control(Cage) {\n\tbutton(Send) {\n\t\ttell(Bram, "Come home")\n\t}\n}';
		assert.equal(reason(await run('Gamemaster', send)), 'Cage orders only whoever uses it, not Bram');
		assert.equal(director.getControls()!.getPanel('Cage'), undefined);
		assert.equal(reason(await run('Gamemaster', 'add_control(Cage) {\n\tlaw(true, name=Call) {\n\t\tcommand(Bram) {\n\t\t\tsay("Coming")\n\t\t}\n\t}\n}')), 'Bram takes no orders from Cage', 'a law has no user');
		assert.equal((await run('Gamemaster', 'add_control(Cage) {\n\tbutton(Call) {\n\t\tcommand(user) {\n\t\t\tsay("Coming")\n\t\t}\n\t}\n\tbutton(Lead) {\n\t\tcommand(first(units)) {\n\t\t\tsay("Coming")\n\t\t}\n\t}\n}')).status, 'ok');
		director.addFeature(new Post());
		assert.equal((await run('Gamemaster', send)).status, 'ok', 'one the game lets it order');
		director.dispose();
	});

	it('sends a reply back for repair in the same thought where its controls tell one their thing cannot order', async () => {
		const { director, asked } = await smithy({}, {}, [], ['add_control(Forge) {\n\tbutton(Send) {\n\t\ttell(Bram, "Hi")\n\t}\n}']);
		const { mind } = director.gamemaster('Gamemaster')!;
		mind.settings.repairRetries = 1;
		void mind.tick(1);
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(asked.length, 2, 'asked again in the same thought');
		assert.match(asked[1]!, /Forge orders only whoever uses it, not Bram/);
		assert.equal(director.getControls()!.getPanel('Forge'), undefined);
		director.dispose();
	});

	it('keeps what a press used once a step of its block has run, and tells a later failure to whoever perceives the thing, the one who added its controls and the game', async () => {
		const { director, run, pass, count } = await stocked({ Cage: { Paper: 2 } });
		const failed:BlockFailed[] = [];
		director.getControls()!.onBlockFailed((one) => failed.push(one));
		await run('Gamemaster', 'add_control(Cage) {\n\tbutton(Send, uses={"Paper":1}) {\n\t\tsay("Sent")\n\t\tif (true) {\n\t\t\ttell(Bram, "Come home")\n\t\t}\n\t}\n}');
		assert.equal((await run('Mira', 'operate(Cage, Send)')).status, 'ok');
		await pass(2);
		assert.equal(count('Cage', 'Paper'), 1, 'what it used stays used');
		assert.deepEqual(failed.map((one) => [one.who, one.panel, one.thing, one.control, reason(one.result)]), [['Mira', 'Cage', 'Cage', 'Send', 'Bram takes no orders from Cage']]);
		const told = 'Cage\'s Send failed at its tell: Bram takes no orders from Cage';
		assert.ok(director.character('Mira')!.mind!.events().some((event) => event.text === told), 'one who perceives the thing');
		assert.equal(director.gamemaster('Gamemaster')!.mind!.events().filter((event) => event.text === told).length, 1, 'the one who added its controls, once');
		director.dispose();
	});

	it('gives back what a press used where its block fails at its first step, the steps joined to it with && never run', async () => {
		const { director, run, pass, count } = await stocked({ Cage: { Paper: 1 } });
		const failed:BlockFailed[] = [];
		director.getControls()!.onBlockFailed((one) => failed.push(one));
		await run('Gamemaster', 'add_control(Cage) {\n\tbutton(Send, uses={"Paper":1}) {\n\t\toperate(Anvil, Ring) && say("Sent")\n\t}\n}');
		assert.equal((await run('Mira', 'operate(Cage, Send)')).status, 'ok');
		await pass(2);
		assert.equal(count('Cage', 'Paper'), 1);
		assert.deepEqual(failed.map((one) => one.result.verb), ['operate']);
		director.dispose();
	});

	it('is stocked by anyone who puts items in it, and shows what it holds beside its controls', async () => {
		const { director, run, count } = await stocked({ Bram: { Pigeon: 3 } });
		await run('Bram', SEND);
		director.character('Bram')!.kit = { verbs: ['drop', 'give'] };
		assert.equal(reason(await run('Bram', 'give(Pigeon, to=Cage)')), 'Cage is no character: drop(Pigeon, to=Cage) puts it in');
		assert.equal(reason(await run('Bram', 'drop(Pigeon, to=Cage, quantity=2)')), 'put 2 Pigeon in Cage');
		assert.equal(count('Cage', 'Pigeon'), 2);
		const [cage] = director.getControls()!.seen('Mira', 'Mira', [{ id: 'Cage', tags: [] } as unknown as SeenObject]);
		assert.deepEqual([cage!.controls, cage!.holds], [[{ name: 'Send', takes: 'uses 1 Pigeon + 1 Paper' }], '2 Pigeon']);
		director.dispose();
	});

	it('lets the one who adds controls order those its thing holds, and says so where it holds no one', async () => {
		const { director, run } = await stocked({});
		assert.equal((await run('Bram', 'add_control(Cage) {\n\tbutton(Send) {\n\t\tcommand(units) {\n\t\t\tsay("Off")\n\t\t}\n\t}\n}')).status, 'ok');
		assert.equal(reason(await run('Mira', 'operate(Cage, Send)')), 'no one is in Cage to take Send\'s order');
		director.dispose();
	});

	it('puts controls a character that is no gamemaster added up again from a save', async () => {
		const first = await stocked({});
		await first.run('Bram', SEND);
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		first.director.dispose();
		const second = await stocked({});
		second.director.load(saved);
		await second.pass(1);
		assert.deepEqual(second.director.getControls()!.getPanel('Cage')?.rows.map((row) => [row.name, row.uses]), [['Send', { Pigeon: 1, Paper: 1 }]]);
		second.director.dispose();
	});
});

describe('ControlsFeature\'s dialogs', () => {
	it('sets a value of the game\'s own type through its own dialog, by the game\'s hand and a mind\'s operate alike', async () => {
		const { director, run } = await smithy();
		director.withValueTypes({ phone_number: { help: 'a phone number', parse: (written) => (/^\d{3}-\d{4}$/.test(String(written)) ? String(written) : undefined), takes: () => 'a number like 555-0123', rest: () => '' } });
		director.withControls({ kinds: { dialer: { holds: 'phone_number', help: 'a phone dial' } } });
		const controls = director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'dialer', name: 'number' }] });
		assert.equal(controls.use('Forge', 'number', '555-0123', 'Mira').ok, true);
		assert.equal(reason(await run('Bram', 'operate(Forge, number, to="call me")')), 'number takes a number like 555-0123');
		assert.equal((await run('Bram', 'operate(Forge, number, to="555-0199")')).status, 'ok');
		assert.equal(director.values.get('Forge', 'number'), '555-0199');
		director.dispose();
	});

	it('runs a waiting kind\'s block only once its press lets it, and never for one its press refuses', async () => {
		let solve:(isSolved:boolean)=>void = () => undefined;
		const { director, said, run, pass } = await smithy({ kinds: { hack: { args: { name: 'string', arc: 'arc' }, help: 'a lock only the player picks', press: async (press) => {
			if (press.by !== 'Bram') {
				return { status: 'failed', verb: 'operate', reason: 'only the player picks this lock' };
			}
			return await new Promise<boolean>((done) => {
				solve = done;
			}) ? press.run() : { status: 'failed', verb: 'operate', reason: 'the lock holds' };
		} } } });
		const controls = director.getControls()!.addPanel({ on: 'Forge', rows: [{ kind: 'hack', name: 'Open', arc: parseArcText('say("Open")', director.verbs) }] });
		assert.equal(reason(await run('Mira', 'operate(Forge, Open)')), 'only the player picks this lock');
		const picking = controls.press('Forge', 'Open', 'Bram');
		await pass(2);
		assert.deepEqual(said, [], 'nothing runs while the lock is picked');
		solve(true);
		assert.equal((await picking).status, 'ok');
		await pass(2);
		assert.deepEqual(said, ['Open']);
		director.dispose();
	});
});

describe('ControlsFeature\'s screen panels', () => {
	/** A world that finds only those of the smithy, so a panel's name names no thing. */
	const SMITHY:Partial<HostWorld<string>> = { find: (id) => (['Mira', 'Bram', 'Forge', 'Gamemaster'].includes(id) ? id : undefined) };
	const HINT = 'add_ui(Hint, at=top_right, for=Bram) {\n\tlabel("Find the trapped miner.")\n\tsection(Help) {\n\t\tslider(volume, min=0, max=10)\n\t\tbutton(Hurry) {\n\t\t\tsay("Run!")\n\t\t}\n\t}\n}';

	it('puts a panel at a spot on one viewer\'s screen, a section\'s rows under it, its values kept under its name, and a press runs its block as the presser\'s own step', async () => {
		const { director, said, run, pass } = await smithy({}, SMITHY);
		assert.equal((await run('Gamemaster', HINT)).status, 'ok');
		const controls = director.getControls()!;
		assert.deepEqual(controls.getScreen('Mira'), []);
		const [hint] = controls.getScreen('Bram');
		assert.equal(hint?.panel.at, 'top_right');
		assert.deepEqual(hint?.rows.map((row) => [row.control.kind, row.shown ?? row.rows?.map((one) => one.control.name)]), [['label', 'Find the trapped miner.'], ['section', ['volume', 'Hurry']]]);
		assert.equal(controls.use('Hint', 'volume', 4, 'Bram').ok, true);
		assert.equal(director.values.get('Hint', 'volume'), 4);
		assert.equal((await controls.press('Hint', 'Hurry', 'Bram')).status, 'ok');
		await pass(1);
		assert.deepEqual(said, ['Run!']);
		assert.equal(reason(await run('Mira', 'operate(Hint, Hurry)')), 'Hint is a panel on the screen: only whoever sees it works it');
		assert.equal(reason(await run('Mira', 'tune(volume, on=Hint, to=2)')), 'Hint is a panel on the screen: only whoever sees it works it');
		assert.equal(reason(await controls.press('Hint', 'Hurry', 'Trap')), 'Trap cannot do Hurry\'s block: whoever presses a screen button does its block themselves');
		director.dispose();
	});

	it('moves a panel by its name with no block, its rows kept, replaces it by name, and takes it off with remove_ui', async () => {
		const { director, run } = await smithy({}, SMITHY);
		await run('Gamemaster', HINT);
		const controls = director.getControls()!;
		assert.equal((await run('Gamemaster', 'add_ui(Hint, at=bottom_left)')).status, 'ok');
		assert.deepEqual(controls.getScreen('Bram').map(({ panel }) => [panel.at, panel.rows.length]), [['bottom_left', 2]]);
		assert.equal(reason(await run('Gamemaster', 'add_ui(Chat, at=bottom_left)')), 'there is no panel Chat: give its rows in a block');
		assert.equal((await run('Gamemaster', 'add_ui(Hint, at=center) {\n\tlabel("Go home.")\n}')).status, 'ok');
		assert.deepEqual(controls.getScreen('Mira').map(({ panel, rows }) => [panel.at, rows[0]?.shown]), [['center', 'Go home.']], 'replaced whole, for everyone');
		assert.equal((await run('Gamemaster', 'remove_ui(Hint)')).status, 'ok');
		assert.deepEqual(controls.getScreen('Bram'), []);
		assert.equal(reason(await run('Gamemaster', 'remove_ui(Hint)')), 'there is no panel Hint');
		director.dispose();
	});

	it('puts the game\'s own panels back as a save loads, where a mind moved, replaced or removed them since', async () => {
		const { director, run } = await smithy({}, SMITHY);
		const controls = director.getControls()!;
		controls.addPanel({ name: 'Status', at: 'center', rows: [{ kind: 'label', args: { text: 'Hello' } }] });
		controls.addPanel({ on: 'Forge', rows: [{ kind: 'slider', name: 'heat', min: 0, max: 10 }] });
		const saved = JSON.parse(JSON.stringify(director.toJSON()));
		assert.equal((await run('Gamemaster', 'add_ui(Status, at=top_left)')).status, 'ok');
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Stoke) {\n\t\tsay("Hot")\n\t}\n}')).status, 'ok');
		director.load(saved);
		assert.deepEqual(controls.getScreen('Bram').map(({ panel }) => [panel.name, panel.at]), [['Status', 'center']]);
		assert.deepEqual(controls.getPanel('Forge')?.rows.map((row) => row.name), ['heat']);
		assert.equal((await run('Gamemaster', 'operate(Forge, heat, to=4)')).status, 'ok');
		assert.equal((await run('Gamemaster', 'remove_control(Forge)')).status, 'ok');
		director.load(saved);
		assert.deepEqual(controls.getPanel('Forge')?.rows.map((row) => row.name), ['heat']);
		director.dispose();
	});

	it('refuses a panel named after a thing or the screen, a spot there is none of, and a law row, which stands only on a thing', async () => {
		const { director, run } = await smithy({ spots: ['sidebar'] }, SMITHY);
		assert.equal(reason(await run('Gamemaster', 'add_ui(Forge, at=center) {\n\tlabel("Hot")\n}')), 'Forge is taken: give the panel a name of its own');
		assert.equal(reason(await run('Gamemaster', 'add_ui(screen, at=center) {\n\tlabel("Hot")\n}')), 'screen is taken: give the panel a name of its own');
		assert.equal((await run('Gamemaster', 'add_ui(Map, at=sidebar) {\n\tlabel("North")\n}')).status, 'ok');
		assert.throws(() => run('Gamemaster', 'add_ui(Map, at=nowhere) {\n\tlabel("North")\n}'));
		assert.throws(() => run('Gamemaster', 'add_ui(Map, at=center) {\n\tlaw(isNear(me, Bram), name=Alarm) {\n\t\tsay("Hey")\n\t}\n}'), /law does not stand in add_ui's block/);
		assert.throws(() => director.getControls()!.addPanel({ name: 'Map', at: 'center', rows: [{ kind: 'law', name: 'Alarm', args: { watch: 'true' }, arc: [] }] }), /stands only on a thing/);
		director.dispose();
	});

	it('takes a panel off once its watch holds, as its writer sees the world, and keeps it off through a load', async () => {
		const { director, run, pass } = await smithy({}, SMITHY);
		await run('Gamemaster', FORGE);
		assert.equal((await run('Gamemaster', 'add_ui(Hint, at=top_center, stays_until="Forge.heat > 5") {\n\tlabel("Stoke the Forge.")\n}')).status, 'ok');
		await pass(2);
		assert.equal(director.getControls()!.getScreen('Bram').length, 1);
		assert.equal((await run('Gamemaster', 'add_ui(HintBoard, at=center) {\n\tlabel("A board of its own.")\n}')).status, 'ok');
		await run('Mira', 'operate(Forge, heat, to=7)');
		await pass(2);
		assert.deepEqual(director.getControls()!.getScreen('Bram').map(({ panel }) => panel.name), ['HintBoard']);
		await run('Mira', 'operate(Forge, heat, to=1)');
		const saved = JSON.parse(JSON.stringify(director.toJSON()));
		director.dispose();
		const next = await smithy({}, SMITHY);
		next.director.load(saved);
		await next.pass(2);
		assert.deepEqual(next.director.getControls()!.getScreen('Bram').map(({ panel }) => panel.name), ['HintBoard'], 'it stays off, though its watch holds no more; a panel whose name begins with its own stays up');
		next.director.dispose();
	});

	it('journals panels as world-building\'s other changes: undo takes one back, and a save puts it up again where it was moved', async () => {
		const first = await smithy({}, SMITHY);
		const building = first.director.getWorldbuilding()!;
		building.markUndo();
		await first.run('Gamemaster', HINT);
		building.undo();
		assert.deepEqual(first.director.getControls()!.getScreen('Bram'), []);
		await first.run('Gamemaster', HINT);
		await first.run('Gamemaster', 'add_ui(Hint, at=bottom_right)');
		first.director.getControls()!.use('Hint', 'volume', 3, 'Bram');
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		first.director.dispose();
		const second = await smithy({}, SMITHY);
		second.director.load(saved);
		assert.deepEqual(second.director.getControls()!.getScreen('Bram').map(({ panel }) => [panel.name, panel.at, panel.writer]), [['Hint', 'bottom_right', 'Gamemaster']]);
		assert.equal(second.director.values.get('Hint', 'volume'), 3);
		second.director.dispose();
	});

	it('has its presser take a screen button\'s order to its user as their own', async () => {
		const { director, said, run, pass } = await smithy({}, SMITHY);
		assert.equal((await run('Gamemaster', 'add_ui(Oath, at=center) {\n\tbutton(Swear) {\n\t\tcommand(user) {\n\t\t\tsay("I swear it.")\n\t\t}\n\t}\n}')).status, 'ok');
		assert.equal((await director.getControls()!.press('Oath', 'Swear', 'Bram')).status, 'ok');
		await pass(2);
		assert.deepEqual(said, ['I swear it.']);
		await run('Gamemaster', 'add_ui(Way, at=center) {\n\tbutton(Wait) {\n\t\tcommand(user) {\n\t\t\twait(30)\n\t\t}\n\t}\n}');
		const bram = director.character('Bram')!;
		await pass(1);
		assert.equal(bram.busy, false);
		assert.equal((await director.getControls()!.press('Way', 'Wait', 'Bram')).status, 'ok');
		await pass(1);
		assert.equal(bram.busy, true, 'its own order: a wait of 30 seconds');
		director.dispose();
	});

	it('refuses a viewer there is none of, a second press while the first still runs, and a lifetime no one reads', async () => {
		const { director, run, pass } = await smithy({}, SMITHY);
		assert.equal(reason(await run('Gamemaster', 'add_ui(Oath, at=center, for=Nobody) {\n\tlabel("Swear.")\n}')), 'there is no Nobody');
		await run('Gamemaster', 'add_ui(Oath, at=center) {\n\tbutton(Swear) {\n\t\twait(5)\n\t}\n}');
		const controls = director.getControls()!;
		const first = controls.press('Oath', 'Swear', 'Bram');
		assert.equal(reason(await controls.press('Oath', 'Swear', 'Bram')), 'Swear is still at it');
		await pass(6);
		assert.equal((await first).status, 'ok');
		assert.throws(() => controls.addPanel({ name: 'Tip', at: 'center', staysUntil: 'true', rows: [] }), /staysUntil needs a writer or a for/);
		director.dispose();
	});

	it('lets watches read a screen panel\'s values, its own stays_until too', async () => {
		const { director, run, pass } = await smithy({}, SMITHY);
		assert.equal((await run('Gamemaster', 'add_ui(Mixer, at=center, stays_until="Mixer.volume > 3") {\n\tslider(volume, min=0, max=10)\n}')).status, 'ok');
		const controls = director.getControls()!;
		controls.use('Mixer', 'volume', 2, 'Bram');
		assert.equal(director.isMet('Gamemaster', 'Mixer.volume > 1'), true);
		await pass(2);
		assert.equal(controls.getScreen('Bram').length, 1);
		controls.use('Mixer', 'volume', 4, 'Bram');
		await pass(2);
		assert.deepEqual(controls.getScreen('Bram'), []);
		director.dispose();
	});

	it('tells a screen button\'s failed block to the one who put the panel up, as a thing\'s', async () => {
		const { director, run } = await smithy({}, SMITHY);
		const failed:BlockFailed[] = [];
		director.getControls()!.onBlockFailed((one) => failed.push(one));
		await run('Gamemaster', 'add_ui(Travel, at=center) {\n\tbutton(Go) {\n\t\toperate(Anvil, Ring)\n\t}\n}');
		const pressed = await director.getControls()!.press('Travel', 'Go', 'Bram');
		assert.equal(pressed.status, 'failed', 'its presser hears how it went');
		const told = `Travel's Go failed at its operate: ${reason(pressed)}`;
		assert.deepEqual(director.gamemaster('Gamemaster')!.mind!.events().filter((event) => event.text === told).map((event) => event.major ?? false), [false], 'told once, as news that wakes no one');
		assert.deepEqual(failed.map((one) => [one.who, one.panel, one.thing, one.control]), [['Bram', 'Travel', undefined, 'Go']]);
		director.dispose();
	});

	it('runs a screen button whose block says a line to no one with no one in earshot, and what is joined after the line', async () => {
		const { director, said, run, pass } = await smithy({}, SMITHY);
		director.withTalk({ inRange: () => false, others: () => [] });
		await run('Gamemaster', 'add_ui(Calls, at=center) {\n\tbutton(Shout) {\n\t\tsay("Is anyone there?")\n\t}\n\tbutton(Oath) {\n\t\tsay("I swear it.") && command(user) {\n\t\t\twait(30)\n\t\t}\n\t}\n}');
		const controls = director.getControls()!;
		assert.equal((await controls.press('Calls', 'Shout', 'Bram')).status, 'ok');
		assert.equal((await controls.press('Calls', 'Oath', 'Bram')).status, 'ok');
		await pass(1);
		assert.deepEqual(said, ['Is anyone there?', 'I swear it.'], 'said, heard or not');
		assert.equal(director.character('Bram')!.busy, true, 'its order after the line ran');
		director.dispose();
	});

	it('works a thing from afar by a screen button\'s block, its user the presser, while a mind\'s own operate still goes there', async () => {
		const at:{ [id:string]:[number, number] } = { Forge: [0, 0], Mira: [30, 0], Bram: [30, 0], Gamemaster: [0, 0] };
		const steered:string[] = [];
		const { director, said, run, pass } = await smithy({}, {
			...SMITHY,
			geometry: { ...OPEN_WORLD.geometry!, getPose: (id) => (at[id] ? { point: at[id]!, facing: [0, 1] } : undefined) },
			routes: { ...OPEN_WORLD.routes!, steerToward: (id) => {
				steered.push(id);
				return false;
			} },
		});
		await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Stoke) {\n\t\theal(user)\n\t}\n}');
		await run('Gamemaster', 'add_ui(Remote, at=center) {\n\tbutton(Blow) {\n\t\toperate(Forge, Stoke)\n\t}\n\tbutton(HealMe) {\n\t\theal(user)\n\t}\n}');
		const controls = director.getControls()!;
		assert.equal((await controls.press('Remote', 'Blow', 'Bram')).status, 'ok');
		assert.equal((await controls.press('Remote', 'HealMe', 'Bram')).status, 'ok');
		await pass(2);
		assert.deepEqual([said, steered], [['healed Bram', 'healed Bram'], []], 'the Forge healed its user from afar, and the presser healed itself; no one walked');
		void run('Mira', 'operate(Forge, Stoke)');
		await pass(1);
		assert.deepEqual(steered.slice(0, 1), ['Mira'], 'a mind\'s own operate goes there');
		director.dispose();
	});

	it('works a row of any panel on a thing by the thing\'s name, under whatever name the panel was put up', async () => {
		const { director, said, run, pass } = await smithy({}, SMITHY);
		director.getControls()!.addPanel({ name: 'ForgeRemote', on: 'Forge', rows: [{ kind: 'button', name: 'Blow', arc: parseArcText('say("Whoosh.")', director.verbs) }] });
		assert.equal((await run('Mira', 'operate(Forge, Blow)')).status, 'ok');
		await pass(1);
		assert.deepEqual(said, ['Whoosh.']);
		director.dispose();
	});

	it('holds sections on a thing\'s panel too, its rows worked and seen as the panel\'s own', async () => {
		const { director, run } = await smithy({}, SMITHY);
		assert.equal((await run('Gamemaster', 'add_control(Forge) {\n\tsection(Fire) {\n\t\tslider(heat, min=0, max=10)\n\t}\n}')).status, 'ok');
		assert.equal((await run('Mira', 'operate(Forge, heat, to=4)')).status, 'ok');
		assert.equal(director.getControls()!.getView('Forge')?.rows[0]?.rows?.[0]?.value, 4);
		director.dispose();
	});

	const HUD = ['Health', 'Chat', 'Hotbar'].map((name) => `add_ui(${name}, at=${name === 'Health' ? 'top_left' : 'bottom_left'}) {\n\tslider(${name.toLowerCase()}, min=0, max=10)\n\tbutton(${name}Go) {\n\t\tsay("Go")\n\t}\n}`).join('\n');
	const LAYOUT = '<rect id=\'Health\' x=\'2\' y=\'2\' width=\'30\' height=\'6\'/><rect id=\'Chat\' x=\'2\' y=\'70\' width=\'28\' height=\'26\'/>';

	it('lays out the screen by an SVG, each panel at its slot and one with none at its spot, and a panel\'s rows by its own', async () => {
		const { director, run } = await smithy({}, SMITHY);
		await run('Gamemaster', HUD);
		const result = await run('Gamemaster', `arrange(screen, svg="${LAYOUT}")`);
		assert.equal(reason(result), 'arranged the screen: Health top left, Chat bottom left');
		const controls = director.getControls()!;
		assert.deepEqual(controls.getScreen('Bram').map(({ panel, slot }) => [panel.name, slot]), [['Health', { x: 2, y: 2, width: 30, height: 6 }], ['Chat', { x: 2, y: 70, width: 28, height: 26 }], ['Hotbar', undefined]]);
		assert.equal((await run('Gamemaster', 'arrange(Chat, svg="<rect id=\'chat\' x=\'0\' y=\'0\' width=\'100\' height=\'80\'/>")')).status, 'ok');
		assert.deepEqual(controls.getView('Chat')?.rows.map((row) => row.slot), [{ x: 0, y: 0, width: 100, height: 80 }, undefined]);
		director.dispose();
	});

	it('lays out a section\'s rows on its panel as the panel\'s own', async () => {
		const { director, run } = await smithy({}, SMITHY);
		await run('Gamemaster', HINT);
		assert.equal((await run('Gamemaster', 'arrange(Hint, svg="<rect id=\'volume\' x=\'0\' y=\'50\' width=\'50\' height=\'50\'/>")')).status, 'ok');
		assert.deepEqual(director.getControls()!.getView('Hint')?.rows[1]?.rows?.map((row) => row.slot), [{ x: 0, y: 50, width: 50, height: 50 }, undefined]);
		director.dispose();
	});

	it('refuses a layout that names what is not up, draws two panels over each other or runs past an edge, nothing changed, and a panel there is none of', async () => {
		const { director, run } = await smithy({}, SMITHY);
		await run('Gamemaster', HUD);
		assert.equal(reason(await run('Gamemaster', 'arrange(screen, svg="<rect id=\'Quest\' x=\'0\' y=\'0\' width=\'9\' height=\'9\'/>")')), 'there is no panel Quest up: Health, Chat, Hotbar');
		assert.equal(reason(await run('Gamemaster', 'arrange(screen, svg="<rect id=\'Chat\' x=\'2\' y=\'70\' width=\'40\' height=\'26\'/><rect id=\'Hotbar\' x=\'35\' y=\'88\' width=\'30\' height=\'8\'/>")')), 'Chat and Hotbar overlap: move one');
		assert.equal(reason(await run('Gamemaster', 'arrange(Chat, svg="<rect id=\'chat\' x=\'50\' y=\'0\' width=\'60\' height=\'9\'/>")')), 'chat runs past the right edge: keep it within 0 to 100');
		assert.equal(reason(await run('Gamemaster', 'arrange(Quest, svg="<rect id=\'a\'/>")')), 'there is no panel Quest');
		assert.equal(director.getControls()!.getLayout('screen'), undefined);
		director.dispose();
	});

	it('sends a layout that could never work back for repair as the reply is read, and a how= where no model writes layouts', async () => {
		const { director } = await smithy({}, SMITHY);
		const problem = (text:string):string | undefined => {
			const step = parseArcText(text, director.gamemaster('Gamemaster')!.activeVerbs())[0]!;
			const found = director.getControls()!.stepProblem(director.gamemaster('Gamemaster')!, step);
			return found === undefined ? undefined : showNamingText(found);
		};
		assert.equal(problem('arrange(screen, svg="<rect id=\'Chat\' x=\'2\' y=\'70\' width=\'40\' height=\'26\'/><rect id=\'Hotbar\' x=\'35\' y=\'88\' width=\'30\' height=\'8\'/>")'), 'Chat and Hotbar overlap: move one');
		assert.equal(problem(`arrange(screen, svg="${LAYOUT}")`), undefined, 'panels the reply puts up first are known as it runs');
		assert.match(problem('arrange(screen, how="chat at the bottom right")') ?? '', /^arrange takes svg= here/);
		director.dispose();
	});

	it('drops a panel\'s slot as it comes off and puts it back with its undo, tells where each panel is, and shows the layout where minds write the SVG', async () => {
		const { director, run } = await smithy({}, SMITHY);
		const building = director.getWorldbuilding()!;
		await run('Gamemaster', HUD);
		await run('Gamemaster', `arrange(screen, svg="${LAYOUT}")`);
		const part = ():string => director.getControls()!.promptPart(director.gamemaster('Gamemaster')!.mind!)!.section ?? '';
		assert.match(part(), /Panels up: Health top left, 30 by 6 \(health, HealthGo\); Chat bottom left, 28 by 26 \(chat, ChatGo\); Hotbar at bottom_left \(hotbar, HotbarGo\)\nLayout of the screen:\n<rect id="Health" x="2" y="2" width="30" height="6"\/>\n<rect id="Chat"/);
		building.markUndo();
		await run('Gamemaster', 'remove_ui(Chat)');
		assert.deepEqual(Object.keys(director.getControls()!.getLayout('screen')!.slots), ['Health']);
		building.undo();
		assert.deepEqual(Object.keys(director.getControls()!.getLayout('screen')!.slots), ['Health', 'Chat']);
		director.dispose();
	});

	it('journals a layout as its SVG, so a save lays it out again, and keeps the game\'s own through a load', async () => {
		const first = await smithy({}, SMITHY);
		first.director.getControls()!.addPanel({ name: 'Compass', at: 'top_right', rows: [{ kind: 'label', args: { text: 'N' } }] });
		assert.equal(first.director.getControls()!.arrange('screen', '<rect id="Compass" x="80" y="0" width="20" height="10"/>').ok, true);
		await first.run('Gamemaster', HUD);
		await first.run('Gamemaster', `arrange(screen, svg="${LAYOUT}")`);
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		first.director.dispose();
		const second = await smithy({}, SMITHY);
		second.director.getControls()!.addPanel({ name: 'Compass', at: 'top_right', rows: [{ kind: 'label', args: { text: 'N' } }] });
		second.director.getControls()!.arrange('screen', '<rect id="Compass" x="80" y="0" width="20" height="10"/>');
		second.director.load(saved);
		assert.deepEqual(Object.keys(second.director.getControls()!.getLayout('screen')!.slots), ['Health', 'Chat', 'Compass']);
		second.director.dispose();
	});

	it('lays out by words through the layout writer, asked again with what was wrong, journaled as the SVG it wrote, and refuses svg-less words with no writer', async () => {
		const replies = ['<rect id="Chat" x="2" y="70" width="40" height="26"/><rect id="Hotbar" x="35" y="88" width="30" height="8"/>', '```svg\n<rect id="Chat" x="70" y="70" width="28" height="26"/>\n```'];
		const { director, run, asked } = await smithy({ layoutWriter: { reasoningBudget: 0 } }, SMITHY, [], replies);
		await run('Gamemaster', HUD);
		assert.equal(reason(await run('Gamemaster', 'arrange(screen, how="the chat at the bottom right")')), 'arranged the screen: Chat bottom right');
		assert.match(asked[0]!, /Names to place: Health, Chat, Hotbar\\nThe layout as it stands:\\n<rect id=\\"Health\\" x=\\"0\\" y=\\"0\\" width=\\"33\\" height=\\"33\\"\/>/);
		assert.match(asked[1]!, /Chat and Hotbar overlap: move one/);
		const journal = JSON.stringify(director.getWorldbuilding()!.toJSON());
		assert.match(journal, /"verb":"arrange","args":\{"what":"screen","svg":"<rect id=\\"Chat\\" x=\\"70\\"/);
		assert.doesNotMatch(journal, /bottom right/);
		const plain = await smithy({}, SMITHY);
		await plain.run('Gamemaster', HUD);
		assert.match(reason(await plain.run('Gamemaster', 'arrange(screen, how="the chat at the bottom right")')), /^arrange takes svg= here/);
		plain.director.dispose();
		director.dispose();
	});
});
