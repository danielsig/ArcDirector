import type { Channel } from '../arc/Channel.js';
import { hand, internalsOf } from '../internals.js';
import type { Arc, ArcResult, Step } from '../arc/arc-types.js';
import type { Law } from '../arc/laws.js';
import type { Rejected } from '../arc/compile.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { Character } from '../character/Character.js';
import type { Collective } from '../collective/Collective.js';
import type { Mind } from '../mind/mind.js';
import type { ArcFormat, Manner, MindEvent } from '../mind/mind-types.js';
import type { ExprVal, NativeFn } from '../expr/expr-types.js';
import type { Kit, KitSource, PersonaGoal } from '../character/character-types.js';
import type { JsonValue } from '../json.js';
import type { SeenObject } from '../perception/perception-types.js';
import { showNamingText, writtenText, type NameOf, type NamingText } from '../character/text-with-ids.js';
import { compact } from '../utils/collections.js';
import type { Deal } from '../world/deal.js';
import type { Transfer } from '../world/world-types.js';
import type { Offer } from '../world/offers.js';
import type { GroundNames } from '../world/points.js';
import type { BuildStep, Made } from '../world/worldbuilding-types.js';
import type { CriteriaVerdict } from '../judge/judge-types.js';
import type { ArcDirector } from './ArcDirector.js';
import type { ItemRow, ItemWords } from '../perception/carrying.js';
import type { Order, RunnerCall } from './director-types.js';
import type { ModelChat } from './ModelSlots.js';
import type { MemoryRecord } from '../memory/store.js';

/** No kit granted: one list for every runner each tick, so asking makes nothing. */
const NO_KITS:readonly Partial<Kit>[] = [];

/** What a feature's constructor hands the director that adds it: the one way to set its director. */
export interface FeatureFields<TEntity> {
	attach(director:ArcDirector<TEntity>):void;
}

/**
 * What a feature adds to the watch language ({@link Feature.watchKernels}): functions of its own, and values under names.
 * A value that costs something to find (a look around) is given by `lookup`, asked only when a watch reads a name no
 * binding gives.
 */
export interface WatchKernels {
	functions?:{ [name:string]:NativeFn };
	bindings?:{ [name:string]:ExprVal };
	lookup?:(name:string)=>ExprVal | undefined;
	listCap?:number;
}

/** One tick as a feature's tick hooks see it: game seconds passed, the game time now, and which intervals fired. */
export interface FeatureTick {
	dt:number;
	now:number;
	/** Some runner's laws and parked `when`s are asked this tick: its `watch` interval is up (`withIntervals`). */
	watch:boolean;
	/** The `think` interval fired: minds' watches are sampled, and goals asked. */
	think:boolean;
}

/**
 * What a feature puts in a mind's prompt, each in the place the prompt keeps for it (`mind/prompt.ts` lays them out and
 * words their headers, so the prompt reads the same whichever features fill it).
 */
export interface PromptPart {
	/** A map of the land, first in its prompt's changing part, ahead of how it feels: a model takes its shapes from it best there. */
	map?:string;
	/** How the mind feels now, first in its prompt's changing part after the map. */
	feeling?:string;
	/** Lines for what was said and heard lately, under short-term memory. */
	mentioned?:string;
	/** Lines for the names in a failed last result, under it. */
	lastResultArticles?:string;
	/** Open offers, one per line. */
	offers?:string;
	/** Quests it gives or is on, one per line, under its goals. */
	quests?:string;
	/** A block after the rest: after its owner's section (a gamemaster's), else after its laws (a collective's roster). */
	section?:string;
	/** The mark the map shows the mind at, which the standing rules name. */
	youSymbol?:string;
}

/** A reply held back until features review it ({@link Feature.review}). */
export interface HeldReply<TEntity> {
	/** The mind that wrote it. */
	mind:Mind<TEntity>;
	/** The whole reply, in ids. */
	arc:Arc;
	/** Its steps not started yet, as the parts that stand or fall apart (`replyUnits`): its units, then its body's chain. */
	parts:readonly Arc[];
	/** What the reviews before this one found, for those after to read: each adds its own (a simulation's report). */
	notes:NamingText[];
	signal?:AbortSignal;
}

