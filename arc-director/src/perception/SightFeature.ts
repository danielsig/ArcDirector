import { stepDoing } from '../arc/stock-verbs.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { Character } from '../character/Character.js';
import { Gamemaster } from '../character/Gamemaster.js';
import { Collective } from '../collective/Collective.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { Condition } from '../director/director-types.js';
import { Feature, type WatchKernels } from '../director/Feature.js';
import type { Catalog } from '../expr/expr-types.js';
import { buildCatalog, dummyEntity } from '../expr/natives.js';
import { evaluate } from '../expr/eval.js';
import { watchScore } from '../expr/watch-score.js';
import { internalsOf } from '../internals.js';
import { isRecord } from '../json.js';
import { mindTools, type Mind } from '../mind/mind.js';
import { NAMES_OVER_NUMBERS, toolReplyText } from '../mind/prompt.js';
import { ownSighting, placedSightings, type Sighted } from '../mind/MindMemory.js';
import type { MemoryRecord } from '../memory/store.js';
import { ARC_FORMATS, ArcFormat, type MindEvent, type ToolSpec } from '../mind/mind-types.js';
import { liesWithin, shapeSourceOf } from '../world/placement.js';
import { cosToward, distance, showsFace } from '../world/vec.js';
import { axesOf, blocksLines, clarityOf, inLineOfSight, inReach, poseOf } from '../world/lookup.js';
import { Medium, RESERVED_TAGS, type Vec } from '../world/world-types.js';
import { rowsOf } from './carrying.js';
import { healthWords, Wording } from './stringifiers.js';
import { BearingMode, Grouping, type SeenObject, type Sight, type SightClause, type SightOpts } from './perception-types.js';
import { DEFAULT_KIND_SHARE, DEFAULT_SIGHT_FADE, DEFAULT_SIGHT_NEAR, isSameKind, kindOf, SIGHT_RELEVANCE, SightLedger, SightReason, wordsInExpr, type SightNear } from './relevance.js';
import { CARRIED_SALIENCE, sightSalience } from './salience.js';
import { asMadeOut, bearingText, DEFAULT_SIGHT, DEFAULT_SIGHT_RANGE, sightingOf, formatMeasure, formatSightClauses, joinSightClauses, madeOut, mergeHiveClauses, orderSightClauses, quantizeDistance, sightClarityAt, sightTier, vagueKind, type SightField, type SightRange, type SightTier } from './sight.js';
import { avg, compact, countBy, defined, getOrAdd, partition, sortBy, toMap, uniq } from '../utils/collections.js';
import { SenseReading } from '../mind/SenseReading.js';
import { upperFirst } from '../text.js';

/** How straight ahead a thing is looked at: within 18 degrees. */
const LOOKED_AT_COS = Math.cos(Math.PI / 10);

/** What `withSight` takes. */
export interface SightOptions<TEntity = unknown> {
	/**
	 * What a character sees from its body, before what light does not reach is taken out. Asked after one thing
	 * alone (`only`, its id: whether one sees another), a look may hold that thing's row and no other, or none where it
	 * is not there to be seen; a look that leaves `only` unread serves as well. `viewer`: who looks, where the library
	 * knows: a gamemaster looks from its vantage's body (`GamemasterSpec.vantage`), and its look is read as its own.
	 */
	look?:(body:TEntity, only?:string, viewer?:ArcRunner<TEntity>)=>Sight;
	/**
	 * Most clauses a mind is shown where its persona's `sightLimit` says nothing, the ambient line aside: those it has
	 * most reason to look at ({@link SightReason}), and of one kind the nearest. Unset, it is shown all it sees.
	 */
	limit?:number;
	/**
	 * How much each reason to look at a thing weighs under a `limit`, over {@link SIGHT_RELEVANCE}: `seen` 1, `added` 3,
	 * `in_arc` 3, `looked_at` 4, `mentioned` 4, `asked` 5, `near` 6, `prominent` 7, and a game's own
	 * (`drawAttention`). 0 turns one off (`added` 0: a gamemaster no longer keeps in view what it put controls on). A
	 * thing ranks by its heaviest reason; a collective's own characters are never left out.
	 */
	relevance?:{ readonly [reason:string]:number };
	/** Which things are `near` the one looking: the nearest `most` within `within` paces. Default `{ within: 6, most: 8 }`. */
	near?:SightNear;
	/** What a reason is still worth each round (each thought) after it arose, times its worth the round before. Default 0.8. */
	fade?:number;
	/**
	 * The most of the `limit` one kind of thing takes, 0 to 1 (default 0.5), so a forest never fills the view. Of a kind,
	 * those kept are those nearest the one looking, and then those nearest what its last Arc named.
	 */
	kindShare?:number;
	/**
	 * What a character sees by, from its body: `light` (default), or a medium the game added (`xray`, `thermal`, a
	 * bat's `echo`); `getClarity` and `castRay` answer it. The world's physics stays the same for everyone.
	 */
	medium?:(body:TEntity)=>Medium;
	/**
	 * How clearly distance lets a thing be made out, which its row's `clarity` is multiplied by: how far it stays clear,
	 * dim and vague (`sightClarityAt`), or the game's own `(body, seen) => 0–1`. Default `{ clear: 20, dim: 35, vague: 50 }`.
	 */
	range?:SightRange | ((body:TEntity, seen:SeenObject)=>number);
	/** How wide a character's look is (`PersonaSpec.fieldOfView` wins). Unset: all around. `observe` looks all around. */
	fieldOfView?:SightField;
	/**
	 * How many times sight's `range` the `observe` tool makes things out at, by the same clear, dim and vague tiers.
	 * Default 2.
	 */
	observeRangeFactor?:number;
	/**
	 * How the one looking (`me`) notices what has a tag. A thing with a tag listed here is seen only while one of that
	 * tag's rules holds for it; with none holding it is not seen at all, not even plainly. A tag not listed is seen as
	 * usual. Each tag takes a list of rules, each a {@link NoticeRule} (`{ when, note }`), or one rule with no note
	 * written as its `when` alone (`pillar: 'false'`). Rules are tried in order, and the first that holds adds its `note`
	 * to the thing's row, after the host's own (`Oak (timber)`). To let everyone see it and only some get a note, end the
	 * list with a rule that always holds:
	 * ```ts
	 * notice: {
	 * 	tree: [
	 * 		{ when: 'isCarrying(me, "Axe")', note: 'timber' },
	 * 		{ when: 'me.tags.includes("landscaper")', note: 'shade' },
	 * 		{ when: 'true' },
	 * 	],
	 * 	pillar: 'false',
	 * }
	 * ```
	 * A `when` is a watch as the one looking sees the world, or a test of its body (`(body) => …`), which builds no
	 * watch view and so costs least. A thing with several listed tags is seen while any rule of any of them holds, with
	 * each tag's note in the order of its tags. `always` does not lift a rule: it reaches past range and walls, not past
	 * attention. Rules hold for every viewer alike, a gamemaster too. What is not noticed casts no ray and is shown to no
	 * character's mind, yet it is never found gone from where it was last seen, and who sees whom (`canSee`, who perceives
	 * an event) and `observe` ask no rule. A gamemaster is shown what it does not notice only while it has a reason to
	 * look at it that it gave itself (`mentioned`, `in_arc`, `looked_at`, `asked`): "remove the tree" shows it the trees.
	 * An NPC learns nothing of what it does not notice.
	 */
	notice?:{ readonly [tag:string]:NoticeRule<TEntity>['when'] | readonly NoticeRule<TEntity>[] };
	/**
	 * Most things `find` names at once, nearest first (to `near=`, else to where it looks from), each told from the
	 * nearest thing it sees: `Oak3 5 paces north of Well`. Default 20. A gamemaster whose last look left things out
	 * (`notice`, `limit`) is told after its sight how many of each kind (`Hidden from you: 14 Tree, 2 Boulder.`) and
	 * offered `find(kind, near?)` to have them named, where its kit has the tool.
	 */
	findLimit?:number;
}

