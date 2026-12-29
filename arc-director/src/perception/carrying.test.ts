import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { Inventory, ItemRow, ItemWords } from './carrying.js';
import type { SenseReading } from '../mind/SenseReading.js';
import { ArcFormat } from '../mind/mind-types.js';

/** Says a row with `rust` in its state is rusty, and calls one with `name` in its state by that. */
class Rust extends Feature<string> {
	public override itemWords(row:ItemRow):ItemWords | undefined {
		return { ...row.state?.rust ? { words: ['rusty'] } : {}, ...typeof row.state?.name === 'string' ? { name: row.state.name } : {} };
	}
}

/** Mira and Bram, who carry what `bags` says, the Rust feature wording their rows. */
async function pair(bags:{ readonly [id:string]:Inventory }) {
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: ['give', 'wait'] })
		.withWorld({ ...OPEN_WORLD, getInventory: (id) => bags[id] ?? {} })
		.addFeature(new Rust())
		.addCharacter('Mira', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.connect();
	const carrying = (who:string):string => String(director.senses.all.carrying(who, director.character(who)!.mind!)).split('\n')[0];
	return { director, carrying };
}

const sword = (id:string, rust = false):ItemRow => ({ id, type: 'Sword', ...rust ? { state: { rust: 0.8 } } : {} });

describe('InventoryFeature', () => {
	it('reads a row as its name, count, state words, note and help, a single copy by its type', async () => {
		const { carrying } = await pair({ Mira: { pockets: [{ id: 'b1', type: 'Bread', count: 3, note: 'worth 2 gold each' }, sword('s1', true)] } });
		assert.equal(carrying('Mira'), 'Pockets: Bread x3 (worth 2 gold each), Sword (rusty)');
	});

	it('reads rows of one list it cannot tell apart as one, and numbers the copies it can', async () => {
		const { carrying } = await pair({ Mira: { pockets: [{ id: 'b1', type: 'Bread', count: 9 }, { id: 'b2', type: 'Bread', count: 3 }, sword('s1'), sword('s2', true), sword('s3')] } });
		assert.equal(carrying('Mira'), 'Pockets: Bread x12, Sword x2, Sword2 (rusty)');
	});

	it('uses a feature\'s name for a copy, numbered on a clash', async () => {
		const named = (id:string):ItemRow => ({ id, type: 'HealingDraught', state: { name: 'HalfHealthPotion', rust: id === 'p2' ? 1 : 0 } });
		const { carrying } = await pair({ Mira: { pockets: [named('p1'), named('p2')] } });
		assert.equal(carrying('Mira'), 'Pockets: HalfHealthPotion, HalfHealthPotion2 (rusty)');
	});

	it('reads a copy the game names apart by that name, a feature\'s name over it, and finds it by that name or its type', async () => {
		const key = (id:string, name:string):ItemRow => ({ id, type: 'IronKey', name });
		const pockets = [key('k1', 'CryptKey'), key('k2', 'VaultKey'), { id: 'k3', type: 'IronKey', name: 'GateKey', state: { name: 'BentKey' } }];
		const { director, carrying } = await pair({ Mira: { pockets } });
		assert.equal(carrying('Mira'), 'Pockets: CryptKey, VaultKey, BentKey');
		const [mira, inventory] = [director.character('Mira')!, director.getInventory()!];
		assert.deepEqual(['VaultKey', 'IronKey'].map((word) => inventory.itemIn(mira, word, pockets)?.id), ['k2', 'k1']);
		assert.equal(inventory.countOf('Mira', 'IronKey'), 3);
	});

	it('resolves a numbered name to its copy, an old name too, and a name another holder\'s copy has to the type in the holder addressed', async () => {
		const bags = { Mira: { pockets: [sword('s1'), sword('s2', true)] }, Bram: { pockets: [sword('b1')] } };
		const { director, carrying } = await pair(bags);
		carrying('Mira');
		const [mira, inventory] = [director.character('Mira')!, director.getInventory()!];
		assert.equal(inventory.itemIn(mira, 'Sword2', bags.Mira.pockets)?.id, 's2');
		assert.equal(inventory.itemIn(mira, mira.mind!.persona.names.resolve('Sword2'), bags.Mira.pockets)?.id, 's2', 'as a step holds it, by id');
		assert.equal(inventory.itemIn(mira, 'Sword2', bags.Bram.pockets)?.id, 'b1', 'Bram has no Sword2: his sword');
		bags.Mira.pockets[1] = { ...bags.Mira.pockets[1], state: { name: 'OldSword' } };
		assert.equal(carrying('Mira'), 'Pockets: Sword, OldSword');
		assert.equal(inventory.itemIn(mira, 'Sword2', bags.Mira.pockets)?.id, 's2', 'the old name still reads');
	});

	it('shows a gamemaster its vantage\'s purse, and nothing it carries', async () => {
		const { director } = await pair({ Mira: { purse: 50, pockets: [sword('s1')] } });
		director.addGamemaster('Keeper', { vantage: 'Mira' });
		const keeper = director.gamemaster('Keeper')!;
		assert.equal(String(director.senses.all.carrying(undefined, keeper.mind!)), `Mira has 50${director.mindDefaults.currency ? ` ${director.mindDefaults.currency}` : ''}`);
	});

	it('shows what another carries in sight as the one looking reads it', async () => {
		const { director } = await pair({});
		director.withSight({ look: (id) => ({ self: { id, point: [0, 0] }, objects: id === 'Mira' ? [{ id: 'Bram', point: [1, 0], tags: ['character'], carrying: [sword('item90'), sword('item91', true)] }] : [] }) });
		const seen = String(director.senses.all.sight('Mira', director.character('Mira')!.mind!));
		assert.match(seen, /Bram \(carrying: Sword, Sword2 \(rusty\)\)/);
		assert.doesNotMatch(seen, /item9/);
	});

	it('shows a renamed mind no item id', async () => {
		const { director, carrying } = await pair({ Mira: { worn: { hand: sword('item77') }, pockets: [sword('item78', true)], held: ['item77'] } });
		director.character('Mira')!.mind!.persona.names.name('Mira', 'Wren', { character: true });
		assert.doesNotMatch(carrying('Mira'), /item7/);
	});

	it('gives each row as its holder reads it as news, its count too, and its purse, but what the game keeps quiet', async () => {
		const director = await new ArcDirector<string>()
			.withPriorityMindQueue({ mayThink: () => false })
			.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['wait'] })
			.withWorld({
				...OPEN_WORLD,
				getInventory: () => ({ purse: 15, pockets: [{ id: 'p1', type: 'BridgePass', count: 3 }, { id: 'a1', type: 'Arrow', count: 18, tags: ['ammo'] }] }),
				// An arrow shot is no news; the first arrow is.
				getItemNews: (row, shown) => (row.tags?.includes('ammo') ? row.type : shown),
			})
			.addCharacter('Mira', { mind: {} })
			.connect();
		const reading = director.senses.all.carrying('Mira', director.character('Mira')!.mind!) as SenseReading;
		assert.deepEqual(reading.news, ['BridgePass x3', 'Arrow', 'Purse: 15']);
		director.dispose();
	});
});
