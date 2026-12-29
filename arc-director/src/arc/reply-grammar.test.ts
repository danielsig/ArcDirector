import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatArc, formatArcBlocks } from './arc-format.js';
import { parseArcText } from './arc-parse.js';
import type { Arc } from './arc-types.js';
import { replyGrammar } from './reply-grammar.js';
import { STOCK_VERB_DEFS, VerbRegistry } from './stock-verbs.js';
import { DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, misplacedThink } from './validate.js';
import { STOCK_COLLECTIVE_VERB_DEFS } from '../collective/collective-verbs.js';
import { CONTROL_VERB_DEFS } from '../world/ControlsFeature.js';
import { STOCK_GAMEMASTER_VERB_DEFS } from '../character/gamemaster-verbs.js';
import { QUEST_VERB_DEFS } from '../character/QuestsFeature.js';
import type { JsonSchema } from '../json.js';

/** One GBNF expression: a literal, a character class, a rule by name, a sequence, alternatives, or a repeat. */
type Node =
	| { type:'lit'; text:string }
	| { type:'class'; negated:boolean; ranges:[string, string][] }
	| { type:'ref'; name:string }
	| { type:'seq'; items:Node[] }
	| { type:'alt'; items:Node[] }
	| { type:'repeat'; node:Node; min:number; max:number };

const ESCAPES:{ readonly [letter:string]:string } = { n: '\n', t: '\t', r: '\r' };

/**
 * GBNF as llama.cpp reads it, as far as a reply grammar writes it: literals, character classes, sequences,
 * alternatives, groups, `? * + {m} {m,} {m,n}` and rules by name; no token rules, which only a provider writes.
 */
class Gbnf {
	private readonly _rules = new Map<string, Node>();
	private _src = '';
	private _at = 0;

	constructor(text:string) {
		for (const line of text.split('\n').filter((row) => row.trim() !== '')) {
			const [, name, body] = /^([A-Za-z0-9-]+) ::= (.*)$/.exec(line) ?? assert.fail(`not a rule: ${line}`);
			this._src = body;
			this._at = 0;
			this._rules.set(name, this.alternatives());
			assert.equal(this._at, body.length, `rule ${name} read to its end`);
		}
		for (const [name, node] of this._rules) {
			this.refs(node).forEach((ref) => assert.ok(this._rules.has(ref), `rule ${name} names rule ${ref}, which is not written`));
		}
	}

	/** Whether `text` is all of rule `rule`. */
	public matches(text:string, rule = 'reply'):boolean {
		return this.ends({ type: 'ref', name: rule }, text, 0, new Map()).has(text.length);
	}

	private refs(node:Node):string[] {
		return node.type === 'ref' ? [node.name] : node.type === 'seq' || node.type === 'alt' ? node.items.flatMap((item) => this.refs(item)) : node.type === 'repeat' ? this.refs(node.node) : [];
	}

	private skip():void {
		while (this._src[this._at] === ' ') {
			this._at++;
		}
	}

	private alternatives():Node {
		const items = [this.sequence()];
		while (this._src[this._at] === '|') {
			this._at++;
			items.push(this.sequence());
		}
		return items.length === 1 ? items[0] : { type: 'alt', items };
	}

	private sequence():Node {
		const items:Node[] = [];
		for (this.skip(); this._at < this._src.length && !'|)'.includes(this._src[this._at]); this.skip()) {
			items.push(this.postfix(this.atom()));
		}
		return items.length === 1 ? items[0] : { type: 'seq', items };
	}

	private postfix(node:Node):Node {
		const c = this._src[this._at];
		const counts:{ readonly [mark:string]:[number, number] } = { '?': [0, 1], '*': [0, Infinity], '+': [1, Infinity] };
		if (counts[c]) {
			this._at++;
			return this.postfix({ type: 'repeat', node, min: counts[c][0], max: counts[c][1] });
		}
		const bound = /^\{(\d+)(,(\d*))?\}/.exec(this._src.slice(this._at));
		if (!bound) {
			return node;
		}
		this._at += bound[0].length;
		const min = Number(bound[1]);
		return this.postfix({ type: 'repeat', node, min, max: bound[2] === undefined ? min : bound[3] ? Number(bound[3]) : Infinity });
	}

	private char():string {
		const c = this._src[this._at++];
		if (c !== '\\') {
			return c;
		}
		const next = this._src[this._at++];
		return ESCAPES[next] ?? next;
	}