/** Most things `find` names at once where `withSight({ findLimit })` says nothing. */
const DEFAULT_FIND_LIMIT = 20;

/** One way a tag is noticed (`withSight({ notice })`): while `when` holds for the one looking, with `note` on its row. */
export interface NoticeRule<TEntity = unknown> {
	/**
	 * A watch as the one looking sees the world (`'isCarrying(me, "Axe")'`), asked once a look; or a test of its body and
	 * the thing (`(body, thing) => …`), asked of each thing.
	 */
	when:string | ((body:TEntity, thing:SeenObject)=>boolean);
	/** Added to the row's details, after the host's note: `Oak (timber)`. */
	note?:string;
}

/** A thing a mind's look holds: its row as the host gave it, and how far it is from the nearest eye on it. */
interface Candidate {
	row:SeenObject;
	away:number;
}

/** What ranks one look's clauses: its things by name, how well each fits its focus, salience, what it leaves unnoticed, and its limit. */
interface Ranking {
	candidates:ReadonlyMap<string, Candidate>;
	focused:ReadonlyMap<string, number>;
	salience:ReadonlyMap<string, number>;
	unseen:readonly SeenObject[];
	limit?:number;
}

/**
 * A look, with the ids of what its viewer does not notice in it (`notice`): never found gone nor told of elsewhere; and for
 * a gamemaster, of those, the ones it would make out, as clearly as it would (`find`).
 */
export interface Look extends Sight {
	readonly unnoticed:ReadonlySet<string>;
	readonly hidden:readonly SeenObject[];
}

/**
 * What characters see: the host's `look` from a character's body, less what light does not reach (`castRay`, `getClarity`), shown
 * to each mind under its own names as the `sight` sense (`withSight({ look })`). Others ask it who sees whom: offers,
 * picking up, sounds, a collective's roster.
 */
