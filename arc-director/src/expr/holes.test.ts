import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import { formatArc } from '../arc/arc-format.js';
import { STOCK_VERB_DEFS, VerbRegistry } from '../arc/stock-verbs.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { SpeechUtterance } from '../mind/talk.js';
import { dummyEntity } from './natives.js';
import { fillTextHoles, holeSpans, quoteText } from './holes.js';

const verbs = ():VerbRegistry => new VerbRegistry().addAll(STOCK_VERB_DEFS);

describe('holes in quoted text', () => {
	it('reads a hole as code, its quotes its own, and keeps it as written', () => {
		const text = 'say("I see {count(others.filter("Wolf"))} wolves")';
		const arc = parseArcText(text, verbs());
		assert.equal(arc[0].args.text, 'I see {count(others.filter("Wolf"))} wolves');
		assert.equal(formatArc(arc, verbs()), text);
		assert.deepEqual(parseArcText(formatArc(arc, verbs()), verbs()), arc);
	});

	it('keeps \\{ a brace and a $ before a hole plain text', () => {
		assert.deepEqual(holeSpans('a \\{b} {c}').map((h) => h.code), ['c']);
		assert.equal(fillTextHoles('That\'ll be ${cost}, \\{not}', () => '5'), 'That\'ll be $5, {not}');
		assert.equal(quoteText('say "hi" {f("x")}'), '"say \\"hi\\" {f("x")}"');
	});

	it('reads a { that never closes on its line as text, and \\{ and \\\\ as their escapes', () => {
		const said = (src:string):string => String(parseArcText(src, verbs())[0].args.text);
		assert.equal(said('say("Oh no :{")'), 'Oh no :{');
		assert.deepEqual(holeSpans('I am :{ sad'), []);
		assert.equal(said('say("use \\{ brace")'), 'use \\{ brace');
		assert.equal(fillTextHoles('use \\{ brace', () => ''), 'use { brace');
		assert.equal(said('say("a \\\\{x}")'), 'a \\\\{x}');
		assert.deepEqual(holeSpans('a \\\\{x}').map((h) => h.code), ['x']);
		assert.equal(fillTextHoles('a \\\\{x}', (code) => code.toUpperCase()), 'a \\X');
	});

	it('fills holes as the step runs, in the speaker\'s names, its own args too', async () => {
		const spoken:SpeechUtterance[] = [];
		const director = await new ArcDirector<{ id:string }>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['say', 'wait'] })
			.withWorld({ find: (id) => ({ id }), getThings: () => ['Bram', 'Wolf1', 'Wolf2'], getTags: (body) => (body.id.startsWith('Wolf') ? ['Wolf', 'character'] : ['character']) })
			.withTalk({ inRange: () => true, others: (id) => ['Ann', 'Bram'].filter((o) => o !== id), onSpoke: (u) => spoken.push(u), lasts: () => 0 })
			.addCharacter('Ann', { mind: {} })
			.addCharacter('Bram', { mind: {} })
			.connect();
		const ann = director.character('Ann')!;
		const result = await ann.perform(parseArcText('say("Greetings {to}, I see {count(others.filter("Wolf"))} wolves", to=Bram)', director.verbs)[0]);
		assert.equal(result.status, 'ok');
		assert.equal(spoken[0]?.text, 'Greetings Bram, I see 2 wolves');
		const broken = await ann.perform(parseArcText('say("I see {count(nowhere.filter(}")', director.verbs)[0]);
		assert.equal(broken.status, 'failed');
		assert.equal((await ann.perform(parseArcText('say("Hi " + Bram + ", " + count(others.filter("Wolf")) + " wolves")', director.verbs)[0])).status, 'ok');
		assert.equal(spoken[1]?.text, 'Hi Bram, 2 wolves');
		assert.equal((await ann.obey(parseArcText('let n = 3 ; say("I have " + n + " pelts")', director.verbs))).status, 'ok');
		assert.equal(spoken[2]?.text, 'I have 3 pelts');
	});

	it('reads values joined on to a quoted line with + as its holes', () => {
		assert.equal(parseArcText('say("I have " + n + " pelts")', verbs())[0].args.text, 'I have {n} pelts');
		assert.equal(parseArcText('say("" + mood)', verbs())[0].args.text, '{mood}');
		assert.equal(formatArc(parseArcText('say("Hi " + Bram.name)', verbs()), verbs()), 'say("Hi {Bram.name}")');
	});
});
