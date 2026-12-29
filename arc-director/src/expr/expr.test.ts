import { plainTagTests } from './tag-tests.js';
import { lex } from './lex.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	buildCatalog,
	dummyEntity,
	evaluate,
	FACING_COS,
	leftoverFilterHint,
	SampleCache,
	ScoldReason,
	stringifyVal,
	watchScore,
	type ExprEntity,
} from './index.js';
import type { CatalogInputs } from './natives.js';
import { range } from '../utils/collections.js';

type Posed = ExprEntity & { x:number; z:number };

function posed(id:string, extra:Partial<ExprEntity> & { x:number; z:number }):Posed {
	return { ...dummyEntity(id, extra), x: extra.x, z: extra.z };
}

function xz(a:ExprEntity, b:ExprEntity):number {
	const pa = a as Partial<Posed>;
	const pb = b as Partial<Posed>;
	return Math.hypot((pa.x ?? 0) - (pb.x ?? 0), (pa.z ?? 0) - (pb.z ?? 0));
}

function world(extra:Partial<CatalogInputs> = {}):CatalogInputs {
	const me = posed('Guard', { x: 0, z: 0, tags: ['character'] });
	const A = posed('A', { x: 5, z: 0, tags: ['character'] });
	const B = posed('B', { x: 12, z: 0, tags: ['character'] });
	const Player = posed('Player', { x: 5, z: 0, tags: ['character'] });
	const lantern = posed('Lantern', { x: 3, z: 0, tags: ['item', 'key'] });
	const door = posed('CottageDoor', { x: 1, z: 0, tags: ['door'] });
	const theft = posed('Theft', { x: 5, z: 0, tags: ['theft'] });
	const cache = extra.cache ?? new SampleCache();
	return {
		me,
		others: [A, B, Player],
		items: [lantern, door],
		cache,
		nearRadius: 8,
		distance: xz,
		canSee: (a, b) => xz(a, b) < 20,
		facing: () => 1,
		inventory: (who) => who.id === 'Guard' ? [lantern] : [],
		hp: (who) => who.id === 'Guard' ? { hp: 3, maxHP: 5 } : { hp: 5, maxHP: 5 },
		isOpen: (who) => who.id === 'CottageDoor' || who.id === 'Bridge',
		hasHeard: false,
		bindings: {
			Player: { kind: 'entity', value: Player },
			A: { kind: 'entity', value: A },
			B: { kind: 'entity', value: B },
			CottageDoor: { kind: 'entity', value: door },
			Bridge: { kind: 'entity', value: dummyEntity('Bridge', { tags: ['bridge'] }) },
			events: { kind: 'list', value: [{ kind: 'entity', value: theft }] },
			Lantern: { kind: 'entity', value: lantern },
		},
		...extra,
	};
}

function val(expr:string, host?:CatalogInputs) {
	const cat = buildCatalog(host ?? world());
	return evaluate(expr, cat);
}

function num(expr:string, host?:CatalogInputs):number {
	const r = val(expr, host);
	assert.equal(r.error, undefined, r.error?.message);
	assert.equal(r.value.kind, 'number');
	return r.value.kind === 'number' ? r.value.value : NaN;
}

/** `expr` as a condition: a bool, or what `some` found, or nothing. */
function bool(expr:string, host?:CatalogInputs):boolean {
	const r = val(expr, host);
	assert.equal(r.error, undefined, r.error?.message);
	assert.ok(['bool', 'entity', 'absent'].includes(r.value.kind), expr);
	return watchScore(r.value).score > 0;
}

describe('names', () => {
	it('reads a field of a name that picks one entity, as that entity', () => {
		const ann = dummyEntity('Ann', { fields: { hp: { kind: 'number', value: 3 } } });
		const one = world({ bindings: { Ann: { kind: 'list', value: [{ kind: 'entity', value: ann }] } } });
		assert.equal(num('Ann.hp', one), 3);
		assert.equal(bool('Ann.hp <= 8', one), true);
	});

	it('reads its own name as me, with every field it has, alone or in a squad', () => {
		const me = dummyEntity('Guard', { tags: ['character'], fields: { shield: { kind: 'number', value: 7 } } });
		assert.equal(num('Guard.shield', world({ me })), 7, 'alone: nowhere but me');
		const units = { kind: 'list' as const, value: [{ kind: 'entity' as const, value: dummyEntity('Guard', { tags: ['character'] }) }] };
		assert.equal(num('Guard.shield', world({ me, bindings: { units } })), 7, 'in a squad: me, not its bare line in units');
	});

	it('reads a watch\'s name as its value; a bound name or an entity\'s wins, and a watch that names itself ends there', () => {
		const watches = { hurt: 'isHurt(me)', far: 'distance(me, B) > 10', A: 'false', loop: 'loop || true' };
		assert.equal(bool('hurt && far', world({ watches })), true);
		assert.equal(bool('!hurt', world({ watches, bindings: { hurt: { kind: 'bool', value: false } } })), true, 'a bound name (a let) wins');
		assert.equal(val('A', world({ watches })).value.kind, 'entity', 'an entity\'s name wins');
		assert.equal(val('loop', world({ watches })).error, undefined, 'it ends instead of reading itself forever');
	});
});

