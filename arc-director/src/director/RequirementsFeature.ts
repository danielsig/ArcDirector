import { Channel } from '../arc/Channel.js';
import type { ArcResult } from '../arc/arc-types.js';
import { argKind, type VerbDef } from '../arc/stock-verbs.js';
import type { Character } from '../character/Character.js';
import { namingText, parseTextWithIDs, readTextWithIDs, showNamingText, showTextWithIDs, type NameOf, type NamingText, type TextWithIDs } from '../character/text-with-ids.js';
import { catalogEntities, evaluate } from '../expr/eval.js';
import { needleMatch } from '../expr/expr-types.js';
import { internalsOf } from '../internals.js';
import type { Mind } from '../mind/mind.js';
import type { Catalog } from '../expr/expr-types.js';
import type { Transfer } from '../world/world-types.js';
import type { Made } from '../world/worldbuilding-types.js';
import { groupBy, isEqual } from '../utils/collections.js';
import type { ArcDirector } from './ArcDirector.js';
import type { ItemRequirement, Requirement, RunnerCall, VerbRequirement } from './director-types.js';
import { Feature, type PromptPart } from './Feature.js';

/** A requirement's fields that are not args of its verb. */
const FIELDS:ReadonlySet<string> = new Set(['verb', 'condition', 'reason']);

/** The verb a gamemaster sets its requirements with. */
const REQUIREMENTS_VERB = 'requirements';

/** The most requirements a gamemaster keeps in force: they are in its prompt every thought. */
const MOST_SET = 12;

/**
 * `requirements(table)`: a gamemaster's, its args and help. The whole table at once, a line in force kept by writing it
 * again, so a rule changed is one line rewritten.
 */
const REQUIREMENTS_VERB_DEF = {
	args: { table: 'text' },
	help: 'replaces every requirement with these lines, one rule a line: a step, need= the watch on me that must hold for whoever does it, why= what they are told; keep each line in force you do not change: requirements(table="use(item=ItemA, target=ThingA) need=isCarrying(me, \\"ItemB\\") why=\\"it needs ItemB\\"")',
	channels: Channel.None,
	impact: 0,
} as const satisfies VerbDef;

