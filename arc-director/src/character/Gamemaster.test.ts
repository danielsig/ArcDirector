import type { Character } from './Character.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import { formatArc } from '../arc/arc-format.js';
import { withDefs } from '../arc/arc-defs.js';
import { Channel } from '../arc/Channel.js';
import type { ArcResult } from '../arc/arc-types.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { GamemasterSpec, RunnerCall } from '../director/director-types.js';
import { GAMEMASTER_PRECEDENCE } from './Gamemaster.js';
import { showNamingText } from './text-with-ids.js';
import { internalsOf } from '../internals.js';
import { dummyEntity } from '../expr/natives.js';
import { evaluate } from '../expr/eval.js';
import { sleep } from '../turn.js';
import { Axes } from '../world/axes.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { ChatRequest } from '../inference/provider.js';
import { ArcFormat } from '../mind/mind-types.js';

const CHARACTERS = ['Mira', 'Rolf', 'Player'];

/** A glen with Mira and Rolf, who think, the Player, who does not, and a gamemaster over them; every request is kept in `asked`. */
async function glen(spec:Partial<GamemasterSpec<string>> = {}, opts:{ calls?:RunnerCall<string, Character<string>>[]; reply?:string; asked?:ChatRequest[]; inRange?:()=>boolean } = {}):Promise<ArcDirector<string>> {
	const director = new ArcDirector<string>();
	return director
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: async (req) => {
			opts.asked?.push(req);
			return { content: opts.reply ?? 'wait()', toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withDefaultKit({ verbs: ['go_to', 'say', 'wait', 'set_identity'] })
		// The glen holds its characters and its gamemaster and nothing else, so any other word is text.
		.withWorld({ find: (id) => ((director.character(id) ?? director.gamemaster(id)) ? id : undefined) })
		.withTalk({ inRange: opts.inRange ?? (() => false), others: (id) => CHARACTERS.filter((o) => o !== id), lasts: () => 0 })
		.onVerb((call) => {
			opts.calls?.push(call);
			return { status: 'ok', verb: call.verb };
		})
		.addCharacter('Mira', { mind: {}, identity: { role: 'a baker' } })
		.addCharacter('Rolf', { mind: {} })
		.addCharacter('Player')
		.addGamemaster('Gamemaster', { identity: { role: 'the gamemaster of the glen' }, ...spec })
		.connect();
}

/** Run `text` as the gamemaster's own step, as its arcs do. */
function run(director:ArcDirector<string>, text:string):Promise<ArcResult> {
	const gamemaster = director.gamemaster('Gamemaster')!;
	return gamemaster.perform(parseArcText(text, director.verbs)[0]);
}

describe('Gamemaster', () => {
	it('is a bodiless runner with a mind of its own, among the runners and in its saves', async () => {
		const director = await glen();
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.equal(gamemaster.embodied, false);
		assert.equal(gamemaster.voice, gamemaster);
		assert.ok(director.minds().includes(gamemaster.mind));
		assert.ok(gamemaster.refreshKit().verbs.includes('tell') && gamemaster.activeVerbs().has('command'));
		assert.throws(() => director.addCharacter('Gamemaster'), /already a runner/);
		gamemaster.addLaw({ name: 'wolves', watch: 'true', arc: 'wait(5)' });
		const saved = director.toJSON();
		assert.ok(saved.gamemasters?.Gamemaster);
		const again = await glen();
		again.load(saved);
		assert.deepEqual(again.gamemaster('Gamemaster')!.laws.map((law) => law.name), ['wolves']);
		director.removeGamemaster('Gamemaster');
		assert.equal(director.gamemaster('Gamemaster'), undefined);
		assert.ok(!director.minds().some((mind) => mind.id === 'Gamemaster'));
	});

	it('thinks at the gamemaster precedence, above every other mind, unless its mind sets one', async () => {
		const director = await glen();
		assert.equal(director.gamemaster('Gamemaster')!.mind.setting('precedence'), GAMEMASTER_PRECEDENCE);
		assert.equal(director.character('Mira')!.mind!.setting('precedence'), 0);
		assert.equal((await glen({ mind: { precedence: 0 } })).gamemaster('Gamemaster')!.mind.setting('precedence'), 0);
	});

	it('thinks with the dice and recall unless its spec gives it a kit of its own', async () => {
		assert.deepEqual((await glen()).gamemaster('Gamemaster')!.refreshKit().tools, ['roll', 'recall']);
		const kit = { verbs: ['say', 'wait'], tools: ['recall'] };
		assert.deepEqual((await glen({ kit })).gamemaster('Gamemaster')!.refreshKit().tools, ['recall']);
	});

	it('thinks and runs what it writes, with nothing a body does', async () => {
		const director = await glen({}, { reply: 'remember(content="The glen is quiet")' });
		const gamemaster = director.gamemaster('Gamemaster')!;
		await gamemaster.mind.tick(1);
		await sleep(10);
		assert.equal(gamemaster.lastResult?.status, 'ok');
		assert.match(gamemaster.persona.memory.all().map((m) => showNamingText(m.text)).join('\n'), /glen is quiet/);
		const walk = await run(director, 'go_to(Mira)');
		assert.equal(walk.status, 'failed');
	});

	it('commands a character with a mind, and is refused the Player', async () => {
		const calls:RunnerCall<string, Character<string>>[] = [];
		const director = await glen({}, { calls });
		const ok = await run(director, 'command(who=Mira) { go_to(Well) }');
		assert.equal(ok.status, 'ok');
		await sleep(10);
		assert.deepEqual(calls.map((call) => [call.runner.id, call.verb]), [['Mira', 'go_to']]);
		const refused = await run(director, 'command(who=Player) { go_to(Well) }');
		assert.equal(refused.status, 'failed');
		assert.match(showNamingText(refused.reason ?? ''), /Player takes no orders from you/);
	});

	it('reads whom it commands as units, all of a big roster, and never the Player', async () => {
		const calls:RunnerCall<string, Character<string>>[] = [];
		const director = await glen({}, { calls });
		assert.equal((await run(director, 'command(who=units.filter(u => u is "Mira")) { go_to(Well) }')).status, 'ok');
		assert.equal((await run(director, 'command(who=units.filter("Player")) { go_to(Well) }')).status, 'failed');
		await sleep(10);
		assert.deepEqual(calls.map((call) => call.runner.id), ['Mira']);
		for (let i = 0; i < 60; i++) {
			director.addCharacter(`Wolf${i}`, { mind: {}, tags: ['Wolf'] });
		}
		calls.length = 0;
		assert.equal((await run(director, 'command(who=units.filter("Wolf")) { go_to(Well) }')).status, 'ok');
		await sleep(10);
		assert.equal(new Set(calls.map((call) => call.runner.id)).size, 60);
	});

	it('commands only whom its host lets it', async () => {
		const director = await glen({ canCommand: (character) => character.id !== 'Rolf' });
		assert.equal((await run(director, 'command(who=Rolf) { go_to(Well) }')).status, 'failed');
		assert.equal((await run(director, 'tell(who=Mira, text="The mill has flour")')).status, 'ok');
	});

	it('tells a mind something it decides on itself, and no other', async () => {
		const director = await glen();
		const result = await run(director, 'tell(who=Mira, text="Flour has come to the mill")');
		assert.equal(result.status, 'ok');
		const told = director.character('Mira')!.mind!.events().find((e) => e.kind === 'Told');
		assert.ok(told?.major);
		assert.match(showNamingText(told.text), /Flour has come to the mill/);
		assert.ok(!director.character('Rolf')!.mind!.events().some((e) => e.kind === 'Told'));
	});

	it('re-identifies one it commands with set_identity(who), offered only to it', async () => {
		const director = await glen();
		const result = await run(director, 'set_identity(who=Mira, role="the hamlet\'s baker")');
		assert.equal(result.status, 'ok');
		assert.equal(director.character('Mira')!.persona.identity.role, 'the hamlet\'s baker');
		assert.ok(director.gamemaster('Gamemaster')!.activeVerbs().get('set_identity')?.args.who);
		assert.equal(director.character('Mira')!.activeVerbs().get('set_identity')?.args.who, undefined);
	});

	it('tells its prompt it has no body, and lists whom it commands', async () => {
		const director = await glen();
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.ok(gamemaster.promptSection(gamemaster.mind).startsWith('You have no body: you cannot walk, carry or use things yourself; you build and direct the world.\n'));
		assert.match(gamemaster.promptSection(gamemaster.mind), /\| Mira \|/);
		assert.doesNotMatch(gamemaster.promptSection(gamemaster.mind), /\| Player \|/);
	});

	it('keeps values on any ID with let, read by its watches, shown to its next thought and saved', async () => {
		const asked:ChatRequest[] = [];
		const director = await glen({}, { asked, reply: 'pass()' });
		const gamemaster = director.gamemaster('Gamemaster')!;
		const ran = await gamemaster.enact(parseArcText('let Oakham.unrest = 3\nlet Mira.mood = "sour"', director.verbs));
		assert.equal(ran.status, 'ok');
		const read = (expr:string):unknown => {
			const r = evaluate(expr, director.catalogOf(gamemaster)!);
			return r.error ? r.error.message : r.value.kind === 'absent' ? undefined : (r.value as { value:unknown }).value;
		};
		assert.equal(read('Oakham.unrest + 1'), 4);
		assert.equal(read('Mira.mood'), 'sour');
		assert.equal(director.isMet('Mira', 'Mira.mood == "sour"'), false, 'its own, not the others\'');
		const again = await glen();
		again.load(director.toJSON());
		assert.deepEqual(again.gamemaster('Gamemaster')!.kept, { Oakham: { unrest: 3 }, Mira: { mood: 'sour' } });
		// A thing is kept by its id.
		gamemaster.kept.Oakham.lord = 'Rolf';
		await gamemaster.mind.tick(1);
		const user = asked.find((req) => req.thread === 'Gamemaster')?.messages.find((m) => m.role === 'user')?.content;
		assert.match(String(user), /^Kept with let: Oakham\.unrest = 3, Oakham\.lord = Rolf, Mira\.mood = "sour"$/m);
		assert.equal((await gamemaster.enact(parseArcText('let Oakham.unrest = 0\nlet Mira.sour = false', director.verbs))).status, 'ok', 'a falsy value is kept too');
		assert.deepEqual([read('Oakham.unrest'), read('Mira.sour')], [0, false]);
	});

	it('shows a kept thing in its own names, seen or not, and quotes only text', async () => {
		const asked:ChatRequest[] = [];
		const director = await glen({}, { asked, reply: 'pass()' });
		// Edric is out of its sight: no look shows him.
		director.addCharacter('Edric', { mind: {} });
		const gamemaster = director.gamemaster('Gamemaster')!;
		gamemaster.mind.persona.names.name('Edric', 'Stranger', { character: true });
		Object.assign(gamemaster.kept, { Oakham: { lord: 'Edric', heir: 'Grimbold' } });
		await gamemaster.mind.tick(1);
		const user = String(asked.find((req) => req.thread === 'Gamemaster')?.messages.find((m) => m.role === 'user')?.content);
		assert.match(user, /^Kept with let: Oakham\.lord = Stranger, Oakham\.heir = "Grimbold"$/m);
		assert.doesNotMatch(user, /Edric/);
	});

	it('keeps a thing named bare with let, read back as that thing', async () => {
		const director = await glen();
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.equal((await gamemaster.enact(parseArcText('let Oakham.lord = Rolf', director.verbs))).status, 'ok');
		assert.deepEqual(gamemaster.kept, { Oakham: { lord: 'Rolf' } });
		const catalog = director.catalogOf(gamemaster)!;
		assert.deepEqual(['Oakham.lord == Rolf', 'Oakham.lord is Rolf', 'Oakham.lord != Mira', 'Oakham.lord == "Rolf"'].map((expr) => evaluate(expr, catalog).value), [true, true, true, false].map((value) => ({ kind: 'bool', value })));
	});

	it('refuses with let a name it knows nothing by, and keeps the same word in quotes as text', async () => {
		const director = await glen();
		const gamemaster = director.gamemaster('Gamemaster')!;
		const refused = await gamemaster.enact(parseArcText('let Oakham.lord = Grimbold', director.verbs));
		assert.equal(refused.status, 'failed');
		assert.match(String(refused.reason), /let Oakham\.lord: you know of no Grimbold \(text goes in quotes: "Grimbold"\)/);
		assert.deepEqual(gamemaster.kept, {});
		assert.equal((await gamemaster.enact(parseArcText('let Oakham.lord = "Grimbold"', director.verbs))).status, 'ok');
		assert.deepEqual(gamemaster.kept, { Oakham: { lord: 'Grimbold' } });
	});

	it('defines macros and named queries of its own, calls one in the reply that defines it, and saves them', async () => {
		const director = await glen();
		const gamemaster = director.gamemaster('Gamemaster')!;
		const arc = parseArcText('def greet(who) {\n\tsay("Welcome to the glen", to=who)\n}\ngreet(Mira)\ndef many = count(others) > 1', withDefs(gamemaster.activeVerbs(), {}));
		assert.equal(formatArc(arc.slice(0, 1), gamemaster.activeVerbs()), 'def greet(who) { say(text="Welcome to the glen", to=who) }');
		assert.equal((await gamemaster.enact(arc)).status, 'ok');
		assert.ok(director.character('Mira')!.mind!.events().some((e) => e.kind === 'HeardSpeech'));
		assert.ok(gamemaster.activeVerbs().has('greet'));
		assert.match(gamemaster.activeVerbs().get('greet')!.help ?? '', /yours: say/);
		assert.equal(evaluate('many', director.catalogOf(gamemaster)!).value.kind, 'bool');
		assert.match(showNamingText((await run(director, 'def loop2(item) { loop2(item) }')).reason ?? ''), /may not call itself/);
		assert.match(showNamingText((await run(director, 'def say(x) { wait() }')).reason ?? ''), /is a verb already/);
		const again = await glen();
		again.load(director.toJSON());
		assert.deepEqual(Object.keys(again.gamemaster('Gamemaster')!.defs), ['greet', 'many']);
	});

	it('runs a script over and over until unscript', async () => {
		const director = await glen();
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.equal((await run(director, 'script(name=Waves) { wait(1) }')).status, 'ok');
		assert.deepEqual(gamemaster.laws.map((law) => [law.name, law.watch]), [['Waves', 'true']]);
		director.tick(0.1);
		assert.ok(gamemaster.busy);
		assert.equal((await run(director, 'unscript(name=Waves)')).status, 'ok');
		assert.deepEqual(gamemaster.laws, []);
	});

	it('narrates with say: never out of range, to whom it names, with no walk', async () => {
		const director = await glen();
		const result = await run(director, 'say("A cold wind rises.", to=Mira)');
		assert.equal(result.status, 'ok');
		assert.ok(director.character('Mira')!.mind!.events().some((e) => e.kind === 'HeardSpeech'));
	});

	it('sees each thing by its name, never three of a kind folded into one word', async () => {
		const things = ['Bed1', 'Table1', 'Chair1', 'Chest1'];
		const director = await new ArcDirector<string>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withDefaultKit({ verbs: ['say'] })
			.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: () => ({ point: [0, 0] }) } })
			.withSight({ look: (id) => ({ self: { id, point: [0, 0] }, objects: things.map((thing, i) => ({ id: thing, point: [i + 1, 2], tags: ['furniture'] })) }) })
			.addCharacter('Player')
			.addGamemaster('Gamemaster', { vantage: 'Player' })
			.connect();
		const seen = String(director.senses.all.sight('Gamemaster', director.gamemaster('Gamemaster')!.mind!));
		assert.doesNotMatch(seen, /furnitures/);
		assert.ok(things.every((thing) => seen.includes(thing)), seen);
	});

	it('sees each thing with its own place, and what is looked at from where it looks, never naming whom it looks from', async () => {
		const director = await new ArcDirector<string>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withDefaultKit({ verbs: ['say'] })
			.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: () => ({ point: [0, 0] }) } })
			.withSight({ look: (id) => ({ self: { id, point: [0, 0], facing: [0, 1] }, objects: [['House1', 0, 14], ['Bench1', 0.5, 14.5], ['House2', -5, 3]].map(([thing, x, y]) => ({ id: String(thing), point: [Number(x), Number(y)], tags: ['thing'] })) }) })
			.addCharacter('Player')
			.addGamemaster('Gamemaster', { vantage: 'Player' })
			.connect();
		const seen = String(director.senses.all.sight('Gamemaster', director.gamemaster('Gamemaster')!.mind!));
		assert.match(seen, /^From where you look, facing \w+, looking at House1 \d+ \w+ \w+:/);
		assert.doesNotMatch(seen, /Player/);
		assert.doesNotMatch(seen, /next to/);
	});

	it('hears from anywhere what is said to it by name, and nothing said to no one', async () => {
		const director = await glen();
		const player = director.character('Player')!;
		assert.equal((await player.perform(parseArcText('say("Put a well by the mill.", to=Gamemaster)', director.verbs)[0])).status, 'ok');
		const heard = director.gamemaster('Gamemaster')!.mind!.events().filter((e) => e.kind === 'HeardSpeech');
		assert.equal(heard.length, 1);
		assert.match(showNamingText(heard[0].text), /Put a well by the mill/);
		const alone = await player.perform(parseArcText('say("Hello?")', director.verbs)[0]);
		assert.deepEqual([alone.status, showNamingText(alone.reason ?? '')], ['ok', 'no one in earshot heard it'], 'said, though no one in earshot');
		assert.equal(director.gamemaster('Gamemaster')!.mind!.events().filter((e) => e.kind === 'HeardSpeech').length, 1, 'a gamemaster hears no line said to no one');
	});

	it('is spoken to by name by a mind that never saw it, and no one standing by overhears it', async () => {
		const director = await glen({}, { inRange: () => true });
		assert.equal((await director.character('Mira')!.perform(parseArcText('say("Make it rain.", to=Gamemaster)', director.verbs)[0])).status, 'ok');
		assert.equal(director.gamemaster('Gamemaster')!.mind!.events().filter((e) => e.kind === 'HeardSpeech').length, 1);
		assert.deepEqual(director.character('Rolf')!.mind!.events().filter((e) => e.kind === 'HeardSpeech'), []);
	});

	it('runs a host verb on no channel through a RunnerCall, and no body verb', async () => {
		const seen:RunnerCall<string>[] = [];
		const director = await glen();
		director.withVerbs((v) => v.add('storm', { channels: Channel.None, args: { at: 'id' }, handler: (call) => {
			seen.push(call);
			return { status: 'ok', verb: 'storm' };
		} }));
		director.gamemaster('Gamemaster')!.kit = { verbs: ['storm', 'go_to'] };
		assert.equal((await run(director, 'storm(at=Mira)')).status, 'ok');
		assert.equal(seen[0]?.runner.id, 'Gamemaster');
		assert.ok(!('character' in seen[0]));
		assert.match(showNamingText((await run(director, 'go_to(Mira)')).reason ?? ''), /not a character in this scene/);
	});
});

