import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { choicePrompt, decide, type Candidate, type ChoicePrompt } from './choice.js';
import { parseArcText } from '../arc/arc-parse.js';
import { aimArc, pickSlot } from '../arc/choose.js';
import { VerbRegistry, STOCK_VERB_DEFS } from '../arc/stock-verbs.js';
import { buildCatalog, dummyEntity } from '../expr/natives.js';
import { evaluate } from '../expr/eval.js';
import { SampleCache, type Catalog, type ExprEntity } from '../expr/expr-types.js';
import { mapValues, range } from '../utils/collections.js';
import type { LastChoice } from '../arc/run.js';

const VERBS = new VerbRegistry().addAll(STOCK_VERB_DEFS);

/** A foe or friend at `away`, with `hp` of 20 where given. */
function body(id:string, away:number, tags:string[], hp?:number):ExprEntity & { away:number } {
	return { ...dummyEntity(id, { tags, ...hp === undefined ? {} : { fields: { hp: { kind: 'number', value: hp }, maxHP: { kind: 'number', value: 20 } } } }), away };
}

/** Ash's view of `others`, each at its own distance. */
function viewOf(others:(ExprEntity & { away:number })[]):Catalog {
	const away = new Map(others.map((o) => [o.id, o.away]));
	return buildCatalog({ me: dummyEntity('Ash'), others, items: [], cache: new SampleCache(), distance: (a, b) => away.get(b.id) });
}

function promptOf(choices:{ [choice:string]:string }, catalog:Catalog, extra:{ limit?:number; goal?:string; last?:LastChoice; order?:(c:Candidate[])=>Candidate[] } = {}):ChoicePrompt {
	const prompt = choicePrompt({
		id: 'Ash', verb: '', catalog, verbs: VERBS, choices: mapValues(choices, (arc) => parseArcText(arc, VERBS)),
		limit: extra.limit, goal: extra.goal, last: extra.last, order: extra.order && ((place, candidates) => extra.order!(candidates)),
	});
	assert.ok(prompt);
	return prompt;
}

/** `decide` with each question kept, answered by `answer` from its keys. */
async function asked(prompt:ChoicePrompt, catalog:Catalog, answer:(keys:string[], n:number)=>string):Promise<{ picked:Awaited<ReturnType<typeof decide>>; questions:{ [key:string]:string }[] }> {
	const questions:{ [key:string]:string }[] = [];
	const picked = await decide(prompt, VERBS, catalog, undefined, async (criteria) => {
		questions.push(criteria);
		return answer(Object.keys(criteria), questions.length - 1);
	});
	return { picked, questions };
}