	private atom():Node {
		const c = this._src[this._at];
		if (c === '"') {
			this._at++;
			let text = '';
			while (this._src[this._at] !== '"') {
				text += this.char();
			}
			this._at++;
			return { type: 'lit', text };
		}
		if (c === '[') {
			this._at++;
			const negated = this._src[this._at] === '^';
			this._at += negated ? 1 : 0;
			const ranges:[string, string][] = [];
			while (this._src[this._at] !== ']') {
				const from = this.char();
				const isRange = this._src[this._at] === '-' && this._src[this._at + 1] !== ']';
				this._at += isRange ? 1 : 0;
				ranges.push([from, isRange ? this.char() : from]);
			}
			this._at++;
			return { type: 'class', negated, ranges };
		}
		if (c === '(') {
			this._at++;
			const inner = this.alternatives();
			assert.equal(this._src[this._at], ')', `a group closes in ${this._src}`);
			this._at++;
			return inner;
		}
		const name = /^[A-Za-z0-9-]+/.exec(this._src.slice(this._at))?.[0] ?? assert.fail(`cannot read ${this._src.slice(this._at)}`);
		this._at += name.length;
		return { type: 'ref', name };
	}

	/** Every place in `text` that `node`, started at `from`, can end. */
	private ends(node:Node, text:string, from:number, memo:Map<string, Set<number>>):Set<number> {
		switch (node.type) {
			case 'lit':
				return new Set(text.startsWith(node.text, from) ? [from + node.text.length] : []);
			case 'class': {
				const c = text[from];
				const isIn = c !== undefined && node.ranges.some(([lo, hi]) => c >= lo && c <= hi);
				return new Set(c !== undefined && isIn !== node.negated ? [from + 1] : []);
			}
			case 'ref': {
				const key = `${node.name}@${from}`;
				const known = memo.get(key);
				if (known) {
					return known;
				}
				memo.set(key, new Set());
				const found = this.ends(this._rules.get(node.name)!, text, from, memo);
				memo.set(key, found);
				return found;
			}
			case 'seq':
				return node.items.reduce((at, item) => new Set([...at].flatMap((pos) => [...this.ends(item, text, pos, memo)])), new Set([from]));
			case 'alt':
				return new Set(node.items.flatMap((item) => [...this.ends(item, text, from, memo)]));
			case 'repeat': {
				const out = new Set<number>(node.min === 0 ? [from] : []);
				const seen = new Set([from]);
				let frontier = new Set([from]);
				for (let n = 1; n <= node.max && frontier.size > 0; n++) {
					const next = new Set([...frontier].flatMap((pos) => [...this.ends(node.node, text, pos, memo)]));
					if (n >= node.min) {
						next.forEach((pos) => out.add(pos));
					}
					frontier = n < node.min ? next : new Set([...next].filter((pos) => !seen.has(pos)));
					next.forEach((pos) => seen.add(pos));
				}
				return out;
			}
		}
	}
}

/** The stock verbs and a collective's, as the conformance corpus reads Arc text. */
function catalog():VerbRegistry {
	return new VerbRegistry().addAll(STOCK_VERB_DEFS).addAll(STOCK_COLLECTIVE_VERB_DEFS);
}

const TOOLS:{ [name:string]:JsonSchema } = {
	recall: { type: 'object', properties: { query: { type: 'string' }, k: { type: 'integer' } }, required: ['query'] },
	earshot: { type: 'object', properties: {} },
	ledger: { type: 'object', properties: { account: { type: 'string', enum: ['debts', 'wages'] } }, required: ['account'] },
};

const grammar = new Gbnf(replyGrammar(catalog(), TOOLS, DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, { min: 1 }));

/** Each Arc the conformance corpus reads. */
function corpusArcs():Arc[] {
	const file = JSON.parse(readFileSync(fileURLToPath(new URL('../../src/conformance/arcs.json', import.meta.url)), 'utf8')) as { rows:{ arc?:Arc }[] };
	return file.rows.flatMap((row) => (row.arc ? [row.arc] : []));
}

