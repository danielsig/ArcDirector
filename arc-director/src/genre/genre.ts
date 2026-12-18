import { Character } from '../character/Character.js';
import { STOCK_TRADE_VERBS, STOCK_VERBS, type VerbDef } from '../arc/stock-verbs.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { VerbArgs, VerbHandler } from '../director/director-types.js';
import { Feature } from '../director/Feature.js';
import type { CrowdSettings } from '../world/mover.js';
import { WorldVerbsFeature } from '../world/WorldVerbsFeature.js';

/** How fighters fight, in an RPG and a MOBA alike. A blow, once begun, is not to be broken off. */
const FIGHT_VERB_DEFS = {
	attack: { args: { target: 'id?' }, impact: 0.9 },
	block: { args: { target: 'id?' }, help: 'guard up against them, or the nearest enemy, for a moment', impact: 0.9 },
	heal: { args: { target: 'id?' }, impact: 0.9 },
	protect: { args: { target: 'id?' }, help: 'stand between an ally and the threat, then attack that threat', impact: 0.9 },
} as const satisfies { [verb:string]:VerbDef };

/** An RPG's verbs: what characters wear, how they rest, and how they fight. Stealing is its own (`withStealing`). */
export const STOCK_RPG_VERB_DEFS = {
	equip: { args: { item: 'id', slot: 'string?' } },
	unequip: { args: { slot: 'string' } },
	sit: { args: { target: 'id?' }, help: 'goes to that chair, or the nearest free one, and stays sat until you walk off', seen: 'sitting' },
	sleep: { args: { target: 'id?', seconds: 'number?' }, help: 'goes to that bed, or the nearest free one, and sleeps: you hear nothing until you wake', seen: 'sleeping' },
	...FIGHT_VERB_DEFS,
} as const satisfies { [verb:string]:VerbDef };

/** A MOBA's verbs: how its heroes fight, beside their abilities. */
export const STOCK_MOBA_VERB_DEFS = FIGHT_VERB_DEFS;

/** One of the game's own attacks and spells: a verb used on someone. */
const ABILITY_DEF = { args: { target: 'id' }, impact: 0.9 } as const satisfies VerbDef;

/** A genre verb as the game runs it: its handler, or its handler and the help line the game's own rules call for. */
type GenreVerb<TEntity, TArgMap> = VerbHandler<TEntity, Character<TEntity>, VerbArgs<TArgMap>> | { help?:string; handler:VerbHandler<TEntity, Character<TEntity>, VerbArgs<TArgMap>> };

/** What a game gives `withRPG` or `withMOBA`: a handler for each of the genre's verbs it has, and its abilities. */
type GenreHost<TEntity, TDefs extends { readonly [verb:string]:VerbDef }> = {
	[TVerb in keyof TDefs]?:GenreVerb<TEntity, TDefs[TVerb]['args']>;
} & {
	/** The game's own attacks and spells, each its own verb used on someone: `hex(target)`, `cleave(target)`. */
	abilities?:{ readonly [arg:string]:GenreVerb<TEntity, typeof ABILITY_DEF.args> };
};

export type RPGHost<TEntity = unknown> = GenreHost<TEntity, typeof STOCK_RPG_VERB_DEFS>;
export type MOBAHost<TEntity = unknown> = GenreHost<TEntity, typeof STOCK_MOBA_VERB_DEFS>;

/** Any genre verb: a handler whose args the schema checks before it runs. */
type AnyGenreVerb<TEntity> = VerbHandler<TEntity, Character<TEntity>, never> | { help?:string; handler:VerbHandler<TEntity, Character<TEntity>, never> };

/** A verb as the director registers it. */
type GenreVerbEntry<TEntity> = { name:string; def:VerbDef; handler:VerbHandler<TEntity, Character<TEntity>> };

/**
 * The verbs `host` handles, in the genre's order, then its abilities: each with its args, its help (the game's
 * own first), and its handler.
 */
