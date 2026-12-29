import { Feature } from '../director/Feature.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Gamemaster } from '../character/Gamemaster.js';
import { isRecord } from '../json.js';
import { seeded, seedOf } from '../random.js';
import { defined, range, sum, sumBy } from '../utils/collections.js';
import type { Mind } from './mind.js';
import type { ToolSpec } from './mind-types.js';

/** Most dice one call rolls, every term of every roll together, and most rolls of it. */
export const MAX_DICE = 100;
/** Most sides a die has. */
export const MAX_SIDES = 1000;

/** One term of dice notation, added or taken away: `count` dice of `sides` sides, or the plain number `count` without sides. */
export interface DiceTerm {
	sign:1 | -1;
	count:number;
	sides?:number;
}

/** Who rolls: what `withDice` takes. */
export interface DiceOptions<TEntity = unknown> {
	/** Whether `mind` is offered the `roll` tool. Default: a gamemaster's mind only. */
	canRoll?:(mind:Mind<TEntity>)=>boolean;
}

/** A term: a sign, then dice (`2d6`, `d20`) or a number. */
const TERM = /^([+-]?)(?:([1-9]\d*)?d(\d+)|(\d+))$/;

/** Notation as it is read and shown back: no spaces, lowercase. */
function tidy(notation:string):string {
	return notation.replace(/\s+/g, '').toLowerCase();
}

/** The terms of `notation` (`2d6+1d4-1`, spaces and case aside). Throws, in words a model reads, for anything else or past the caps. */
export function parseDice(notation:string):DiceTerm[] {
	const text = tidy(notation);
	const parts = text.match(/[+-]?[^+-]+/g) ?? [];
	const found = parts.map((part) => TERM.exec(part));
	if (parts.join('') !== text || found.length === 0 || found.some((m) => !m)) {
		throw new Error('dice is NdM dice and numbers joined by + or -, as in 2d6+1.');
	}
	const terms = found.map((m):DiceTerm => {
		const [, sign, count, sides, number] = m!;
		return { sign: sign === '-' ? -1 : 1, ...(number === undefined ? { count: Number(count ?? 1), sides: Number(sides) } : { count: Number(number) }) };
	});
	if (terms.some(({ sides }) => sides !== undefined && (sides < 2 || sides > MAX_SIDES))) {
		throw new Error(`A die has 2 to ${MAX_SIDES} sides.`);
	}
	return terms;
}

/**
 * `notation` rolled `times` times with `random`, a line each, every die shown and then the total: `2d6+1: 4, 5 + 1 = 10`.
 * Throws as {@link parseDice} does, and past {@link MAX_DICE} dice in all or {@link MAX_DICE} rolls.
 */
export function rollDice(notation:string, random:()=>number, times = 1):string {
	const terms = parseDice(notation);
	const dice = sumBy(terms, ({ count, sides }) => (sides === undefined ? 0 : count));
	// A roll of a plain number counts as one die, so `count` is capped too.
	if (Math.max(1, dice) * times > MAX_DICE) {
		throw new Error(`At most ${MAX_DICE} dice, and ${MAX_DICE} rolls, in one call.`);
	}
	const head = tidy(notation);
	return range(times).map(() => {
		const rolled = terms.map(({ sign, count, sides }) => ({ sign, values: sides === undefined ? [count] : range(count).map(() => 1 + Math.floor(random() * sides)) }));
		const shown = rolled.map(({ sign, values }, i) => `${i === 0 ? (sign < 0 ? '-' : '') : sign < 0 ? ' - ' : ' + '}${values.join(', ')}`).join('');
		const total = sumBy(rolled, ({ sign, values }) => sign * sum(values));
		return `${head}: ${shown}${rolled.flatMap(({ values }) => values).length > 1 ? ` = ${total}` : ''}`;
	}).join('\n');
}

/**
 * The `roll` tool: dice a mind rolls as it thinks and decides on, as a tabletop gamemaster does. Drawn from its director's
 * seed, by the runner, the game time and the notation, so that mind rolling the same at the same moment draws the same.
 * The same call again in one thought is refused, as any repeated call is; `count` rolls several at once. On every
 * director, offered to a gamemaster's mind unless `withDice` says whose.
 */
export class DiceFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:DiceOptions<TEntity> = {};

	public configure(options:DiceOptions<TEntity>):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override install():void {
		this.director.withTools((t) => t.add('roll', this.tool));
	}

	/** The `roll` tool: what `install` registers. */
	public get tool():ToolSpec<TEntity> {
		return {
			description: 'Roll dice, then decide by the result: dice like 2d6+1, count to roll it several times.',
			parameters: { type: 'object', additionalProperties: false, required: ['dice'], properties: { dice: { type: 'string' }, count: { type: 'integer', minimum: 1 } } },
			offered: (mind) => this._options.canRoll?.(mind) ?? mind.owner instanceof Gamemaster,
			isLookup: false,
			handler: (body, args, mind) => this.roll(mind, isRecord(args) ? args : {}),
		};
	}

	private roll(mind:Mind<TEntity>, { dice, count = 1 }:{ [arg:string]:unknown }):string {
		if (typeof dice !== 'string') {
			throw new Error('roll needs dice, as in 2d6+1.');
		}
		if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
			throw new Error('count is a whole number from 1.');
		}
		return rollDice(dice, seeded(seedOf(`${mind.owner.id} ${tidy(dice)} ${count}`, Math.round(this.director.time * 1000))), count);
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link DiceFeature}, on every director: `withDice({ canRoll: () => true })` lets every mind roll, `() => false` none. */
		withDice(options:DiceOptions<TEntity>):this;
		getDice():DiceFeature<TEntity> | undefined;
	}
}
export function withDice<TEntity>(this:ArcDirector<TEntity>, options:DiceOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(DiceFeature<TEntity>, () => new DiceFeature<TEntity>(), (dice) => dice.configure(options));
}
