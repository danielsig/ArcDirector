import { Character } from '../character/Character.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { showNamingText } from '../character/text-with-ids.js';
import { dummyEntity } from '../expr/natives.js';
import { internalsOf } from '../internals.js';
import type { Inventory, ItemRow } from '../perception/carrying.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { sleep } from '../turn.js';
import { checkDeal, pay } from './deal.js';
import { isSameState } from './item-state.js';
import type { ItemBehavior, ItemKinds } from './ItemBehaviorsFeature.js';
import { TransferKind, type HostWorld } from './world-types.js';
import { round } from '../utils/numbers.js';
import { ArcRunner } from '../character/arc-runner.js';
import { Feature } from '../director/Feature.js';
import { ArcFormat } from '../mind/mind-types.js';

const SCROLL:ItemBehavior = { effects: { 'use.item': { arc: 'cast(Fireball, at=target)' } } };

/** What each holder carries in its pockets, row by row, `held` the ids in its hands. */
type Bags = { [holder:string]:ItemRow[] };

/** A row of `count` of `type`, with an id of its own. */
let serial = 0;
function row(type:string, count = 1, state?:ItemRow['state']):ItemRow {
	return { id: `item${++serial}`, type, count, ...state ? { state } : {} };
}

/**
 * `bags` as a world's transfers move them, stacking rows of one type and state, and its item state set as a game keeps
 * it: an item's id is found as its holder, and anyone may see what anyone carries.
 */
function bagWorld(bags:Bags):HostWorld<string> {
	const put = (holder:string, moved:ItemRow):void => {
		const bag = bags[holder] ??= [];
		const stack = bag.find((one) => one.type === moved.type && isSameState(one.state, moved.state));
		if (stack) {
			stack.count = (stack.count ?? 1) + (moved.count ?? 1);
		}
		else {
			bag.push(moved);
		}
	};
	/** `quantity` of what `move` names off `holder`'s rows: the row itself where that is all of it. */
	const take = (holder:string, thing:string, itemID:string | undefined, quantity:number):ItemRow | undefined => {
		const bag = bags[holder] ?? [];
		const from = bag.find((one) => one.id === itemID) ?? bag.find((one) => one.type === thing);
		if (!from || (from.count ?? 1) < quantity) {
			return undefined;
		}
		if ((from.count ?? 1) === quantity) {
			bag.splice(bag.indexOf(from), 1);
			return from;
		}
		from.count = (from.count ?? 1) - quantity;
		return { ...from, id: `item${++serial}`, count: quantity };
	};
	return {
		...OPEN_WORLD,
		find: (id) => Object.keys(bags).find((holder) => bags[holder].some((one) => one.id === id)) ?? id,
		transfers: {
			canSeeInventoryOf: () => true,
			validateTransfer: ({ thing, itemID, from, quantity = 1 }) => (from === undefined || (bags[from] ?? []).some((one) => (one.id === itemID || one.type === thing) && (one.count ?? 1) >= quantity) ? undefined : `${from} has no ${thing}`),
			transfer: ({ thing, itemID, state, from, to, quantity = 1 }) => {
				const moved = from === undefined ? { id: `item${++serial}`, type: thing, count: quantity, ...state ? { state } : {} } : take(from, thing, itemID, quantity)!;
				if (to) {
					put(to, moved);
				}
				return () => undefined;
			},
		},
		setItemState: (holder, itemID, to) => {
			const changed = take(holder, '', itemID, 1);
			if (!changed) {
				return { ok: false, reason: `${holder} has no ${itemID}` };
			}
			const state = Object.keys(to).length > 0 ? { state: to } : {};
			const copy = { id: changed.id, type: changed.type, count: 1, ...state };
			(bags[holder] ??= []).push(copy);
			return { ok: true, itemID: copy.id };
		},
	};
}

/**
 * Mira and Bram, who carry what `inventories` says, or what `bags` holds as transfers move it, items that do what
 * `behaviors` says, a log of what they do, and, with `kinds` to make new item kinds by, the gamemaster's world-building.
 */
async function hall(behaviors:{ readonly [type:string]:ItemBehavior }, inventories:{ readonly [id:string]:Inventory } = {}, bags?:Bags, kinds?:ItemKinds) {
	const log:string[] = [];
	const done = (verb:string, line:string):ArcResult => {
		log.push(line);
		return { status: 'ok', verb };
	};
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster()
			.add('cast', { args: { spell: 'string', at: 'id?' }, help: 'casts a spell', runner: Character, handler: (call) => done('cast', `${call.runner.id} casts ${call.args.spell} at ${call.args.at}`) })
			.add('hurt', { args: { who: 'id', amount: 'number' }, help: 'hurts someone', handler: (call) => done('hurt', `${call.args.who} hurt ${call.args.amount}`) })
			.add('hex', { args: { target: 'id' }, help: 'hexes someone', runner: Character, handler: (call) => done('hex', `${call.runner.id} hexes ${call.args.target}`) })
			.addAlias('rehex', { args: { target: 'id' }, help: 'hexes someone again', arc: 'hex({target})' }))
		.withItemBehaviors(behaviors, kinds)
		.if(kinds, (d) => d.withWorldbuilding({}))
		.withDefaultKit({ verbs: ['use', 'hex', 'drop', 'give', 'offer', 'go_to', 'wait'] })
		.withWorld({
			...bags ? bagWorld(bags) : OPEN_WORLD,
			useItem: (character, item) => (log.push(`${character} uses ${item}`), { ok: true }),
			getInventory: (id) => (bags ? { pockets: bags[id] ?? [], held: inventories[id]?.held } : inventories[id] ?? {}),
		})
		.addCharacter('Mira', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.addGamemaster('Gamemaster')
		.connect();
	/** `text` run as `who`'s steps, its names read in its own mind's book, and what effects it set off run too. */
	const run = async (who:string, text:string):Promise<ArcResult> => {
		const runner = director.character(who) ?? director.gamemaster(who)!;
		const book = runner.mind?.persona.names;
		const result = await runner.enact(parseArcText(text.replace(/\b[A-Z]\w*\b/g, (word) => book?.resolve(word) ?? word), runner.activeVerbs()));
		await sleep(0);
		return result;
	};
	/** What `who` reads it carries. */
	const carrying = (who:string):string => String(director.senses.all.carrying(who, director.character(who)!.mind!));
	return { director, log, run, carrying };
}

