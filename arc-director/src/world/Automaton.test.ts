import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector, type DirectorJSON } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { SceneWorldbuilding } from '../scenario/scene-worldbuilding.js';
import { SceneWorld } from '../scenario/scene-world.js';
import { ControlReach } from './ControlsFeature.js';
import { Automaton } from './Automaton.js';
import { ArcFormat } from '../mind/mind-types.js';

const PRESS = 'add_control(Press) {\n\tbutton(Make) {\n\t\twait(10)\n\t\tspawn(Gear, by=me)\n\t}\n\tbutton(Hum) {\n\t\tsay("The press hums.")\n\t}\n}';

/** A Press by Mira, who may work it from anywhere, Bram and Cy far off, and a gamemaster that puts controls on it; `save` loaded. */
async function workshop(save?:DirectorJSON) {
	const world = new SceneWorld({ me: { id: 'Mira' }, goal: 'none', things: { Press: { away: 2, side: 'ahead' } }, others: { Bram: { away: 30, side: 'ahead' }, Cy: { away: 30, side: 'left' } } });
	const find = world.find.bind(world);
	world.find = (id) => find(id) ?? (id === 'Gamemaster' ? id : undefined);
	const craft = new SceneWorldbuilding(world, { places: [{ id: 'Yard', kind: 'lot', width: 20, depth: 20, isBuildable: true, at: [0, 0] }], kinds: { Gear: { type: 'thing' } } });
	const heard:string[][] = [];
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withTalk({ inRange: (a, b) => [a, b].includes('Press') && [a, b].includes('Mira'), others: (id) => ['Mira', 'Bram', 'Cy', 'Press'].filter((o) => o !== id), onHeard: (listener, line) => heard.push([listener, line.speakerID, line.text]), lasts: () => 3 })
		.withSight({ look: (id) => ({ self: { id, point: [0, 0] }, objects: id === 'Mira' ? [{ id: 'Press', point: [0, 2], tags: ['thing'] }] : [] }) })
		.withWorldbuilding(craft)
		.withControls({ reach: () => ControlReach.Anywhere })
		.withDefaultKit({ verbs: ['operate', 'say', 'wait'] })
		.withWorld(world)
		.addCharacter('Mira', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.addCharacter('Cy', { mind: {} })
		.addGamemaster('Gamemaster')
		.connect();
	if (save) {
		director.load(save);
	}
	/** `text` run as `who`'s own steps. */
	const run = (who:string, text:string):Promise<ArcResult> => director.arcRunner(who)!.enact(parseArcText(text, director.verbs));
	/** `seconds` of game time, a second a tick, each tick's steps let run. */
	const pass = async (seconds:number):Promise<void> => {
		for (let s = 0; s < seconds; s++) {
			director.tick(1);
			await new Promise((resolve) => setImmediate(resolve));
		}
	};
	const gears = ():string[] => world.getThings().filter((id) => world.kindOf(id) === 'Gear');
	return { director, world, heard, run, pass, gears, journal: () => director.getWorldbuilding()!.journal };
}

describe('Automaton', () => {
	it('runs a control\'s block on its thing: the press is done at once, and what it makes comes though its presser walked off', async () => {
		const { director, run, pass, gears } = await workshop();
		await run('Gamemaster', PRESS);
		const pressed = await run('Mira', 'operate(Press, Make)');
		assert.equal(pressed.status, 'ok');
		assert.equal(director.arcRunner('Mira')!.liveArc, false, 'the presser is free');
		assert.ok(director.arcRunner('Press') instanceof Automaton);
		director.arcRunner('Mira')!.replaceProgram();
		await pass(12);
		assert.equal(gears().length, 1);
		director.dispose();
	});

	it('is gone once idle, and goes with its thing when the world no longer finds it', async () => {
		const { director, world, run, pass, gears } = await workshop();
		await run('Gamemaster', PRESS);
		await run('Mira', 'operate(Press, Make)');
		await pass(12);
		assert.equal(director.arcRunner('Press'), undefined);
		await run('Mira', 'operate(Press, Make)');
		await pass(3);
		world.remove('Press');
		await pass(10);
		assert.deepEqual([director.arcRunner('Press'), gears().length], [undefined, 1]);
		director.dispose();
	});

	it('goes on from where a save caught it, with no second press, and is dropped where its thing is gone', async () => {
		const first = await workshop();
		await first.run('Gamemaster', PRESS);
		await first.run('Mira', 'operate(Press, Make)');
		await first.pass(4);
		const saved = JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON;
		first.director.dispose();
		assert.deepEqual([Object.keys(saved.arcRunners ?? {}), Object.keys(saved.features ?? {}).includes('controls')], [['Press'], false], 'saved once, as its runner');
		const second = await workshop(saved);
		assert.ok(second.director.arcRunner('Press') instanceof Automaton);
		await second.pass(4);
		assert.equal(second.gears().length, 0, 'it waits out what was left of its wait');
		await second.pass(4);
		assert.equal(second.gears().length, 1);
		await second.pass(12);
		assert.equal(second.journal().filter((step) => step.verb === 'spawn').length, 1);
		second.director.dispose();
		const gone = await workshop();
		gone.world.remove('Press');
		gone.director.load(saved);
		await gone.pass(1);
		assert.equal(gone.director.arcRunner('Press'), undefined, 'one whose thing the world no longer finds is dropped');
		gone.director.dispose();
	});

	it('journals what a thing\'s granted step makes, as an item effect\'s is', async () => {
		const { director, run, pass, journal } = await workshop();
		await run('Gamemaster', PRESS);
		await run('Mira', 'operate(Press, Make)');
		await pass(12);
		assert.deepEqual(journal().filter((step) => step.verb === 'spawn').map((step) => step.args.by), [['Press']]);
		assert.equal(journal().at(-1)!.by, undefined, 'play, not a builder\'s change');
		director.dispose();
	});

	it('says a line from where its thing stands, heard by its name, and shows its step as what the thing is doing', async () => {
		const { director, heard, run, pass } = await workshop();
		await run('Gamemaster', PRESS);
		await run('Mira', 'operate(Press, Hum)');
		await pass(1);
		assert.deepEqual(heard, [['Mira', 'Press', 'Press says to you: "The press hums."']]);
		assert.match(String(director.senses.all.sight('Mira', director.character('Mira')!.mind!)), /Press \(saying, controls: Make, Hum\)/);
		director.dispose();
	});

	it('is never walked to one out of earshot of its thing, nor to a group: its line fails at once', async () => {
		const { director, heard, run, pass } = await workshop();
		const failed:string[] = [];
		director.getControls()!.onBlockFailed(({ result }) => failed.push(showNamingText(result.reason ?? '')));
		await run('Gamemaster', 'add_control(Press) {\n\tbutton(Call) {\n\t\tsay("Come here", to=Bram)\n\t}\n\tbutton(Gather) {\n\t\tsay("Gather round", to=[Bram, Cy])\n\t}\n}');
		await run('Mira', 'operate(Press, Call)');
		await pass(1);
		await run('Mira', 'operate(Press, Gather)');
		await pass(1);
		assert.deepEqual([failed, heard], [['Bram is not in earshot of Press, so nothing reached Bram', 'none of them is in earshot'], []]);
		director.dispose();
	});

	it('says there is no one of a name neither the cast nor the world has, where its line is said to them; one of the cast the world does not find is out of earshot', async () => {
		const { director, heard, run, pass } = await workshop();
		const failed:string[] = [];
		director.getControls()!.onBlockFailed(({ result }) => failed.push(showNamingText(result.reason ?? '')));
		await run('Gamemaster', 'add_control(Press) {\n\tbutton(Call) {\n\t\tsay("Come here", to=Wren)\n\t}\n\tbutton(Hail) {\n\t\tsay("Come here", to=Ula)\n\t}\n}');
		await run('Mira', 'operate(Press, Call)');
		await pass(1);
		director.addCharacter('Ula', { mind: {} });
		await run('Mira', 'operate(Press, Hail)');
		await pass(1);
		assert.deepEqual([failed, heard], [['there is no Wren', 'Ula is not in earshot of Press, so nothing reached Ula'], []]);
		director.dispose();
	});
});