describe('choose with lists to pick from', () => {
	const foes = [body('Orc', 2, ['enemy'], 20), body('Goblin', 8, ['enemy'], 3), body('Troll', 3, ['enemy'], 15)];
	const friends = [body('Dawn', 1, ['ally'], 20), body('Wisp', 7, ['ally'], 4)];

	it('asks the choice first, one row each as written, then whom its list comes to, one row each', async () => {
		const catalog = viewOf([...foes, ...friends]);
		const prompt = promptOf({ flee: 'flee(others.filter("enemy"))', attack: 'follow(others.filter("enemy"))', heal: 'follow(others.filter("ally"))' }, catalog);
		assert.equal(prompt.criteria.attack, 'follow(target=others.filter("enemy")) — 3 to pick from: Goblin 3/20 hp (badly hurt, lowest), 8 away, ahead; Orc 20/20 hp, 2 away (nearest), ahead');
		const { picked, questions } = await asked(prompt, catalog, (keys, n) => (n === 0 ? 'attack' : 'Troll'));
		assert.deepEqual(Object.keys(questions[0]), ['flee', 'attack', 'heal']);
		assert.deepEqual(questions[1], {
			Goblin: 'follow(Goblin) — Goblin 3/20 hp (badly hurt, lowest), 8 away, ahead',
			Orc: 'follow(Orc) — Orc 20/20 hp, 2 away (nearest), ahead',
			Troll: 'follow(Troll) — Troll 15/20 hp, 3 away, ahead',
		});
		assert.deepEqual(picked, { name: 'attack', picks: { 'others.filter("enemy")': 'Troll' } });
	});

	it('asks nothing of a list of one, and asks a list written twice in a choice once', async () => {
		const catalog = viewOf(foes);
		const one = await asked(promptOf({ a: 'follow(others.filter("Goblin"))', b: 'wait()' }, catalog), catalog, () => 'a');
		assert.deepEqual([one.questions.length, one.picked], [1, { name: 'a', picks: {} }]);
		const twice = await asked(promptOf({ a: 'go_to(others.filter("enemy")) && follow(others.filter("enemy"))', b: 'wait()' }, catalog), catalog, (keys, n) => (n === 0 ? 'a' : keys.at(-1)!));
		assert.equal(twice.questions.length, 2);
		assert.deepEqual(aimArc(parseArcText('go_to(others.filter("enemy")) && follow(others.filter("enemy"))', VERBS), VERBS, twice.picked!.picks!).map((s) => s.args.target), ['Troll', 'Troll']);
	});

	it('shows a list in the library\'s order: the lowest in health, whom the goal names, the last pick, then the nearest', () => {
		const catalog = viewOf([...foes, body('Warlord', 30, ['enemy'], 20), body('Imp', 12, ['enemy'], 20)]);
		const last:LastChoice = { name: 'attack', picks: { 'others.filter("enemy")': 'Imp' }, result: { status: 'ok' } };
		const { shown } = promptOf({ attack: 'follow(others.filter("enemy"))', rest: 'wait()' }, catalog, { goal: 'Kill the Warlord', last });
		assert.deepEqual(shown.attack.lists[0].shortlist.map((c) => c.entity.id), ['Goblin', 'Warlord', 'Imp', 'Orc', 'Troll']);
	});

	it('cuts a list to the limit after the game\'s order, which keeps the library\'s on a tie', () => {
		const catalog = viewOf(foes);
		const byName = (cs:Candidate[]):Candidate[] => [...cs].sort((a, b) => (a.entity.id === 'Troll' ? -1 : b.entity.id === 'Troll' ? 1 : 0));
		const { shown } = promptOf({ attack: 'follow(others.filter("enemy"))', rest: 'wait()' }, catalog, { limit: 2, order: byName });
		assert.deepEqual(shown.attack.lists[0].shortlist.map((c) => c.entity.id), ['Troll', 'Goblin']);
		assert.equal(shown.attack.lists[0].size, 3);
	});

	it('never shows more rows than the limit, of 200 to pick from', async () => {
		const many = range(200).map((i) => body(`Orc${i}`, i + 1, ['enemy'], 20 - (i % 7)));
		const catalog = viewOf(many);
		const prompt = promptOf({ attack: 'follow(others.filter("enemy"))', flee: 'flee(others.filter("enemy"))' }, catalog, { limit: 8 });
		assert.match(prompt.criteria.attack, /200 to pick from/);
		const { questions } = await asked(prompt, catalog, (keys, n) => (n === 0 ? 'attack' : keys[3]));
		assert.equal(Object.keys(questions[1]).length, 8);
	});

	it('reads a bare name as one thing while one has exactly that name, else as what it is a tag of', async () => {
		const catalog = viewOf([body('Wolf', 9, ['wolf']), body('Wolf2', 4, ['wolf']), body('Wolf3', 6, ['wolf'])]);
		assert.deepEqual(promptOf({ a: 'follow(Wolf)', b: 'wait()' }, catalog).shown.a.lists, [], 'Wolf is the one called Wolf');
		const tagged = viewOf([body('Wolf2', 4, ['wolf']), body('Wolf3', 6, ['wolf'])]);
		const prompt = promptOf({ a: 'follow(Wolf)', b: 'wait()' }, tagged);
		assert.deepEqual(prompt.shown.a.lists[0].shortlist.map((c) => c.entity.id), ['Wolf2', 'Wolf3']);
		assert.equal(pickSlot(VERBS.get('say'), 'to', 'Wolf'), undefined, 'an arg that takes several is no list to pick from');
	});

	it('reads the list a pick marks up to its count, whatever its quotes hold', () => {
		const slot = (value:string):string | undefined => pickSlot(VERBS.get('follow'), 'target', value)?.list;
		assert.equal(slot('pick(others.filter("a,b"), 2)'), 'others.filter("a,b")');
		assert.equal(slot('pick(others.filter("😀 guard"), 2)'), 'others.filter("😀 guard")');
		assert.equal(slot('pick(others.filter("Gu\\"ard,x"), 2)'), 'others.filter("Gu\\"ard,x")');
	});

	it('means everyone in an arg that takes several, and one where the list is marked, or as many as it says', async () => {
		const catalog = viewOf(friends);
		const all = await asked(promptOf({ rally: 'say("To me!", to=others.filter("ally"))', rest: 'wait()' }, catalog), catalog, () => 'rally');
		assert.deepEqual([all.questions.length, all.picked], [1, { name: 'rally', picks: {} }]);
		const one = await asked(promptOf({ greet: 'say("Hello", to=pick(others.filter("ally")))', rest: 'wait()' }, catalog), catalog, (keys) => (keys.includes('greet') ? 'greet' : 'Wisp'));
		assert.deepEqual(one.picked, { name: 'greet', picks: { 'others.filter("ally")': 'Wisp' } });
		const crowd = viewOf([...friends, body('Moss', 3, ['ally'])]);
		const two = await asked(promptOf({ greet: 'say("Hello", to=pick(others.filter("ally"), 2))', rest: 'wait()' }, crowd), crowd, (keys, n) => (n === 0 ? 'greet' : keys.at(-1)!));
		assert.equal(two.questions.length, 3);
		assert.deepEqual(two.picked!.picks, { 'others.filter("ally")': ['Moss', 'Dawn'] });
	});

	it('reads a marked list anywhere else as its nearest, or as many nearest as it says', () => {
		const catalog = viewOf(foes);
		assert.equal((evaluate('pick(others.filter("enemy"))', catalog).value as { value:ExprEntity }).value.id, 'Orc');
		assert.deepEqual((evaluate('pick(others.filter("enemy"), 2)', catalog).value as { value:{ value:ExprEntity }[] }).value.map((v) => v.value.id), ['Orc', 'Troll']);
	});

	it('leaves out a choice whose first step has no one to pick from', () => {
		const catalog = viewOf(friends);
		assert.deepEqual(Object.keys(promptOf({ attack: 'follow(others.filter("enemy"))', rest: 'wait()' }, catalog).criteria), ['rest']);
	});
});