/** A change a verb made to the game, as the feature that made it tells the others ({@link Feature.changeMade}). */
export interface Change {
	/** What it did, as its maker's conversation says it: `set wolf_hp to 40`. */
	act:string;
	/** What takes it back, where it can be. */
	undo?:()=>void;
	/**
	 * What it sets, by a key: it stands for each change of its verb before it whose key is the same, or begins with it and
	 * a space (`wolf_hp Gamemaster` for `wolf_hp Gamemaster Mira`), so a save need not keep those.
	 */
	sets?:string;
}

/** How `turn` was said in every one of `features`' words ({@link Feature.manner}), in order, each name as `name` calls it: `shouts angrily`; empty said plainly. */
export function mannerText<TEntity>(features:readonly Feature<TEntity>[], turn:Manner, name?:NameOf):string {
	return compact(features.map((feature) => feature.manner(turn))).map((words) => showNamingText(words, name)).filter(Boolean).join(' ');
}

/**
 * Something a director can do: hearing, talk, an RTS, a game's own. Added with `addFeature`, or a built-in by its
 * `with*` shortcut (`withMap`). Every hook is empty until a feature overrides it; the director calls each hook on
 * every feature, lowest `order` first, then in the order they were added. Hooks are synchronous but `prepare`, `review`
 * and `usesItem`, and each touches only its own feature's state.
 */
export abstract class Feature<TEntity = unknown> {
	private _director:ArcDirector<TEntity> | undefined;

	constructor() {
		hand(this, {
			attach: (director) => {
				if (this._director && this._director !== director) {
					throw new Error('ArcDirector: a feature belongs to one director');
				}
				this._director = director;
			},
		} satisfies FeatureFields<TEntity>);
	}

	/** Where its hooks run among the other features'. The built-ins keep the library's sequence; a game's own come after. */
	public readonly order:number = 100;

	/**
	 * The key a save keeps its state under (`'feelings'`): set, `ArcDirector.toJSON` keeps what {@link toJSON} returns and
	 * `ArcDirector.load` hands it to {@link load}. A word of its own, not the class name, which a minifier renames.
	 */
	public readonly saveKey:string | undefined = undefined;

	/** Whether it was added to a director yet. */
	protected get attached():boolean {
		return this._director !== undefined;
	}

	/** The director it was added to. Its hooks run only once it has one. */
	protected get director():ArcDirector<TEntity> {
		if (!this._director) {
			throw new Error('ArcDirector: this feature was never added (addFeature)');
		}
		return this._director;
	}

	/**
	 * What `make` does for `call`, as its step's result: made only once no feature refuses `change` ({@link refusesChange}),
	 * then every feature hears of it ({@link changeMade}).
	 */
	protected reportChange(call:RunnerCall<TEntity>, make:()=>Made, change:Omit<Change, 'undo'>):ArcResult {
		const features = internalsOf(this.director).features;
		const refused = writtenText((name) => features.reduce<string | undefined>((no, feature) => no ?? feature.refusesChange(call, name, change), undefined));
		const made:Made = refused === undefined ? make() : { ok: false, reason: refused };
		if (!made.ok) {
			return { status: 'failed', verb: call.verb, reason: made.reason ?? 'refused' };
		}
		features.forEach((feature) => feature.changeMade(call, { ...change, undo: made.undo }));
		return { status: 'ok', verb: call.verb, ...made.note === undefined ? {} : { reason: made.note } };
	}

	/** `order` from `authority` lands on `troops` now, as one it carried ({@link carriesOrder}): its result. */
	protected landOrder(authority:ArcRunner<TEntity>, order:Order, troops:readonly Character<TEntity>[]):ArcResult {
		return internalsOf(this.director).dispatcher.land(authority, order, troops);
	}