describe('names a host looks up', () => {
	it('builds a place only when a watch reads it, and once, under bindings and the roster', () => {
		const asked:string[] = [];
		const catalog = buildCatalog(world({
			bindings: { Gate: { kind: 'entity', value: dummyEntity('Gate', { tags: ['door'] }) } },
			lookup: (name) => {
				asked.push(name);
				return name === 'Well' || name === 'Gate' || name === 'me' ? { kind: 'entity', value: dummyEntity(name, { tags: ['place'] }) } : undefined;
			},
		}));
		assert.deepEqual(asked, [], 'nothing built up front');
		assert.equal(evaluate('Well is "place"', catalog).value.kind, 'bool');
		evaluate('Well is "place" && Gate is "door" && me is "place"', catalog);
		assert.deepEqual(evaluate('Gate is "door" && !(me is "place")', catalog).value, { kind: 'bool', value: true }, 'bound names win');
		assert.deepEqual(asked, ['Well'], 'each looked-up name once');
	});
});

describe('evaluate', () => {
	it('&& / || min/max on numbers; and/or on bools', () => {
		assert.equal(num('2 && 5'), 2);
		assert.equal(num('2 || 5'), 5);
		assert.equal(bool('true && false'), false);
		assert.equal(bool('true || false'), true);
		assert.ok(val('true && 1').error);
	});

	it('list[n] takes the item at n counting from 0, and says why it cannot', () => {
		assert.equal(num('[10, 20, 30][0]'), 10);
		assert.equal(num('[10, 20, 30][2]'), 30);
		assert.equal(num('[10, 20, 30][0 + 1]'), 20);
		assert.equal(val('others.filter("character")[1]').value.kind, 'entity');
		assert.match(val('[10, 20][2]').error!.message, /no item 2: the list holds 2, list\[0\] to list\[1\]/);
		assert.match(val('[][0]').error!.message, /the list is empty/);
		assert.match(val('[10, 20][-1]').error!.message, /no item -1/);
		assert.match(val('[10, 20][1.5]').error!.message, /whole number/);
		assert.match(val('Lantern[1]').error!.message, /not a list/);
		assert.equal(num('[[1, 2], [3, 4]][1][0]'), 3);
		assert.equal(num('max([1, 5] )'), 5, 'a bracket apart from a name is a list of its own');
	});

	it('! / !! and > 0 in some predicates; bool gates 0/1', () => {
		assert.equal(bool('!false'), true);
		assert.equal(bool('!!1'), true);
		assert.equal(bool('!!0'), false);
		assert.equal(num('true * 4'), 4);
		assert.equal(bool('some([0, 2], x => x)'), true);
		assert.equal(bool('some([0, 0], x => x)'), false);
	});

	it('is a name, is not, and not: as models write them', () => {
		assert.equal(bool('Lantern is "key"'), true, 'a name is the one it picks');
		assert.equal(bool('Lantern is not "key"'), false);
		assert.equal(bool('me is not "nobody"'), true);
		assert.equal(bool('not (Lantern is "key")'), false);
		assert.equal(bool('Lantern is not "key" || me is not "nobody"'), true, 'binds as tight as is');
	});

	it('absent find, ??, == null; bool relations false; distance type error', () => {
		assert.equal(val('items.find("nope")').value.kind, 'absent');
		assert.equal(val('items.find("nope") ?? items.find("Lantern")').value.kind, 'entity');
		assert.equal(bool('items.find("nope") == null'), true);
		assert.equal(bool('isNear(items.find("nope"), me)'), false);
		assert.equal(bool('isReachable(items.find("nope"), me)', world({ pathDistance: xz })), false);
		assert.ok(val('distance(items.find("nope"), me)').error);
	});

	it('measures to a list as to its nearest, so a bare name (a list of everyone so called) works', () => {
		assert.equal(num('distance(me, others.filter(o => o == B))'), 12);
		assert.equal(num('distance(me, others)'), 5);
		assert.equal(num('distance(others, me)'), 5);
		assert.ok(val('distance(me, others.filter(o => o == "nobody"))').error);
	});

	it('collection folds', () => {
		assert.equal(num('count(others)'), 3);
		assert.equal(num('sum([1, 2, 3])'), 6);
		assert.equal(num('avg([2, 4])'), 3);
		assert.equal(num('max([1, 9, 3])'), 9);
		assert.equal(num('min(1, 9, 3)'), 1);
		assert.equal(val('first(items)').value.kind, 'entity');
		assert.equal(bool('items.includes("Lantern")'), true);
		assert.equal(bool('all([true, true], x => x)'), true);
		assert.equal(bool('some(items, i => i is "key")'), true);
		assert.equal(val('items.find("Lantern")').value.kind, 'entity');
		assert.equal(val('["key", "door"].map(t => items.find(i => i is t))').value.kind, 'list');
		const sorted = val('sortBy([3, 1, 2], x => x)');
		assert.equal(sorted.value.kind, 'list');
		assert.equal(num('reduce([1, 2, 3], 0, (a, x) => a + x)'), 6);
		assert.equal(val('items.minBy(x => distance(me, x))').value.kind, 'entity');
	});

	it('minBy / maxBy pass over what has no such number, and fail only when nothing has it', () => {
		const door = dummyEntity('Door', { tags: ['door'] });
		const host = world({ hp: (who) => (who.id === 'B' ? { hp: 2, maxHP: 5 } : ['A', 'Player', 'Guard'].includes(who.id) ? { hp: 5, maxHP: 5 } : undefined) });
		host.others = [door, ...host.others];
		const lowest = val('others.minBy(u => u.hp)', host);
		assert.equal(lowest.value.kind === 'entity' && lowest.value.value.id, 'B');
		const highest = val('others.maxBy(u => u.hp)', host);
		assert.equal(highest.value.kind === 'entity' && highest.value.value.id, 'A');
		assert.match(val('items.minBy(u => u.hp)', host).error?.message ?? '', /not a number/);
	});

	it('reads the health of whoever a binding holds, as a collective\'s units', () => {
		const A = dummyEntity('A', { tags: ['character'] });
		const B = dummyEntity('B', { tags: ['character'] });
		const host = world({
			hp: (who) => (who.id === 'B' ? { hp: 1, maxHP: 5 } : { hp: 5, maxHP: 5 }),
			bindings: { units: { kind: 'list', value: [{ kind: 'entity', value: A }, { kind: 'entity', value: B }] } },
		});
		const lowest = val('units.minBy(u => u.hp)', host);
		assert.equal(lowest.value.kind === 'entity' && lowest.value.value.id, 'B');
	});

	it('isNear / nearby with and without radius', () => {
		assert.equal(bool('isNear(me, A)'), true);
		assert.equal(bool('isNear(me, B)'), false);
		const near = val('others.nearby()');
		assert.equal(near.value.kind, 'list');
		if (near.value.kind === 'list') {
			const ids = near.value.value.filter((x) => x.kind === 'entity').map((x) => x.value.id);
			assert.ok(ids.includes('A'));
			assert.ok(!ids.includes('B'));
		}
		assert.deepEqual(val('others.nearby()').value, val('nearby(others)').value);
		assert.equal(bool('isNear(me, B, 16)'), true);
		assert.equal(bool('isNear(me, A, 3)'), false);
		const wide = val('others.nearby(16)');
		const tight = val('others.nearby(4)');
		assert.equal(wide.value.kind, 'list');
		assert.equal(tight.value.kind, 'list');
		if (wide.value.kind === 'list' && tight.value.kind === 'list') {
			assert.ok(wide.value.value.length > tight.value.value.length);
		}
		assert.equal(bool('isNear(me, B, 16)'), true);
		const around = val('items.nearby(Player)');
		assert.equal(around.value.kind, 'list');
	});

	it('nearby drops anyone out of the anchor\'s line of sight', () => {
		const hidden = world({ canSee: (a, b) => b.id !== 'A' });
		const near = val('others.nearby()', hidden);
		assert.equal(near.value.kind, 'list');
		if (near.value.kind === 'list') {
			const ids = near.value.value.filter((x) => x.kind === 'entity').map((x) => x.value.id);
			assert.ok(ids.includes('Player'));
			assert.ok(!ids.includes('A'));
		}
		assert.equal(bool('isNear(me, A)', hidden), true);
		const blind = world();
		delete (blind as { canSee?:CatalogInputs['canSee'] }).canSee;
		const open = val('others.nearby()', blind);
		assert.equal(open.value.kind, 'list');
		if (open.value.kind === 'list') {
			const ids = open.value.value.filter((x) => x.kind === 'entity').map((x) => x.value.id);
			assert.ok(ids.includes('A'));
		}
	});

	it('isNear / nearby unbound without nearRadius even with explicit 16', () => {
		const host = world({ nearRadius: undefined });
		delete (host as { nearRadius?:number }).nearRadius;
		const r = val('isNear(me, A, 16)', host);
		assert.ok(r.error);
		const n = val('others.nearby(16)', host);
		assert.ok(n.error);
	});

	it('distance 0 does not emit Infinity', () => {
		const me = dummyEntity('Guard');
		const host = world({
			me,
			distance: () => 0,
		});
		assert.ok(val('1 / distance(me, A)', host).error);
	});

	it('facing / isFacing / isBehind', () => {
		const host = world({ facing: () => 1 });
		assert.equal(num('facing(me, Player)', host), 1);
		assert.equal(bool('isFacing(me, Player)', host), true);
		assert.equal(bool('isBehind(me, Player)', host), false);
		assert.equal(bool('isFacing(me, Player)', world({ facing: () => FACING_COS })), false);
		assert.equal(bool('isFacing(me, Player)', world({ facing: () => FACING_COS + 0.001 })), true);
		assert.equal(bool('isFacing(me, Player)', world({ facing: () => 0 })), false);
		assert.equal(bool('isBehind(me, Player)', world({ facing: () => 0 })), false);
		assert.equal(bool('isBehind(me, Player)', world({ facing: () => -1 })), true);
		const left = world({ facing: () => 0, side: () => -1 });
		assert.equal(bool('isLeft(me, Player)', left), true);
		assert.equal(bool('isRight(me, Player)', left), false);
		const right = world({ facing: () => 0, side: () => 1 });
		assert.equal(bool('isRight(me, Player)', right), true);
		assert.equal(bool('isLeft(me, Player)', right), false);
		const blind = world();
		delete blind.facing;
		assert.ok(val('facing(me, Player)', blind).error, 'without facing, no one faces anything');
	});

	it('isFacing / isLeft / isRight / isBehind any of a type list', () => {
		const ahead = posed('oak_a', { tags: ['tree', 'Tree'], x: 0, z: -5 });
		const back = posed('oak_b', { tags: ['tree', 'Tree'], x: 0, z: 5 });
		const leftT = posed('oak_l', { tags: ['tree', 'Tree'], x: -5, z: 0 });
		const rightT = posed('oak_r', { tags: ['tree', 'Tree'], x: 5, z: 0 });
		const base = world();
		const host = world({
			facing: (a, b) => (b.id === 'oak_a' ? 1 : b.id === 'oak_b' ? -1 : 0),
			side: (a, b) => (b.id === 'oak_l' ? -1 : b.id === 'oak_r' ? 1 : 0),
			bindings: {
				...base.bindings,
				landmarks: {
					kind: 'list',
					value: [ahead, back, leftT, rightT].map((e) => ({ kind: 'entity' as const, value: e })),
				},
			},
		});
		assert.equal(bool('isFacing(me, Tree)', host), true);
		assert.equal(bool('isBehind(me, Tree)', host), true);
		assert.equal(bool('isLeft(me, Tree)', host), true);
		assert.equal(bool('isRight(me, Tree)', host), true);
		assert.equal(
			bool('isFacing(me, Tree) && isBehind(me, Tree) && isLeft(me, Tree) && isRight(me, Tree)', host),
			true,
		);
	});

	it('isReachable / reachable', () => {
		const island = posed('Island', { x: 99, z: 0, tags: ['place'] });
		const near = posed('NearTree', { x: 2, z: 0, tags: ['tree'] });
		const far = posed('FarTree', { x: 20, z: 0, tags: ['tree'] });
		const base = world();
		const host = world({
			pathDistance: (a, b) => {
				if (a.id === 'Island' || b.id === 'Island') {
					return undefined;
				}
				return xz(a, b);
			},
			bindings: {
				...base.bindings,
				Island: { kind: 'entity', value: island },
				NearTree: { kind: 'entity', value: near },
				FarTree: { kind: 'entity', value: far },
				landmarks: {
					kind: 'list',
					value: [
						{ kind: 'entity', value: far },
						{ kind: 'entity', value: island },
						{ kind: 'entity', value: near },
					],
				},
			},
		});
		assert.equal(bool('isReachable(me, A)', host), true);
		assert.equal(bool('isReachable(me, Island)', host), false);
		assert.equal(bool('isReachable(me, me)', host), true);
		assert.equal(bool('isReachable(A)', host), bool('isReachable(A, me)', host));
		assert.equal(bool('isReachable(items.find("nope"), me)', host), false);
		assert.equal(bool('isReachable("Angler")', host), false);
		assert.ok(val('pathTo(me, A)', host).error);
		assert.ok(val('pathLength(me, A)', host).error);
		const reached = val('landmarks.filter("tree").reachable()', host);
		assert.equal(reached.value.kind, 'list');
		if (reached.value.kind === 'list') {
			const ids = reached.value.value.filter((x) => x.kind === 'entity').map((x) => x.value.id);
			assert.deepEqual(ids, ['NearTree', 'FarTree']);
		}
		assert.deepEqual(
			val('landmarks.filter("tree").reachable()', host).value,
			val('reachable(landmarks.filter("tree"))', host).value,
		);
		assert.equal(bool('some(landmarks.filter("tree").reachable())', host), true);
		const none = val('reachable([Island])', host);
		assert.equal(none.value.kind, 'list');
		if (none.value.kind === 'list') {
			assert.equal(none.value.value.length, 0);
		}
		assert.equal(bool('some(reachable([Island]))', host), false);
		const fromA = val('landmarks.filter("tree").reachable(A)', host);
		assert.equal(fromA.value.kind, 'list');
		if (fromA.value.kind === 'list') {
			const ids = fromA.value.value.filter((x) => x.kind === 'entity').map((x) => x.value.id);
			assert.equal(ids[0], 'NearTree');
		}
	});

	it('isReachable / reachable unbound without pathDistance', () => {
		const r = val('isReachable(me, A)');
		assert.ok(r.error);
		const n = val('others.reachable()');
		assert.ok(n.error);
	});

	it('reachable silent LIST_CAP keeps nearest', () => {
		const rows:ExprEntity[] = [];
		for (let i = 0; i < 40; i++) {
			rows.push(posed(`N${i}`, { x: 40 - i, z: 0, tags: ['tree'] }));
		}
		const host = world({
			pathDistance: xz,
			bindings: {
				landmarks: {
					kind: 'list',
					value: rows.map((e) => ({ kind: 'entity' as const, value: e })),
				},
			},
		});
		const got = val('landmarks.reachable()', host);
		assert.equal(got.error, undefined, got.error?.message);
		assert.equal(got.value.kind, 'list');
		if (got.value.kind === 'list') {
			assert.equal(got.value.value.length, 32);
			const ids = got.value.value.filter((x) => x.kind === 'entity').map((x) => x.value.id);
			assert.equal(ids[0], 'N39');
			assert.equal(ids[31], 'N8');
			assert.ok(!ids.includes('N0'));
		}
	});

	it('hasSightline vs isFacing', () => {
		assert.equal(bool('hasSightline(me, Player)'), true);
		assert.equal(bool('hasSightline(Player, me)'), true);
		assert.equal(bool('isFacing(me, Player)'), true);
	});

	it('leftover English is not a name when Tree is in the list', () => {
		const tree = dummyEntity('oak_1', { tags: ['tree', 'Tree'] });
		assert.equal(
			leftoverFilterHint('some(landmarks.filter("trees").nearby())', [tree]),
			'no such name trees — leftover English is not a name. Use Tree',
		);
		assert.equal(
			leftoverFilterHint('some(trees.nearby())', [tree]),
			'no such name trees — leftover English is not a name. Use Tree',
		);
		assert.equal(leftoverFilterHint('some(landmarks.filter("Tree").nearby())', [tree]), undefined);
		assert.equal(leftoverFilterHint('some(landmarks.filter("tree").nearby())', [tree]), undefined);
		assert.equal(leftoverFilterHint('some(Tree.nearby())', [tree]), undefined);
		assert.equal(leftoverFilterHint('some(events.filter("theft"))', [dummyEntity('e', { tags: ['theft'] })]), undefined);
		assert.equal(leftoverFilterHint('some(others.nearby())', [tree]), undefined);
	});

	it('unbound Tree is the landmark list; count nearby is measurable', () => {
		const near = posed('oak_1', { tags: ['tree', 'Tree'], x: 2, z: 0 });
		const also = posed('oak_3', { tags: ['tree', 'Tree'], x: 3, z: 1 });
		const far = posed('oak_2', { tags: ['tree', 'Tree'], x: 20, z: 0 });
		const host = world({
			bindings: {
				...world().bindings,
				landmarks: {
					kind: 'list',
					value: [
						{ kind: 'entity', value: near },
						{ kind: 'entity', value: also },
						{ kind: 'entity', value: far },
					],
				},
			},
		});
		const all = val('Tree', host);
		assert.equal(all.value.kind, 'list');
		if (all.value.kind === 'list') {
			assert.equal(all.value.value.length, 3);
		}
		assert.equal(num('count(Tree.nearby())', host), 2);
		assert.equal(bool('count(Tree.nearby()) > 1', host), true);
		assert.equal(bool('count(Tree.nearby()) > 3', host), false);
		assert.equal(bool('some(Tree.nearby())', host), true);
		assert.equal(bool('isNear(me, Tree)', host), true);
		assert.match(val('some(trees.nearby())', host).error?.message ?? '', /leftover English is not a name\. Use Tree/);
		assert.equal(val('Forest', host).value.kind, 'absent');
		assert.ok(val('some(Forest.nearby())', host).error);
	});

	it('inventory needle same as is', () => {
		assert.equal(bool('isCarrying("key")'), true);
		assert.equal(bool('isCarrying("Lantern")'), true);
		assert.equal(bool('items.find("Lantern") is "key"'), true);
		assert.ok(val('isCarrying(Player, "key")').error);
	});

	it('prev.me is a freeze; hasJustReceived is the bag edge', () => {
		const empty = dummyEntity('Guard', { tags: ['character'] });
		empty.fields = { inventory: { kind: 'list', value: [] } };
		const host = world({ prev: { secondsAgo: 2, me: empty } });
		assert.equal(bool('isCarrying("Lantern")', host), true);
		assert.equal(bool('wasCarrying("Lantern")', host), false);
		assert.equal(bool('hasJustReceived("Lantern")', host), true);
		assert.equal(bool('hasJustLost("Lantern")', host), false);
		assert.equal(num('prev.secondsAgo', host), 2);
		assert.equal(bool('some(prev.me.inventory.filter("Lantern"))', host), false);
	});

	it('hp / maxHP / isHurt', () => {
		assert.equal(num('me.hp'), 3);
		assert.equal(num('me.maxHP'), 5);
		assert.equal(bool('isHurt(me)'), true);
		const id = val('me.id');
		assert.equal(id.value.kind, 'string');
		assert.equal(id.value.kind === 'string' ? id.value.value : '', 'Guard');
	});

	it('min, max, sum and avg take a function over a list, and pick the lowest share of health, oneself included', () => {
		const shares = { Guard: { hp: 3, maxHP: 5 }, A: { hp: 1, maxHP: 5 }, B: { hp: 5, maxHP: 5 }, Player: { hp: 4, maxHP: 5 } };
		const host = world({ hp: (who) => shares[who.id as keyof typeof shares] });
		assert.equal(num('others.min(u => u.hp / u.maxHP)', host), 0.2);
		assert.equal(num('others.max(u => u.hp)', host), 5);
		assert.equal(num('others.sum(u => u.hp)', host), 10);
		const nobody = val('others.filter("nobody").min(u => u.hp)', host);
		assert.equal(nobody.error, undefined, nobody.error?.message);
		assert.equal(nobody.value.kind, 'absent');
		const lowest = 'me.hp / me.maxHP <= others.min(u => u.hp / u.maxHP) ? me : others.minBy(u => u.hp / u.maxHP)';
		const pick = val(lowest, host);
		assert.equal(pick.value.kind === 'entity' ? pick.value.value.id : pick.error?.message, 'A');
		const hurtMe = world({ hp: (who) => (who.id === 'Guard' ? { hp: 1, maxHP: 5 } : { hp: 4, maxHP: 5 }) });
		const self = val(lowest, hurtMe);
		assert.equal(self.value.kind === 'entity' ? self.value.value.id : self.error?.message, 'Guard');
	});

	it('isHurt is false at 0 hp', () => {
		const it = dummyEntity('Witch', {
			tags: ['character'],
			fields: {
				hp: { kind: 'number', value: 0 },
				maxHP: { kind: 'number', value: 12 },
			},
		});
		const host = world({
			hp: (who) => who.id === 'Witch' ? { hp: 0, maxHP: 12 } : { hp: 3, maxHP: 5 },
		});
		host.bindings = { ...host.bindings, it: { kind: 'entity', value: it } };
		assert.equal(bool('isHurt(it)', host), false);
		assert.equal(bool('isHurt(me)', host), true);
	});

	it('isHurt reads snapshot hp on it when lookup finds nothing', () => {
		const it = dummyEntity('Witch', {
			tags: ['character'],
			fields: {
				hp: { kind: 'number', value: 2 },
				maxHP: { kind: 'number', value: 12 },
			},
		});
		const host = world({
			hp: (who) => who.id === 'Guard' ? { hp: 3, maxHP: 5 } : undefined,
		});
		host.bindings = { ...host.bindings, it: { kind: 'entity', value: it } };
		assert.equal(bool('isHurt(it)', host), true);
		assert.equal(bool('isHurt(me)', host), true);
	});

	it('host events filter theft', () => {
		assert.equal(bool('some(events.filter("theft"))'), true);
		assert.equal(bool('some(events.filter("theft").nearby(16))'), true);
	});

	it('safe dot on absent; Player.isNear needs a call', () => {
		assert.equal(val('items.find("nope").inventory').value.kind, 'absent');
		assert.ok(val('Player.isNear').error);
	});

	it('unary relation f(x) ≡ f(x, me)', () => {
		assert.equal(bool('isNear(A)'), bool('isNear(A, me)'));
		assert.equal(bool('isReachable(A)', world({ pathDistance: xz })), bool('isReachable(A, me)', world({ pathDistance: xz })));
	});

	it('approaching / departing list filters', () => {
		const cache = new SampleCache();
		const me = posed('Guard', { x: 0, z: 0, tags: ['character'] });
		const A = posed('A', { x: 10, z: 0, tags: ['character'] });
		const theft = posed('Theft', { x: 10, z: 0, tags: ['theft'] });
		const host = world({
			cache,
			me,
			others: [A],
			bindings: {
				A: { kind: 'entity', value: A },
				events: { kind: 'list', value: [{ kind: 'entity', value: theft }] },
			},
		});
		bool('isApproaching(A, me)', host);
		num('distance(me, events.find("theft"))', host);
		cache.commit();
		A.x = 6;
		theft.x = 6;
		assert.equal(bool('isApproaching(A, me)', host), true);
		assert.equal(bool('isDeparting(A, me)', host), false);
		const closing = val('others.approaching()', host);
		assert.equal(closing.value.kind, 'list');
		if (closing.value.kind === 'list') {
			assert.equal(closing.value.value.length, 1);
		}
		assert.deepEqual(val('others.approaching()', host).value, val('approaching(others)', host).value);
		const chain = val('events.filter("theft").nearby(16).approaching()', host);
		assert.equal(chain.value.kind, 'list');
		if (chain.value.kind === 'list') {
			assert.equal(chain.value.value.length, 1);
		}
		cache.commit();
		A.x = 6;
		assert.equal(bool('isApproaching(A, me)', host), false);
		A.x = 11;
		assert.equal(bool('isDeparting(A, me)', host), true);
	});

	it('reads what models write for a tag test in the language\'s own form', () => {
		const none = ():boolean => false;
		for (const [written, plain] of [
			[`units.filter(u => u.is('Witch'))`, `units.filter(u => u is 'Witch')`],
			[`units.filter(u => u.kind === 'Witch' || u.role == "Archer")`, `units.filter(u => u is 'Witch' || u is "Archer")`],
			[`units.filter(u => u.kind != 'Witch')`, `units.filter(u => !(u is 'Witch'))`],
			[`others.find(i => i == 'Flint')`, `others.find(i => i is 'Flint')`],
			[`units.filter(u => u !== 'Witch')`, `units.filter(u => !(u is 'Witch'))`],
			[`units.filter(u => u.hp !== 3)`, `units.filter(u => u.hp !== 3)`],
			[`units.filter(u => u.name === 'Flint').minBy(u => u.hp)`, `units.filter(u => u is 'Flint').minBy(u => u.hp)`],
			[`me == 'Flint' && u.hp > 3`, `me == 'Flint' && u.hp > 3`],
			[`units.filter(u => u is 'Witch')`, `units.filter(u => u is 'Witch')`],
			['not ( lexable "', 'not ( lexable "'],
		]) {
			assert.equal(plainTagTests(written, none), plain);
		}
		assert.equal(plainTagTests(`others.filter((u) => u == 'Oak')`, none), `others.filter((u) => u is 'Oak')`, 'a lambda with its param in brackets');
		assert.equal(plainTagTests(`others.filter(u => u.kind == 'Oak')`, (name) => name === 'kind'), `others.filter(u => u.kind == 'Oak')`, 'a field the host really gives');
		const A = { id: 'Flint', tags: ['Blade'], x: 0 };
		const host:CatalogInputs = { me: { id: 'me', tags: [] }, others: [A], items: [], cache: new SampleCache() };
		assert.equal(bool(plainTagTests(`some(others.filter(u => u.name == 'Flint'))`, none), host), true, 'by its name too');
		assert.equal(bool(plainTagTests(`some(others.filter(u => u.kind == 'Blade'))`, none), host), true);
	});

	it('approaching is its own walk: walking up to someone does not make them approach', () => {
		const me = { id: 'me', tags: [] as string[], x: 0 };
		const A = { id: 'A', tags: [] as string[], x: 10 };
		const cache = new SampleCache();
		const host:CatalogInputs = {
			me,
			others: [A],
			items: [],
			cache,
			point: (who) => [(who as typeof me).x, 0],
			distance: (a, b) => Math.abs((a as typeof me).x - (b as typeof me).x),
			bindings: { A: { kind: 'entity', value: A } },
		};
		bool('isApproaching(A, me)', host);
		bool('isApproaching(me, A)', host);
		cache.commit();
		me.x = 4;
		assert.equal(bool('isApproaching(A, me)', host), false, 'I walked, A stood still');
		assert.equal(bool('isApproaching(me, A)', host), true);
		cache.commit();
		A.x = 8;
		assert.equal(bool('isApproaching(A, me)', host), true, 'A walked');
		assert.equal(bool('isDeparting(A, me)', host), false);
	});

	it('clamp / softClamp; list as evaluate result', () => {
		assert.equal(num('clamp(4)'), 1);
		assert.equal(num('clamp(-1)'), 0);
		assert.ok(num('softClamp(1)') > 0 && num('softClamp(1)') < 1);
		assert.equal(val('others').value.kind, 'list');
	});
});

