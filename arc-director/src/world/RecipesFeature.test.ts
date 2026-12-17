import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { showNamingText } from '../character/text-with-ids.js';
import type { Requirement } from '../director/director-types.js';
import { dummyEntity } from '../expr/natives.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { Making, Recipe } from './RecipesFeature.js';
import type { HostWorld, Vec } from './world-types.js';
import { range } from '../utils/collections.js';

type Ctx = { id:string };

/** What each holder carries, by item and count. */
type Bags = { [holder:string]:{ [item:string]:number } };

/** The items there are. */
const ITEMS = new Set(['Iron', 'IronOre', 'Wood', 'IronSword', 'Hammer', 'Bread', 'Flour']);

const SWORD:{ readonly [item:string]:Recipe } = { IronSword: { from: { Iron: 2, Wood: 1 }, at: 'Anvil', seconds: 5 } };

function flush():Promise<void> {
	return new Promise((resolve) => {
		setImmediate(resolve);
	});
}

/**
 * A smithy on a line: Mira at 0, an Anvil at 10 and another at 30, things she carries as `bags` holds them, and a move
 * that takes her straight where she is steered. The gamemaster builds where `isBuilding`.
 */
async function smithy(recipes:{ readonly [item:string]:Recipe }, bags:Bags, { rules = [], isBuilding = false } = {} as { rules?:readonly Requirement[]; isBuilding?:boolean }) {
	const points = new Map<string, Vec>([['Mira', [0, 0]], ['Anvil1', [10, 0]], ['Anvil2', [30, 0]]]);
	const add = (holder:string, thing:string, count:number):void => {
		const bag = bags[holder] ??= {};
		bag[thing] = (bag[thing] ?? 0) + count;
		if (!bag[thing]) {
			delete bag[thing];
		}
	};
	const world:HostWorld<string> = {
		...OPEN_WORLD,
		find: (id) => (points.has(id) || id === 'Gamemaster' ? id : undefined),
		isItem: (name) => ITEMS.has(name),
		geometry: { axes: OPEN_WORLD.geometry!.axes, getPose: (id) => (points.has(id) ? { point: points.get(id)! } : undefined) },
		routes: { ...OPEN_WORLD.routes!, steerToward: (id, to) => (points.set(id, to), true) },
		transfers: {
			validateTransfer: ({ thing, from, quantity = 1 }) => (from === undefined ? (ITEMS.has(thing) ? undefined : `no ${thing}`) : (bags[from]?.[thing] ?? 0) >= quantity ? undefined : `${from} has no ${thing}`),
			transfer: ({ thing, from, to, quantity = 1 }) => {
				if (from !== undefined) {
					add(from, thing, -quantity);
				}
				if (to) {
					add(to, thing, quantity);
				}
				return () => undefined;
			},
		},
	};
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text' })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withRecipes(recipes)
		.withRequirements(rules)
		.if(isBuilding, (d) => d.withWorldbuilding({}))
		.withDefaultKit({ verbs: ['make', 'use', 'wait'] })
		.withWorld(world)
		.withContext((id) => ({ id }))
		.withKernels((ctx) => ({
			me: dummyEntity(ctx.id, { tags: ['character'] }),
			others: [],
			items: ['Anvil1', 'Anvil2'].map((id) => dummyEntity(id, { tags: ['Anvil'] })),
			inventory: (who) => Object.keys(bags[who.id] ?? {}).map((item) => dummyEntity(item, { tags: ['item'] })),
		}))
		.withInventory((ctx) => ({ pockets: Object.entries(bags[ctx.id] ?? {}).map(([item, count]) => ({ id: item, type: item, count })) }))
		.addCharacter('Mira', { mind: {} })
		.addGamemaster('Gamemaster')
		.connect();
	/** `text` run as `who`'s steps, the game ticking half a second at a time for at most `seconds`. */
	const run = async (who:string, text:string, seconds = 30):Promise<ArcResult> => {
		const runner = director.character(who) ?? director.gamemaster(who)!;
		let result:ArcResult | undefined;
		void runner.enact(parseArcText(text, runner.activeVerbs())).then((done) => (result = done));
		for (let t = 0; t < seconds && !result; t += 0.5) {
			await flush();
			director.tick(0.5);
		}
		await flush();
		return result ?? { status: 'stopped', verb: 'none' };
	};
	return { director, points, run };
}