/** Of item ids `type`, as rows of `id` (none for none). */
const pocketsOf = (types:readonly string[]):ItemRow[] => types.map((type) => ({ id: type, type }));

/** A potion of two sips. */
const DRAUGHT:{ readonly [type:string]:ItemBehavior } = { HealingDraught: { effects: { 'use.item': { arc: 'cast(Heal, at=target)', consumes: 0.5 } }, help: 'drink to heal' } };
const NOTHING_ELSE = 'Nothing else: what is not listed, you do not have.';

describe('ItemBehaviorsFeature', () => {
	it('runs a use.item effect as the holder\'s steps in place of the host\'s useItem, whatever its kit', async () => {
		const { log, run } = await hall({ FireballScroll: SCROLL }, { Mira: { pockets: pocketsOf(['FireballScroll', 'Bread']) } });
		assert.equal((await run('Mira', 'use(FireballScroll, target=me)')).status, 'ok');
		assert.equal((await run('Mira', 'use(Bread)')).status, 'ok');
		assert.deepEqual(log, ['Mira casts Fireball at Mira', 'Mira uses Bread']);
	});

	it('leaves use to the host for an item its user does not carry', async () => {
		const { log, run } = await hall({ FireballScroll: SCROLL });
		await run('Mira', 'use(FireballScroll)');
		assert.deepEqual(log, ['Mira uses FireballScroll']);
	});

	it('leaves to the host an effect\'s use of its own item, then takes what the effect consumes', async () => {
		const draught = row('ManaDraught');
		const bags:Bags = { Mira: [draught] };
		const { log, run, carrying } = await hall({ ManaDraught: { effects: { 'use.item': { arc: 'use(item)', consumes: 0.5 } } } }, {}, bags);
		assert.equal((await run('Mira', 'use(ManaDraught)')).status, 'ok');
		assert.deepEqual(log, [`Mira uses ${draught.id}`]);
		assert.match(String(carrying('Mira')), /ManaDraught \(half left/);
	});

	it('runs a receive effect as its new holder, by any verb, until it ran its times', async () => {
		const { log, run } = await hall({ PlagueCoin: { effects: { receive: { arc: 'hurt(me, 1)', times: 3 } } } });
		for (const to of ['Bram', 'Mira', 'Bram', 'Mira']) {
			await run('Gamemaster', `transfer(from=Gamemaster, to=${to}, give={"PlagueCoin": 2})`);
		}
		assert.deepEqual(log, ['Bram hurt 1', 'Mira hurt 1', 'Bram hurt 1']);
	});

	it('fires a bare verb for each type in hand in held order, once a type, never for a pack item or one the step names', async () => {
		const staff = { id: 'staff1', type: 'CursedStaff' };
		const { log, run } = await hall({
			CursedStaff: { effects: { hex: { arc: 'hurt(me, 3)' } } },
			EmberRing: { effects: { hex: { arc: 'cast(Ember, at=target)' } } },
			Amulet: { effects: { hex: { arc: 'cast(Ward, at=me)' } } },
		}, {
			Mira: { worn: { left: staff, right: { id: 'ring1', type: 'EmberRing' }, belt: { id: 'staff2', type: 'CursedStaff' } }, held: ['staff1', 'ring1', 'staff2'], pockets: pocketsOf(['Amulet']) },
			Bram: { worn: { left: { id: 'EmberRing', type: 'EmberRing' } }, held: ['EmberRing'] },
		});
		await run('Mira', 'hex(Bram)');
		assert.deepEqual(log, ['Mira hexes Bram', 'Mira hurt 3', 'Mira casts Ember at Bram']);
		log.length = 0;
		await run('Bram', 'hex(EmberRing)');
		assert.deepEqual(log, ['Bram hexes EmberRing']);
	});

	it('fires nothing for the steps of an effect, nor for those of an alias among them', async () => {
		for (const arc of ['hex(target)', 'rehex(target)']) {
			const { log, run } = await hall({ EchoWand: { effects: { hex: { arc } } } }, { Mira: { worn: { hand: { id: 'EchoWand', type: 'EchoWand' } }, held: ['EchoWand'] } });
			await run('Mira', 'hex(Bram)');
			await sleep(0);
			assert.deepEqual(log, ['Mira hexes Bram', 'Mira hexes Bram'], arc);
		}
	});

	it('shows each item\'s help line in its holder\'s carrying list, made from its effects where it gives none', async () => {
		const { carrying } = await hall({
			FireballScroll: SCROLL,
			CursedStaff: { effects: { hex: { arc: 'hurt(me, 3)' } } },
			Axe: { effects: {}, help: 'use on a Tree: fells it' },
		}, { Mira: { worn: { 'hands.right.held': { id: 'CursedStaff', type: 'CursedStaff' } }, pockets: [...pocketsOf(['FireballScroll', 'Axe']), { id: 'Bread', type: 'Bread', count: 2, note: 'food' }] } });
		assert.equal(carrying('Mira'), [
			'hands.right.held: CursedStaff (hex with it: hurts you)',
			'Pockets: FireballScroll (use on a target: casts Fireball), Axe (use on a Tree: fells it), Bread x2 (food)',
			NOTHING_ELSE,
		].join('\n'));
	});

	it('refuses a trigger or an effect step that names no verb or arg there is, a value named at, and a verb named receive', async () => {
		const director = new ArcDirector().withVerbs((v) => v.addStock());
		assert.throws(() => director.withItemBehaviors({ Rune: { effects: { zap: { arc: 'wait()' } } } }), /Rune's zap effect: no verb 'zap'/);
		assert.throws(() => director.withItemBehaviors({ Rune: { effects: { 'use.blade': { arc: 'wait()' } } } }), /use has no arg 'blade'/);
		assert.throws(() => director.withItemBehaviors({ Rune: { effects: { 'use.item': { arc: 'boom()' } } } }), /Rune's use.item effect: .*boom/);
		assert.throws(() => director.withItemBehaviors({ Rune: { state: { at: 0 }, effects: {} } }), /'at' is the copy's stamp/);
		director.withVerbs((v) => v.add('receive', { args: {} }));
		assert.throws(() => director.withItemBehaviors({}), /no verb may be called 'receive'/);
	});

	it('saves only how often each effect ran, so times holds across a load', async () => {
		const coin = { PlagueCoin: { effects: { receive: { arc: 'hurt(me, 1)', times: 3 } } } };
		const first = await hall(coin);
		await first.run('Gamemaster', 'transfer(from=Gamemaster, to=Bram, give={"PlagueCoin": 1})');
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		assert.deepEqual(saved.features.itemBehaviors ?? saved.itemBehaviors, { runs: { PlagueCoin: { receive: 1 } } });
		const second = await hall(coin);
		second.director.load(saved);
		for (const to of ['Bram', 'Mira', 'Bram']) {
			await second.run('Gamemaster', `transfer(from=Gamemaster, to=${to}, give={"PlagueCoin": 1})`);
		}
		assert.deepEqual(second.log, ['Bram hurt 1', 'Mira hurt 1']);
	});

	it('lowers remaining by what an effect consumes, and consumes a copy at 0 by its id', async () => {
		const bags:Bags = { Mira: [row('HealingDraught')] };
		const { log, run, carrying } = await hall(DRAUGHT, {}, bags);
		await run('Mira', 'use(HealingDraught, target=me)');
		assert.equal(carrying('Mira'), `Pockets: HealingDraught (half left; drink to heal)\n${NOTHING_ELSE}`);
		await run('Mira', 'use(HealingDraught, target=me)');
		assert.deepEqual(log, ['Mira casts Heal at Mira', 'Mira casts Heal at Mira']);
		assert.deepEqual(bags.Mira, []);
		assert.equal(carrying('Mira'), 'You carry nothing.');
	});

	it('changes one copy of a stack with an effect, numbering the copies its holder can tell apart', async () => {
		const stack = row('HealingDraught', 5);
		const bags:Bags = { Mira: [stack] };
		const { run, carrying } = await hall(DRAUGHT, {}, bags);
		await run('Mira', 'use(HealingDraught)');
		assert.equal(carrying('Mira'), `Pockets: HealingDraught x4 (drink to heal), HealingDraught2 (half left; drink to heal)\n${NOTHING_ELSE}`);
		assert.equal(stack.count, 4, 'the stack keeps its id');
		await run('Mira', 'use(HealingDraught2)');
		assert.equal(carrying('Mira'), `Pockets: HealingDraught x4 (drink to heal)\n${NOTHING_ELSE}`, 'the half one was drunk, not the stack');
	});

	it('keeps a half-used copy half used through a chest and back', async () => {
		const bags:Bags = { Mira: [row('HealingDraught')] };
		const { run, carrying, director } = await hall(DRAUGHT, {}, bags);
		await run('Mira', 'use(HealingDraught)');
		await run('Mira', 'give(HealingDraught, to=Bram)');
		assert.equal(carrying('Bram'), `Pockets: HealingDraught (half left; drink to heal)\n${NOTHING_ELSE}`);
		await run('Bram', 'give(HealingDraught, to=Mira)');
		assert.deepEqual(director.getItemBehaviors()!.stateNow('HealingDraught', bags.Mira[0].state), { remaining: 0.5 });
	});

	it('keeps a value within its min and max, snapped to its step, and stores none equal to its start', async () => {
		const charm:ItemBehavior = { state: { charge: { start: 2, min: 0, max: 3, step: 1 } }, effects: { 'use.item': { arc: 'let item.charge = item.charge + 7.4' } } };
		const bags:Bags = { Mira: [row('Charm')] };
		const { run, director } = await hall({ Charm: charm }, {}, bags);
		await run('Mira', 'use(Charm)');
		assert.deepEqual(bags.Mira[0].state, { charge: 3 });
		director.getItemBehaviors()!.set('Mira', bags.Mira[0], { charge: 2.2 });
		assert.equal(bags.Mira[0].state, undefined);
	});

	it('sets a value of the item an effect is used on with let target', async () => {
		const bags:Bags = { Mira: [row('Water'), row('HealingDraught')] };
		const { run, director } = await hall({
			...DRAUGHT,
			HealingDraught: { ...DRAUGHT.HealingDraught, state: { potency: { start: 1, min: 0, max: 1, show: (p) => (Number(p) < 0.6 ? 'weak' : undefined) } } },
			Water: { effects: { 'use.item': { arc: 'let target.remaining = 1\nlet target.potency = target.potency / 2', consumes: 1 } } },
		}, {}, bags);
		await run('Mira', 'use(HealingDraught) && use(Water, target=HealingDraught)');
		const draught = bags.Mira.find((one) => one.type === 'HealingDraught')!;
		assert.deepEqual(director.getItemBehaviors()!.stateNow('HealingDraught', draught.state), { remaining: 1, potency: 0.5 });
		assert.ok(!bags.Mira.some((one) => one.type === 'Water'), 'the water was used up');
	});

	it('reads target in an id arg as the copy the effect is used on', async () => {
		const bags:Bags = { Mira: [row('Ribbon'), row('HealingDraught')] };
		const { run } = await hall({
			HealingDraught: { ...DRAUGHT.HealingDraught, state: { potency: { start: 1, min: 0, max: 1 } } },
			Ribbon: { effects: { 'use.item': { arc: 'give(target, to=Bram)' } } },
		}, {}, bags);
		const result = await run('Mira', 'use(Ribbon, target=HealingDraught)');
		assert.equal(result.status, 'ok', showNamingText(result.reason ?? ''));
		assert.deepEqual(bags.Bram?.map((one) => one.type), ['HealingDraught']);
	});

	it('works a rated value out from its stamp when read, only while its while holds', async () => {
		const flask:ItemBehavior = { state: { leaking: { start: false, show: (l) => (l ? 'leaking' : undefined) }, remaining: { start: 1, min: 0, rate: -0.02, while: 'item.leaking' } }, effects: { 'use.item': { arc: 'let item.leaking = true' } } };
		const bags:Bags = { Mira: [row('Flask')] };
		const { run, director } = await hall({ Flask: flask }, {}, bags);
		const behaviors = director.getItemBehaviors()!;
		director.tick(10);
		assert.equal(behaviors.stateNow('Flask', bags.Mira[0].state).remaining, 1, 'not leaking: nothing runs');
		await run('Mira', 'use(Flask)');
		assert.deepEqual(bags.Mira[0].state, { leaking: true, at: director.time }, 'a write stamps the copy');
		director.tick(10);
		assert.equal(round(Number(behaviors.stateNow('Flask', bags.Mira[0].state).remaining), 2), 0.8, 'counted from the write, not from time 0');
		director.tick(100);
		assert.equal(behaviors.stateNow('Flask', bags.Mira[0].state).remaining, 0, 'kept within its min');
	});

	it('keeps a copy\'s values across uses, set only by its own effects', async () => {
		const rune:ItemBehavior = { state: { charges: 0 }, effects: { 'use.item': { arc: 'let item.charges = item.charges + 1\nif (item.charges >= 5) {\n\tcast(Lightning, at=target)\n\tlet item.charges = 0\n}' } } };
		const { log, run } = await hall({ ChargingRune: rune }, {}, { Mira: [row('ChargingRune')] });
		for (let i = 0; i < 10; i++) {
			const used = await run('Mira', 'use(ChargingRune, target=Bram)');
			assert.equal(used.status, 'ok', showNamingText(used.reason ?? ''));
			assert.equal(log.length, Math.floor((i + 1) / 5), `after use ${i + 1}`);
		}
		const refused = await run('Mira', 'let item.charges = 4');
		assert.equal(refused.status, 'failed');
		assert.match(showNamingText(refused.reason ?? ''), /only an item's own effects set its values/);
		assert.throws(() => new ArcDirector().withVerbs((v) => v.addStock()).withItemBehaviors({ ChargingRune: { effects: { 'use.item': { arc: 'let item.charges = 1' } } } }), /let item.charges: ChargingRune has no state.charges/);
	});

	it('names a copy as its state says, and copies its holder cannot tell apart as one', async () => {
		const potion:ItemBehavior = { ...DRAUGHT.HealingDraught, name: (s) => (Number(s.remaining) < 1 ? 'HalfHealthPotion' : 'HealthPotion') };
		const bags:Bags = { Mira: [row('HealingDraught', 3)] };
		const { run, carrying } = await hall({ HealingDraught: potion }, {}, bags);
		await run('Mira', 'use(HealingDraught)');
		assert.equal(carrying('Mira'), `Pockets: HealthPotion x2 (drink to heal), HalfHealthPotion (half left; drink to heal)\n${NOTHING_ELSE}`);
		await run('Mira', 'use(HealthPotion)');
		assert.equal(carrying('Mira'), `Pockets: HealthPotion (drink to heal), HalfHealthPotion x2 (half left; drink to heal)\n${NOTHING_ELSE}`);
	});

	it('reads a carried copy\'s values in a watch, the one in hand before the one in the pack, a numbered one by its name', async () => {
		const lantern:ItemBehavior = { state: { oil: { start: 1, min: 0, show: (o) => `oil ${Number(o).toFixed(1)}` } }, effects: {} };
		const [packed, inHand] = [row('Lantern', 1, { oil: 0.9 }), row('Lantern', 1, { oil: 0.1 })];
		const bags:Bags = { Mira: [packed, inHand] };
		const { director, carrying } = await hall({ Lantern: lantern }, { Mira: { held: [inHand.id] } }, bags);
		assert.equal(director.isMet('Mira', 'Lantern.oil < 0.2'), true);
		assert.equal(carrying('Mira'), `Pockets: Lantern (oil 0.9), Lantern2 (oil 0.1)\n${NOTHING_ELSE}`);
		assert.equal(director.isMet('Mira', 'Lantern2.oil < 0.2 && Lantern2.count == 1'), true);
		assert.equal(director.isMet('Bram', 'Lantern.oil < 0.2'), false, 'not carried: not met');
	});

	it('keeps an item with its holder until its watch holds, refusing drop, give and steal', async () => {
		const bags:Bags = { Mira: [row('CursedSword'), row('BoundRing')] };
		const { director, run } = await hall({
			CursedSword: { effects: {}, staysWithHolderUntil: 'Curse.lifted' },
			BoundRing: { effects: {}, staysWithHolderUntil: false },
		}, {}, bags);
		const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');
		assert.equal(reason(await run('Mira', 'drop(CursedSword)')), 'CursedSword will not leave Mira');
		assert.equal(reason(await run('Mira', 'give(CursedSword, to=Bram)')), 'cannot give CursedSword to Bram: CursedSword will not leave Mira');
		const steal = (thing:string) => showNamingText(checkDeal(director, [{ verb: 'steal', thing, from: 'Mira', to: 'Bram' }]) ?? '');
		assert.throws(() => checkDeal(director, [{ verb: 'steal', kind: TransferKind.Make, thing: 'BoundRing', from: 'Mira', to: 'Bram' }]), /make transfer of BoundRing with from/, 'a move whose ends do not fit its kind');
		assert.equal(steal('CursedSword'), 'CursedSword will not leave Mira');
		assert.equal((await run('Mira', 'let Curse.lifted = true')).status, 'ok');
		assert.equal(steal('CursedSword'), '');
		assert.equal((await run('Mira', 'give(CursedSword, to=Bram)')).status, 'ok');
		assert.deepEqual([bags.Mira.map((one) => one.type), bags.Bram.map((one) => one.type)], [['BoundRing'], ['CursedSword']]);
		assert.equal(steal('BoundRing'), 'BoundRing will not leave Mira');
	});

	it('means the copy a step split off by the name that reached it, for the rest of that Arc', async () => {
		const bags:Bags = { Mira: [row('HealingDraught', 3)] };
		const { run, carrying } = await hall(DRAUGHT, {}, bags);
		await run('Mira', 'use(HealingDraught) && give(HealingDraught, to=Bram)');
		assert.equal(carrying('Bram'), `Pockets: HealingDraught (half left; drink to heal)
${NOTHING_ELSE}`);
		assert.equal(carrying('Mira'), `Pockets: HealingDraught x2 (drink to heal)
${NOTHING_ELSE}`);
		await run('Mira', 'give(HealingDraught, to=Bram)');
		assert.equal(carrying('Mira'), `Pockets: HealingDraught (drink to heal)
${NOTHING_ELSE}`, 'a later Arc means any of the type');
	});

	it('counts a rated value of a copy made from nothing from when it is made', async () => {
		const flask:ItemBehavior = { state: { remaining: { start: 1, min: 0, rate: -0.02 } }, effects: {} };
		const bags:Bags = {};
		const { director } = await hall({ Flask: flask }, {}, bags);
		director.tick(60);
		assert.equal(pay(director, [{ to: 'Mira', give: { Flask: 1 } }]).ok, true);
		assert.deepEqual(bags.Mira[0].state, { at: director.time });
		director.tick(10);
		assert.equal(round(Number(director.getItemBehaviors()!.stateNow('Flask', bags.Mira[0].state).remaining), 2), 0.8);
	});

	it('consumes a copy that ran out unseen when it is next read', async () => {
		const flask:ItemBehavior = { state: { remaining: { start: 1, min: 0, rate: -0.02 } }, effects: {} };
		const bags:Bags = { Mira: [row('Flask', 1, { at: 0 })] };
		const { director, carrying } = await hall({ Flask: flask }, {}, bags);
		director.tick(30);
		assert.equal(director.isMet('Mira', 'Flask.remaining < 0.5'), true);
		director.tick(30);
		assert.equal(director.isMet('Mira', 'Flask.remaining < 0.5'), false, 'run out: not there');
		assert.deepEqual(bags.Mira, []);
		assert.equal(carrying('Mira'), 'You carry nothing.');
	});

	it('reads an item in sight in a watch, after what it carries, and refuses a field its type does not keep', async () => {
		const lantern:ItemBehavior = { state: { oil: { start: 1, min: 0 } }, effects: {} };
		const { director } = await hall({ Lantern: lantern }, {}, { Mira: [row('Lantern', 1, { oil: 0.9 })] });
		director.withSight({ look: (id) => ({ self: { id, point: [0, 0] }, objects: [{ id: 'lamp', item: { type: 'Lantern', state: { oil: 0.1 } }, point: [1, 0], tags: ['item'] }] }) });
		assert.equal(director.isMet('Bram', 'Lantern.oil < 0.2'), true, 'the one on the ground');
		assert.equal(director.isMet('Mira', 'Lantern.oil < 0.2'), false, 'the one carried first');
		const problem = internalsOf(director).dispatcher.arcProblem(director.character('Mira')!, parseArcText('wait(until=Lantern.oyl < 0.2)', director.verbs));
		assert.match(problem?.message ?? '', /no value 'oyl': it has oil, count/);
	});

	it('looks around for an item only for a watch that names a type that keeps values, and finds none carried', async () => {
		const lantern:ItemBehavior = { state: { oil: { start: 1, min: 0 } }, effects: {} };
		const { director } = await hall({ Lantern: lantern }, {}, { Mira: [row('Lantern', 1, { oil: 0.9 })] });
		let looks = 0;
		director.withSight({ look: (id) => {
			looks += 1;
			return { self: { id, point: [0, 0] }, objects: [{ id: 'lamp', item: { type: 'Lantern', state: { oil: 0.1 } }, point: [1, 0], tags: ['item'] }] };
		} });
		assert.equal(director.isMet('Bram', 'isHurt(me) || some(others)'), false);
		assert.equal(director.isMet('Mira', 'Lantern.oil > 0.5'), true);
		assert.equal(looks, 0, 'no watch read what only a look finds');
		assert.equal(director.isMet('Bram', 'Lantern.oil < 0.2'), true);
		assert.equal(looks, 1);
	});

	it('refuses an offer of a copy whose state changed since it was posted', async () => {
		const bags:Bags = { Mira: [row('HealingDraught')], Bram: [row('gold', 5)] };
		const { run } = await hall(DRAUGHT, {}, bags);
		assert.equal((await run('Mira', 'offer(to=Bram, give={"HealingDraught":1}, get={"gold":2})')).status, 'ok');
		await run('Mira', 'use(HealingDraught)');
		const taken = await run('Bram', 'offer(to=Mira, give={"gold":2}, get={"HealingDraught":1})');
		assert.equal(showNamingText(taken.reason ?? ''), 'HealingDraught is no longer what was offered');
		assert.deepEqual(bags.Bram.map((one) => one.type), ['gold']);
	});

	it('moves the copy a gamemaster\'s transfer names, by the name its mind reads it under', async () => {
		const potion:ItemBehavior = { ...DRAUGHT.HealingDraught, name: (s) => (Number(s.remaining) < 1 ? 'HalfHealthPotion' : 'HealthPotion') };
		const bags:Bags = { Mira: [row('HealingDraught', 3)] };
		const { run, carrying } = await hall({ HealingDraught: potion }, {}, bags);
		await run('Mira', 'use(HealthPotion)');
		const moved = await run('Gamemaster', 'transfer(from=Mira, to=Bram, give={"HalfHealthPotion":1})');
		assert.equal(moved.status, 'ok', showNamingText(moved.reason ?? ''));
		assert.equal(carrying('Bram'), `Pockets: HalfHealthPotion (half left; drink to heal)
${NOTHING_ELSE}`);
	});

	it('leaves a law an effect made standing once the item is gone', async () => {
		const bags:Bags = { Mira: [row('PlagueCoin')] };
		const { director, run } = await hall({ PlagueCoin: { effects: { 'use.item': { arc: 'law(watch=isNear(me, Well, 2), name=thirst) {\n\tsay("Water…")\n}', consumes: 1 } } } }, {}, bags);
		assert.equal((await run('Mira', 'use(PlagueCoin)')).status, 'ok');
		assert.deepEqual(bags.Mira, []);
		assert.deepEqual(director.character('Mira')!.laws.map((law) => law.name), ['thirst']);
	});
});

/** A maker of item kinds like those in `kinds`, which it keeps by name. */
function smithy(kinds:Set<string>):ItemKinds {
	return { makeItemKind: (name, like) => {
		if (!kinds.has(like)) {
			return { ok: false, reason: `there is no ${like}` };
		}
		kinds.add(name);
		return { ok: true, undo: () => kinds.delete(name) };
	} };
}

const CURSED_STAFF = 'item(CursedStaff, like=ShamanStaff, help="hexes, at a price") {\n\teffect(hex) {\n\t\thurt(me, 3)\n\t}\n}';

/** Mira with `type` in hand. */
const inHand = (type:string):{ readonly [id:string]:Inventory } => ({ Mira: { worn: { hand: { id: type, type } }, held: [type] } });

describe('the gamemaster\'s item', () => {
	it('holds what a writer that is no gamemaster puts in an item\'s effects to what a character can do', async () => {
		const { director, run } = await hall({}, {}, undefined, smithy(new Set(['ShamanStaff'])));
		director.character('Bram')!.kit = { verbs: ['use', 'hex', 'item'] };
		assert.match(showNamingText((await run('Bram', CURSED_STAFF)).reason ?? ''), /^CursedStaff cannot hurt: its block may use /);
	});

	it('finds an effect its writer could not give as the reply that makes the item is read, so it goes back for repair', async () => {
		const { director } = await hall({}, {}, undefined, smithy(new Set(['ShamanStaff'])));
		const bram = director.character('Bram')!;
		bram.kit = { verbs: ['use', 'hex', 'item'] };
		const problem = internalsOf(director).dispatcher.arcProblem(bram, parseArcText(CURSED_STAFF, director.verbs));
		assert.match(problem?.message ?? '', /^CursedStaff cannot hurt: its block may use /);
	});

	it('refuses an item named as the money is, in any case', async () => {
		const kinds = new Set(['Apple']);
		const { director, run } = await hall({}, {}, undefined, smithy(kinds));
		director.withMind({ currency: 'gold' });
		assert.match(showNamingText((await run('Gamemaster', 'item(Gold, like=Apple)')).reason ?? ''), /gold is the money everyone already has/);
		assert.ok(!kinds.has('Gold'));
	});

	it('makes a cursed staff that hurts whoever hexes with it, after a load too', async () => {
		const [kinds, remade] = [new Set(['ShamanStaff']), new Set(['ShamanStaff'])];
		const first = await hall({}, inHand('CursedStaff'), undefined, smithy(kinds));
		assert.equal((await first.run('Gamemaster', CURSED_STAFF)).status, 'ok');
		assert.ok(kinds.has('CursedStaff'));
		await first.run('Mira', 'hex(Bram)');
		assert.deepEqual(first.log, ['Mira hexes Bram', 'Mira hurt 3']);
		assert.equal(first.director.getItemBehaviors()!.helpOf('CursedStaff'), 'hexes, at a price');
		const second = await hall({}, inHand('CursedStaff'), undefined, smithy(remade));
		second.director.load(JSON.parse(JSON.stringify(first.director.toJSON())));
		assert.ok(remade.has('CursedStaff'), 'the load made it again');
		await second.run('Mira', 'hex(Bram)');
		assert.deepEqual(second.log, ['Mira hexes Bram', 'Mira hurt 3']);
	});

	it('runs two effects on one trigger as one, refuses two that say times apart, and says what an item given again dropped', async () => {
		const { log, run } = await hall({}, inHand('CursedStaff'), undefined, smithy(new Set(['ShamanStaff'])));
		const twice = (times:string):string => `item(CursedStaff, like=ShamanStaff) {\n\teffect(hex) {\n\t\thurt(me, 1)\n\t}\n\teffect(hex${times}) {\n\t\thurt(me, 2)\n\t}\n}`;
		assert.equal(showNamingText((await run('Gamemaster', twice(', times=1'))).reason ?? ''), 'two effects on hex say times= or consumes= apart: put all their steps in one effect(hex) { … }');
		assert.equal((await run('Gamemaster', twice(''))).status, 'ok');
		await run('Mira', 'hex(Bram)');
		assert.deepEqual(log, ['Mira hexes Bram', 'Mira hurt 1', 'Mira hurt 2']);
		const again = await run('Gamemaster', 'item(CursedStaff) {\n\teffect(use.item) {\n\t\thurt(me, 1)\n\t}\n}');
		assert.equal(showNamingText(again.reason ?? ''), 'effects now on use.item (hex dropped)', 'what it dropped is said');
	});

	it('takes the item and its effects back when a step chained to it fails', async () => {
		const kinds = new Set(['ShamanStaff']);
		const { log, run } = await hall({}, inHand('CursedStaff'), undefined, smithy(kinds));
		const failed = await run('Gamemaster', `${CURSED_STAFF} && item(Moonblade, like=Sword) {\n\teffect(hex) {\n\t\thurt(me, 1)\n\t}\n}`);
		assert.match(showNamingText(failed.reason ?? ''), /^there is no Sword; /);
		assert.deepEqual([...kinds], ['ShamanStaff']);
		await run('Mira', 'hex(Bram)');
		assert.deepEqual(log, ['Mira hexes Bram']);
	});

	it('gives an item there is effects without like, and refuses one there is not, a block of anything but effects, and an effect that does not check', async () => {
		const { log, run } = await hall({}, inHand('ShamanStaff'), undefined, smithy(new Set()));
		const reason = async (text:string):Promise<string> => showNamingText((await run('Gamemaster', text)).reason ?? '');
		await assert.rejects(() => reason('item(Charm, like=Rune) {\n\tsay("hi")\n}'), { message: 'say does not stand in item\'s block: effect does; what an effect runs goes in its own { }' });
		assert.equal(await reason('item(Charm, like=Rune) {\n\teffect(zap) {\n\t\thurt(me, 1)\n\t}\n}'), 'Charm\'s effect: on= is use.item as its holder uses it, receive as they get it, or a verb they do with it in hand');
		assert.equal(await reason('item(Charm, like=Rune) {\n\teffect(hex) {\n\t\thurt(me, 1)\n\t}\n}'), 'there is no Rune');
		assert.equal((await run('Gamemaster', 'item(ShamanStaff) {\n\teffect(hex) {\n\t\thurt(me, 1)\n\t}\n}')).status, 'ok');
		await run('Mira', 'hex(Bram)');
		assert.deepEqual(log, ['Mira hexes Bram', 'Mira hurt 1']);
	});

	it('makes a kind do what its like does, an effect of its block replacing the one on the same trigger', async () => {
		const bags:Bags = { Mira: [row('BigDraught'), row('HexDraught')] };
		const sip = { 'use.item': { arc: 'use(item)', consumes: 0.5 } };
		const { log, run, carrying } = await hall({ HealingDraught: { effects: sip, help: 'drink to heal' } }, {}, bags, smithy(new Set(['HealingDraught'])));
		assert.equal((await run('Gamemaster', 'item(BigDraught, like=HealingDraught)')).status, 'ok');
		assert.equal((await run('Gamemaster', 'item(HexDraught, like=HealingDraught) {\n\teffect(use.item) {\n\t\thurt(me, 1)\n\t}\n}')).status, 'ok');
		const big = bags.Mira[0].id;
		await run('Mira', 'use(BigDraught)');
		await run('Mira', 'use(HexDraught)');
		assert.deepEqual(log, [`Mira uses ${big}`, 'Mira hurt 1']);
		assert.match(String(carrying('Mira')), /^Pockets: HexDraught \(use: hurts you\), BigDraught \(half left; drink to heal\)$/m);
	});

	it('keeps the values a type declares, given effects with or without like', async () => {
		const lantern:ItemBehavior = { state: { oil: { start: 1, min: 0, max: 1, rate: -0.01 } }, effects: {} };
		const { director, run } = await hall({ Lantern: lantern }, {}, { Mira: [] }, smithy(new Set(['Lantern'])));
		assert.equal((await run('Gamemaster', 'item(Lantern) {\n\teffect(use.item) {\n\t\tlet item.oil = item.oil + 0.5\n\t}\n}')).status, 'ok');
		assert.equal((await run('Gamemaster', 'item(BigLantern, like=Lantern) {\n\teffect(use.item) {\n\t\tlet item.oil = 1\n\t}\n}')).status, 'ok');
		const behaviors = director.getItemBehaviors()!;
		assert.deepEqual([behaviors.stateNow('Lantern').oil, behaviors.stateNow('BigLantern').oil], [1, 1]);
	});

	it('keeps the values its effects set on each copy, starting at 0', async () => {
		const { log, run } = await hall({}, {}, { Mira: [row('ChargingRune')] }, smithy(new Set(['Rune'])));
		const made = await run('Gamemaster', 'item(ChargingRune, like=Rune) {\n\teffect(use.item) {\n\t\tlet item.uses = item.uses + 1\n\t\tif (item.uses >= 5) {\n\t\t\tcast(Lightning, at=target)\n\t\t\tlet item.uses = 0\n\t\t}\n\t}\n}');
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		for (let i = 0; i < 10; i++) {
			await run('Mira', 'use(ChargingRune, target=Bram)');
		}
		assert.deepEqual(log, ['Mira casts Lightning at Bram', 'Mira casts Lightning at Bram']);
	});
});

describe('an item\'s orders', () => {
	/** Ticks enough for an order to be taken and run. */
	const settle = async (director:ArcDirector<string>):Promise<void> => {
		for (let i = 0; i < 3; i++) {
			director.tick(1);
			await sleep(0);
		}
	};

	it('has a staff\'s hex order the one it is aimed at only where a game\'s feature lets its wielder', async () => {
		const staff = { CharmStaff: { effects: { hex: { arc: 'command(target) {\n\thex(Mira)\n}' } } } };
		const closed = await hall(staff, inHand('CharmStaff'));
		await closed.run('Mira', 'hex(Bram)');
		await settle(closed.director);
		assert.deepEqual(closed.log, ['Mira hexes Bram'], 'Bram takes no orders by default');
		closed.director.dispose();
		const open = await hall(staff, inHand('CharmStaff'));
		/** Whoever wields a CharmStaff orders anyone. */
		class Charm extends Feature<string> {
			public override canCommand(runner:ArcRunner<string>):boolean {
				return runner.id === 'Mira';
			}
		}
		open.director.addFeature(new Charm());
		await open.run('Mira', 'hex(Bram)');
		await settle(open.director);
		assert.deepEqual(open.log, ['Mira hexes Bram', 'Bram hexes Mira']);
		open.director.dispose();
	});

	it('lets a potion\'s drinker order others once a game\'s feature reads the mark it left', async () => {
		const { director, log, run } = await hall({ CharmDraught: { effects: { 'use.item': { arc: 'cast(Charm, at=me)' } } } }, { Mira: { pockets: pocketsOf(['CharmDraught']) } });
		/** One who drank a CharmDraught orders anyone. */
		class Charmed extends Feature<string> {
			public override canCommand(runner:ArcRunner<string>):boolean {
				return log.includes(`${runner.id} casts Charm at ${runner.id}`);
			}
		}
		director.addFeature(new Charmed());
		director.character('Mira')!.kit = { verbs: ['use', 'hex', 'command', 'wait'] };
		assert.equal(showNamingText((await run('Mira', 'command(Bram) {\n\thex(Mira)\n}')).reason ?? ''), 'Bram takes no orders from you');
		await run('Mira', 'use(CharmDraught)');
		assert.equal((await run('Mira', 'command(Bram) {\n\thex(Mira)\n}')).status, 'ok');
		await settle(director);
		assert.deepEqual(log, ['Mira casts Charm at Mira', 'Bram hexes Mira']);
		director.dispose();
	});
});

describe('an item\'s user', () => {
	it('names its holder as user in an effect, as a control\'s block names who used it', async () => {
		const { log, run } = await hall({ Salve: { effects: { 'use.item': { arc: 'cast(Heal, at=user)' } } } }, { Mira: { pockets: pocketsOf(['Salve']) } });
		assert.equal((await run('Mira', 'use(Salve)')).status, 'ok');
		assert.deepEqual(log, ['Mira casts Heal at Mira']);
	});
});