describe('watchScore', () => {
	it('absent 0; bool trueScore; number clamp; rawOverOne queues 1', () => {
		assert.equal(watchScore({ kind: 'absent' }).score, 0);
		assert.equal(watchScore({ kind: 'bool', value: true }).score, 0.51);
		assert.equal(watchScore({ kind: 'bool', value: true }, 0.7).score, 0.7);
		assert.equal(watchScore({ kind: 'number', value: 0.2 }).score, 0.2);
		const over = watchScore({ kind: 'number', value: 4 });
		assert.equal(over.score, 1);
		assert.equal(over.scold, ScoldReason.RawOverOne);
		assert.equal(watchScore({ kind: 'list', value: [] }).scold, ScoldReason.TypeError);
	});
});

describe('stringify', () => {
	it('defaults: bool, number, name, list; absent empty', () => {
		const cat = buildCatalog(world());
		assert.equal(stringifyVal({ kind: 'absent' }, cat), '');
		assert.equal(stringifyVal({ kind: 'bool', value: true }, cat), 'true');
		assert.equal(stringifyVal({ kind: 'entity', value: dummyEntity('Lantern') }, cat), 'Lantern');
	});

	it('manhattan / chebyshev / inSquare use host.at', () => {
		const host = world({
			point: (who) => {
				const p = who as Partial<Posed>;
				return [p.x ?? 0, p.z ?? 0];
			},
		});
		assert.equal(num('manhattan(me, A)', host), 5);
		assert.equal(num('chebyshev(me, B)', host), 12);
		assert.equal(bool('inSquare(me, A, 5)', host), true);
		assert.equal(bool('inSquare(me, B, 5)', host), false);
	});

	it('isBusy / doing read entity fields; listCap lifts selector cap', () => {
		const mira = dummyEntity('Mira', {
			tags: ['character'],
			fields: {
				busy: { kind: 'bool', value: true },
				verb: { kind: 'string', value: 'go_to' },
			},
		});
		const host = world({
			bindings: {
				...world().bindings,
				Mira: { kind: 'entity', value: mira },
			},
		});
		assert.equal(bool('isBusy(Mira)', host), true);
		assert.equal(bool('doing(Mira, "go_to")', host), true);
		assert.equal(bool('doing(Mira, "wait")', host), false);
		const rows = range(40).map((i) => dummyEntity(`U${i}`, { tags: ['character'] }));
		const cat = buildCatalog({
			...world(),
			listCap: 40,
			bindings: {
				units: {
					kind: 'list',
					value: rows.map((e) => ({ kind: 'entity' as const, value: e })),
				},
			},
		});
		const r = evaluate('units', cat);
		assert.equal(r.error, undefined);
		assert.equal(r.value.kind, 'list');
		assert.equal(r.value.kind === 'list' ? r.value.value.length : 0, 40);
	});
});

