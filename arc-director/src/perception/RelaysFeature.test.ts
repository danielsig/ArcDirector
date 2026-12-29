import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { internalsOf } from '../internals.js';
import type { SpeechUtterance } from '../mind/talk.js';
import { Axes } from '../world/axes.js';
import type { HostWorld, Vec } from '../world/world-types.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { makesOut, makesOutHere } from './earshot.js';
import type { RelaySpec } from './RelaysFeature.js';
import { transcriptOf, type CueKind } from './recordings.js';
import { ArcFormat } from '../mind/mind-types.js';

/** Who holds each charm, changed as a test hands one on. */
type Hands = { [charm:string]:string | undefined };

/**
 * Bram and Dawn stand together at the bridge, Kell alone at the tower: each charm is a handset on the feed `watch`, Bram
 * holding Charm1 and Kell Charm2, and each has heard the other over it unless `met` is off. `extra` changes or adds relays.
 */
async function watch(extra:{ readonly [id:string]:Partial<RelaySpec> } = {}, hands:Hands = { Charm1: 'Bram', Charm2: 'Kell' }, met = true) {
	const near = new Set(['Bram:Dawn', 'Dawn:Bram']);
	const turned:string[] = [];
	const heard:[string, Omit<SpeechUtterance, 'heardBy'> & { clarity:string }][] = [];
	const charm = (id:string):RelaySpec => ({ on: () => hands[id], feed: 'watch', hears: 0, plays: 0 });
	const relays:{ [id:string]:RelaySpec } = { Charm1: charm('Charm1'), Charm2: charm('Charm2') };
	for (const [id, spec] of Object.entries(extra)) {
		relays[id] = { ...relays[id] ?? charm(id), ...spec } as RelaySpec;
	}
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.withWorld({ find: (id) => id })
		.addFake()
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withTalk({
			inRange: (a, b) => near.has(`${a}:${b}`),
			others: (id) => ['Bram', 'Dawn', 'Kell'].filter((other) => other !== id),
			face: (who, toward) => turned.push(`${who}>${toward}`),
			onHeard: (id, line) => heard.push([id, line]),
		})
		.addRelays(relays)
		.addCharacter('Bram', { mind: {} })
		.addCharacter('Dawn', { mind: {} })
		.addCharacter('Kell', { mind: {} })
		.connect();
	director.getRelays()!.load(met ? { heard: { Bram: { Kell: 'Charm1' }, Kell: { Bram: 'Charm2' } } } : {});
	const mind = (id:string) => director.character(id)!.mind!;
	const said = (id:string):string[] => {
		internalsOf(mind(id).memory).absorb();
		return mind(id).memory.talkedOf();
	};
	return { director, turned, heard, hands, mind, said, talk: director.getTalk()! };
}