/** One line of a gamemaster's table, read whole: a step (no parentheses in its args outside quotes), its watch, and what whoever fails it is told. */
const LINE = /^(\w+)\(((?:[^()"]|"[^"]*")*)\)\s+need=(.+?)(?:\s+why="([^"]*)")?$/;

/** The args written in a step's parentheses, split at the commas outside quotes: each `name=value`, or a value alone. */
const ARGS = /(?:[^,"]|"[^"]*")+/g;

/** Whether `rule` is on a verb, not on an item. */
function isOnVerb(rule:Requirement):rule is VerbRequirement {
	return 'verb' in rule;
}

/** The lines of a table: split at new lines, and at each `;` outside quotes and parentheses, as a model joins rules on one. */
function linesOf(table:string):string[] {
	const lines = [''];
	let depth = 0;
	let isQuoted = false;
	for (const char of table) {
		if (char === '\n' || (char === ';' && depth === 0 && !isQuoted)) {
			lines.push('');
			[depth, isQuoted] = [0, false];
			continue;
		}
		isQuoted = char === '"' ? !isQuoted : isQuoted;
		depth += isQuoted ? 0 : Number(char === '(') - Number(char === ')');
		lines[lines.length - 1] += char;
	}
	return lines.map((line) => line.trim());
}

/** The step `rule` is on: its verb and args. */
function stepOf({ condition, reason, ...step }:VerbRequirement):string {
	return JSON.stringify(Object.entries(step).sort());
}

/**
 * `rules` with those on the same step joined into one that any of them lets through. Whoever none lets through is told
 * every way: each one's reason, else what it needs.
 */
function joinAlternatives(rules:readonly VerbRequirement[]):VerbRequirement[] {
	return [...groupBy(rules, stepOf).values()].map((same) => (same.length === 1 ? same[0]! : {
		...same[0]!,
		condition: same.map((rule) => `(${rule.condition})`).join(' || '),
		reason: same.map((rule) => rule.reason ?? `needs ${rule.condition}`).join('; '),
	}));
}

/**
 * Requirements (`withRequirements`): a step whose {@link Requirement} is not met is refused before it starts, and an item
 * one is on passes to no one who does not meet it, however it goes (picked up, stolen, given, bought, taken out of a
 * chest). The game's rules are set in code. A mind whose kit has `requirements` (a gamemaster's) sets a table of its own
 * beside them, shown in its prompt; every feature hears of it ({@link Feature.changeMade}), so world-building journals
 * it, takes it back with its undo and sets it again on load.
 */
export class RequirementsFeature<TEntity = unknown> extends Feature<TEntity> {
	private _rules:readonly Requirement[] = [];
	/** The table a gamemaster set, by id, and the rules read from it. */
	private _set:{ table:TextWithIDs; rules:readonly Requirement[] } = { table: [''], rules: [] };

	/** Replaces the game's rules. One naming a verb, or an arg of it, that there is none of throws. */
	public set(rules:readonly Requirement[]):void {
		for (const rule of rules) {
			const problem = this.problemOf(rule);
			if (problem !== undefined) {
				throw new Error(`a requirement on ${isOnVerb(rule) ? rule.verb : rule.item}: ${problem}`);
			}
		}
		this._rules = rules;
	}

	public override install():void {
		this.director.withVerbs((v) => v.add(REQUIREMENTS_VERB, { ...REQUIREMENTS_VERB_DEF, handler: (call) => this.setBy(call) }));
	}

	/** The first rule of the verb whose args all name what the step does, by id or tag, unmet: its reason in the doer's names. */
	public override refuses(call:RunnerCall<TEntity>):ArcResult | undefined {
		const rules = this.all().filter((r):r is VerbRequirement => isOnVerb(r) && r.verb === call.verb);
		const { watches } = internalsOf(this.director);
		// The doer's view, built the first time a rule needs it.
		let catalog:Catalog | undefined;
		const view = ():Catalog | undefined => (catalog ??= watches.catalog(call.runner, call.body));
		const named = (key:string, want:unknown):boolean => {
			const seen = call.args[key] === want ? undefined : view();
			return call.args[key] === want || (!!seen && catalogEntities(seen).some((e) => e.id === call.args[key] && needleMatch(e, String(want))));
		};
		const rule = rules.find((r) => Object.entries(r).every(([key, want]) => FIELDS.has(key) || named(key, want)) && !watches.isMet(call.runner, r.condition, call.body, view));
		return rule && { status: 'failed', verb: call.verb, reason: this.reasonOf(rule) };
	}

	/** An item a rule is on, passing to a character who does not meet it: that rule's reason. */
	public override refusesTransfer({ thing, itemID, to }:Transfer<TEntity>, name:NameOf):string | undefined {
		const taker = this.characterAt(to);
		const rule = taker && this.all().find((r):r is ItemRequirement => !isOnVerb(r) && (r.item === thing || r.item === itemID) && !this.director.isMet(taker.id, r.condition));
		return rule && showNamingText(this.reasonOf(rule), name);
	}

	/** A gamemaster's table, in its own names, and how to change it, to a mind whose kit has `requirements`. */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		if (!mind.owner.activeVerbs().has(REQUIREMENTS_VERB)) {
			return undefined;
		}
		const table = showTextWithIDs(this._set.table, (id) => mind.nameOf(id)).trim();
		return { section: `Requirements: who may do what. A step whose requirement is not met is refused, whoever does it. Set them with ${REQUIREMENTS_VERB}: ${REQUIREMENTS_VERB_DEF.help}\nIn force: ${table ? `\n${table}` : 'none'}` };
	}

	/** Every rule in force: the game's, then the gamemaster's. */
	private all():readonly Requirement[] {
		return [...this._rules, ...this._set.rules];
	}

	/** What one who fails `rule` is told: its reason, else what it needs, ids in their names. */
	private reasonOf(rule:Requirement):NamingText {
		const reason = rule.reason ?? `needs ${rule.condition}`;
		const world = this.director.world;
		return typeof reason === 'string' && world ? namingText(parseTextWithIDs(reason, (word) => (world.find(word) === undefined ? undefined : word))) : reason;
	}

	/** Why `rule` cannot stand: a verb, or an arg of it, there is none of. */
	private problemOf(rule:Requirement):string | undefined {
		if (!isOnVerb(rule)) {
			return undefined;
		}
		const spec = this.director.verbs.get(rule.verb);
		const bad = spec ? Object.keys(rule).find((key) => !FIELDS.has(key) && !argKind(spec, key)) : rule.verb;
		return bad === undefined ? undefined : `no ${spec ? `arg ${bad}` : 'such verb'}`;
	}

	/** `call`'s table, read into ids from its writer's names as it is kept, so a replay reads it as kept: once set, every feature hears of it. */
	private setBy(call:RunnerCall<TEntity>):ArcResult {
		const book = call.runner.mind?.persona.names;
		const written = call.args.table;
		const table = typeof written === 'string' ? parseTextWithIDs(written, (word) => book?.idOf(word)) : readTextWithIDs(written);
		call.args.table = table;
		const catalog = internalsOf(this.director).watches.catalog(call.runner, call.body);
		return this.reportChange(call, () => this.setTable(table, catalog), { act: 'set the requirements', sets: REQUIREMENTS_VERB });
	}

	/**
	 * `table` in force in place of the gamemaster's own, which its undo puts back; refused naming the line at fault. Its
	 * lines on the same step are alternatives: any one lets the doer through.
	 */
	private setTable(table:TextWithIDs, catalog:Catalog | undefined):Made {
		const lines = linesOf(showTextWithIDs(table, (id) => id));
		const rules:VerbRequirement[] = [];
		for (const [i, line] of lines.entries()) {
			if (!line) {
				continue;
			}
			const rule = this.ruleOf(line);
			const problem = typeof rule === 'string' ? rule
				: this.problemOf(rule) ?? (catalog && evaluate(rule.condition, catalog).error !== undefined ? 'need= does not read as a watch' : undefined)
				?? (rules.some((other) => isEqual(other, rule)) ? 'it says the same as a line before it' : undefined);
			if (problem !== undefined) {
				return { ok: false, reason: `line ${i + 1}: ${problem}` };
			}
			rules.push(rule as VerbRequirement);
		}
		if (rules.length > MOST_SET) {
			return { ok: false, reason: `at most ${MOST_SET} requirements: keep those that matter most` };
		}
		const before = this._set;
		this._set = { table, rules: joinAlternatives(rules) };
		return { ok: true, undo: () => (this._set = before) };
	}

	/** One line of a table as its rule, its args named as its verb names them; why, where it reads as none. */
	private ruleOf(line:string):VerbRequirement | string {
		const read = LINE.exec(line);
		if (!read) {
			return 'a line is a step, then need= and why=';
		}
		const [, verb, written, condition, reason] = read;
		const names = Object.keys(this.director.verbs.get(verb!)?.args ?? {});
		const args = (written!.match(ARGS) ?? []).map((part) => part.trim()).filter(Boolean).map((part, k) => {
			const at = /^(\w+)\s*=\s*(.*)$/.exec(part);
			return [at ? at[1]! : names[k] ?? `${k + 1}`, (at ? at[2]! : part).replace(/^"(.*)"$/, '$1')];
		});
		return { verb: verb!, condition: condition!, ...reason ? { reason } : {}, ...Object.fromEntries(args) };
	}

	/** The character `entity` is in the world, if it is one. */
	private characterAt(entity:unknown):Character<TEntity> | undefined {
		const world = this.director.world;
		return entity === undefined ? undefined : this.director.characters().find((character) => world?.find(character.id) === entity);
	}
}

declare module './ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link RequirementsFeature}, after `withVerbs`: the game's rules, on a verb (`{ verb: 'use', item: 'Sushi', condition,
		 * reason }`) or an item (`{ item: 'Excalibur', condition: 'me is "Player"' }`), and a gamemaster's `requirements` verb.
		 */
		withRequirements(rules:readonly Requirement[]):this;
		getRequirements():RequirementsFeature<TEntity> | undefined;
	}
}
export function withRequirements<TEntity>(this:ArcDirector<TEntity>, rules:readonly Requirement[]):ArcDirector<TEntity> {
	this.configureFeature(RequirementsFeature<TEntity>, () => new RequirementsFeature<TEntity>());
	this.getFeature(RequirementsFeature<TEntity>)!.set(rules);
	return this;
}