function genreVerbs<TEntity>(defs:{ readonly [verb:string]:VerbDef }, { abilities = {}, ...verbs }:RPGHost<TEntity>):GenreVerbEntry<TEntity>[] {
	const own:{ readonly [key:string]:AnyGenreVerb<TEntity> | undefined } = verbs;
	const given:[string, VerbDef, AnyGenreVerb<TEntity>][] = [
		...Object.keys(defs).flatMap((name):[string, VerbDef, AnyGenreVerb<TEntity>][] => (own[name] ? [[name, defs[name]!, own[name]!]] : [])),
		...Object.entries(abilities).map(([name, verb]):[string, VerbDef, AnyGenreVerb<TEntity>] => [name, ABILITY_DEF, verb]),
	];
	return given.map(([name, def, verb]) => {
		const { help, handler } = typeof verb === 'function' ? { help: undefined, handler: verb } : verb;
		// The schema is checked before dispatch, so the args match what this handler was typed with.
		return { name, def: { ...def, help: help ?? def.help }, handler: handler as VerbHandler<TEntity, Character<TEntity>> };
	});
}

/** What each genre brings: its verbs, the stock verbs its default kit grants besides the rest, and its crowds. */
const GENRES = {
	/**
	 * An RPG: `equip`, `unequip`, `sit`, `sleep`, `attack`, `block`, `heal` and `protect`, each the game gives a handler for, and
	 * its own attacks and spells as `abilities`; characters get them, the stock verbs and `offer`. Crowds ring round
	 * whoever they come to, in line to trade or hand over.
	 */
	rpg: { defs: STOCK_RPG_VERB_DEFS, more: STOCK_TRADE_VERBS, crowd: { crowd: 'ring', verbs: { offer: 'line', give: 'line' } } },
	/** A MOBA: as an RPG, with its heroes' `attack`, `block`, `heal`, `protect` and `abilities`, and no `offer`. */
	moba: { defs: STOCK_MOBA_VERB_DEFS, more: [] },
} as const satisfies { [verb:string]:{ defs:{ readonly [verb:string]:VerbDef }; more:readonly string[]; crowd?:CrowdSettings } };

/**
 * A genre to start from (`withRPG(host)`, `withMOBA(host)`): its verbs, each registered with its args and help once the
 * game gives its handler, the stock verbs too, and, unless the host gives its own, the default kit and crowds.
 */
export class GenreFeature<TEntity = unknown> extends Feature<TEntity> {
	private _genre!:(typeof GENRES)[keyof typeof GENRES];
	private _verbs!:readonly GenreVerbEntry<TEntity>[];

	constructor(genre:keyof typeof GENRES, host:RPGHost<TEntity>) {
		super();
		this.configure(genre, host);
	}

	/** Be `genre` with `host`'s handlers from now on: added already, its verbs are registered again. */
	public configure(genre:keyof typeof GENRES, host:RPGHost<TEntity>):this {
		this._genre = GENRES[genre];
		this._verbs = genreVerbs(this._genre.defs, host);
		if (this.attached) {
			this.install();
		}
		return this;
	}

	public override install():void {
		const director = this.director;
		director
			.withVerbs((v) => {
				v.addStock();
				for (const { name, def, handler } of this._verbs) {
					v.add(name, { ...def, runner: Character, handler });
				}
			})
			.if(!director.defaultKit, (d) => d.withDefaultKit({ verbs: [...STOCK_VERBS, ...this._genre.more, ...this._verbs.map((verb) => verb.name)] }));
		const world = director.getFeature(WorldVerbsFeature);
		if ('crowd' in this._genre && !world?.crowd) {
			world?.configure({ crowd: this._genre.crowd });
		}
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link GenreFeature}, an RPG: `withRPG({ attack, heal, abilities: { hex } })`. */
		withRPG(host:RPGHost<TEntity>):this;
		/** {@link GenreFeature}, a MOBA: `withMOBA({ attack, abilities: { cleave } })`. */
		withMOBA(host:MOBAHost<TEntity>):this;
		getGenre():GenreFeature<TEntity> | undefined;
	}
}
export function withRPG<TEntity>(this:ArcDirector<TEntity>, host:RPGHost<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(GenreFeature<TEntity>, () => new GenreFeature<TEntity>('rpg', host), (genre) => genre.configure('rpg', host));
}
export function withMOBA<TEntity>(this:ArcDirector<TEntity>, host:MOBAHost<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(GenreFeature<TEntity>, () => new GenreFeature<TEntity>('moba', host), (genre) => genre.configure('moba', host));
}