describe('RelaysFeature', () => {
	it('tells a line said into a handset to whoever holds another on its feed, over the one they hold', async () => {
		const { director, talk, said, mind } = await watch();
		assert.equal(talk.say('Kell', 'Wolves at the ford.', 'Bram', 1).status, 'ok');
		assert.deepEqual(said('Bram'), ['Kell (over Charm1, to you): Wolves at the ford.']);
		assert.equal(mind('Bram').hasHeard(), true, 'a line to it wakes it');
		assert.deepEqual(said('Dawn'), [], 'no one beside the listener hears a handset');
		director.dispose();
	});

	it('says a line to one it heard over a relay into that relay, from where it stands, and no one turns', async () => {
		const { director, talk, turned } = await watch();
		assert.equal(talk.canSay('Kell', 'Bram').ok, true);
		assert.equal(talk.whereToSay('Kell', 'Bram'), 'Charm2');
		assert.equal(talk.clear('Kell', 'Charm2'), true, 'so its say walks nowhere first');
		assert.deepEqual(talk.say('Kell', 'Hold the bridge.', 'Bram', 1).heard, ['Bram']);
		assert.deepEqual(turned, []);
		assert.equal(talk.canSay('Kell', 'Dawn').ok, false, 'one it never heard over a relay is out of earshot');
		assert.equal(talk.whereToSay('Bram', 'Dawn'), 'Dawn', 'one in talking range is spoken to where they stand');
		director.dispose();
	});

	it('keeps saying a line to whom it heard on a relay whoever holds its far end now, and the line goes to them', async () => {
		const { director, talk, hands, said } = await watch();
		hands.Charm1 = 'Dawn';
		assert.equal(talk.whereToSay('Kell', 'Bram'), 'Charm2', 'it never walks off to Bram');
		assert.deepEqual(talk.say('Kell', 'Report.', 'Bram', 1).heard, ['Dawn']);
		assert.deepEqual(said('Dawn'), ['Kell (over Charm1, to Bram): Report.']);
		assert.match(String(talk.earshot(undefined, director.character('Kell')!.mind!)), /Heard on it: Bram.$/);
		hands.Charm1 = undefined;
		assert.deepEqual(talk.say('Kell', 'Anyone?', 'Bram', 2).heard, [], 'put down, it reaches no one');
		director.dispose();
		const off = await watch({ Charm1: { feed: () => undefined } });
		assert.deepEqual(off.talk.say('Kell', 'Anyone?', 'Bram', 1).heard, []);
		off.director.dispose();
	});

	it('muffles a line over a relay with poor clarity and tells no one to get closer; clarity 0 carries nothing', async () => {
		const { director, talk } = await watch({ Charm1: { clarity: () => 0.5 } });
		const bram = director.character('Bram')!.mind!;
		talk.say('Kell', 'Wolves at the ford.', 'Bram', 1);
		const [event] = bram.events();
		assert.match(event.text, /^Kell is speaking to you over Charm1, but you only catch: "Wo———— at t—— f———\."\.$/);
		assert.equal(bram.hasHeard(), true, 'it may ask again');
		director.dispose();
		const jammed = await watch({ Charm1: { clarity: () => 0 } });
		assert.deepEqual(jammed.talk.say('Kell', 'Wolves at the ford.', 'Bram', 1).heard, []);
		jammed.director.dispose();
	});

	it('tells a line that lags once its delay is up, and keeps it in a save meanwhile', async () => {
		const { director, talk, said } = await watch({ Charm1: { delay: 2 } });
		talk.say('Kell', 'Wolves at the ford.', 'Bram', director.time);
		assert.deepEqual(said('Bram'), []);
		const save = JSON.parse(JSON.stringify(director.getRelays()!.toJSON()));
		director.tick(1);
		assert.deepEqual(said('Bram'), []);
		director.tick(1.5);
		assert.deepEqual(said('Bram'), ['Kell (over Charm1, to you): Wolves at the ford.']);
		const loaded = await watch({ Charm1: { delay: 2 } });
		loaded.director.getRelays()!.load(save);
		loaded.director.tick(3);
		assert.deepEqual(loaded.said('Bram'), ['Kell (over Charm1, to you): Wolves at the ford.']);
		director.dispose();
		loaded.director.dispose();
	});

	it('never wakes a mind for a line meant for someone else, and keeps only the newest of them for its next thought', async () => {
		const { director, talk, mind } = await watch({ Charm3: { on: () => 'Dawn' } });
		director.withRelays({ limit: 2 });
		for (const [i, line] of ['One wolf.', 'Two wolves.', 'Three wolves.'].entries()) {
			talk.say('Kell', line, 'Bram', i);
		}
		const dawn = mind('Dawn');
		assert.equal(dawn.hasHeard(), false);
		assert.deepEqual(dawn.events().map((event) => event.text), ['Kell says to Bram over Charm3: "Two wolves."', 'Kell says to Bram over Charm3: "Three wolves."']);
		director.dispose();
	});

	it('wakes a mind for a line to no one as a line in the room does, at most once a cooldown, one said to the relay too', async () => {
		const { director, talk, mind } = await watch({}, undefined, false);
		const said = (text:string, to:string | undefined, at:number) => {
			talk.say('Kell', text, to, at);
			return mind('Bram').events().map(({ text, major }) => [text, major]).at(-1);
		};
		assert.deepEqual(said('Anyone there?', 'Charm2', 1), ['Kell says over Charm1: "Anyone there?"', true]);
		assert.equal(said('Hello?', undefined, 2)?.[1], false, 'not again within the cooldown');
		assert.equal(said('Hello again?', undefined, 30)?.[1], true);
		director.dispose();
	});

	it('tells a line once, by the clearest way, and not over a relay to one who made it out where it was said', async () => {
		const { director, talk, mind } = await watch({ Charm3: { on: () => 'Dawn' } });
		talk.say('Bram', 'Hold the gate.', 'Dawn', 1);
		assert.deepEqual(mind('Dawn').events().map((event) => event.text), ['Bram says to you: "Hold the gate."']);
		director.dispose();
	});

	it('tells a mind in earshot how a line goes over each relay, and whom it heard on it', async () => {
		const { director, talk, mind, hands } = await watch({ Charm2: { isPushToTalk: true } }, undefined, false);
		const earshot = (id:string):string => String(talk.earshot(undefined, mind(id)));
		assert.match(earshot('Bram'), /In talking range: Dawn\..* Charm1 is open: all you say here goes over it\.$/, 'it never learns who else listens');
		talk.say('Kell', 'Anyone?', 'Charm2', 1);
		assert.match(earshot('Bram'), / Charm1 is open: all you say here goes over it, so say\(to=Kell\) needs no walk\. Heard on it: Kell\.$/);
		assert.match(earshot('Kell'), / Charm2 is push-to-talk: only say\(to=Charm2\) goes over it\.$/);
		talk.say('Bram', 'Wolves at the ford.', undefined, 1);
		assert.match(earshot('Kell'), / Charm2 is push-to-talk: only say\(to=Charm2\) or say\(to=Bram\) goes over it\. Heard on it: Bram\.$/);
		hands.Charm2 = undefined;
		assert.match(earshot('Kell'), / Charm2: say\(to=Charm2\) walks up to it first\. Heard on it: Bram\.$/);
		director.dispose();
	});

	it('takes a line into a push-to-talk relay only when it is said to the relay or to one heard on it', async () => {
		const { director, talk } = await watch({ Charm2: { isPushToTalk: true } });
		assert.deepEqual(talk.say('Kell', 'Cold tonight.', undefined, 1).heard, []);
		assert.deepEqual(talk.say('Kell', 'Wolves, Bram.', 'Bram', 2).heard, ['Bram']);
		assert.deepEqual(talk.say('Kell', 'Wolves, all.', 'Charm2', 3).heard, ['Bram']);
		director.dispose();
	});

	it('makes out a line over a relay only where its mic and the far relay carry the words, by hearing', () => {
		const points:{ [id:string]:Vec } = { Mic: [0, 0], Horn: [100, 0], Wynne: [3, 0], Kell: [106, 0] };
		const world:HostWorld<string> = { ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] }) } };
		const relays = new ArcDirector<string>().withWorld(world).withHearing({}).withTalk({ inRange: () => false, others: () => Object.keys(points) })
			.addRelays({ Mic: { feed: 'f', hears: 8 }, Horn: { feed: 'f', plays: 16 } }).getRelays()!;
		assert.equal(relays.makesOutOver('Wynne', 'Kell'), true);
		points.Wynne = [6, 0];
		assert.equal(relays.makesOutOver('Wynne', 'Kell'), false, 'past about half the mic\'s reach');
		points.Wynne = [3, 0];
		points.Kell = [112, 0];
		assert.equal(relays.makesOutOver('Wynne', 'Kell'), false, 'past about half the far relay\'s');
		points.Wynne = [9, 0];
		assert.equal(relays.makesOutOver('Wynne', 'Kell'), false, 'out of the mic\'s reach');
	});

	it('plays a line as loud as its mic took it in times the far relay\'s amp', () => {
		const points:{ [id:string]:Vec } = { Mic: [0, 0], Horn: [100, 0], Wynne: [0, 0], Kell: [106, 0] };
		const world:HostWorld<string> = { ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] }) } };
		const carries = (wynne:number, amp?:number) => {
			points.Wynne = [wynne, 0];
			return new ArcDirector<string>().withWorld(world).withHearing({}).withTalk({ inRange: () => false, others: () => Object.keys(points) })
				.addRelays({ Mic: { feed: 'f', hears: 8 }, Horn: { feed: 'f', plays: 16, amp } }).getRelays()!.makesOutOver('Wynne', 'Kell');
		};
		assert.deepEqual([carries(3), carries(6)], [true, false]);
		assert.deepEqual([carries(3, 1), carries(6, 1)], [true, false], 'the default');
		assert.equal(carries(6, 2), true, 'a faint line made clear');
		assert.equal(carries(3, 0.5), false, 'a clear line made faint');
	});

	it('plays a sound heard near a relay\'s mic at the other relays on its feed, as a sound there, never back over its own feed nor past hops', () => {
		const points:{ [id:string]:Vec } = { A1: [0, 0], A2: [100, 0], B1: [102, 0], B2: [200, 0], Kell: [203, 0] };
		const world:HostWorld<string> = { ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] }) } };
		const played = (hops?:number) => {
			const heard:string[] = [];
			const hearing = new ArcDirector<string>().withWorld(world)
				.withHearing({ onSound: (from, sound, heardBy) => heard.push(`${typeof from === 'string' ? from : from.join(',')} ${heardBy('Kell') > 0 ? 'heard by Kell' : ''}`.trim()) })
				.withTalk({ inRange: () => false, others: () => Object.keys(points) })
				.addRelays({ A1: { feed: 'a', hears: 8, plays: 16 }, A2: { feed: 'a', hears: 8, plays: 16 }, B1: { feed: 'b', hears: 8, plays: 16 }, B2: { feed: 'b', hears: 8, plays: 16 } })
				.withRelays({ hops })
				.getHearing()!;
			hearing.emit([1, 0], { name: 'a scream', loudness: 1 });
			return heard;
		};
		assert.deepEqual(played(), ['1,0', '100,0', '200,0 heard by Kell'], 'a radio into another feed\'s mic');
		assert.deepEqual(played(1), ['1,0', '100,0']);
	});

	it('answers heard(...) for a line made out just now: by who said it, the relay it came over, and its words', async () => {
		const { director, talk } = await watch();
		talk.say('Kell', 'Wolves at the ford!', 'Bram', director.time);
		for (const [watch, is] of [['heard(Kell)', true], ['heard(Charm1, "wolves")', true], ['heard(Kell, "the ford")', true], ['heard("bears")', false], ['heard(Dawn)', false]] as const) {
			assert.equal(director.isMet('Bram', watch), is, watch);
		}
		director.tick(3);
		assert.equal(director.isMet('Bram', 'heard(Kell)'), false, 'only for a moment');
		director.dispose();
	});

	it('hands the game each line a character heard over a relay, with the relay it came over', async () => {
		const { director, talk, heard } = await watch();
		talk.say('Kell', 'Wolves at the ford.', 'Bram', 1);
		const [id, line] = heard.find(([listener]) => listener === 'Bram')!;
		assert.equal(id, 'Bram');
		assert.equal(line.via, 'Charm1');
		assert.equal(line.text, 'Kell says to you over Charm 1: "Wolves at the ford."', 'in its names, as a screen shows them');
		director.dispose();
	});

	it('counts a relay for whether one makes out another\'s words, but not for what is done face to face', async () => {
		const { director } = await watch();
		assert.equal(makesOut(director, 'Kell', 'Bram'), true);
		assert.equal(makesOutHere(director, 'Kell', 'Bram'), false);
		assert.equal(director.offers.canOffer('Kell', 'Bram'), false, 'no deal is struck over a relay');
		director.dispose();
	});

	it('tells what came over a relay in its own words where the game gives them', async () => {
		const { director, talk, said } = await watch({ Charm1: { told: 'in the watch\'s charm' } });
		talk.say('Kell', 'All quiet.', 'Bram', 1);
		assert.deepEqual(said('Bram'), ['Kell (in the watch\'s charm, to you): All quiet.']);
		assert.equal(showNamingText(director.getRelays()!.manner({ via: 'Charm2' }) ?? ''), 'over Charm2');
		director.dispose();
	});

	it('shows whoever sees a screen within its shows what the eyes on its feed see, told from the eye, after their own sight', async () => {
		const points:{ [id:string]:Vec } = { Raven: [100, 0], Kell: [104, 0], Bowl: [0, 0], Aldous: [1, 0], Dawn: [8, 0], Far: [130, 0] };
		let feed = 1;
		const director = await new ArcDirector<string>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['say', 'wait'] })
			.withWorld({ ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), getThings: () => Object.keys(points), getTags: (id) => (id === 'Kell' ? ['character'] : []), geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] }) } })
			.withSight({ look: (id) => ({ self: { id, point: points[id] }, objects: Object.keys(points).filter((o) => o !== id).map((o) => ({ id: o, point: points[o], tags: o === 'Kell' ? ['character'] : [] })) }) })
			.withTalk({ inRange: () => false, others: () => Object.keys(points) })
			.addRelays({ Raven: { feed: 'ford', sees: 20 }, Bowl: { feed: 'ford', shows: 2, clarity: () => feed } })
			.addCharacter('Aldous', { mind: {} })
			.addCharacter('Dawn', { mind: {} })
			.connect();
		const senses = (id:string):string => director.character(id)!.mind!.getSenses();
		assert.match(senses('Aldous'), /sight:\n[^]*\nscreens:\nOn Bowl, from Raven: Kell 4 paces from Raven\.$/);
		assert.doesNotMatch(senses('Aldous'), /Far/, 'past the eye\'s sees');
		assert.doesNotMatch(senses('Dawn'), /screens/, 'past the screen\'s shows');
		assert.equal(director.isMet('Aldous', 'count(others.shown(Bowl)) == 1'), true);
		assert.equal(director.isMet('Dawn', 'some(others.shown())'), false);
		assert.equal(director.getSight()!.sees('Aldous', 'Kell'), false, 'nothing on a screen is in sight');
		director.pushEvent({ kind: 'Theft', text: (who) => `${who('Kell')} stole a loaf`, who: ['Kell'] });
		assert.deepEqual(['Aldous', 'Dawn'].map((id) => director.character(id)!.mind!.events().length), [1, 0], 'one who watches it perceives what it shows');
		feed = 0.1;
		director.tick(1);
		assert.match(senses('Aldous'), /On Bowl, from Raven: FigureA 4 paces from Raven\.$/, 'a blurred feed shows a figure, not who');
		feed = 0;
		director.tick(1);
		assert.doesNotMatch(senses('Aldous'), /screens/, 'static shows nothing');
		director.dispose();
	});

	it('keeps the lines a relay that keeps takes in, those of its last keeps seconds', async () => {
		const { director, talk } = await watch({ Charm2: { keeps: 10 } });
		const relays = director.getRelays()!;
		talk.say('Kell', 'Wolves at the ford.', 'Bram', director.time);
		director.tick(4);
		talk.say('Kell', 'Two of them.', undefined, director.time);
		assert.deepEqual(relays.recordingOf('Charm2')!.cues.map(({ kind, start, who, to, text }) => [kind, start, who, to, text]), [['said', 0, 'Kell', ['Bram'], ['Wolves at the ford.']], ['said', 4, 'Kell', undefined, ['Two of them.']]]);
		assert.equal(relays.recordingOf('Charm1'), undefined, 'one with no keeps keeps nothing');
		director.tick(8);
		talk.say('Kell', 'Gone.', undefined, director.time);
		assert.deepEqual(relays.recordingOf('Charm2')!.cues.map((cue) => cue.text[0]), ['Two of them.', 'Gone.']);
		director.dispose();
	});

	it('plays a recording at its pace through the relays on its feed, told as past and never as said to anyone now', async () => {
		const { director, mind } = await watch();
		director.getRelays()!.play('Charm2', { id: 'Scribe', startTimestamp: -7200, cues: [
			{ kind: 'said' as CueKind, start: 0, end: 0, who: 'Kell', to: ['Bram'], text: ['The toll is doubled.'] },
			{ kind: 'said' as CueKind, start: 10, end: 10, who: 'Dawn', text: ['No, it is not.'] },
		] }, 2);
		director.tick(1);
		const bram = mind('Bram');
		assert.deepEqual(bram.events().map((event) => event.text), ['A recording from Scribe made 2 hours ago, over Charm1: Kell, to you: "The toll is doubled."']);
		assert.equal(bram.hasHeard(), false, 'no mind answers a recording');
		assert.deepEqual(mind('Dawn').events(), [], 'only those who hear a relay on its feed');
		director.tick(4.5);
		assert.equal(bram.events().length, 2, 'its second line five seconds on, at twice its pace');
		director.dispose();
	});

	it('keeps footage: whom an eye that keeps sees, a cue each from when it came into view to when it was last seen, and events about them', async () => {
		const points:{ [id:string]:Vec } = { Raven: [0, 0], Kell: [4, 0], Aldous: [50, 0] };
		const director = await new ArcDirector<string>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['say', 'wait'] })
			.withWorld({ ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), getThings: () => Object.keys(points), getTags: (id) => (id === 'Kell' ? ['character'] : []), geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] }) } })
			.withSight({ look: (id) => ({ self: { id, point: points[id] }, objects: Object.keys(points).filter((o) => o !== id).map((o) => ({ id: o, point: points[o], tags: o === 'Kell' ? ['character'] : [] })) }) })
			.withTalk({ inRange: () => false, others: () => Object.keys(points) })
			.addRelays({ Raven: { feed: 'ford', sees: 20, keeps: Infinity } })
			.addCharacter('Aldous', { mind: {} })
			.connect();
		for (const at of [1, 2, 3, 4, 5]) {
			points.Kell = at < 4 ? [4, 0] : [90, 0];
			director.tick(1);
			if (at === 2) {
				director.pushEvent({ kind: 'Theft', text: (who) => `${who('Kell')} stole a loaf`, who: ['Kell'] });
			}
		}
		const cues = director.getRelays()!.recordingOf('Raven')!.cues;
		assert.deepEqual(cues.map(({ kind, start, end, who }) => [kind, start, end, who]), [['seen', 0, 2, 'Kell'], ['event', 1, 1, undefined]], 'Aldous, past its sees, is never in it');
		assert.equal(showNamingText(transcriptOf(director.getRelays()!.recordingOf('Raven')!)), '0:00 Kell in view until 0:02\n0:01 Kell stole a loaf');
		director.dispose();
	});

	it('keeps its recordings and what it plays in a save', async () => {
		const { director, talk, mind } = await watch({ Charm2: { keeps: 60 } });
		talk.say('Kell', 'Wolves at the ford.', 'Bram', director.time);
		const relays = director.getRelays()!;
		relays.play('Charm2', { id: 'Tape', startTimestamp: 0, cues: [{ kind: 'sound' as CueKind, start: 0, end: 0, text: ['a howl'] }, { kind: 'sound' as CueKind, start: 30, end: 30, text: ['a scream'] }] });
		director.tick(1);
		const save = JSON.parse(JSON.stringify(relays.toJSON()));
		const loaded = await watch({ Charm2: { keeps: 60 } });
		loaded.director.getRelays()!.load(save);
		assert.deepEqual(loaded.director.getRelays()!.recordingOf('Charm2'), relays.recordingOf('Charm2'));
		loaded.director.tick(31);
		assert.match(loaded.mind('Bram').events().at(-1)!.text, /^A recording from Tape made .*, over Charm1: \(a scream\)$/);
		assert.equal(mind('Bram').events().length, 2);
		director.dispose();
		loaded.director.dispose();
	});

	it('has a gamemaster make two things an intercom with relay and end it with unrelay, made again on load and taken back by undo', async () => {
		const at:{ [id:string]:Vec } = { Bram: [0, 0], DoorA: [1, 0], Kell: [50, 0], DoorB: [51, 0] };
		const built = async () => {
			const director = await new ArcDirector<string>()
				.withMind({ arcFormat: ArcFormat.Unconstrained })
				.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => (at[id] ? { point: at[id] } : undefined) } })
				.addFake()
				.withVerbs((v) => v.addStock().addStockGamemaster())
				.withTalk({ inRange: () => false, others: (id) => ['Bram', 'Kell'].filter((other) => other !== id) })
				.withDefaultKit({ verbs: ['say', 'wait'] })
				.withWorldbuilding({})
				.addRelays({ Charm1: { feed: 'watch', hears: 0, plays: 0 } })
				.addCharacter('Bram', { mind: {} })
				.addCharacter('Kell', { mind: {} })
				.addGamemaster('Gamemaster')
				.connect();
			const run = async (text:string):Promise<string> => {
				const result = await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.gamemaster('Gamemaster')!.activeVerbs()));
				return result.status === 'ok' ? 'ok' : showNamingText(result.reason ?? '');
			};
			return { director, run, relays: director.getRelays()! };
		};
		const { director, run, relays } = await built();
		assert.equal(await run('relay(DoorA, hall, hears=3, plays=3)'), 'ok');
		assert.equal(await run('relay(DoorB, hall, hears=3, plays=3)'), 'ok');
		assert.equal(relays.makesOutOver('Bram', 'Kell'), true);
		assert.equal(await run('relay(Charm1, hall)'), 'Charm1 is a relay the game keeps');
		const saved = JSON.parse(JSON.stringify(director.toJSON()));
		director.values.declare('DoorB', 'on', { type: 'switch', start: false });
		assert.equal(relays.makesOutOver('Bram', 'Kell'), false, 'a control named on cuts it');
		assert.equal(await run('unrelay(DoorA)'), 'ok');
		assert.equal(relays.getRelay('DoorA'), undefined);
		assert.equal(await run('unrelay(DoorA)'), 'no relay DoorA');
		const building = director.getWorldbuilding()!;
		building.markUndo();
		assert.equal(await run('relay(DoorA, hall, hears=3, plays=3)'), 'ok');
		building.undo();
		assert.equal(relays.getRelay('DoorA'), undefined);
		assert.equal(await run('relay(DoorC, hall)'), 'ok');
		director.load(saved);
		assert.equal(relays.getRelay('DoorC'), undefined, 'one made after the save is gone as it loads');
		assert.ok(relays.getRelay('DoorA'), 'one made before it is there');
		director.dispose();
		const again = await built();
		again.director.load(saved);
		assert.equal(again.relays.makesOutOver('Bram', 'Kell'), true);
		again.director.dispose();
	});
});