describe('replyGrammar', () => {
	it('reads every Arc of the conformance corpus as formatArc and formatArcBlocks write it, a think out of its place apart', () => {
		const verbs = catalog();
		for (const arc of corpusArcs()) {
			const isPlaced = !misplacedThink(arc, DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE);
			assert.equal(grammar.matches(formatArc(arc, verbs)), isPlaced, formatArc(arc, verbs));
			assert.equal(grammar.matches(formatArcBlocks(arc, verbs)), isPlaced, formatArcBlocks(arc, verbs));
		}
	});

	it('reads what prompts teach: a think in an if, a quoted line with holes, white space around the reply', () => {
		const verbs = catalog();
		const taught = [
			'if (pick_up(ItemA)) { go_to(PlaceA) } else { think("where else ItemA may be") }',
			'say("I see {count(others.filter("enemy"))} of them")',
			'law(name=flee, watch=me.hp < 3, arc=go_to(target=Well)) && examine(target=Well)',
			'command(who=units.filter("Scout"), arc=go_to(target=Raider))',
			'whisper("Not here") && sob("Why me!")',
			'let PlaceA.count = PlaceA.count + 2',
			'let PlaceA.count = 3',
			'let spot = Well',
			'let mood = "grim"',
			'say("Hi " + Bram.name)',
			'let n = 3 ; say("I have " + n + " pelts")',
			'remember(content="x", tags=[])',
			'Bram.hp < 3 && give(Potion, Bram)',
		];
		for (const text of taught) {
			const arc = parseArcText(text, verbs);
			assert.ok(grammar.matches(formatArcBlocks(arc, verbs)), formatArcBlocks(arc, verbs));
		}
		assert.ok(grammar.matches('\ngo_to(Well) && wait(5)\n'));
		assert.ok(grammar.matches('whisper("Not here")'));
		assert.ok(grammar.matches('go_to(Well)\n&& say("Hi")'));
		assert.ok(grammar.matches('say("I have " + n + " pelts")'));
		const gamemaster = new Gbnf(replyGrammar(new VerbRegistry().addAll(STOCK_VERB_DEFS).addAll(STOCK_GAMEMASTER_VERB_DEFS)));
		assert.ok(gamemaster.matches('def rest() { wait(5) }\nrest()'));
	});

	it('reads any line in quotes but a bare quote or a new line: marks, digits, other scripts, and a brace no brace closes', () => {
		for (const text of ['say("Hello there, friend!")', 'say("I\'m 42? Yes, café — ✓")', 'say("He said \\"hi\\"")', 'say("Oh no :{")', 'say("Open { the gate")']) {
			assert.equal(parseArcText(text, catalog())[0].verb, 'say', text);
			assert.ok(grammar.matches(text), text);
		}
		for (const text of ['say("He said "hi"")', 'say("Two\nlines")']) {
			assert.equal(grammar.matches(text), false, text);
		}
	});

	it('refuses what the validator refuses for its form: an unknown verb or arg, a body where none goes, a root verb nested, a think at the root', () => {
		for (const text of ['jump(Well)', 'go_to(place=Well)', 'go_to(Well) { say("Hi") }', 'loop { command(units) { wait() } }', 'think("what now")', 'say(as=loudly, text="Hi")']) {
			assert.equal(grammar.matches(text), false, text);
		}
	});

	it('reads a query alone only where it calls queries, so a verb is never called on a name', () => {
		for (const text of ['me.isHurt()', 'Bram.isHurt()', 'me.target.isHurt()', 'items.filter("Salt").nearby()', 'count(others)', '!me.has(Key)', 'Bram.hp < 3']) {
			assert.ok(grammar.matches(text), text);
		}
		for (const text of ['arc.offer(to="Cosima")', 'Bram.go_to(Well)', 'me.has(Key) && go_to(Well)', 'think_1_x.examine(SomethingA)', 'Bram.whisper("Hi")', 'recall[query="Salt"]', 'Bram.hp', 'Hello.I', 'Iwant.I.have.ten.gold']) {
			assert.equal(grammar.matches(text), false, text);
		}
	});

	it('reads a test as the reader reads a statement: in set apart from its values, and no sentence with is', () => {
		for (const text of ['Bram.name in names', 'me.target in others.filter("Guard") && wait(1)', 'Bram.hp < 3 || flee(Wolf)', 'if (me is near Well) { wait(1) }']) {
			assert.ok(grammar.matches(text), text);
		}
		for (const text of ['a.b is c', 'x.y(1) is not in z.w(2)', 'me.isHurt() is true && wait(1)', 'Bram.namein names']) {
			assert.equal(grammar.matches(text), false, text);
		}
	});

	it('reads a name or an unquoted word of up to 64 characters, and refuses a longer one', () => {
		const fits = 'a'.repeat(64);
		const tooLong = 'a'.repeat(65);
		assert.ok(grammar.matches(`let ${fits} = 1\nwait()`));
		assert.ok(grammar.matches(`follow(${fits})`));
		assert.equal(grammar.matches(`let ${tooLong} = 1\nwait()`), false);
		assert.equal(grammar.matches(`follow(${tooLong})`), false);
	});

	it('refuses an arg of the wrong kind and a bracket left open', () => {
		for (const text of ['offer(give=Gold9)', 'give(Gold, Bram, five)', 'say(Hello there)', 'say(Hello)', 'say(mood)', 'say(mood + "!")', 'loop { wait()', 'wander(until=some(items.filter("Salt").nearby())', 'say("Hi)']) {
			assert.equal(grammar.matches(text), false, text);
		}
	});

	it('refuses anything around the Arc: prose, a code fence, JSON', () => {
		for (const text of ['I will go. go_to(Well)', '```\ngo_to(Well)\n```', '{"steps":[{"verb":"go_to","target":"Well"}]}', 'go_to(Well) // to the well']) {
			assert.equal(grammar.matches(text), false, text);
		}
	});

	it('reads a tool called alone, its first value bare or each by name, and no tool inside an Arc', () => {
		for (const text of ['recall("Salt")', 'recall(query="Salt", k=3)', 'recall(k=2, query=Salt)', 'earshot()', 'ledger(wages)', 'ledger(account="debts")']) {
			assert.ok(grammar.matches(text), text);
		}
		for (const text of ['recall("Salt") && go_to(Well)', 'ledger(rent)', 'recall(topic="Salt")']) {
			assert.equal(grammar.matches(text), false, text);
		}
	});

	it('holds a choose to the game\'s fewest choices and its most', () => {
		const held = new Gbnf(replyGrammar(catalog(), {}, DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, { min: 3, max: 4 }));
		const choose = (n:number):string => `choose("hold") {\n${['wait()', 'go_to(Keep)', 'follow(Bram)', 'flee(Wolf)', 'say("Run")'].slice(0, n).map((step, i) => `\tc${i}: ${step}`).join('\n')}\n}`;
		assert.deepEqual([2, 3, 4, 5].map((n) => held.matches(choose(n))), [false, true, true, false]);
		const fewer = new Gbnf(replyGrammar(catalog(), {}, DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, { min: 3, max: 2 }));
		assert.deepEqual([1, 2, 3].map((n) => fewer.matches(choose(n))), [false, true, false], 'the most wins over the fewest');
		assert.throws(() => replyGrammar(catalog(), {}, DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, { min: 3, max: 0 }), /one choice or more/);
	});

	it('keeps a block\'s parts to that block, and a program a button runs as the root does', () => {
		const parts = new Gbnf(replyGrammar(new VerbRegistry().addAll(STOCK_VERB_DEFS).add('add_control', CONTROL_VERB_DEFS.add_control)));
		const help = 'add_control(ThingA) {\n\tslider(heat, min=0, max=10)\n\tbutton(Stoke) {\n\t\tsay("The fire roars.")\n\t}\n}';
		assert.ok(parts.matches(help));
		assert.ok(parts.matches('add_control(ThingA) { slider(heat, min=0, max=10) ; button(Stoke) { say("The fire roars.") } }'));
		assert.equal(parts.matches('slider(heat, min=0, max=10)'), false);
		assert.equal(parts.matches('add_control(ThingA) { go_to(Well) }'), false);
	});

	it('keeps a block inside a block\'s part to the parts its block lists, whatever verbs the game names alike', () => {
		const quests = new Gbnf(replyGrammar(new VerbRegistry().addAll(STOCK_VERB_DEFS).add('path', { args: { to: 'id' } }).add('step', { args: { to: 'id' } }).addAll(QUEST_VERB_DEFS)));
		const quest = (block:string):string => `quest(name=Rats, for=Player, text="Kill the rats") {\n${block}\n\tending(name=done, when=quest.done)\n}`;
		assert.ok(quests.matches(quest('\tany {\n\t\tpath("By the door") {\n\t\t\tstep("Find the key", me.has(Key))\n\t\t}\n\t\tpath("By the window") {\n\t\t\tstep("Climb", me.isInside(Cellar))\n\t\t}\n\t}')));
		assert.ok(quests.matches(quest('\tall {\n\t\tany {\n\t\t\tstep("a", me.has(Key))\n\t\t\tstep("b", me.has(Bar))\n\t\t}\n\t\tstep("c", me.isInside(Cellar))\n\t}')));
		assert.equal(quests.matches(quest('\tall {\n\t\tgo_to(Well)\n\t}')), false);
		assert.ok(quests.matches('path(to=Well) && step(Keep)'));
		assert.equal(quests.matches('step("a", me.has(Key))'), false);
	});

	it('writes only rules it names, each once, and the same text for the same catalog', () => {
		const text = replyGrammar(catalog(), TOOLS);
		const names = text.trim().split('\n').map((line) => line.slice(0, line.indexOf(' ::= ')));
		assert.equal(new Set(names).size, names.length);
		assert.equal(replyGrammar(catalog(), TOOLS), text);
		assert.ok(names.every((name) => /^[A-Za-z0-9-]+$/.test(name)));
	});

	it('gives verbs whose names differ only in their marks rules of their own', () => {
		const alike = new Gbnf(replyGrammar(new VerbRegistry().addAll({ set: { args: { goal_kind: { kind: 'string', names: ['a', 'b'] } } }, set_goal: { args: { kind: { kind: 'string', names: ['x', 'y'] } } } })));
		assert.deepEqual(['set(a)', 'set(x)', 'set_goal(x)', 'set_goal(a)'].map((text) => alike.matches(text)), [true, false, true, false]);
	});
});