	/** Tells every feature that the changes it made under `sets` ended by themselves ({@link changeEnded}). */
	protected reportChangeEnded(sets:string):void {
		internalsOf(this.director).features.forEach((feature) => feature.changeEnded(sets));
	}

	/** Once, when added: register verbs, tools and senses through the director's registries. */
	public install():void {}

	/** Its state for a save, under its {@link saveKey}: anything `JSON.stringify` keeps; undefined keeps nothing. */
	public toJSON():unknown {
		return undefined;
	}

	/**
	 * Its state from a save, in place of what it holds: once `ArcDirector.load` cleared the runners, before they are rebuilt.
	 * Undefined when the save holds none for it (it had none, was not there yet, or keeps nothing: no `saveKey`), or when
	 * the runners were cleared: then it starts fresh, forgetting what came of the runners it had (`seems`' answers).
	 */
	public load(json:JsonValue | undefined):void {}

	/** The verbs changed (one added, removed, or given a handler): what it says in their help lines is said again. */
	public verbsChanged():void {}

	/** Each tick, before the mind queue samples the minds' watches. */
	public beforeWatches(tick:FeatureTick):void {}
	/** Each tick, once waits are settled, before characters move. */
	public beforeMoves(tick:FeatureTick):void {}
	/** Each tick, once characters moved. */
	public afterMoves(tick:FeatureTick):void {}
	/** Each tick, last before ready minds start thinking. */
	public beforeThoughts(tick:FeatureTick):void {}

	/**
	 * A character or collective joined the director: added once it is wired, or the feature added once it was. Those
	 * wired together are met once all are built and {@link runnersWired} has run, so each is met as it stands.
	 */
	public runnerAdded(runner:ArcRunner<TEntity>):void {}
	/**
	 * Every runner is built, from the specs or from a save once each feature loaded its part, and no feature has met
	 * one yet ({@link runnerAdded}): what runs as them may run.
	 */
	public runnersWired():void {}
	/** A character or collective left the director: removed, or every runner cleared. */
	public runnerRemoved(runner:ArcRunner<TEntity>):void {}
	/** `character` moved from collective `from` to `to`; undefined is on its own, with its own mind or the host's hands. */
	public characterMoved(character:Character<TEntity>, from?:Collective<TEntity>, to?:Collective<TEntity>):void {}

	/** The kind `tags` name, for a character or collective the director wires: all its tags (`Worker`), and its kit for a spec with none. */
	public kindOf(tags:readonly string[] | undefined):{ tags:string[]; kit:KitSource<TEntity> } | undefined {
		return undefined;
	}

	/**
	 * Whether `name` is a name this feature knows, so a reply that uses it is not turned down for naming something unknown,
	 * even when no character, collective or thing in the world has that name now (an RTS's kinds and sites, a quest).
	 */
	public isKnown(name:string):boolean {
		return false;
	}

	/**
	 * Who made or added what this feature keeps of `id` (a thing's controls), by id, and how a judge's case says it (`Bram's
	 * controls were added by Morgana`); none where it keeps nothing of it, or knows no one who did.
	 */
	public getMaker(id:string):{ maker:string; said:NamingText } | undefined {
		return undefined;
	}

	/** The ids of the things this feature keeps something of that `maker` made or added (the things it put controls on). */
	public getMadeBy(maker:string):readonly string[] {
		return [];
	}

	/** Whether `step`, once it runs, makes something called `name`, which the rest of its Arc may then aim at. */
	public isMaking(step:Step, name:string):boolean {
		return false;
	}

	/**
	 * Why `step`, in a reply `owner`'s mind wrote, could never work as written, asked as the reply is read so that it goes
	 * back for repair in the same thought (`add_control(Cage) { button(Send) { tell(Bram, "Hi") } }`: `Cage orders only
	 * whoever uses it, not Bram`). Only what no change in the world would mend; none where it could work.
	 */
	public stepProblem(owner:ArcRunner<TEntity>, step:Step):NamingText | undefined {
		return undefined;
	}