export class SightFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _options:SightOptions<TEntity> = {};
	/** Each character's look this watch tick, for `changed`. */
	private readonly _looks = new Map<string, Look | undefined>();
	/** What each mind's sight has attended to lately. */
	private readonly _ledgers = new WeakMap<Mind<TEntity>, SightLedger>();

	public configure(options:SightOptions<TEntity>):this {
		Object.assign(this._options, defined(options));
		return this;
	}

	/** The unit distances are told in, if the game named one (`Stringifiers.unit`). */
	public get unitName():string | undefined {
		return internalsOf(this.director).watches.stringifiers.unit;
	}

	/** How bearings are told (`Stringifiers.bearing`). */
	public get bearing():BearingMode {
		return internalsOf(this.director).watches.stringifiers.bearing ?? BearingMode.Relative;
	}

	/** How sight text is written: in the host's unit, by the world's axes, bearings as `bearing` says. */
	private get format():SightOpts {
		const { relations, details, groupers, groups } = internalsOf(this.director).watches.stringifiers;
		return { ...this.unitName ? { unitName: this.unitName } : {}, nearWithin: { ...DEFAULT_SIGHT_NEAR, ...this._options.near }.within, axes: axesOf(this.director.world), bearing: this.bearing, ...defined({ relations, details, groupers, groups }) };
	}

	public override install():void {
		this.director.withSenses((s) => s.add('sight', (body, mind) => (this._options.look ? this.gather(mind, body) : undefined)))
			.withTools((t) => t.add('observe', this.observeTool).add('find', this.findTool));
	}

	/** What the character whose body is `body` sees by (`medium`); light without one. */
	public mediumOf(body:TEntity | undefined):Medium {
		return body === undefined ? Medium.Light : this._options.medium?.(body) ?? Medium.Light;
	}

	/**
	 * What a character sees from `body`, each row's `clarity` the host's times distance's (`range`) times what its
	 * medium lets through (`castRay`, `getClarity`) times its field of view's, less what it does not notice (`notice`) and
	 * what is too dim to make out at all but what everyone sees (`always`), with what features add to what it sees (`Feature.seen`); none without a look.
	 */
	public seenBy(body:TEntity, viewer?:ArcRunner<TEntity>):Look | undefined {
		return this.sight(body, undefined, viewer);
	}

	/**
	 * {@link seenBy}; with `only`, of the look's rows those of `only` alone where it has any, so asking after one thing
	 * casts no ray to everything else around and asks no feature what it adds (what one adds, as an item in a chest, comes
	 * of the whole look, where the look has no row of `only`), and asks no `notice` rule: what is not noticed is not out
	 * of sight.
	 */
	private sight(body:TEntity, only?:string, viewer?:ArcRunner<TEntity>):Look | undefined {
		if (!this._options.look) {
			return undefined;
		}
		const looked = this._options.look(body, only, viewer);
		// A gamemaster sees through every wall, and all around; from its vantage's body, as itself.
		const gamemaster = viewer instanceof Gamemaster ? viewer : this.director.gamemaster(looked.self.id);
		const snap = gamemaster && looked.self.id !== gamemaster.id ? { ...looked, self: { ...looked.self, id: gamemaster.id, from: looked.self.id } } : looked;
		const isBodiless = !!gamemaster;
		const { rows: noticed, unnoticed } = only === undefined ? this.attend(gamemaster ? undefined : body, snap) : { rows: snap.objects, unnoticed: new Set<string>() };
		const own = only === undefined ? [] : snap.objects.filter((o) => o.id === only);
		const rows = own.length > 0 ? own : noticed;
		const madeOutOf = (list:readonly SeenObject[]):SeenObject[] => list
			.map((o) => (o.always ? o : { ...o, clarity: this.clarity(body, snap.self.point, o, 1, isBodiless) * (isBodiless ? 1 : this.inField(snap.self, o.point)) }))
			.filter((o) => o.always || sightTier(o.clarity) !== 'none');
		const seen = madeOutOf(rows);
		// Only a gamemaster is told of what it does not notice (`find`).
		const hidden = gamemaster && unnoticed.size > 0 ? madeOutOf(snap.objects.filter((o) => unnoticed.has(o.id))) : [];
		// What features add (a thing's controls) goes on what it does not notice too, for that may yet be lifted into view.
		const added = (list:SeenObject[]):SeenObject[] => internalsOf(this.director).features.reduce((rows, feature) => feature.seen(body, snap.self.id, rows), list);
		return { ...snap, objects: own.length > 0 ? seen : added(seen), unnoticed, hidden: hidden.length > 0 ? added(hidden) : hidden };
	}

	/**
	 * `snap`'s rows as the one looking notices them (`notice`): one with a noticed tag only while a rule of one holds, each
	 * such tag's first holding rule's note after its own; and the ids of those it does not notice. Each tag's watches are
	 * asked once, and only for a tag some row has, over one view of the world as the one looking sees it; its tests of a
	 * thing, of each thing.
	 */
	private attend(body:TEntity | undefined, snap:Sight):{ rows:SeenObject[]; unnoticed:Set<string> } {
		const notice = this._options.notice ?? {};
		const isNoticed = (tag:string):boolean => Object.hasOwn(notice, tag);
		const runner = internalsOf(this.director).runners.rows.get(snap.self.id)?.runner;
		const { watches } = internalsOf(this.director);
		let view:Catalog | undefined;
		const viewOnce = ():Catalog | undefined => (view ??= runner && watches.catalog(runner, body));
		// Each watch's answer, asked once a look.
		const held = new Map<string, boolean>();
		const holds = ({ when }:NoticeRule<TEntity>, thing:SeenObject):boolean => (typeof when === 'string' ? getOrAdd(held, when, () => watches.isMet(runner, when, body, viewOnce)) : body !== undefined && when(body, thing));
		// Each noticed tag's first rule that holds for `thing`, nothing where none does.
		const ruleOf = (tag:string, thing:SeenObject):NoticeRule<TEntity> | undefined => {
			const rules = notice[tag];
			return (typeof rules === 'object' ? rules : [{ when: rules }]).find((rule) => holds(rule, thing));
		};
		const unnoticed = new Set<string>();
		const rows = snap.objects.flatMap((o) => {
			const tags = o.tags.filter(isNoticed);
			const rules = tags.flatMap((tag) => ruleOf(tag, o) ?? []);
			if (tags.length > 0 && rules.length === 0) {
				unnoticed.add(o.id);
				return [];
			}
			const note = [o.note, ...rules.map((rule) => rule.note)].filter(Boolean).join(', ');
			return [note ? { ...o, note } : o];
		});
		return { rows, unnoticed };
	}

	/** How clearly its field of view lets `self` make out what is at `point`: 1 all around, where it has none. */
	private inField(self:Sight['self'], point:Vec):number {
		const field = this.director.character(self.id)?.persona.fieldOfView ?? this._options.fieldOfView;
		const tiers = typeof field === 'number' ? { clear: field, dim: field, vague: field } : field;
		if (!tiers || !self.facing) {
			return 1;
		}
		// Degrees across, so twice the angle off the way it faces; rounded, so one exactly beside it is at 180, not past.
		const across = Math.acos(cosToward(self.facing, self.point, point)) * 360 / Math.PI;
		return sightClarityAt(Math.round(across * 1e6) / 1e6, tiers);
	}

	/**
	 * Of `seer`'s sightings of things that are no character, those `snap` (`mind`'s look from `body`) shows nothing of,
	 * `seer` does not carry and does not merely leave unnoticed, where it makes out clearly the spot they were seen at:
	 * gone from there. Each once, till it is seen again.
	 */
	private goneFrom(mind:Mind<TEntity>, body:TEntity, snap:Look, seer:string):MemoryRecord[] {
		const found = new Set([...[...snap.objects.map((o) => o.id), ...this.carriedIDs(body)].map((id) => mind.persona.names.resolve(id)), ...snap.unnoticed]);
		const range = this._options.range ?? DEFAULT_SIGHT_RANGE;
		// Only spots within clear range cost a look along the line (`castRay`).
		const near = (at:Vec):boolean => typeof range === 'function' || distance(at, snap.self.point) <= range.clear;
		const clear = (id:string, at:Vec):boolean => near(at) && sightTier(this.clarity(body, snap.self.point, { id, point: at, tags: [] }) * this.inField(snap.self, at)) === 'clear';
		return placedSightings(mind.persona.memory, seer).filter(({ id, at }) => !found.has(id) && clear(id, at)).map(({ record }) => record);
	}

	/**
	 * How clearly a thing is made out from `from`: the host's clarity, times distance's at `reach` times sight's `range`
	 * (as if `reach` times nearer), times what its medium lets through.
	 */
	private clarity(body:TEntity, from:Vec, o:SeenObject, reach = 1, isThroughWalls = false):number {
		const range = this._options.range ?? DEFAULT_SIGHT_RANGE;
		const world = this.director.world;
		const far = typeof range === 'function'
			? range(body, reach === 1 ? o : { ...o, point: o.point.map((v, i) => from[i] + (v - from[i]) / reach) })
			: sightClarityAt(distance(o.point, from) / reach, range);
		const pass = !isThroughWalls && blocksLines(world) ? clarityOf(world, this.mediumOf(body), from, o.point) : 1;
		return (o.clarity ?? 1) * far * pass;
	}

	/** Whether character `fromID` sees `toID` now, as far as sight reaches; `undefined` when there is no sight to ask. */
	public sees(fromID:string, toID:string):boolean | undefined {
		const eyes = this._options.look ? this.eyesOf(fromID) : undefined;
		const snap = eyes && this.sight(eyes.body, toID, eyes.viewer);
		return snap?.objects.some((o) => o.id === toID && madeOut(o));
	}

	public override beforeWatches():void {
		this._looks.clear();
	}

	/**
	 * `changed(thing)` in the watch language: whether one it looks through (a collective: its characters) makes `thing`
	 * out now in a state other than its last sighting of it recorded. Nothing changed is told by itself: a watch on this
	 * wakes a thought, a law answers with none.
	 */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels {
		return { functions: { changed: ([what]) => {
			const one = what?.kind === 'list' ? what.value[0] : what;
			const id = one?.kind === 'entity' ? one.value.id : one?.kind === 'string' ? one.value : undefined;
			const seers = runner instanceof Collective ? runner.characters.filter((c) => !c.thinksForItself) : [runner];
			return { kind: 'bool', value: id !== undefined && seers.some((seer) => this.changed(seer, id)) };
		} } };
	}

	/**
	 * What the character `id` sees now ({@link seenBy}), looked at once between two asks of the watches. Asked again while
	 * that look is being made (a `notice` rule's watch reads what features see), nothing: a look never waits on itself.
	 */
	public lookNow(id:string):Look | undefined {
		const eyes = this.eyesOf(id);
		if (eyes && !this._looks.has(id)) {
			this._looks.set(id, undefined);
			this._looks.set(id, this.seenBy(eyes.body, eyes.viewer));
		}
		return this._looks.get(id);
	}

	/** Whether `seer` makes `id` out now in a state its last sighting of it does not hold. */
	private changed(seer:ArcRunner<TEntity>, id:string):boolean {
		const now = this.lookNow(seer.id)?.objects.find((o) => o.id === id && madeOut(o))?.state;
		const was = ownSighting(seer.persona.memory, id, seer.id)?.state;
		return !!now && !!was && Object.keys(was).some((field) => now[field] !== undefined && now[field] !== was[field]);
	}

	/**
	 * Sight's say in who perceives an event: whether `character` makes out one of `who` now. Only one that stands
	 * within sight's farthest reach of them is looked for, where the world says where they stand; no say without a look.
	 */
	public override perceives(character:Character<TEntity>, event:MindEvent, who:readonly string[]):boolean | undefined {
		if (!this._options.look) {
			return undefined;
		}
		const world = this.director.world;
		const range = this._options.range;
		const reach = typeof range === 'function' ? Infinity : (range ?? DEFAULT_SIGHT_RANGE).vague;
		const at = world && poseOf(world, character.id)?.point;
		const near = (id:string):boolean => {
			const there = at && world && poseOf(world, id)?.point;
			return !there || distance(at!, there) <= reach;
		};
		return who.some((id) => near(id) && this.sees(character.id, id) === true);
	}

	/** Where the runner `id` looks from ({@link Runners.eyesOf}), and the runner; none where it has no eyes in the scene. */
	private eyesOf(id:string):{ body:TEntity; viewer?:ArcRunner<TEntity> } | undefined {
		const runners = internalsOf(this.director).runners;
		const viewer = runners.rows.get(id)?.runner;
		const body = viewer ? runners.eyesOf(viewer) : this.director.bodyOf(id);
		return body === undefined ? undefined : { body, viewer };
	}

	/** Whether `o` is a character: tagged one, or one the director runs. */
	private isCharacter(o:Pick<SeenObject, 'id' | 'tags'>):boolean {
		return o.tags.includes(RESERVED_TAGS.character) || this.director.character(o.id) !== undefined;
	}

	/** `row` with its kind ({@link kindOf}): a character's the host gives none of is its role, else `Figure`. */
	private kinded(row:SeenObject):SeenObject {
		return row.kind !== undefined || !this.isCharacter(row) ? row : { ...row, kind: this.director.character(row.id)?.persona.identity.role ?? vagueKind(row, true) };
	}

	/**
	 * Characters only, nearest first, as far as sight reaches; where the world has geometry, whether in its reach
	 * (`getReach`), and for those in reach only, whether light passes between them (`castRay`, `getClarity`; clear
	 * without either): `(in reach)`, `(in reach, no clear shot)` or `(out of reach)`.
	 */
	public override othersSeenBy(id:string, collective:Collective<TEntity>, mind:Mind<TEntity>):{ name:string; away:number; text:string }[] {
		const eyes = this._options.look ? this.eyesOf(id) : undefined;
		const snap = eyes && this.seenBy(eyes.body, eyes.viewer);
		if (!snap) {
			return [];
		}
		const members = new Set(collective.characters.map((c) => c.id));
		const world = this.director.world;
		const reach = (to:string):string => {
			const near = world && inReach(world, id, to);
			return near === undefined ? '' : !near ? ' (out of reach)' : inLineOfSight(world, id, to) ? ' (in reach)' : ' (in reach, no clear shot)';
		};
		return snap.objects
			.filter((o) => !members.has(o.id) && this.isCharacter(o) && madeOut(o))
			.map((o) => ({ o, away: distance(o.point, snap.self.point) }))
			.sort((a, b) => a.away - b.away)
			.map(({ o: seen, away }) => ({ seen, o: asMadeOut(seen, true, internalsOf(this.director).watches.stringifiers.details), away }))
			.map(({ seen, o, away }) => ({ name: seen.id, away, text: `${mind.nameOf(seen.id) || seen.id}${healthWords(o, internalsOf(this.director).watches.stringifiers.details, Wording.Roster)} ${formatMeasure(quantizeDistance(away, DEFAULT_SIGHT.closeness), this.unitName ?? DEFAULT_SIGHT.unitName)}${reach(seen.id)}` }));
	}

	/** What `mind`'s voice sees; for a collective with no commander, what all its characters see, pooled. */
	private gather(mind:Mind<TEntity>, body:TEntity | undefined):SenseReading | undefined {
		const ledger = this.ledgerOf(mind);
		ledger.begin(mind.lastArc, mind.voice.verbs);
		ledger.note(this.mentionedWords(mind), SightReason.Mentioned);
		const focus = mind.persona.effectiveSightFocus();
		const limit = mind.persona.sightLimit ?? this._options.limit;
		const focused = new Map<string, number>();
		const salience = new Map<string, number>();
		// What of each thing it makes out lasts, by id: what its memory compares with what it last saw.
		const states = new Map<string, { readonly [key:string]:string }>();
		// Where each thing that is no character was made out, and what each seer finds gone from where it last saw it.
		const points = new Map<string, Vec>();
		const gone:MemoryRecord[] = [];
		// Each thing under the name the mind knows it by: its row as the host gave it, and how far its nearest eye stands.
		const candidates = new Map<string, Candidate>();
		// What a gamemaster does not notice and has no reason to look at.
		const unseen:SeenObject[] = [];
		const look = (from:TEntity, viewer:ArcRunner<TEntity>):Look => {
			const { look: lifted, left } = this.lifted(this.sight(from, undefined, viewer)!, ledger, viewer.id, from);
			unseen.push(...left);
			return this.worded(lifted, ledger);
		};
		const keep = (raw:Look, sight:Look, from:TEntity, seer:string):void => {
			sight.objects.forEach((o, i) => {
				const id = mind.persona.names.resolve(o.id);
				if (o.state) {
					states.set(id, o.state);
				}
				if (madeOut(o) && !this.isCharacter({ id, tags: o.tags })) {
					points.set(id, o.point);
				}
				const away = distance(raw.objects[i].point, sight.self.point);
				if (away < (candidates.get(o.id)?.away ?? Infinity)) {
					candidates.set(o.id, { row: this.kinded(raw.objects[i]), away });
				}
			});
			const ahead = this.lookedAt(raw);
			if (ahead) {
				ledger.note([ahead.id], SightReason.LookedAt);
			}
			gone.push(...this.goneFrom(mind, from, sight, seer));
			// What stands before this seer, by id: its own, and the mind's as the most of any of its eyes.
			const own = new Map<string, number>();
			sightSalience(sight, own);
			const before = new Map([...own].map(([name, weight]) => [mind.persona.names.resolve(name), weight] as const));
			own.forEach((weight, name) => salience.set(name, Math.max(weight, salience.get(name) ?? 0)));
			internalsOf(this.director).features.forEach((feature) => feature.looked(seer, before));
		};
		const format = this.format;
		// The rows are in the mind's names by now: a group's `{name}` is labeled by the real id it leads to.
		const names = mind.persona.names;
		const groupName = (shown:string, kind:string):string => names.groupLabel(names.resolve(shown), kind);
		const owner = mind.owner;
		// News is each thing it is shown, by name: one coming into view is, how far it stands or what it does is not.
		const told = (clauses:SightClause[], from = ''):SenseReading => {
			const ranked = this.ranked(mind, clauses, { candidates, focused, salience, unseen, limit });
			const text = from + this.shown(mind, ranked, { salience, states, points, gone });
			const news = uniq(ranked.flatMap((clause) => clause.claimedIDs));
			return new SenseReading(ledger.cut.length > 0 && mind.canCallTool('find') ? `${text}\n${this.hiddenLine(ledger.cut, unseen, mind.arcFormat)}` : text, news);
		};
		if (owner instanceof Collective && owner.characters.length > 0 && this.director.bodyOf(mind.thinkThread()) === undefined) {
			const groups:{ unitID:string; clauses:ReturnType<typeof formatSightClauses> }[] = [];
			for (const character of owner.characters) {
				const memberBody = this.director.bodyOf(character.id);
				// One thinking for itself looks for its own mind.
				if (memberBody === undefined || character.thinksForItself) {
					continue;
				}
				const raw = look(memberBody, character);
				const snap = this.see(mind, raw, memberBody, character);
				keep(raw, snap, memberBody, character.id);
				groups.push({ unitID: character.id, clauses: formatSightClauses(snap, { ...format, fromName: character.id, skipAmbient: groups.length > 0 }, groupName) });
				if (focus.length > 0) {
					this.score(snap.objects, focus, memberBody, character, focused);
				}
			}
			return told(mergeHiveClauses(groups, focused));
		}
		// A commander's own book learns what the collective's mind makes out through its eyes; a gamemaster looks from its vantage.
		const eyes = body ?? internalsOf(this.director).runners.eyesOf(mind.voice);
		if (eyes === undefined) {
			return undefined;
		}
		const raw = look(eyes, mind.voice);
		const snap = this.see(mind, raw, eyes, mind.voice.persona === mind.persona ? undefined : mind.voice);
		keep(raw, snap, eyes, mind.thinkThread());
		// What it carries itself: a gamemaster looking through its vantage carries nothing.
		for (const item of body === undefined ? [] : this.carriedIDs(body)) {
			salience.set(item, CARRIED_SALIENCE);
		}
		// One with no body looks from a spot, the world's way round: `Campfire 3 paces north`.
		const vantage = owner instanceof Gamemaster ? owner.vantage : undefined;
		// A gamemaster sees each thing by its name, never three of a kind folded into one word ("furnitures"): it moves
		// and takes away things by name.
		const clauses = formatSightClauses(snap, { ...format, ...owner instanceof Gamemaster ? { groups: [Grouping.Attached] } : {}, ...vantage ? { bearing: BearingMode.Absolute } : {} }, groupName);
		if (focus.length > 0) {
			this.score(snap.objects, focus, body, mind.voice, focused);
		}
		return told(clauses, vantage ? `${this.lookingFrom(mind, snap)}: ` : '');
	}

	/**
	 * `look` with what its viewer `viewer` does not notice but has a reason of its own to look at ({@link SightLedger}),
	 * or added to (`added`), and the rest of that left out.
	 */
	private lifted(look:Look, ledger:SightLedger, viewer:string, body:TEntity):{ look:Look; left:SeenObject[] } {
		const [lifted, left] = partition(look.hidden, (o) => ledger.scoreOf(o, this.weights, this.fade) > 0 || this.isAddedBy(o.id, viewer));
		const far = this.farBuilt(look, viewer, body);
		return { look: lifted.length + far.length > 0 ? { ...look, objects: [...look.objects, ...lifted, ...far] } : look, left };
	}

	/**
	 * What `viewer` made or added to (`Feature.getMadeBy`) that `look` holds nowhere, however far off it stands: each a row of the
	 * world's own pose and tags, with what features add.
	 */
	private farBuilt(look:Look, viewer:string, body:TEntity):SeenObject[] {
		const { features } = internalsOf(this.director);
		const world = this.director.world;
		const held = new Set([...look.objects, ...look.hidden].map((o) => o.id));
		const added = (this.weights[SightReason.Added] ?? 0) > 0 ? uniq(features.flatMap((feature) => feature.getMadeBy(viewer))).filter((id) => !held.has(id)) : [];
		const rows = added.flatMap((id):SeenObject[] => {
			const entity = world?.find(id);
			const pose = entity === undefined ? undefined : world!.geometry?.getPose(entity);
			return pose ? [{ id, point: pose.point, tags: [...world!.getTags?.(entity!) ?? []] }] : [];
		});
		return rows.length > 0 ? features.reduce((list, feature) => feature.seen(body, look.self.id, list), rows) : rows;
	}

	/**
	 * `look` with how fully each thing with controls is told ({@link Wording}): whole what is at hand (among the nearest
	 * `near.most` within `near.within`) or asked after; at a glance anything else made out clearly; what is only dim and
	 * not so, or vague, without them. Its controls are what most things a game makes interactable would flood a look with.
	 */
	private worded(look:Look, ledger:SightLedger):Look {
		if (!look.objects.some((o) => o.controls)) {
			return look;
		}
		const near = { ...DEFAULT_SIGHT_NEAR, ...this._options.near };
		const away = (o:SeenObject):number => distance(o.point, look.self.point);
		const atHand = new Set(sortBy(look.objects.filter((o) => away(o) <= near.within), away).slice(0, near.most));
		return { ...look, objects: look.objects.map((o) => {
			if (!o.controls) {
				return o;
			}
			const tier = o.always ? 'clear' : sightTier(o.clarity);
			const wording = tier === 'vague' ? undefined : atHand.has(o) || ledger.scoreOf(o, this.weights, this.fade) > 0 ? Wording.Sight : tier === 'clear' ? Wording.Glance : undefined;
			return wording === undefined ? { ...o, controls: undefined } : { ...o, wording };
		}) };
	}

	/** Whether `viewer` made or added what a feature keeps of thing `id` (its controls, `Feature.getMaker`), with `added` weighed above 0. */
	private isAddedBy(id:string, viewer:string):boolean {
		return (this.weights[SightReason.Added] ?? 0) > 0 && internalsOf(this.director).features.some((feature) => feature.getMaker(id)?.maker === viewer);
	}

	/** Each reason's weight: `relevance` over the library's. */
	private get weights():{ readonly [reason:string]:number } {
		return { ...SIGHT_RELEVANCE, ...this._options.relevance };
	}

	private get fade():number {
		return this._options.fade ?? DEFAULT_SIGHT_FADE;
	}

	/**
	 * `clauses` as `mind` is shown them, with what was left out kept in its ledger: with no limit, all of them, those its
	 * focus fits first; under one, those it has most reason to look at ({@link relevance}), no kind past its `kindShare`.
	 */
	private ranked(mind:Mind<TEntity>, clauses:SightClause[], { candidates, focused, salience, unseen, limit }:Ranking):SightClause[] {
		const ledger = this.ledgerOf(mind);
		const kinds = { of: (name:string):string => kindOf(candidates.get(name)?.row ?? { id: name }), share: this._options.kindShare ?? DEFAULT_KIND_SHARE };
		const own = new Set(mind.owner instanceof Collective ? mind.owner.characters.map((c) => c.id) : []);
		const { shown, cut } = limit === undefined
			? orderSightClauses(clauses, focused)
			: orderSightClauses(clauses, this.relevance(ledger, candidates, focused, salience, own, mind.voice.id), limit, kinds);
		const rowsOf = (list:readonly SightClause[]):SeenObject[] => list.flatMap((c) => c.claimedIDs.flatMap((name) => candidates.get(name)?.row ?? []));
		ledger.shown = new Set(rowsOf(shown).map((o) => o.id));
		ledger.shownKinds = new Set(rowsOf(shown).map(kindOf));
		ledger.cut = [...rowsOf(cut), ...unseen.filter((o) => !ledger.shown.has(o.id))];
		return shown;
	}

	/**
	 * How much reason the mind of `ledger` has to look at each thing, by name: its heaviest reason ({@link SightReason}),
	 * faded by the rounds since it arose; then, between equals, `10 / paces from the nearest eye + 2 / paces from what its
	 * last Arc named` (and `10 / paces from` where it was asked near), then salience. Its `own` characters (a
	 * collective's) score `Infinity`, so they are never left out.
	 */
	private relevance(ledger:SightLedger, candidates:ReadonlyMap<string, Candidate>, focused:ReadonlyMap<string, number>, salience:ReadonlyMap<string, number>, own:ReadonlySet<string>, viewer:string):Map<string, number> {
		const weight = (reason:SightReason):number => this.weights[reason] ?? this.weights[SightReason.Asked] ?? 0;
		const near = { ...DEFAULT_SIGHT_NEAR, ...this._options.near };
		const all = [...candidates];
		const nearest = new Set(sortBy(all.filter(([, c]) => c.away <= near.within), ([, c]) => c.away).slice(0, near.most).map(([name]) => name));
		const named = all.filter(([, c]) => ledger.arcWords.includes(c.row.id)).map(([, c]) => c.row.point);
		const center = named.length > 0 ? named[0].map((v, i) => avg(named.map((p) => p[i] ?? v)) ?? v) : undefined;
		const closer = (to:Vec | undefined, from:Vec, worth:number):number => (to ? worth / Math.max(1, distance(to, from)) : 0);
		return new Map(all.map(([name, { row, away }]) => {
			const reason = Math.max(
				ledger.scoreOf(row, this.weights, this.fade),
				this.isCharacter(row) || row.always ? weight(SightReason.Prominent) : 0,
				nearest.has(name) ? weight(SightReason.Near) : 0,
				ledger.shownKinds.has(kindOf(row)) ? weight(SightReason.Seen) : 0,
				this.isAddedBy(row.id, viewer) ? weight(SightReason.Added) : 0,
				(focused.get(name) ?? 0) * weight(SightReason.Asked),
			);
			const close = 10 / Math.max(1, away) + closer(center, row.point, 2) + closer(ledger.nearOf(row), row.point, 10);
			return [name, own.has(row.id) ? Infinity : reason + close / 1e3 + (salience.get(name) ?? 0) / 1e5];
		}));
	}

	/** The words of `mind`'s goals and of the last line it heard, each as the id of whom it names, where it names one. */
	private mentionedWords(mind:Mind<TEntity>):string[] {
		const text = [...mind.persona.goals.map((goal) => goal.text), mind.memory.lastHeard() ?? ''].join(' ');
		return text.split(/[^\p{L}\p{N}_]+/u).filter(Boolean).map((word) => mind.persona.names.idOf(word) ?? word);
	}

	/** What `mind`'s sight has attended to lately. */
	private ledgerOf(mind:Mind<TEntity>):SightLedger {
		return getOrAdd(this._ledgers, mind, () => new SightLedger());
	}

	/**
	 * Gives `mind` a reason to look at what `words` name, by id, kind or tag, as of its next look, fading as it thinks on
	 * (`fade`): one of the library's {@link SightReason}s, or a game's own, which weighs what `relevance` gives it, else
	 * as `asked`. With `near`, of a kind those nearest it are kept. A state that lasts is a pinned `sightFocus` instead.
	 */
	public drawAttention(mind:Mind<TEntity>, words:readonly string[], reason:SightReason, near?:Vec):void {
		this.ledgerOf(mind).note(words, reason, near);
	}

	/**
	 * How many of each kind `cut` holds, and how to have them named, apart for what it does not notice (`unnoticed`),
	 * whose names it cannot know: `Hidden from you: 14 Tree. To work with any of them, first call the tool find(kind)…`;
	 * and for what its `limit` left out, which it acts on by any name it knows: `Left out of your sight…`. Where its
	 * reply is held, the call as such a reply is written, its kinds those left out: `{"tool":"find","kind":"Tree|Boulder"}`.
	 */
	private hiddenLine(cut:readonly SeenObject[], unnoticed:readonly SeenObject[], format:ArcFormat):string {
		const [hidden, left] = partition(cut, (o) => unnoticed.includes(o));
		const counted = (list:readonly SeenObject[]):string => [...countBy(list, kindOf)].map(([kind, n]) => `${n} ${upperFirst(kind)}`).join(', ');
		const call = (list:readonly SeenObject[]):string => (ARC_FORMATS[format].isHeld
			? `first reply ${toolReplyText('find', { kind: uniq(list.map(kindOf)).map(upperFirst).join('|') }, format)}, before you write your ${format === ArcFormat.ArcJSON ? 'steps' : 'Arc'}`
			: 'first call the tool find(kind), before you write your Arc');
		return compact([
			hidden.length > 0 ? `Hidden from you: ${counted(hidden)}. To work with any of them, ${call(hidden)}: it names them. Only then can you remove or use them.` : undefined,
			left.length > 0 ? `Left out of your sight to keep it short: ${counted(left)}. A name you know works as well as one in sight; to learn their names, ${call(left)}.` : undefined,
		]).join('\n');
	}

	/**
	 * `find`, which names to a gamemaster what its last look left out (`limit`, `notice`): what `install` registers,
	 * offered only while that look left something out.
	 */
	private get findTool():ToolSpec<TEntity> {
		return {
			description: 'Names the things of a kind hidden from your sight, each with where it is; near= a thing in your sight to start from: find(kind=KindA, near=PlaceA)',
			parameters: (mind) => ({ type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { type: 'string', enum: uniq(this.ledgerOf(mind).cut.map(kindOf)).map(upperFirst) }, near: { type: 'string' } } }),
			offered: (mind) => mind.owner instanceof Gamemaster && this.ledgerOf(mind).cut.length > 0,
			isKeptWhole: true,
			handler: (body, args, mind) => this.find(mind, body, args),
		};
	}

	/**
	 * What `find` answers `mind`, looking from `body`: the things of `kind` its last look left out, by the names it now
	 * knows them by, nearest first to `near` (a thing it sees), else to where it looks from, at most `findLimit`; each
	 * told from `near`, else from the nearest thing it sees (`Oak3 5 paces north of Well`); and how many more there are.
	 * It is asked after them (`asked`), so its next look keeps them.
	 */
	public find(mind:Mind<TEntity>, body:TEntity, args:unknown):string {
		const row = isRecord(args) ? args : {};
		const ledger = this.ledgerOf(mind);
		const kind = uniq(ledger.cut.map(kindOf)).find((k) => isSameKind(k, String(row.kind ?? '')));
		const look = this.sight(body, undefined, mind.voice);
		const rows = kind === undefined || !look ? [] : [...look.objects, ...look.hidden].filter((o) => kindOf(this.kinded(o)) === kind && !ledger.shown.has(o.id));
		if (!look || rows.length === 0) {
			return 'Nothing of that kind is hidden from you.';
		}
		const anchors = look.objects.filter((o) => madeOut(o) && !o.attachedTo && o.id !== look.self.id);
		const near = typeof row.near === 'string' && row.near.trim() ? row.near.trim() : undefined;
		const nearID = near === undefined ? undefined : mind.persona.names.resolve(near, false);
		const start = nearID === undefined ? undefined : anchors.find((o) => o.id === nearID);
		if (near !== undefined && !start) {
			return `No ${near} in your sight.`;
		}
		ledger.note([kind!], SightReason.Asked, start?.point);
		const from = start?.point ?? look.self.point;
		const named = sortBy(rows, (row) => distance(row.point, from)).slice(0, this._options.findLimit ?? DEFAULT_FIND_LIMIT);
		const axes = this.format.axes;
		const told = named.map((o) => {
			const name = mind.seen({ ...o, sighting: sightingOf(look.self, o, axes, this.bearing) });
			const anchor = start ?? anchors.reduce<SeenObject | undefined>((best, a) => (best && distance(best.point, o.point) <= distance(a.point, o.point) ? best : a), undefined);
			return `${name} ${this.awayFrom(anchor?.point ?? look.self.point, o.point)}${anchor ? ` of ${mind.nameOf(anchor.id) || anchor.id}` : ''}`;
		});
		const more = rows.length - named.length;
		const shownKind = upperFirst(kind!);
		return `Now seen: ${told.join('; ')}.${more > 0 ? ` …and ${more} more ${shownKind}: find(kind=${shownKind}, near=…) names those nearest another thing.` : ''}`;
	}

	/**
	 * Where the thing `id` stands, as `mind` names what it sees, looking from `body`: what it is in (a room, a house, a
	 * field), then the things nearest it, at most `count`, each told from it: `in Meadow, Torch1 3 paces south, Player 4
	 * paces west`. None where it sees no such thing.
	 */
	public around(mind:Mind<TEntity>, body:TEntity, id:string, count:number):string | undefined {
		const look = this.sight(body, undefined, mind.voice);
		const selfID = look?.self.id;
		const things = look ? [...look.objects, ...look.hidden].filter((o) => !o.attachedTo && madeOut(o) && o.id !== selfID) : [];
		const center = selfID === id ? look?.self : things.find((o) => o.id === id);
		const world = this.director.world;
		if (!look || !center || !world) {
			return undefined;
		}
		const axes = this.format.axes;
		const source = shapeSourceOf(world);
		const [holders, others] = partition(things.filter((o) => o.id !== id), (o) => source.shapesOf(o.id).length > 0 && liesWithin(world, id, o.id, source));
		const nameOf = (o:SeenObject):string => mind.seen({ ...o, sighting: sightingOf(look.self, o, axes, this.bearing) });
		const nearest = [
			...others.map((o) => ({ point: o.point, name: () => nameOf(o) })),
			...selfID === id || selfID === undefined ? [] : [{ point: look.self.point, name: () => (selfID === mind.voice.id ? 'you' : mind.nameOf(selfID) || selfID) }],
		];
		return [
			...holders.map((o) => `in ${nameOf(o)}`),
			...sortBy(nearest, (o) => distance(o.point, center.point)).slice(0, count).map((o) => `${o.name()} ${this.awayFrom(center.point, o.point)}`),
		].join(', ');
	}

	/** How far and which way `point` lies from `at`, a pace at least: `3 paces south`. */
	private awayFrom(at:Vec, point:Vec):string {
		const axes = this.format.axes;
		const away = formatMeasure(Math.max(1, quantizeDistance(distance(at, point), DEFAULT_SIGHT.closeness)), this.unitName ?? DEFAULT_SIGHT.unitName);
		return axes ? `${away} ${bearingText({ point: at }, { point }, axes, BearingMode.Absolute)}` : away;
	}

	/** Where a bodiless mind looks from, as its sight opens: `From where you look, facing west`. */
	private lookingFrom(mind:Mind<TEntity>, snap:Sight):string {
		const axes = this.format.axes;
		const way = axes && snap.self.facing && bearingText({ point: snap.self.point }, { point: snap.self.point.map((v, i) => v + snap.self.facing![i]) }, axes, BearingMode.Absolute);
		const at = axes && way ? this.lookedAt(snap) : undefined;
		const away = at && formatMeasure(quantizeDistance(distance(snap.self.point, at.point), DEFAULT_SIGHT.closeness), this.unitName ?? DEFAULT_SIGHT.unitName);
		return `From where you look${way ? `, facing ${way}` : ''}${at ? `, looking at ${mind.nameOf(at.id) || at.id} ${away} ${bearingText({ point: snap.self.point }, { point: at.point }, axes!, BearingMode.Absolute)}` : ''}`;
	}

	/** The nearest thing straight ahead of `snap`'s own eyes: whom "this" means to who says it. */
	private lookedAt(snap:Sight):SeenObject | undefined {
		const { point, facing } = snap.self;
		return facing && snap.objects
			.filter((o) => !o.attachedTo && distance(o.point, point) > 0.5 && cosToward(facing, point, o.point) >= LOOKED_AT_COS)
			.reduce<SeenObject | undefined>((best, o) => (best && distance(best.point, point) <= distance(o.point, point) ? best : o), undefined);
	}

	/**
	 * What `mind` sees of `seen`, its look from `body`, each thing as clearly as it is made out: under its name for it and with whose it is
	 * ({@link SeenObject.owner}), each character with what it is seen doing and how it looks; dim, without health, doing or looks; vague, by its kind only, under the
	 * mind's label for it (`FigureA`, its {@link NameBook.vague}), which tells no one's name and is never remembered (its
	 * clause claims no id). When these are the `eyes` of a character a collective's mind looks through, that character's
	 * own book learns each name too, as the naming rule names it for that character.
	 */
	private see(mind:Mind<TEntity>, seen:Look, body?:TEntity, eyes?:ArcRunner<TEntity>):Look {
		const world = this.director.world;
		const up = seen.self.up ?? (world && poseOf(world, seen.self.id)?.up);
		const snap = up ? { ...seen, self: { ...seen.self, up } } : seen;
		const axes = axesOf(world);
		const namesAs = eyes && internalsOf(this.director).watches.namesAs(eyes, () => body);
		return {
			...snap,
			objects: snap.objects.map((seen) => {
				const character = this.isCharacter(seen);
				const o = asMadeOut(seen, character, internalsOf(this.director).watches.stringifiers.details);
				if (!madeOut(o)) {
					const label = mind.persona.names.vague(o.id, o.label!, character);
					return { ...o, id: label, label };
				}
				const doing = o === seen ? o.doing ?? this.seenDoing(o.id, mind) : undefined;
				const owner = o.owner ?? this.ownerWords(o.id, mind);
				const target = { ...o, sighting: sightingOf(snap.self, o, axes, this.bearing) };
				// Only a face teaches a look.
				const faced = showsFace(o.facing, o.point, snap.self.point);
				eyes?.persona.names.name(o.id, namesAs?.(target) ?? o.id, { seen: true, faced, character });
				return { ...o, id: mind.seen(target, faced), ...doing ? { doing } : {}, ...owner ? { owner } : {}, ...this.itemsAsRead(o, mind) };
			}),
		};
	}

	/**
	 * `look`, another eye's (a camera's), as `mind` is told it in its own names: each thing on its own, how far from `from`,
	 * never from the mind itself, and no ambient line.
	 */
	public toldFrom(mind:Mind<TEntity>, look:Look, from:string):SightClause[] {
		const names = mind.persona.names;
		return formatSightClauses(this.see(mind, look), { ...this.format, fromName: from, skipAmbient: true, groups: [Grouping.Attached] }, (shown, kind) => names.groupLabel(names.resolve(shown), kind));
	}

	/** The ids of what the character whose body is `body` carries. */
	private carriedIDs(body:TEntity):string[] {
		const bag = this.director.getInventory()?.inventoryOf(body);
		return bag ? rowsOf(bag).map((row) => row.id) : [];
	}

	/**
	 * What `o` carries, and an item's state words, as `mind` reads them (`getInventory`): the carried rows as their text
	 * (`Sword2 (rusty)`); an item's words after its note.
	 */
	private itemsAsRead(o:SeenObject, mind:Mind<TEntity>):Partial<SeenObject> {
		const inventory = this.director.getInventory();
		const words = inventory && o.item ? inventory.wordsOf({ id: o.id, ...o.item }, mind).words ?? [] : [];
		return {
			...inventory && o.carrying ? { carryingText: inventory.shown([o.carrying], mind, false)[0].join(', ') } : {},
			...words.length > 0 ? { note: [o.note, ...words].filter(Boolean).join(', ') } : {},
		};
	}

	/**
	 * What `id`, a character or a thing at work, is seen doing, in its verb's own words and `mind`'s names (`going to
	 * ThingA`, `making Gear`), then what features add (`arms crossed`). Nothing while idle or waiting.
	 */
	private seenDoing(id:string, mind:Mind<TEntity>):string | undefined {
		const runner = this.director.arcRunner(id);
		const step = runner?.verb && runner.verb !== 'wait' ? runner.lastStep : undefined;
		const name = (id:string):string => mind.nameOf(id) || id;
		const running = step ? [stepDoing(step, this.director.verbs, name)] : [];
		// A pose being entered is its step's words and the pose's alike: said once.
		return uniq([...running, ...internalsOf(this.director).features.flatMap((feature) => feature.doing(id, name))]).join(', ') || undefined;
	}

	/** Whose thing `id` is by the world (`transfers.getOwner`), in `mind`'s words: `yours` when its voice owns it, else `Bram's`. */
	private ownerWords(id:string, mind:Mind<TEntity>):string | undefined {
		const owner = this.director.world?.transfers?.getOwner?.(id);
		return owner === undefined ? undefined : owner === mind.voice.id ? 'yours' : `${mind.nameOf(owner) || owner}'s`;
	}

	/**
	 * The sight text `mind` is shown, in its names; it remembers each one in it by id as last seen there, and recalls by
	 * what is salient.
	 */
	private shown(mind:Mind<TEntity>, clauses:SightClause[], { salience, ...seen }:Sighted & { salience:ReadonlyMap<string, number> }):string {
		const id = (name:string):string => mind.persona.names.resolve(name);
		internalsOf(mind).sighted(clauses.map((c) => ({ ...c, claimedIDs: c.claimedIDs.map(id) })), { ...seen, salience: new Map([...salience].map(([name, weight]) => [id(name), weight])) });
		return joinSightClauses(clauses);
	}

	/** `observe` on what a mind makes out ({@link observe}): what `install` registers. */
	private get observeTool():ToolSpec<TEntity> {
		return {
			...mindTools<TEntity>().observe,
			description: `Evaluate a watch expression on what you can make out now, farther off than you see. Standing conditions belong in watches; a one-off question about now uses observe. ${NAMES_OVER_NUMBERS} Whoever is too far to make out answers to no name: get closer.`,
			handler: (body, args, mind) => this.observe(mind, args),
		};
	}

	/**
	 * What `observe` answers `mind`: its expression on what its voice makes out at `observeRangeFactor` times sight's
	 * ranges, by sight's tiers: clear, whole; dim, by name only; vague or farther, under no name. Whoever it names or
	 * answers with but makes out only dim, it is told it must get closer to see; one it names but cannot make out at all,
	 * vague or farther alike (so it never learns who a vague figure is), that no one it makes out goes by that name; and
	 * one it names by a vague label (`FigureA`), that it is too far to make out. Unmeasured without a world. It asks
	 * after what its expression names (`asked`), so its next look keeps that in view.
	 */
	public observe(mind:Mind<TEntity>, args:unknown):string | { error:string } {
		if (isRecord(args) && typeof args.expr === 'string') {
			this.ledgerOf(mind).note(wordsInExpr(args.expr).map((word) => mind.persona.names.resolve(word)), SightReason.Asked);
		}
		const tierOf = this.observedBy(mind);
		if (!tierOf) {
			return mind.observe(args);
		}
		const dim = new Set<string>();
		const hidden = new Set<string>();
		const vague = new Set<string>();
		const catalog = internalsOf(this.director).watches.catalogSeen(mind.voice, (e) => {
			const tier = tierOf(e.id);
			if (tier !== 'clear') {
				(tier === 'dim' ? dim : hidden).add(e.name ?? e.id);
			}
			const label = mind.persona.names.peek(e.id);
			if (label !== mind.persona.names.peek(e.id, false)) {
				vague.add(label!);
			}
			return tier === 'clear' ? e : tier === 'dim' ? { id: e.id, name: e.name, tags: e.tags } : undefined;
		});
		const answer = mind.observe(args, catalog);
		const words = `${isRecord(args) ? String(args.expr) : ''} ${typeof answer === 'string' ? answer : ''}`.split(/[^A-Za-z0-9_]+/);
		const said = (names:Set<string>, why:string):string[] => [...names].filter((name) => words.includes(name)).map((name) => `${name}: ${why}; get closer to see`);
		// One it names but cannot make out answers nothing: what it is asked of them is not known.
		const unnamed = [...said(hidden, 'you make out no one by that name from here'), ...said(vague, 'too far to make out')];
		const dimmed = said(dim, 'too far to make out clearly');
		return unnamed.length > 0 ? { error: unnamed.join('\n') }
			: dimmed.length === 0 ? answer
				: typeof answer === 'string' ? [answer, ...dimmed].join('\n') : { error: [answer.error, ...dimmed].join('\n') };
	}

	/**
	 * How clearly `mind` makes out each thing for `observe`, by id: from its voice, else the best any of its characters
	 * does; its own always clear. Undefined where there is no world to measure in.
	 */
	private observedBy(mind:Mind<TEntity>):((id:string)=>SightTier) | undefined {
		const owner = mind.owner;
		const voice = mind.thinkThread();
		const ours = owner instanceof Collective ? owner.characters.map((c) => c.id) : [];
		const from = this.director.bodyOf(voice) !== undefined ? [voice] : ours;
		const reach = this._options.observeRangeFactor ?? 2;
		const views = from.flatMap((id) => this.madeOutBy(id, reach) ?? []);
		const rank:SightTier[] = ['none', 'vague', 'dim', 'clear'];
		return views.length === 0 ? undefined : (id) => (id === voice || ours.includes(id)
			? 'clear'
			: views.map((view) => view(id)).reduce((a, b) => (rank.indexOf(a) >= rank.indexOf(b) ? a : b)));
	}

	/** How clearly character `fromID` makes out each thing, by id, at `reach` times sight's ranges, where the world says both stand. */
	private madeOutBy(fromID:string, reach:number):((id:string)=>SightTier) | undefined {
		const world = this.director.world;
		const eyes = this.eyesOf(fromID);
		const from = world && poseOf(world, fromID)?.point;
		if (!world || !from || !eyes) {
			return undefined;
		}
		const body = eyes.body;
		const rows = toMap(this._options.look?.(body, undefined, eyes.viewer).objects ?? [], (o) => o.id);
		return (id) => {
			const row = rows.get(id);
			const point = row?.point ?? poseOf(world, id)?.point;
			return row?.always || !point ? 'clear' : sightTier(this.clarity(body, from, { tags: [], ...row, id, point }, reach));
		};
	}

	/** How well each of `objects` fits the focus `exprs` as `runner` sees it, the first focus counting most, into `into`. */
	private score(objects:SeenObject[], exprs:string[], body:TEntity | undefined, runner:ArcRunner<TEntity>, into:Map<string, number>):void {
		const kernels = internalsOf(this.director).watches.kernelsFor(runner, body);
		for (const obj of objects.filter(madeOut)) {
			const fields = obj.hp !== undefined && obj.maxHP !== undefined ? { hp: { kind: 'number', value: obj.hp }, maxHP: { kind: 'number', value: obj.maxHP } } as const : undefined;
			const it = dummyEntity(runner.mind?.persona.names.resolve(obj.id) ?? obj.id, { name: obj.id, tags: obj.tags, fields });
			const cat = buildCatalog({ ...kernels, bindings: { ...kernels.bindings, it: { kind: 'entity', value: it } } });
			let best = 0;
			for (let i = 0; i < exprs.length; i++) {
				const r = evaluate(exprs[i], cat);
				const s = watchScore(r.error ? { kind: 'absent' } : r.value).score * (0.8 ** i);
				if (s > best) {
					best = s;
				}
			}
			if (best > (into.get(obj.id) ?? 0)) {
				into.set(obj.id, best);
			}
		}
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link SightFeature}: `withSight({ look, limit: 8 })`. */
		withSight(options:SightOptions<TEntity>):this;
		getSight():SightFeature<TEntity> | undefined;
	}
}
export function withSight<TEntity>(this:ArcDirector<TEntity>, options:SightOptions<TEntity>):ArcDirector<TEntity> {
	this.configureFeature(SightFeature<TEntity>, () => new SightFeature<TEntity>(), (sight) => sight.configure(options));
	return this;
}