const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');

describe('RecipesFeature', () => {
	it('walks to the nearest thing its at names, spends the inputs and gives the product, in one deal', async () => {
		const bags:Bags = { Mira: { Iron: 5, Wood: 1 } };
		const { points, run } = await smithy(SWORD, bags);
		const made = await run('Mira', 'make(IronSword)');
		assert.equal(made.status, 'ok', reason(made));
		assert.equal(reason(made), 'made 1 IronSword');
		assert.deepEqual(bags.Mira, { Iron: 3, IronSword: 1 });
		assert.ok(points.get('Mira')![0] <= 10, 'went to the nearer Anvil');
	});

	it('makes enough makings for a quantity, each giving its makes', async () => {
		const bags:Bags = { Mira: { Wood: 3 } };
		const { run } = await smithy({ Bread: { from: { Wood: 1 }, makes: 2 } }, bags);
		assert.equal(reason(await run('Mira', 'make(Bread, quantity=3)')), 'made 4 Bread');
		assert.deepEqual(bags.Mira, { Wood: 1, Bread: 4 });
	});

	it('changes nothing when a making is stopped while it takes its seconds', async () => {
		const bags:Bags = { Mira: { Iron: 2, Wood: 1 } };
		const { run } = await smithy({ IronSword: { from: { Iron: 2, Wood: 1 }, seconds: 5 } }, bags);
		const stopped = await run('Mira', 'make(IronSword, within=3)');
		assert.equal(reason(stopped), 'not done after 3s');
		assert.deepEqual(bags.Mira, { Iron: 2, Wood: 1 });
		assert.equal((await run('Mira', 'make(IronSword, within=6)')).status, 'ok');
	});

	it('refuses, before setting off, what is short and an at it knows nothing of, saying what is missing', async () => {
		const { points, run } = await smithy({ ...SWORD, Iron: { from: { IronOre: 2 }, at: 'Smelter' } }, { Mira: { Iron: 1, IronOre: 2 } });
		assert.equal(reason(await run('Mira', 'make(IronSword)')), 'needs 2 Iron, has 1; needs 1 Wood, has 0');
		assert.equal(reason(await run('Mira', 'make(Iron)')), 'no Smelter near');
		assert.equal(reason(await run('Mira', 'make(Flour)')), 'no recipe makes Flour');
		assert.deepEqual(points.get('Mira'), [0, 0]);
	});

	it('makes by the use of an input on what it is made at, there and once, and refuses where two recipes fit', async () => {
		const bags:Bags = { Mira: { Iron: 4, Wood: 2 } };
		const { points, run } = await smithy(SWORD, bags);
		const made = await run('Mira', 'use(Iron, target=Anvil2)');
		assert.equal(reason(made), 'made 1 IronSword');
		assert.deepEqual([bags.Mira, points.get('Mira')![0] > 10], [{ Iron: 2, Wood: 1, IronSword: 1 }, true]);
		const two = await smithy({ ...SWORD, Nails: { from: { Iron: 1 }, at: 'Anvil' } }, { Mira: { Iron: 4, Wood: 1 } });
		assert.equal(reason(await two.run('Mira', 'use(Iron, target=Anvil1)')), 'Iron makes IronSword or Nails at Anvil1: make the one you want');
		assert.equal((await two.run('Mira', 'use(Wood)')).status, 'ok', 'used on nothing a recipe is made at, the game uses it');
	});

	it('hands a recipe\'s own make the making, which settles it as the game does it, or refuses it', async () => {
		const seen:Omit<Making, 'settle'>[] = [];
		let isCold = true;
		const make = ({ settle, ...making }:Making) => (seen.push(making), isCold ? { ok: false, reason: 'the forge is cold' } : settle());
		const bags:Bags = { Mira: { Iron: 2, Wood: 1 } };
		const { run } = await smithy({ IronSword: { ...SWORD.IronSword, make } }, bags);
		assert.equal(reason(await run('Mira', 'make(IronSword)')), 'the forge is cold');
		assert.deepEqual(bags.Mira, { Iron: 2, Wood: 1 });
		isCold = false;
		assert.equal(reason(await run('Mira', 'make(IronSword)')), 'made 1 IronSword');
		assert.deepEqual([bags.Mira, seen.at(-1)], [{ IronSword: 1 }, { maker: 'Mira', at: 'Anvil1', item: 'IronSword', count: 1, spent: { Iron: 2, Wood: 1 } }]);
	});

	it('leaves tools to the requirements on make', async () => {
		const rules = [{ verb: 'make', item: 'IronSword', condition: 'isCarrying(me, "Hammer")', reason: 'needs a Hammer' }];
		const bags:Bags = { Mira: { Iron: 2, Wood: 1 } };
		const { run } = await smithy(SWORD, bags, { rules });
		assert.equal(reason(await run('Mira', 'make(IronSword)')), 'needs a Hammer');
		bags.Mira.Hammer = 1;
		assert.equal((await run('Mira', 'make(IronSword)')).status, 'ok');
	});

	it('shows a mind with make what it carries an input of and what needs none, twelve at most', async () => {
		const many = Object.fromEntries(range(14).map((i) => [`Thing${i}`, { from: { [`Part${i}`]: 1 } }]));
		const { director } = await smithy({ ...SWORD, Whistle: {}, ...many }, { Mira: { Wood: 1, Part0: 1 } });
		const sectionOf = (id:string):string | undefined => director.getRecipes()!.promptPart(director.character(id)!.mind!)?.section;
		assert.equal(sectionOf('Mira'), 'You can make: IronSword (2 Iron, 1 Wood, at an Anvil); Whistle; Thing0 (1 Part0).');
		const { director: stocked } = await smithy(many, { Mira: Object.fromEntries(range(14).map((i) => [`Part${i}`, 1])) });
		assert.equal(stocked.getRecipes()!.promptPart(stocked.character('Mira')!.mind!)?.section?.split('; ').length, 12);
		const { director: empty } = await smithy(SWORD, { Mira: {} });
		assert.equal(empty.getRecipes()!.promptPart(empty.character('Mira')!.mind!), undefined, 'none it carries an input of');
		const gamemaster = director.gamemaster('Gamemaster')!.mind!;
		assert.equal(director.getRecipes()!.promptPart(gamemaster), undefined, 'a kit with no make reads none');
	});
});