	/** Who of no part of `collective` its character `id` sees, in `mind`'s words (`EnemyKnight 12/28 hp 8m (in reach)`, `(in reach, no clear shot)`, `(out of reach)`): its roster says the nearest. */
	public othersSeenBy(id:string, collective:Collective<TEntity>, mind:Mind<TEntity>):{ name:string; away:number; text:string }[] {
		return [];
	}

	/**
	 * `collective`'s side at a glance for its mind's prompt (an RTS's stock, supply, queues and units grouped by kind),
	 * in place of its roster of every unit by name and their programs.
	 */
	public rosterStatus(collective:Collective<TEntity>):string | undefined {
		return undefined;
	}

	/** What `runner` may use now beyond its own kit (the kits of a story's threads under way for it), added to it each tick. */
	public getGrantedKits(runner:ArcRunner<TEntity>):readonly Partial<Kit>[] {
		return NO_KITS;
	}

	/** What it adds to the watch language for `runner`: bindings (an RTS side's numbers), or kernels of its own. */
	public watchKernels(runner:ArcRunner<TEntity>):WatchKernels | undefined {
		return undefined;
	}

	/** Places of the ground it names, where no thing need stand (a zone, a room of a house): found as things are, by watches (`isInside`), regions and building. */
	public namedGround():GroundNames | undefined {
		return undefined;
	}