/** `text` as the gamemaster's mind writes it: read with its own verbs, and run. */
function enact(director:ArcDirector<string>, text:string):Promise<ArcResult> {
	const gamemaster = director.gamemaster('Gamemaster')!;
	return gamemaster.enact(parseArcText(text, gamemaster.activeVerbs()));
}

/** What `expr` comes to for runner `id`, or why it does not read. */
function reads(director:ArcDirector<string>, id:string, expr:string):unknown {
	const { value, error } = evaluate(expr, (director.gamemaster(id) ?? director.character(id))!.catalog!()!);
	return error ?? ('value' in value ? value.value : value);
}

/** `n` ticks of a tenth of a second, what they start let run. */
async function ticks(director:ArcDirector<string>, n:number):Promise<void> {
	for (let i = 0; i < n; i++) {
		director.tick(0.1);
		await sleep(1);
	}
}

describe('a gamemaster\'s orders', () => {
	it('stand inside its laws, scripts and macros too, never inside an order', async () => {
		const calls:RunnerCall<string, Character<string>>[] = [];
		const director = await glen({}, { calls });
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.throws(() => parseArcText('command(Mira) { loop { command(Rolf) { wait(1s) } } }', gamemaster.activeVerbs()), /may not contain command/);
		assert.throws(() => parseArcText('law(watch=true, name=x) { command(Mira) { wait(1s) } }', director.verbs), /goes at the root/, 'a collective\'s stays at the root');
		assert.equal((await enact(director, 'law(some(units.filter(u => u is "Mira")), name=off, times=1) { command(Mira) { go_to(Well) } }')).status, 'ok');
		await ticks(director, 30);
		assert.deepEqual(calls.map((call) => [call.runner.id, call.verb]), [['Mira', 'go_to']]);
		assert.equal((await enact(director, 'def send(who) { command(who) { go_to(Mill) } } ; send(Rolf)')).status, 'ok');
		await sleep(5);
		assert.deepEqual(calls.at(-1)?.runner.id, 'Rolf');
		assert.equal((await enact(director, 'script(rounds) { command(Mira) { go_to(Well) } ; wait(1s) }')).status, 'ok');
		await ticks(director, 25);
		assert.ok(calls.filter((call) => call.runner.id === 'Mira').length >= 2, 'again each round');
	});

	it('read the watches and named queries it sets, in the view of the one who takes them, whose own of a name wins', async () => {
		const calls:RunnerCall<string, Character<string>>[] = [];
		const director = await glen({}, { calls });
		// Set after the order that reads it, in the same reply; read with `me` the one who takes the order.
		assert.equal((await enact(director, 'command(Mira) { when(Herself) { go_to(Well) } } ; watch(name=Herself, expr=me is "Mira")')).status, 'ok');
		assert.equal((await enact(director, 'def himself = me is "Rolf" ; command(Rolf) { when(himself) { go_to(Mill) } }')).status, 'ok');
		await ticks(director, 5);
		assert.deepEqual(calls.map((call) => [call.runner.id, call.args.target]).sort(), [['Mira', 'Well'], ['Rolf', 'Mill']]);
		director.character('Mira')!.persona.addWatch('Herself', 'false');
		assert.equal((await enact(director, 'command(Mira) { when(Herself) { go_to(Mill) } }')).status, 'ok');
		await ticks(director, 5);
		assert.equal(calls.filter((call) => call.runner.id === 'Mira').length, 1, 'her own watch of that name wins');
		assert.equal((await enact(director, 'command(Rolf) { watch(name=Near, expr=true) && when(Near) { go_to(Well) } }')).status, 'failed', 'one set inside an order is not its giver\'s to read');
	});

	it('read a watch an order sets inside that same order, as the one who takes it watches with its own mind', async () => {
		const calls:RunnerCall<string, Character<string>>[] = [];
		const director = await glen({}, { calls });
		director.addCharacter('Wren', { mind: {}, kit: { verbs: ['go_to', 'watch'] } });
		const order = 'command(Wren) {\n\twatch(name=Near, expr=true) ; when(Near) { go_to(Well) }\n}';
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.equal(internalsOf(director).dispatcher.arcProblem(gamemaster, parseArcText(order, gamemaster.activeVerbs()))?.message, undefined);
		assert.equal((await enact(director, order)).status, 'ok');
		await ticks(director, 5);
		assert.deepEqual(calls.map((call) => [call.runner.id, call.args.target]), [['Wren', 'Well']]);
	});

	it('read what it keeps, as nothing else the one it commands runs does, and after a load too', async () => {
		const calls:RunnerCall<string, Character<string>>[] = [];
		const director = await glen({}, { calls });
		await enact(director, 'let Oakham.unrest = 4');
		assert.equal((await enact(director, 'command(Mira) { when(Oakham.unrest > 3) { go_to(Well) } }')).status, 'ok');
		await ticks(director, 5);
		assert.deepEqual(calls.map((call) => [call.runner.id, call.verb, call.args.target]), [['Mira', 'go_to', 'Well']]);
		assert.equal(director.isMet('Mira', 'Oakham.unrest > 3'), false, 'not her own watches');
		assert.deepEqual(reads(director, 'Mira', 'Oakham.unrest'), { kind: 'absent' });
		const mira = director.character('Mira')!;
		void mira.enact(parseArcText('when(Oakham.unrest > 3) { go_to(Mill) }', director.verbs));
		await ticks(director, 5);
		assert.ok(!calls.some((call) => call.args.target === 'Mill'), 'not an Arc of her own');
		await enact(director, 'let Oakham.unrest = 2');
		await enact(director, 'command(Mira) { wait(until=Oakham.unrest > 3) && go_to(Gate) }');
		await ticks(director, 3);
		const again = await glen({}, { calls });
		again.load(director.toJSON());
		await enact(again, 'let Oakham.unrest = 5');
		await ticks(again, 5);
		assert.ok(calls.some((call) => call.runner.id === 'Mira' && call.args.target === 'Gate'));
	});

	it('run from its laws though its last arc failed and nothing may wake it', async () => {
		const calls:RunnerCall<string, Character<string>>[] = [];
		const director = await glen({}, { calls });
		await ticks(director, 30);
		director.withPriorityMindQueue({ mayThink: ({ mindID }) => mindID !== 'Gamemaster' });
		const gamemaster = director.gamemaster('Gamemaster')!;
		await enact(director, 'law(watch=true, name=again) { command(Mira) { go_to(Well) } }');
		assert.equal((await enact(director, 'transfer(from=Nobody, to=Mira, give={"gold":1})')).status, 'failed');
		director.queue.ensure(gamemaster.mind.id, { skipStart: true });
		director.queue.noteResult(gamemaster.mind.id);
		director.queue.enqueueArcEnd(gamemaster.mind.id, 'arc failed at transfer', 1);
		await ticks(director, 30);
		assert.ok(calls.some((call) => call.runner.id === 'Mira'));
	});

	it('are refused when no one they reach can do them, and say who of them cannot', async () => {
		const director = await glen();
		const one = await enact(director, 'command(Mira) { law(watch=true, name=x) { say("Hi") } && go_to(Well) }');
		assert.equal(one.status, 'failed');
		assert.match(showNamingText(one.reason ?? ''), /^Mira cannot law, only go_to, say, wait, set_identity$/);
		assert.match(showNamingText((await enact(director, 'command([Mira, Rolf]) { loop { set_goal("Guard") } }')).reason ?? ''), /^none of the 2 can set_goal, only/);
		director.character('Rolf')!.kit = { verbs: ['set_goal'] };
		const some = await enact(director, 'command([Mira, Rolf]) { set_goal("Guard") }');
		assert.equal(some.status, 'ok');
		assert.match(showNamingText(some.reason ?? ''), /1 of 2 cannot set_goal \(Mira\)/);
		assert.equal((await enact(director, 'command(Mira) { if (true) { pass() } else { when(true) { wait(1s) } } }')).status, 'ok', 'what steps a program is no verb of its kit');
	});
});