describe('the gamemaster\'s recipe', () => {
	const IRON = 'recipe(Iron, from={"IronOre":2}, at=Anvil)';

	it('sets a recipe a character then makes by, journaled and made again on load', async () => {
		const first = await smithy({}, { Mira: { IronOre: 2 } }, { isBuilding: true });
		const set = await first.run('Gamemaster', IRON);
		assert.equal(set.status, 'ok', reason(set));
		assert.deepEqual(first.director.getWorldbuilding()!.journal.map((step) => step.verb), ['recipe']);
		const bags:Bags = { Mira: { IronOre: 2 } };
		const second = await smithy({}, bags, { isBuilding: true });
		second.director.load(JSON.parse(JSON.stringify(first.director.toJSON())));
		assert.deepEqual(second.director.getRecipes()!.getRecipe('Iron'), { from: { IronOre: 2 }, at: 'Anvil' });
		assert.equal((await second.run('Mira', 'make(Iron)')).status, 'ok');
		assert.deepEqual(bags.Mira, { Iron: 1 });
	});

	it('takes a recipe back when a step chained to it fails, and refuses one of an item there is not', async () => {
		const { director, run } = await smithy({ Iron: { from: { IronOre: 3 } } }, {}, { isBuilding: true });
		const failed = await run('Gamemaster', `${IRON} && recipe(Moonblade, from={"Iron":1})`);
		assert.equal(reason(failed), 'there is no item Moonblade; what the steps chained to it with && made was taken back');
		assert.deepEqual(director.getRecipes()!.getRecipe('Iron'), { from: { IronOre: 3 } });
		assert.deepEqual(director.getWorldbuilding()!.journal, []);
	});

	it('is refused to a runner whose kit leaves it out, and set by one whose kit lists it with no world-building', async () => {
		const { director } = await smithy({}, {});
		const made = await director.character('Mira')!.enact(parseArcText(IRON, director.verbs));
		assert.equal(reason(made), "verb 'recipe' is not available");
		assert.equal((await director.gamemaster('Gamemaster')!.enact(parseArcText(IRON, director.verbs))).status, 'ok');
		assert.deepEqual(director.getRecipes()!.getRecipe('Iron'), { from: { IronOre: 2 }, at: 'Anvil' });
	});
});