	/** `mind` is about to think: what it should know by then, it is told now (hearing tells it what it hears). */
	public thoughtStarts(mind:Mind<TEntity>):void {}
	/**
	 * What `mind`'s prompt needs that takes waiting for (an embedding, a request of its own on `chat`, the model this
	 * thought holds, on its thread), got just before {@link promptPart} is asked.
	 */
	public async prepare(mind:Mind<TEntity>, chat:ModelChat):Promise<void> {}
	/** What it adds to `mind`'s prompt this thought. Called once a thought, so it may count thoughts. */
	public promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		return undefined;
	}

	/**
	 * Which of `mind`'s memories it keeps in mind as its prompt is built: rows of what it remembers taken before recall's,
	 * in at most half the room recall has, and shown among them by age. None where it keeps none.
	 */
	public keptInMind(mind:Mind<TEntity>):((record:MemoryRecord)=>boolean) | undefined {
		return undefined;
	}

	/**
	 * Whether `character` perceives `event`, about the characters and things `who`, as it happens (`ArcDirector.pushEvent`).
	 * Undefined: this feature has no say.
	 */
	public perceives(character:Character<TEntity>, event:MindEvent, who:readonly string[]):boolean | undefined {
		return undefined;
	}

	/** `event` happened (`ArcDirector.pushEvent`), after the minds that perceive it were told. */
	public happened(event:MindEvent):void {}

	/** What `selfID` sees from `body` (`SightFeature.seenBy`), with what it adds: `objects` as they are by default. */
	public seen(body:TEntity, selfID:string, objects:SeenObject[]):SeenObject[] {
		return objects;
	}

	/**
	 * Character `id` looked, for a mind that thinks through its eyes, and made out each of `salience` by id, with how much
	 * it stands before it (0–1: close and ahead most).
	 */
	public looked(id:string, salience:ReadonlyMap<string, number>):void {}

	/**
	 * How `turn` was said, in the word Current Conversation shows it with (`growls`, `angrily`, `over Charm1`), each name
	 * in it as its reader names it; features' words join in order.
	 */
	public manner(turn:Manner):NamingText | undefined {
		return undefined;
	}

	/** Why `arc`, a reply of `mind`'s that reads, would fail as it starts, and the turn that asks for another (no repair turn). */
	public replyCheck(mind:Mind<TEntity>, arc:Arc, format:ArcFormat):{ reason:string; hint:string } | undefined {
		return undefined;
	}

	/**
	 * Whether `step`, of a reply `mind` writes, waits for {@link review}: it does not start while the reply is written, and
	 * neither does what the reply writes after it.
	 */
	public isReviewed(mind:Mind<TEntity>, step:Step):boolean {
		return false;
	}

	/**
	 * Which parts of `reply` may not run, each with why, asked once its writer's thought let go of its model and before any
	 * of them starts: the features in order, each one asked of the parts the ones before it let stand.
	 */
	public async review(reply:HeldReply<TEntity>):Promise<readonly Rejected[]> {
		return [];
	}

	/** `mind` reached `goal`, by its `until` or its own word: it is a goal no more. */
	public goalReached(mind:Mind<TEntity>, goal:PersonaGoal):void {}

	/** A Verifier ruled on the criteria it held `runner` to (`addVerifier`): met, or let go once its rounds ran out. */
	public criteriaVerified(runner:ArcRunner<TEntity>, verdict:CriteriaVerdict):void {}

	/**
	 * What it knows that answers `args` (`recall`'s `{ query, k }`) for `mind`, looking from `body`, beside memory: rows `recall`
	 * lists after memory's, and a note on a line of its own (its topics, no such name). Undefined: nothing to add.
	 */
	public recalled(mind:Mind<TEntity>, args:unknown, body:TEntity):{ rows:readonly string[]; note?:string } | undefined {
		return undefined;
	}

	/**
	 * `recall`'s description for `mind` where this feature makes it search more than memory, and the standing rules say
	 * so; undefined leaves it be.
	 */
	public recallDescription(mind:Mind<TEntity>):string | undefined {
		return undefined;
	}

	/** Why `call`, a host verb about to start, may not (its reason), or nothing: the first feature that refuses ends it. */
	public refuses(call:RunnerCall<TEntity>):ArcResult | undefined {
		return undefined;
	}

	/**
	 * Whether `runner` may order `character`, beyond whom it orders itself: a gamemaster one with no mind of its own (an
	 * extra it spawned), a thing at work whom it holds or who set it going; for a game's own, whom it will: the one a
	 * staff's hex is aimed at, ordered by its wielder (`effect(hex) { command(target) { … } }`), or whom a potion's drinker charms.
	 */
	public canCommand(runner:ArcRunner<TEntity>, character:Character<TEntity>):boolean {
		return false;
	}

	/**
	 * When `order`, which `call` gives for `authority`, lands on each of `troops`: a feature that answers lands it now
	 * on those it reaches ({@link landOrder}), carries it to the rest, and its answer is the step's result (a messenger).
	 * Undefined: it lands on them all at once. The first feature that answers decides.
	 */
	public carriesOrder(call:RunnerCall<TEntity>, authority:ArcRunner<TEntity>, order:Order, troops:readonly Character<TEntity>[]):ArcResult | undefined {
		return undefined;
	}

	/**
	 * The laws of `collective` that may reach `member`, from `laws` as the features before this one left them: as word
	 * of them has reached it, where laws are carried by messenger. Each feature is handed what the one before it gave.
	 */
	public getLawsFor(collective:Collective<TEntity>, member:Character<TEntity>, laws:readonly Law[]):readonly Law[] {
		return laws;
	}

	/** The channels `step` must have to itself besides its verb's own (`VerbDef.channels`): the body, for a gesture that walks up to someone first. */
	public getRequiredChannels(runner:ArcRunner<TEntity>, step:Step):readonly Channel[] {
		return [];
	}

	/** What `collective`'s roster adds to what its `character` is doing, in `mind`'s names: an order on its way to it. */
	public rosterDoing(collective:Collective<TEntity>, character:Character<TEntity>, mind:Mind<TEntity>):string | undefined {
		return undefined;
	}

	/** What character `id` is seen doing besides the verb it runs (a pose it holds), each id it names as `name` calls it. */
	public doing(id:string, name:(id:string)=>string):readonly string[] {
		return [];
	}

	/** `runner` is about to run `step`, any verb (`say` and a mind's own too), its group aimed. */
	public stepStarts(runner:ArcRunner<TEntity>, step:Step):void {}
	/** A step {@link stepStarts} told of ended, how it went: the step as `runner.arc` holds it, not aimed. */
	public stepEnded(runner:ArcRunner<TEntity>, step:Step, result:ArcResult):void {}
	/** A host verb passed the gate and its handler starts. */
	public hostVerbStarted(call:RunnerCall<TEntity>):void {}
	/** A host verb {@link hostVerbStarted} told of ended, how it went; a handler that threw ended `failed`. */
	public hostVerbEnded(call:RunnerCall<TEntity>, result:ArcResult):void {}
	/**
	 * Why `call` may not make `change` to the game, asked before it is made: the first feature that refuses fails its step
	 * with why, and nothing is made. `name` is the reader's name for an id: call it for each character or thing the reason
	 * names, so each mind reads its own name for it (`\`only ${name(owner)} may change it\``).
	 */
	public refusesChange(call:RunnerCall<TEntity>, name:NameOf, change:Omit<Change, 'undo'>):string | undefined {
		return undefined;
	}
	/**
	 * `call` made `change` to the game, which no feature refused: a dial tuned (`withDials`), a recipe set (`withRecipes`),
	 * an item made (`withItemBehaviors`), controls added (`withControls`). World-building journals it among its own changes,
	 * where its runner may change the world or its own kit gave it the verb.
	 */
	public changeMade(call:RunnerCall<TEntity>, change:Change):void {}
	/**
	 * A change a feature made earlier, by its key (`Change.sets`: `ui Hint`, `region Market`), has ended by itself: a
	 * screen panel's `stays_until` came true, a region's `until`. World-building keeps those changes out of a save, so a
	 * load does not make them again; one made again later is a change of its own.
	 */
	public changeEnded(sets:string):void {}
	/**
	 * What `builder` built is at rest, and the game rebuilt for it (`Worldbuilding.commit`): `steps` are its changes since
	 * it last was, those that still stand. Asked of a builder that runs nothing, with `withWorldbuilding`.
	 */
	public buildEnded(builder:ArcRunner<TEntity>, steps:readonly BuildStep[]):void {}
	/** `call`'s `use` of `item` on `target`, done by this feature in place of the game's `useItem`; none to leave it. The first feature that answers does it. */
	public usesItem(call:RunnerCall<TEntity, Character<TEntity>>, item:ItemRow, target:string | undefined):Promise<ArcResult> | undefined {
		return undefined;
	}
	/** What this feature says of `row` to `mind`, wherever it reads it (`getInventory`): its name, words on it, how to use it. */
	public itemWords(row:ItemRow, mind:Mind<TEntity>):ItemWords | undefined {
		return undefined;
	}
	/**
	 * Why `move` may not happen, asked before the game's own rules (`validateTransfer`): an item that will not leave its
	 * holder. `name` is the reader's name for an id: call it for each character or thing the reason names, so each mind
	 * reads its own name for it (`\`${name(move.thing)} will not leave its holder\``).
	 */
	public refusesTransfer(move:Transfer<TEntity>, name:NameOf, deal:Deal<TEntity>):string | undefined {
		return undefined;
	}
	/**
	 * Whether this feature keeps `thing`, not the world (a quest sold as an offer): the game is not asked about it (its
	 * `validateTransfer`, owner or rows), and this feature makes its moves ({@link makesTransfer}).
	 */
	public keepsThing(thing:string):boolean {
		return false;
	}
	/** `move`, made by this feature in place of the game's `transfer`, and how to take it back; none to leave it. The first feature that answers makes it. */
	public makesTransfer(move:Transfer<TEntity>):(()=>void) | undefined {
		return undefined;
	}
	/** `moves` changed hands through the library, whole: a deal the world now holds (a gift, a trade, a theft, a payout). */
	public dealSettled(moves:readonly Transfer<TEntity>[]):void {}
	/** The offers this feature stands behind, worked out from what it keeps (a quest's starting, its price): read with every other open offer. */
	public standingOffers():readonly Offer[] {
		return [];
	}
}

/** Feature `type`'s `get*` shortcut, which its file declares on `ArcDirector` typed with the director's `TEntity` and `shortcuts.ts` builds. */
export function featureGetter<F>(type:abstract new (...args:never[])=>F):(this:ArcDirector)=>F | undefined {
	return function() {
		return this.getFeature(type);
	};
}