describe('a gamemaster\'s labels', () => {
	it('go on whom it commands and on the Player, are read by everyone, and are saved', async () => {
		const director = await glen({ canCommand: (character) => character.id !== 'Rolf' });
		assert.equal((await enact(director, 'tag([Mira, Player], NightGuild)')).status, 'ok');
		assert.match(showNamingText((await enact(director, 'tag(Rolf, NightGuild)')).reason ?? ''), /Rolf takes no orders from you/);
		assert.match(showNamingText((await enact(director, 'tag(others.filter("Nobody"), NightGuild)')).reason ?? ''), /picks no unit/);
		assert.deepEqual(reads(director, 'Gamemaster', 'count(units.filter("NightGuild"))'), 1);
		assert.deepEqual(reads(director, 'Rolf', 'count(others.filter("NightGuild"))'), 2);
		assert.deepEqual(reads(director, 'Player', 'me is "NightGuild"'), true);
		const again = await glen();
		again.load(director.toJSON());
		assert.deepEqual(again.character('Player')!.tags, ['NightGuild']);
		await enact(director, 'untag(Player, NightGuild)');
		assert.deepEqual(director.character('Player')!.tags, []);
		assert.match(showNamingText((await enact(director, 'set_identity(who=Player, role=novice)')).reason ?? ''), /takes no orders/);
	});
});