describe('lex', () => {
	it('reads a regex literal where a value starts, and / after a value as division', () => {
		const kinds = (src:string):string[] => lex(src).map((tok) => `${tok.kind}:${tok.raw}`);
		assert.deepEqual(kinds('a / b'), ['ident:a', 'slash:/', 'ident:b', 'eof:']);
		assert.deepEqual(kinds('f(x) / 2 / n'), ['ident:f', 'lp:(', 'ident:x', 'rp:)', 'slash:/', 'num:2', 'slash:/', 'ident:n', 'eof:']);
		assert.deepEqual(kinds(String.raw`name.matches(/^Fire\/[a/]/i)`), ['ident:name', 'dot:.', 'ident:matches', 'lp:(', String.raw`str:^Fire\/[a/]`, 'rp:)', 'eof:']);
		assert.deepEqual(kinds('x == /a b/'), ['ident:x', 'eq:==', 'str:a b', 'eof:']);
	});

	it('reads a starred name as the name, and a * between values as times', () => {
		const kinds = (src:string):string[] => lex(src).map((tok) => `${tok.kind}:${tok.raw}`);
		assert.deepEqual(kinds('isNear(me, *Well*) && *Gate || Hut*'), ['ident:isNear', 'lp:(', 'ident:me', 'comma:,', 'ident:Well', 'rp:)', 'amp:&&', 'ident:Gate', 'pipe:||', 'ident:Hut', 'eof:']);
		assert.deepEqual(kinds('a *b * 2*c - hp*-1'), ['ident:a', 'star:*', 'ident:b', 'star:*', 'num:2', 'star:*', 'ident:c', 'minus:-', 'ident:hp', 'star:*', 'minus:-', 'num:1', 'eof:']);
	});

	it('reads \\n in a quoted string as a new line and \\t as a tab, and any other escape as its character', () => {
		assert.equal(lex(String.raw`"line one\nline two"`)[0].raw, 'line one\nline two');
		assert.equal(lex(String.raw`"a\tb"`)[0].raw, 'a\tb');
		assert.equal(lex(String.raw`"say \"hi\""`)[0].raw, 'say "hi"');
	});
});

