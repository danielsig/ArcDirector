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
import { Automaton } from './Automaton.js';
import { ControlReach, type ControlsOptions, type Operated } from './ControlsFeature.js';

/** A smithy: Mira by the Forge, and a gamemaster that puts controls on things. */
async function smithy(options:ControlsOptions<string> = {}, world:Partial<HostWorld<string>> = {}) {
	const said:string[] = [];
	const used:Operated[] = [];
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: 'text' })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster().add('heal', { args: { target: 'id' }, handler: ({ args }) => {
			said.push(`healed ${args.target}`);
			return { status: 'ok', verb: 'heal' };
		} }).add('bow', { runner: Character, handler: () => ({ status: 'ok', verb: 'bow' }) }))
		.withTalk({ inRange: () => true, others: (id) => ['Mira', 'Bram', 'Forge'].filter((o) => o !== id), onSpoke: (line) => said.push(line.text), lasts: () => 0 })
		.withWorldbuilding({})
		.withControls(options)
		.withDials()
		.withDefaultKit({ verbs: ['operate', 'say', 'wait', 'tune'] })
		.withWorld({ ...OPEN_WORLD, getThings: () => ['Mira', 'Bram', 'Forge'], getTags: (id) => (['Mira', 'Bram'].includes(id) ? ['character'] : []), ...world })
		.addCharacter('Mira', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.addGamemaster('Gamemaster')
		.connect();
	director.getControls()!.onOperated((one) => used.push(one));
	/** `text` run as `who`'s steps. */
	const run = (who:string, text:string):Promise<ArcResult> => {
		const runner = director.character(who) ?? director.gamemaster(who)!;
		return runner.enact(parseArcText(text, director.verbs));
	};
	/** What watches read as `expr` from Mira, once a tick has passed. */
	const watch = (expr:string):unknown => {
		director.tick(0.1);
		return director.evaluate('Mira', expr).value;
	};
	return { director, said, used, run, watch };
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
		assert.equal((await run('Mira', 'operate(Forge, bellows, to=1)')).status, 'ok');
		const controls = director.getControls()!;
		assert.deepEqual(director.values.getKept('Forge'), { draft: 3, bellows: 1 });
		controls.release('Forge', 'bellows', 'Mira');
		controls.release('Forge', 'draft', 'Mira');
		assert.deepEqual(director.values.getKept('Forge'), { draft: 3, bellows: 0 }, 'a dial stays where it is set');
		director.dispose();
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
		assert.equal(seen!.controls, 'heat: 3 (0 to 10), board: "Open" (a line of text), floor: 2 (read only), Stoke');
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
		assert.throws(() => run('Gamemaster', 'add_control(Forge) {\n\tsay("Hot")\n}'), { message: 'say does not stand in add_control\'s block: slider, button, label and dial do; what a button runs goes in its own { }' });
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
		assert.equal(reason(await run('Gamemaster', 'add_control(Forge) {\n\tbutton(Greet) {\n\t\tbow()\n\t}\n}')), 'Forge cannot bow: its block may use heal, operate, chime, say');
		assert.equal((await run('Gamemaster', 'add_control(Mira) {\n\tbutton(Greet) {\n\t\tbow()\n\t}\n}')).status, 'ok', 'a character runs its own');
		assert.equal(reason(await run('Gamemaster', 'add_control(Mira) {\n\tbutton(Ring) {\n\t\tchime()\n\t}\n}')), 'Mira cannot chime: its block may use heal, bow, operate, go_to, follow, flee, wander, use, pick_up, drop, give, examine');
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
});
