import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from './arc-parse.js';
import { formatArc } from './arc-format.js';
import { VerbRegistry, STOCK_VERB_DEFS } from './stock-verbs.js';

const verbs = ():VerbRegistry => new VerbRegistry().addAll(STOCK_VERB_DEFS);
const read = (text:string):string => formatArc(parseArcText(text, verbs()), verbs());
const plain = 'go_to(Well) && say("hi")';
const same = read(plain);

describe('tool syntax leaked into Arc text', () => {
	it('reads a call:, arc:, arc_step: or Arc step N: lead-in as the step', () => {
		for (const lead of ['call:', 'Call:', 'arc:', 'Arc_step:', 'arc_step:', 'Arc step 1:', 'ARC STEP 12 :']) {
			assert.equal(read(`${lead}${plain}`), same, lead);
			assert.equal(read(`${lead} ${plain}`), same, lead);
		}
	});

	it('unwraps Arc(<step>)', () => {
		assert.equal(read(`Arc(${plain})`), same);
		assert.equal(read('arc(go_to(Well))'), read('go_to(Well)'));
	});

	it('reads verb{k:v, k=v} as verb(k=v, …), quote tokens and null aside', () => {
		assert.equal(read('call:go_to{target:Well}'), read('go_to(Well)'));
		assert.equal(read('go_to{target=Well, from:null}'), read('go_to(Well)'));
		assert.equal(read('call:say{text:<|"|>Hi, you<|"|>}'), read('say("Hi, you")'));
	});

	it('reads each line of a longer reply, indented lines too', () => {
		assert.equal(read('call:go_to(Well)\n  arc_step: say("hi")'), read('go_to(Well) ; say("hi")'));
	});

	it('leaves a normal arc, a string holding call: as written', () => {
		assert.equal(read(plain), same);
		assert.equal(parseArcText('say("call: arc: go_to{target:Well}")', verbs())[0].args.text, 'call: arc: go_to{target:Well}');
	});

	it('keeps a choice named call or arc as its name, and still reads a lead-in in any other block', () => {
		const [choose] = parseArcText('choose("x") {\n\tcall: wait(1)\n\tarc: wait(2)\n\tb: {\n\t\tcall: wait(3)\n\t}\n}', verbs());
		assert.deepEqual(Object.keys(choose.args), ['goal', 'call', 'arc', 'b']);
		assert.equal(read('loop {\n\tcall: say("hi")\n}'), read('loop {\n\tsay("hi")\n}'));
	});
});
