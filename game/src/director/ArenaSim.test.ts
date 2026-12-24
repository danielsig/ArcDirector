import assert from 'node:assert/strict';
import { after, before, describe, it, type TestContext } from 'node:test';
import { ArcDirector, showNamingText, type MadeItem, type ModelProvider } from 'arc-director';
import { forgetMadeDefs, ITEM_DEFS, makeDefLike } from '../items/defs';
import { ArenaSim } from './ArenaSim';

/** Every director's models a fake whose every thought is one blow at the nearest foe. */
function fakeModels(t:TestContext):void {
	const addProvider = ArcDirector.prototype.addProvider;
	t.mock.method(ArcDirector.prototype, 'addProvider', function(this:ArcDirector, provider:ModelProvider) {
		return provider.name === 'fake'
			? addProvider.call(this, provider)
			: this.addFake({ models: { main: { id: 'fake' }, local: { id: 'fake' } }, chat: () => ({ content: '{"steps":[{"verb":"attack"}]}', toolCalls: [] }) });
	});
}

/** Red's sword, as an `item` step giving it no effects makes it. */
const SWORD:MadeItem = { name: 'IronSword', behavior: { effects: {} } };

/** A run of the arena at `seed`: every blow as its striker heard how it went, and the measures true as it ends. */
async function fight(seed:number):Promise<{ blows:string[]; won:string[] }> {
	const sim = new ArenaSim();
	const stage = await sim.stage('arena', SWORD, seed);
	const blows:string[] = [];
	stage.director.onStep((call, result) => blows.push(`${call.body.id} ${result.verb}: ${showNamingText(result.reason ?? '')}`));
	await stage.play(sim.templates.arena!.seconds);
	const won = Object.entries(sim.templates.arena!.measures).filter(([, { as, watch }]) => {
		const { value } = stage.director.evaluate(as, watch);
		return value.kind === 'bool' && value.value;
	}).map(([name]) => name);
	stage.dispose?.();
	return { blows, won };
}

describe('ArenaSim', () => {
	// A page's address, as the game reads it: none.
	before(() => Object.assign(globalThis, { window: { location: { search: '', pathname: '/' } } }));
	after(() => Reflect.deleteProperty(globalThis, 'window'));

	it('plays the same fight for the same seed, and reads who won as the winner sees it', async (t) => {
		fakeModels(t);
		const first = await fight(7);
		assert.deepEqual(await fight(7), first);
		assert.ok(first.blows.length > 4, first.blows.join('; '));
		assert.equal(first.won.length, 1, 'one of them wins');
	});

	it('makes a trial\'s item apart from the game\'s of the same name, and from another trial\'s', async (t) => {
		fakeModels(t);
		makeDefLike('iron_sword', 'FlameSword');
		const before = { ...ITEM_DEFS };
		const sim = new ArenaSim(['iron_sword', 'shaman_staff', 'short_bow']);
		const stage = (like:string) => sim.stage('arena', { name: 'FlameSword', like, behavior: { effects: {} } } satisfies MadeItem, 1);
		const [staff, bow] = [await stage('ShamanStaff'), await stage('ShortBow')];
		const likes = ():(string | undefined)[] => Object.values(ITEM_DEFS).filter((def) => def.name === 'Flame sword').map((def) => def.like);
		assert.equal(ITEM_DEFS.flame_sword, before.flame_sword);
		assert.deepEqual(likes(), ['iron_sword', 'shaman_staff', 'short_bow']);
		staff.dispose?.();
		assert.deepEqual(likes(), ['iron_sword', 'short_bow'], 'the other trial keeps its own');
		bow.dispose?.();
		assert.deepEqual(ITEM_DEFS, before);
		forgetMadeDefs();
	});
});
