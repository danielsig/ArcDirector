import { readIDList } from '../arc/id-list.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { Law } from '../arc/laws.js';
import type { VerbRegistry } from '../arc/stock-verbs.js';
import { mapArc, mapExpr } from '../mind/ids.js';
import { evaluate } from '../expr/eval.js';
import { buildCatalog, dummyEntity, type CatalogInputs } from '../expr/natives.js';
import { LIST_CAP, type Catalog, type ExprEntity, type ExprVal } from '../expr/expr-types.js';
import { RESERVED_TAGS } from '../world/world-types.js';
import type { Character } from '../character/Character.js';
import type { Collective } from './Collective.js';
import type { WatchKernels } from '../director/Feature.js';
import { shortTags } from './tags.js';
import { uniq } from '../utils/collections.js';

/**
 * What a character is at, as `isBusy` and `doing` read it: `busy`, its verb, and what it is at in a kit's words where one
 * says (`gathering Wood`).
 */
export function doingFields<TEntity>(character:Character<TEntity>):NonNullable<ExprEntity['fields']> {
	return {
		busy: { kind: 'bool', value: character.busy },
		verb: { kind: 'string', value: character.verb },
		ordered: { kind: 'bool', value: !!character.orders },
		...character.work ? { doing: { kind: 'string', value: character.work } as const } : {},
	};
}

/** A character as its collective sees it in `units`: its tags (the collective's own shortened), and what it is at. */
export function memberEntity<TEntity>(character:Character<TEntity>, collectiveID:string):ExprEntity {
	return dummyEntity(character.id, {
		tags: shortTags(collectiveID, character.tags),
		fields: doingFields(character),
	});
}

/** The characters a commander orders, as `units` in its watches; a group's name picks its units (`units.filter("Patrol")`). */
export function unitsKernels<TEntity>(commanderID:string, characters:readonly Character<TEntity>[]):WatchKernels {
	const units = characters.map((character) => {
		const entity = memberEntity(character, commanderID);
		return character.collective ? { ...entity, tags: [...entity.tags, character.collective.id] } : entity;
	});
	return { bindings: { units: asList(units) }, listCap: Math.max(LIST_CAP, characters.length) };
}

export function asList(entities:ExprEntity[]):ExprVal {
	return {
		kind: 'list',
		value: entities.map((e) => ({ kind: 'entity' as const, value: e })),
	};
}

/**
 * `base` plus `units` (every member still standing but the commander) and `allUnits`. `me` is whom `base` was built for, as a
 * member, so a unit's own law or arc reads itself; or `as`, when the view is someone else's (its mind's, through a
 * member's eyes, is its commander's).
 */
function collectiveKernels<TEntity>(base:CatalogInputs, collective:Collective<TEntity>, as?:Character<TEntity>):CatalogInputs {
	const all = collective.standing;
	const troops = collective.getFollowers();
	const self = as ?? all.find((c) => c.id === base.me?.id);
	const member = self && memberEntity(self, collective.id);
	const me = member && base.me?.id === self.id
		? { ...base.me, tags: uniq([...base.me.tags, ...member.tags]), fields: { ...base.me.fields, ...member.fields } }
		: member ?? base.me ?? dummyEntity(collective.id, { tags: [RESERVED_TAGS.character] });
	return {
		...base,
		me,
		// Room for every member in `units`, never less than any other list gets: a squad of two still sees four foes.
		listCap: Math.max(all.length, base.listCap ?? LIST_CAP),
		bindings: {
			...base.bindings,
			me: { kind: 'entity', value: me },
			units: asList(troops.map((c) => memberEntity(c, collective.id))),
			allUnits: asList(all.map((c) => memberEntity(c, collective.id))),
		},
	};
}

export function buildCollectiveCatalog<TEntity>(base:CatalogInputs, collective:Collective<TEntity>, as?:Character<TEntity>):Catalog {
	return buildCatalog(collectiveKernels(base, collective, as));
}

/** The ids a value picks, each once: entities, lists of them, or ids. */
export function idsInVal(value:ExprVal):string[] {
	const ids:string[] = [];
	const take = (v:ExprVal):void => {
		if (v.kind === 'entity') {
			ids.push(v.value.id);
		}
		else if (v.kind === 'list') {
			v.value.forEach(take);
		}
		else if (v.kind === 'string' && v.value) {
			ids.push(v.value);
		}
	};
	take(value);
	return uniq(ids);
}

/** The members a `who` value names. */
function membersFromVal<TEntity>(value:ExprVal, collective:Collective<TEntity>):Character<TEntity>[] {
	const out:Character<TEntity>[] = [];
	for (const id of idsInVal(value)) {
		const member = collective.character(id);
		if (member) {
			out.push(member);
		}
	}
	return out;
}

export function evaluateWho<TEntity>(who:string, catalog:Catalog, collective:Collective<TEntity>):Character<TEntity>[] {
	const r = evaluate(who, catalog);
	if (r.error) {
		return [];
	}
	return membersFromVal(r.value, collective);
}

/**
 * Why `who` picks no unit: the error that stopped it reading, else that it picks none. A list of IDs (`[Guard4, Guard5]`)
 * is named as each reader knows them.
 */
export function noUnitReason(who:string, catalog:Catalog | undefined):NamingText {
	const ids = readIDList(who);
	if (ids) {
		return (name) => `${ids.map(name).join(', ')} picks no unit`;
	}
	const error = catalog && evaluate(who, catalog).error;
	return error ? `cannot read ${who}: ${error.message}` : `${who} picks no unit`;
}

/** Whether a collective's own `law` reaches `member`: its `who` names that member. */
export function lawMatches<TEntity>(law:Law, member:Character<TEntity>, whoCatalog:Catalog, collective:Collective<TEntity>):boolean {
	return evaluateWho(law.who, whoCatalog, collective).includes(member);
}

/** Whether `law` needs a collective to make sense: it reads `units` or `allUnits`. */
export function usesCollective(law:Law, verbs:VerbRegistry):boolean {
	const words = new Set<string>();
	const note = (word:string):string => {
		words.add(word);
		return word;
	};
	mapExpr(law.who, note);
	mapExpr(law.watch, note);
	mapExpr(law.until ?? '', note);
	mapArc(law.arc, verbs, note);
	return words.has('units') || words.has('allUnits');
}