describe('a gamemaster\'s watches', () => {
	it('read who has fallen, by a name no view holds any more, and what anyone carries', async () => {
		const fallen = new Set<string>();
		const director = await glen();
		director.withWorld({
			...OPEN_WORLD,
			hasFallen: (id) => fallen.has(id),
			getInventory: (id) => (id === 'Player' ? { pockets: [{ id: 'CursedStaff', type: 'CursedStaff', tags: ['staff'] }] } : undefined),
		});
		const holds = (expr:string, who = 'Gamemaster'):unknown => reads(director, who, expr);
		assert.equal(holds('hasFallen(Mira)'), false);
		fallen.add('Mira');
		assert.equal(holds('hasFallen(Mira)'), true);
		assert.equal(holds('Mira has fallen'), true);
		assert.equal(holds('hasFallen(Rolf)', 'Player'), false);
		assert.equal(holds('hasFallen(Mira)', 'Player'), true);
		assert.equal(holds('count(Player.inventory.filter("staff"))'), 1);
		assert.equal(holds('isCarrying(Player, CursedStaff)'), true);
		assert.equal(holds('Player is carrying CursedStaff'), true);
		assert.equal(holds('isCarrying(Rolf, CursedStaff)'), false);
		assert.equal(holds('isCarrying(me, CursedStaff)', 'Player'), true);
		assert.equal(holds('isCarrying(Player, CursedStaff)', 'Rolf'), false, 'a mind with no way to see into pockets does not know');
	});
});