describe('sentences, templates and the rest of the language', () => {
	it('reads a function as a sentence, its first arg in front, the same as its call', () => {
		for (const [sentence, call] of [
			['me is hurt', 'isHurt(me)'],
			['A is near me', 'isNear(A, me)'],
			['me is near Lantern', 'isNear(me, Lantern)'],
			['me is carrying Lantern', 'isCarrying(me, Lantern)'],
			['me has sightline B', 'hasSightline(me, B)'],
			['me is near others.filter("character").first()', 'isNear(me, others.filter("character").first())'],
		]) {
			const a = val(sentence);
			assert.equal(a.error, undefined, `${sentence}: ${a.error?.message}`);
			assert.deepEqual(a.value, val(call).value, sentence);
		}
		assert.equal(num('me distance A < 6 ? 1 : 0'), 1, 'a sentence binds tighter than a comparison');
		assert.equal(bool('others.filter(u => u is near me).length == 2 || count(others.filter(u => u is near me)) == 2'), true);
	});

	it('negates a sentence with one not anywhere among its words', () => {
		assert.equal(bool('me is not near B'), true);
		assert.equal(bool('me not is near B'), true);
		assert.equal(bool('me is near not B'), bool('!isNear(me, B)'));
		assert.equal(bool('Lantern is not "key"'), false);
	});

	it('takes the longest name that is a function, and refuses words that name none', () => {
		assert.equal(bool('me is near A'), true, 'isNear(me, A), not is(me, near…)');
		assert.match(val('me is nearish A').error?.message ?? '', /names no function/);
		assert.throws(() => evaluate('me is hurt is hurt', buildCatalog(world())).error === undefined || (() => { throw new Error(); })());
	});

	it('is is a function: a name, a tag, or the same thing', () => {
		assert.equal(bool('is(Lantern, "key")'), true);
		assert.equal(bool('Lantern is Lantern'), true);
	});

	it('joins text with +, and takes %, the bare Math names and a seeded random', () => {
		const r = val('"Hello, " + A');
		assert.deepEqual(r.value, { kind: 'string', value: 'Hello, A' });
		assert.equal(num('7 % 3'), 1);
		assert.equal(num('round(2.6) + floor(1.9) + abs(-2) + pow(2, 3)'), 3 + 1 + 2 + 8);
		const draws = (seed:number):number[] => {
			let s = seed;
			const host = world({ random: () => ((s = (s * 16807) % 2147483647) / 2147483647) });
			return [num('random()', host), num('random()', host)];
		};
		assert.deepEqual(draws(7), draws(7), 'the same seed draws the same');
	});

	it('stops && and || at the left side as JavaScript does; on numbers they stay min and max', () => {
		let asked = 0;
		const host = world({ functions: { ask: () => {
			asked += 1;
			return { kind: 'bool', value: true };
		} } });
		assert.equal(bool('false && ask()', host), false);
		assert.equal(bool('true || ask()', host), true);
		assert.equal(asked, 0);
		assert.equal(bool('true && ask()', host), true);
		assert.equal(asked, 1);
		assert.equal(num('2 || 5'), 5);
		assert.equal(num('0 && 5'), 0);
	});
});
