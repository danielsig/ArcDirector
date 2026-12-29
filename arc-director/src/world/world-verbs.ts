import { goTo, goToPoint, timed } from '../director/calls.js';
import { sameWords } from '../text.js';
import { showNamingText, writtenText, type NamingText } from '../character/text-with-ids.js';
import type { ArcResult, CountMap } from '../arc/arc-types.js';
import type { Character } from '../character/Character.js';
import type { StockVerbArgs, StockVerbName, VerbArgs, RunnerCall, VerbHandler } from '../director/director-types.js';
import type { SeenObject } from '../perception/perception-types.js';
import type { MindEvent } from '../mind/mind-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { internalsOf } from '../internals.js';
import { SightFeature } from '../perception/SightFeature.js';
import { minBy, pickBy } from '../utils/collections.js';
import type { Mover } from './mover.js';
import { bundleText, isEmpty, offerText, type Offer } from './offers.js';
import { isSameState } from './item-state.js';
import { heldRows, moveOfRow } from '../perception/carrying.js';
import { axesOf, inLineOfSight, inReach, isFallen, poseOf, reachTo } from './lookup.js';
import { awayGoal, scout, type Scouted } from './route.js';
import { checkDeal, holderMove, isKept, settleDeal } from './deal.js';
import { RESERVED_TAGS, type HostWorld, type Transfer, type Vec } from './world-types.js';
import { groundAxes } from './axes.js';
import { acrossOf, FORMATION_PACES, lineSlots, ringSlots, spreadRadius, wayToward } from './formation.js';
import { add, centroid, distance, dot, sub, unit } from './vec.js';

/**
 * What the stock world verbs run on: the director, the world they were made for, the mover every walk takes, and the
 * world verbs features made of their tools (`WorldVerbsFeature.add`).
 */
type On<TEntity> = { director:ArcDirector<TEntity>; world:HostWorld<TEntity>; mover:Mover; more:ReadonlyMap<string, (tools:WorldVerbTools<TEntity>)=>VerbHandler<TEntity, Character<TEntity>>> };

/** What the acting character sees right now; none without sight. */
function seenBy<TEntity>(director:ArcDirector<TEntity>, call:RunnerCall<TEntity, Character<TEntity>>):SeenObject[] | undefined {
	return director.getFeature(SightFeature)?.seenBy(call.body)?.objects;
}

/** A part of a {@link HostWorld} that unlocks verbs. */
export type WorldPart = 'geometry' | 'routes' | 'transfers' | 'transfers.getHolder' | 'useItem' | 'getDescription';

/** The `withWorld` part each stock world verb runs on. */
export const WORLD_VERB_PART:{ readonly [name:string]:WorldPart } = {
	go_to: 'routes', follow: 'routes', flee: 'routes', wander: 'routes', spread: 'routes', circle: 'routes', hold_line: 'routes',
	pick_up: 'transfers', drop: 'transfers', give: 'transfers', offer: 'transfers', steal: 'transfers',
	enter: 'transfers.getHolder', leave: 'transfers.getHolder',
	use: 'useItem',
	examine: 'getDescription',
};

/** The part of `world` that `verb` needs and it does not have, if any: `routes` and `transfers` need `geometry` too. */
export function missingPart(verb:string, world:HostWorld<unknown> | undefined):WorldPart | undefined {
	const part = WORLD_VERB_PART[verb];
	const has = part === 'transfers.getHolder' ? !!world?.transfers?.getHolder : !!part && !!world?.[part];
	return !part ? undefined
		: !has ? part
			: part !== 'useItem' && part !== 'getDescription' && !world!.geometry ? 'geometry' : undefined;
}

/** The acting character and the thing a verb is about, where it is about one. */
export interface Found<TEntity> { character:TEntity; target:TEntity | undefined }

/** The stock world verbs' own steps, for a feature's world verb (`WorldVerbsFeature.add`). */
export interface WorldVerbTools<TEntity> {
	/** `verb` failed, for `reason`. */
	fail(verb:string, reason:NamingText):ArcResult;
	/** Whether finding failed. */
	failed(found:Found<TEntity> | ArcResult):found is ArcResult;
	/** The acting character and the character `id` names, or why the verb fails: a thing or a place is refused. */
	resolveCharacter(call:RunnerCall<TEntity, Character<TEntity>>, id:string):Found<TEntity> | ArcResult;
	/**
	 * `found.character` takes `item` from `fromID` (`found.target`) by `call`'s verb: unless it may not (the host's
	 * `canPickUp`, else it sees `item` there; saying `unseen`) or the game refuses the move, it goes there and the move
	 * is made. Undefined once made, else how it failed.
	 */
	take(call:RunnerCall<TEntity, Character<TEntity>>, item:string, fromID:string, found:Found<TEntity>, unseen:NamingText):Promise<ArcResult | undefined>;
}

type Call<TEntity, TVerb extends StockVerbName> = RunnerCall<TEntity, Character<TEntity>, VerbArgs<StockVerbArgs<TVerb>>>;
type Handlers<TEntity> = { [TVerb in StockVerbName]?:VerbHandler<TEntity, Character<TEntity>, VerbArgs<StockVerbArgs<TVerb>>> };

const SAW_CAP = 12;
/** A wander leg: scout length, least length, headings tried (a graded `until`: ends picked from), lean of the first. */
const WANDER_LEG = 16;
const WANDER_MIN = 4;
const WANDER_TRIES = 6;
const WANDER_GRADED = 6;
const WANDER_AWAY = 0.5;
/** The share of legs that drift to something in sight, how near counts as been to it, and how far short they stop. */
const WANDER_LURE = 1 / 3;
const WANDER_NEAR = 4;
const WANDER_SHORT = 1.5;
const WANDER_MISSES = 3;
/** Seconds between a wanderer's looks at what comes into sight: a look casts a ray to everything around. */
const WANDER_LOOK = 0.25;
/** Seconds between looks while far enough away. */
const FLEE_LOOK = 0.5;
/** Seconds out of range before a flee counts as escaped. */
const FLEE_SAFE = 3;
/** Run this much past the distance asked, so a step toward you does not start the next run at once. */
const FLEE_MARGIN = 1.25;

/** Stock handlers for every world verb `on.world` has the parts for. */
export function worldVerbs<TEntity>(on:On<TEntity>):Handlers<TEntity> {
	const { director, world, mover } = on;
	const fail = (verb:string, reason:NamingText):ArcResult => ({ status: 'failed', verb, reason });
	const outcome = (verb:string, done:{ ok:boolean; reason?:NamingText }):ArcResult => ({ status: done.ok ? 'ok' : 'failed', verb, reason: done.reason });
	const formation:VerbHandler<TEntity, Character<TEntity>> = (call) => formationVerb(call, world);
	/**
	 * Whether the acting character may pick up or steal `item` from `fromID` (the item where it lies, what holds it, or
	 * whom it steals from): the host's `canPickUp` where it rules, else it sees `item` there (loose where it lies, else
	 * on or in `fromID`, or carried by them as a thief sees it), else `fromID` is in its line of sight, else yes.
	 */
	const canPickUp = (call:RunnerCall<TEntity, Character<TEntity>>, item:string, fromID:string):boolean => {
		const [character, from] = [world.find(call.runner.id), world.find(fromID)];
		const verdict = world.transfers?.canPickUp && (character === undefined || from === undefined ? false : world.transfers.canPickUp(character, item, from));
		const seen = verdict === undefined ? seenBy(director, call) : undefined;
		return verdict ?? (seen
			? seen.some((o) => (o.id === item && (fromID === item ? o.attachMode !== 'in' : o.attachedTo === fromID)) || (o.id === fromID && o.carrying?.some((row) => row.id === item || row.type === item)))
			: inLineOfSight(world, call.runner.id, fromID));
	};
	/** The acting character and the thing `id` names (when given), or why the verb fails. `what` names it in the failure. */
	const resolve = (call:RunnerCall<TEntity, Character<TEntity>>, id?:string, what = 'thing'):Found<TEntity> | ArcResult => {
		const character = world.find(call.runner.id);
		if (character === undefined) {
			return fail(call.verb, 'not in this scene');
		}
		const target = id ? world.find(id) : undefined;
		if (id && target === undefined) {
			return fail(call.verb, (name) => `no such ${what} ${name(id)}`);
		}
		return { character, target };
	};
	const failed = (found:Found<TEntity> | ArcResult):found is ArcResult => 'status' in found;
	/** As `resolve`, for a character to give to or trade with: a thing or a place is refused. */
	const resolveCharacter = (call:RunnerCall<TEntity, Character<TEntity>>, id:string):Found<TEntity> | ArcResult => {
		const found = resolve(call, id, 'character');
		return failed(found) || director.character(id) ? found : fail(call.verb, (name) => `${name(id)} is not a character`);
	};
	/**
	 * Why `call` fails where `item` names a character, or nothing: they are no item, and where they can get into `into`
	 * themselves (`enter` in their kit, and the game lets them), that they are asked to.
	 */
	const notAnItem = (call:RunnerCall<TEntity, Character<TEntity>>, item:string, into?:string):ArcResult | undefined => {
		const someone = director.character(item);
		if (!someone) {
			return undefined;
		}
		const move = into && someone.activeVerbs().has('enter') ? holderMove(director, item, into, 'enter') : undefined;
		const canEnter = move !== undefined && checkDeal(director, [move]) === undefined;
		return fail(call.verb, (name) => `${name(item)} is a character, not an item${canEnter ? `: ask ${name(item)} to enter(${name(into!)})` : ''}`);
	};
	/** The move of the item `word` names, held by `holderID`, in a step of `call`'s: the row its mind is shown as that (`WorldVerbsFeature.rowOf`). */
	const moveOf = (call:RunnerCall<TEntity, Character<TEntity>>, word:string, holderID:string, move:Omit<Transfer<TEntity>, 'thing'>):Transfer<TEntity> => moveOfRow(internalsOf(director).worldVerbs.rowOf(call.runner, word, holderID), word, move);
	/** The item `thing` (the copy `itemID`, where known), as `call`'s mind reads it: its book's name for that copy, else its type. */
	const called = (call:RunnerCall<TEntity, Character<TEntity>>, { thing, itemID }:Pick<Transfer<TEntity>, 'thing' | 'itemID'>):string => (itemID && call.runner.mind?.persona.names.peek(itemID)) || thing;
	const take = async (call:RunnerCall<TEntity, Character<TEntity>>, item:string, fromID:string, found:Found<TEntity>, unseen:NamingText):Promise<ArcResult | undefined> => {
		const move = [moveOf(call, item, fromID, { verb: call.verb, from: found.target, to: found.character })];
		if (!canPickUp(call, move[0].itemID ?? item, fromID)) {
			return fail(call.verb, unseen);
		}
		const refused = checkDeal(director, move);
		if (refused) {
			return fail(call.verb, refused);
		}
		const near = await goTo(call, fromID);
		if (near.status !== 'ok') {
			return near;
		}
		const took = await timed(call, director.verbs);
		if (took) {
			return took;
		}
		const done = settleDeal(director, move);
		return done.ok ? undefined : outcome(call.verb, done);
	};
	/**
	 * The acting character into `holderID`, walking there first, or with none out of what holds it
	 * (`transfers.getHolder`): `unmoved` where it is so already, refused before it walks where the game says no, made
	 * once its time has passed (`timed`), `done` saying so.
	 */
	const holderStep = async (call:RunnerCall<TEntity, Character<TEntity>>, holderID:string | undefined, unmoved:ArcResult, done:NamingText):Promise<ArcResult> => {
		// Made anew once there: the walk took it out of what held it.
		const move = ():Transfer<TEntity> | undefined => holderMove(director, call.runner.id, holderID, call.verb);
		const refused = move() && checkDeal(director, [move()!]);
		if (!move() || refused) {
			return refused ? fail(call.verb, refused) : unmoved;
		}
		const near = holderID === undefined ? undefined : await goTo(call, holderID);
		if (near && near.status !== 'ok') {
			return near;
		}
		const took = await timed(call, director.verbs);
		if (took) {
			return took;
		}
		const now = move();
		const settled = now ? settleDeal(director, [now]) : { ok: true };
		return outcome(call.verb, settled.ok ? { ok: true, reason: done } : settled);
	};
	/** One trade, gift or payment, remembered by every mind. Recall is how they read this ledger. */
	const ledger = (text:(name:(id:string)=>string)=>string, tags:string[]):void => {
		director.pushEvent({ kind: 'Ledger', text, tags: ['ledger', ...tags], remember: true });
	};
	/** `bundle` handed from `from` to `to` in a trade, one move per thing: by the row `rows` holds under its name, else by type. */
	const handOver = (from:TEntity | undefined, to:TEntity | undefined, bundle:CountMap, rows:Offer['rows'] = {}):Transfer<TEntity>[] => Object.entries(bundle)
		.filter(([, quantity]) => quantity > 0)
		.map(([thing, quantity]) => moveOfRow(rows[thing], thing, { verb: 'offer', from, to, quantity }));
	/**
	 * The row each name of `give` means to `call`'s mind among its own rows, and of `get` among those it is shown `to`
	 * carries: an offer's as posted. None found, none given.
	 */
	const posted = (call:RunnerCall<TEntity, Character<TEntity>>, give:CountMap, get:CountMap, to?:string):Offer['rows'] => {
		const rows = Object.fromEntries([...thingsOf(give).map((thing) => [thing, call.runner.id]), ...to ? thingsOf(get).map((thing) => [thing, to]) : []].flatMap(([thing, holder]) => {
			const row = isKept(director, thing) ? undefined : internalsOf(director).worldVerbs.rowOf(call.runner, thing, holder);
			return row ? [[thing, row]] : [];
		}));
		return Object.keys(rows).length > 0 ? rows : undefined;
	};
	/**
	 * Whether `holderID` hands over every one of `things` by its owner changing: each a thing nobody carries (a house, a
	 * cart) that `transfers.getOwner` answers for and it does not carry (`getInventory`), which needs no walk and no
	 * hand-over; a thing a feature keeps (`Feature.keepsThing`) is not asked after. Refused, in the acting mind's names,
	 * when one of them is someone else's.
	 */
	const byOwner = (call:RunnerCall<TEntity, Character<TEntity>>, holderID:string, things:readonly string[]):{ apart:boolean; refused?:NamingText } => {
		let apart = true;
		for (const thing of things.filter((one) => !isKept(director, one))) {
			const owner = world.transfers?.getOwner?.(thing);
			if (owner === undefined || director.getInventory()?.carries(holderID, thing)) {
				apart = false;
			}
			else if (owner !== holderID) {
				return { apart, refused: (name) => `${name(thing)} is ${name(owner)}'s, not ${holderID === call.runner.id ? 'yours' : `${name(holderID)}'s`}` };
			}
		}
		return { apart };
	};
	/** What `bundle` hands over, by name. */
	const thingsOf = (bundle:CountMap):string[] => Object.keys(bundle).filter((thing) => bundle[thing] > 0);
	const offer = async (call:Call<TEntity, 'offer'>):Promise<ArcResult> => {
		const me = call.runner.id;
		const { to, give = {}, get = {} } = call.args;
		const withdraw = isEmpty(give) && isEmpty(get);
		if (!to) {
			// No taker yet: only the offerer's half can be checked.
			const character = withdraw ? undefined : world.find(me);
			const rows = posted(call, give, {});
			const refused = character === undefined ? undefined : byOwner(call, me, thingsOf(give)).refused ?? checkDeal(director, handOver(character, undefined, give, rows));
			if (refused) {
				return fail('offer', refused);
			}
			director.offers.live().post({ from: me, give, get, ...rows && { rows } });
			if (!withdraw) {
				director.getTalk()?.offered(me, undefined, { kind: 'Offer', text: (who) => `${who(me)} offers ${offerText({ give, get })} to anyone. To accept: offer(to=${who(me)}, give=${terms(get)}, get=${terms(give)})`, tags: ['offer'] }, director.time);
			}
			return { status: 'ok', verb: 'offer', reason: withdraw ? 'withdrew your standing offers' : `offering ${offerText({ give, get })} to anyone` };
		}
		const found = resolveCharacter(call, to);
		if (failed(found)) {
			return found;
		}
		if (found.target === found.character) {
			return fail('offer', 'cannot trade with yourself');
		}
		if (withdraw) {
			director.offers.live().post({ from: me, to, give, get });
			return { status: 'ok', verb: 'offer', reason: (name) => `withdrew your offer to ${name(to)}` };
		}
		// Terms the game rules out are refused now, before anyone hears them.
		const [mine, theirs] = [byOwner(call, me, thingsOf(give)), byOwner(call, to, thingsOf(get))];
		const rows = posted(call, give, get, to);
		const refused = mine.refused ?? theirs.refused ?? checkDeal(director, [...handOver(found.character, found.target, give, rows), ...handOver(found.target, found.character, get, rows)]);
		if (refused) {
			return fail('offer', refused);
		}
		if (director.offers.live().match(me, to, give, get)) {
			// Close enough to trade: each who hands something over is within reach of the other, and an offer to them is allowed.
			// Nearby is not enough. Where only owners change (a house for a cart), or a feature keeps what is had (a quest
			// bought), nothing is handed over that way: an offer to them being allowed is enough.
			const hands = [...mine.apart ? [] : [[me, to]], ...theirs.apart ? [] : [[to, me]]];
			const within = hands.length > 0 ? Math.min(...hands.map(([from, into]) => reachTo(world, world.find(from), world.find(into)))) : undefined;
			const together = ():string | undefined => (hands.every(([from, into]) => inReach(world, from, into)) && director.offers.canOffer(me, to) ? 'near' : undefined);
			if (!together()) {
				const near = await goTo(call, to, { within, check: together });
				if (near.status !== 'ok') {
					return { ...near, verb: 'offer' };
				}
			}
			if (!together()) {
				return fail('offer', (name) => (director.offers.canOffer(me, to) ? `${name(to)} is out of reach` : director.offers.outOfRange(name(to))));
			}
			// Their offer may have changed on the way.
			const match = director.offers.live().match(me, to, give, get);
			// Each row posted moves where it is still there (else by type), refused once its state changed: a draught half drunk since is not sold as full.
			const now = [me, to].flatMap((id) => director.getInventory()?.rowsOf(id) ?? []);
			const kept = Object.entries(match?.offer.rows ?? {}).flatMap(([thing, row]) => now.filter((one) => one.id === row.id).map((one) => [thing, one, row] as const));
			const changed = kept.find(([, one, row]) => !isSameState(one.state, row.state));
			if (changed) {
				return fail('offer', `${changed[0]} is no longer what was offered`);
			}
			if (match) {
				const rows = Object.fromEntries(kept.map(([thing, one]) => [thing, one]));
				const done = settleDeal(director, [...handOver(found.character, found.target, match.pay, rows), ...handOver(found.target, found.character, match.receive, rows)]);
				if (!done.ok) {
					return outcome('offer', done);
				}
				director.offers.live().settle(me, match);
				ledger(tradeLine(director.mindDefaults.currency, me, to, match.pay, match.receive), ['trade', tradeLabel(director.mindDefaults.currency, match.receive, match.pay)]);
				director.character(to)?.tell({ kind: 'Traded', text: (who) => `${who(me)} took ${who(to)}'s offer: ${who(to)} gave ${bundleText(match.receive)} for ${bundleText(match.pay)}`, tags: ['trade'] });
				return { status: 'ok', verb: 'offer', reason: (name) => `traded ${bundleText(match.pay)} for ${bundleText(match.receive)} with ${name(to)}` };
			}
		}
		// Out of earshot, it goes to them first, as a gift does.
		if (!director.offers.canOffer(me, to)) {
			const near = await goTo(call, to, { check: () => (director.offers.canOffer(me, to) ? 'near' : undefined) });
			if (near.status !== 'ok') {
				return { ...near, verb: 'offer' };
			}
		}
		if (!director.offers.canOffer(me, to)) {
			return fail('offer', (name) => director.offers.outOfRange(name(to)));
		}
		director.offers.live().post({ from: me, to, give, get, ...rows && { rows } });
		const told:MindEvent = { kind: 'Offer', text: (who) => `${who(me)} offers you ${offerText({ give, get })}. To accept: offer(to=${who(me)}, give=${terms(get)}, get=${terms(give)})`, tags: ['offer'], major: true };
		// Heard as a line to them is, where there is talk.
		const talk = director.getTalk();
		if (talk) {
			talk.offered(me, to, told, director.time);
		}
		else {
			director.character(to)?.tell(told);
		}
		return { status: 'ok', verb: 'offer', reason: (name) => `offered ${offerText({ give, get })} to ${name(to)}; it stands until they answer, so do not offer it again` };
	};
	return {
		go_to: (call:Call<TEntity, 'go_to'>) => {
			const found = resolve(call, call.args.target, 'place');
			if (failed(found)) {
				return found;
			}
			return goTo(call, call.args.target);
		},
		follow: (call:Call<TEntity, 'follow'>) => {
			const found = resolve(call, call.args.target, 'character');
			if (failed(found)) {
				return found;
			}
			// How far behind to keep: it closes in again whenever they get farther than that.
			const within = call.args.distance !== undefined && call.args.distance > 0 ? call.args.distance : undefined;
			return mover.go(call.runner.id, { target: call.args.target }, 'follow', { sticky: true, within });
		},
		flee: async (call:Call<TEntity, 'flee'>) => {
			const found = resolve(call, call.args.from, 'character');
			if (failed(found)) {
				return found;
			}
			const keep = call.args.distance ?? world.geometry?.nearRadius;
			return keep === undefined ? fail('flee', 'say how far: flee(from, distance)') : flee(call, on, keep);
		},
		wander: (call:Call<TEntity, 'wander'>) => wander(call, on),
		spread: formation,
		circle: formation,
		hold_line: formation,
		pick_up: async (call:Call<TEntity, 'pick_up'>) => {
			const { item } = call.args;
			const someone = notAnItem(call, item);
			if (someone) {
				return someone;
			}
			// Wherever it says to take it from, the very copy it carries is had already; another of its type is not.
			if (heldRows(world, call.runner.id)?.some((row) => row.id === item)) {
				return { status: 'ok', verb: 'pick_up', reason: `${item} already carried` };
			}
			// A `from` that names nothing is left out: it is looked for where it lies, and told so.
			const unknown = call.args.from && world.find(call.args.from) === undefined ? call.args.from : undefined;
			const from = unknown ? undefined : call.args.from;
			if (from === call.runner.id) {
				return fail('pick_up', `you carry no ${item}`);
			}
			if (from && director.character(from)) {
				return fail('pick_up', (name) => `${name(from)} carries it; only they can give it to you`);
			}
			// Where it lies, or what holds it: as named, else as seen, loose before held.
			const seen = (seenBy(director, call) ?? []).filter((o) => o.id === item);
			const source = from ?? (seen.some((o) => o.attachMode !== 'in') ? item : seen[0]?.attachedTo ?? item);
			const found = resolve(call, source, from ? 'thing' : 'item');
			if (failed(found)) {
				return found;
			}
			const unseen:NamingText = from ? (name) => `you see no ${item} in ${name(from)}` : `you see no ${item}; go where it is first`;
			return await take(call, item, source, found, unseen)
				?? outcome('pick_up', { ok: true, reason: from ? (name) => `took ${item} from ${name(from)}` : unknown ? (name) => `no ${name(unknown)}; took ${item} from where it lay` : `picked up ${item}` });
		},
		enter: (call:Call<TEntity, 'enter'>) => {
			const { target } = call.args;
			const found = resolve(call, target);
			return failed(found) ? found : holderStep(call, target, outcome(call.verb, { ok: true, reason: (name) => `already in ${name(target)}` }), (name) => `in ${name(target)}`);
		},
		leave: (call:Call<TEntity, 'leave'>) => {
			const holder = world.transfers!.getHolder!(call.runner.id);
			return holderStep(call, undefined, fail(call.verb, 'you are in nothing'), (name) => `out of ${name(holder!)}`);
		},
		drop: async (call:Call<TEntity, 'drop'>) => {
			const { item, to } = call.args;
			const someone = notAnItem(call, item, to);
			if (someone) {
				return someone;
			}
			if (to && director.character(to)) {
				return fail('drop', (name) => `to hand ${item} to ${name(to)}, use give`);
			}
			const found = resolve(call, to);
			if (failed(found)) {
				return found;
			}
			const put = [moveOf(call, item, call.runner.id, { verb: 'drop', from: found.character, to: found.target, quantity: call.args.quantity })];
			if (to) {
				const refused = checkDeal(director, put);
				if (refused) {
					return fail('drop', refused);
				}
				const near = await goTo(call, to);
				if (near.status !== 'ok') {
					return near;
				}
			}
			const took = await timed(call, director.verbs);
			if (took) {
				return took;
			}
			const done = settleDeal(director, put);
			const what = call.args.quantity ? bundleText({ [called(call, put[0])]: call.args.quantity }) : called(call, put[0]);
			return outcome('drop', done.ok ? { ok: true, reason: to ? (name) => `put ${what} in ${name(to)}` : `dropped ${what}` } : done);
		},
		give: async (call:Call<TEntity, 'give'>) => {
			const { item, to } = call.args;
			// What is given to a thing is put in it.
			if (!director.character(to) && world.find(to) !== undefined && !notAnItem(call, item, to)) {
				return fail('give', (name) => `${name(to)} is no character: drop(${item}, to=${name(to)}) puts it in`);
			}
			const found = notAnItem(call, item, to) ?? resolveCharacter(call, to);
			if (failed(found)) {
				return found;
			}
			if (found.target === found.character) {
				return fail('give', 'cannot give to yourself');
			}
			const hand = [moveOf(call, item, call.runner.id, { verb: 'give', from: found.character, to: found.target, quantity: call.args.quantity })];
			const { thing } = hand[0];
			// A thing nobody carries (a house) is given where it stands, by its owner changing: no walk, no hand-over.
			const owned = byOwner(call, call.runner.id, [thing]);
			const what = call.args.quantity ? bundleText({ [called(call, hand[0])]: call.args.quantity }) : called(call, hand[0]);
			const refused = owned.refused ?? checkDeal(director, hand);
			if (refused) {
				// Said with which way it moves, so a mind that meant to be paid reads that it was the one giving.
				return fail('give', (name) => `cannot give ${what} to ${name(to)}: ${showNamingText(refused, name)}`);
			}
			const near = owned.apart ? undefined : await goTo(call, to);
			if (near && near.status !== 'ok') {
				return near;
			}
			const took = await timed(call, director.verbs);
			if (took) {
				return took;
			}
			const done = settleDeal(director, hand);
			if (!done.ok) {
				return outcome('give', done);
			}
			const pays = isCurrency(thing, director.mindDefaults.currency);
			ledger((who) => `${who(call.runner.id)} ${pays ? 'paid' : 'gave'} ${bundleText({ [thing]: call.args.quantity ?? 1 })} to ${who(to)}.`, [pays ? 'pay' : 'give', thing]);
			return outcome('give', { ok: true, reason: (name) => `${pays ? 'paid' : 'gave'} ${what} to ${name(to)}` });
		},
		use: async (call:Call<TEntity, 'use'>) => {
			const { item } = call.args;
			// A model that eats or drinks something often names itself as what it is used on.
			const target = call.args.target === 'me' ? call.runner.id : call.args.target;
			const found = notAnItem(call, item, target) ?? resolve(call, target);
			if (failed(found)) {
				return found;
			}
			// Used on yourself, it is already in reach.
			if (target && target !== call.runner.id) {
				const near = await goTo(call, target);
				if (near.status !== 'ok') {
					return near;
				}
			}
			const took = await timed(call, director.verbs);
			if (took) {
				return took;
			}
			// A feature may use it in its place (`withItemBehaviors`: an item with a `use.item` effect).
			const inventory = director.getInventory();
			const row = inventory?.itemIn(call.runner, item, inventory.rowsOf(call.runner.id) ?? []);
			const done = row && internalsOf(director).features.reduce<Promise<ArcResult> | undefined>((use, feature) => use ?? feature.usesItem(call, row, target), undefined);
			return await done ?? outcome('use', world.useItem!(found.character, row?.id ?? item, target));
		},
		examine: async (call:Call<TEntity, 'examine'>) => {
			const found = resolve(call, call.args.target);
			if (failed(found)) {
				return found;
			}
			const look = ():NamingText | undefined => writtenText((name) => world.getDescription!(found.character, name, call.args.target));
			// Out of sight, it goes only as far as it takes to see it, as an offer does to be heard.
			if (look() === undefined) {
				const near = await goTo(call, call.args.target, { check: () => (look() === undefined ? undefined : 'in sight') });
				if (near.status !== 'ok') {
					return { ...near, verb: 'examine' };
				}
			}
			const text = look();
			// What it carries or holds, as far as the character knows (`canSeeInventoryOf`).
			const items = text === undefined ? [] : internalsOf(director).worldVerbs.inventorySeenBy(call.runner.id, call.args.target);
			return text === undefined
				? fail('examine', (name) => `${name(call.args.target)} cannot be examined from here`)
				: { status: 'ok', verb: 'examine', reason: items.length === 0 ? text : (name) => `${showNamingText(text, name)} ${name(call.args.target)} has ${items.map((row) => called(call, { thing: row.type, itemID: row.id })).join(', ')}.` };
		},
		offer,
		...Object.fromEntries([...on.more].map(([name, make]) => [name, make({ fail, failed, resolveCharacter, take })])),
	};
}

/** Whether `name` is the host's currency, as {@link sameWords} reads it. */
export function isCurrency(name:string, currency:string | undefined):boolean {
	return currency !== undefined && sameWords(name, currency);
}

/**
 * A trade as the ledger words it, by who sold: `Cy sold Boots to Odo for 5 gold.` where goods went for money, `bought …
 * from … for` where money went for goods, `traded … to … for` for goods against goods.
 */
function tradeLine(currency:string | undefined, me:string, to:string, pay:CountMap, receive:CountMap):(who:(id:string)=>string)=>string {
	const money = (bundle:CountMap):boolean => Object.keys(bundle).length > 0 && Object.keys(bundle).every((name) => isCurrency(name, currency));
	return money(receive) && !money(pay) ? (who) => `${who(me)} sold ${bundleText(pay)} to ${who(to)} for ${bundleText(receive)}.`
		: money(pay) && !money(receive) ? (who) => `${who(me)} bought ${bundleText(receive)} from ${who(to)} for ${bundleText(pay)}.`
			: (who) => `${who(me)} traded ${bundleText(pay)} to ${who(to)} for ${bundleText(receive)}.`;
}

/** What a trade is remembered by: its first goods that are not money. */
function tradeLabel(currency:string | undefined, ...bundles:CountMap[]):string {
	const names = bundles.flatMap((b) => Object.keys(b));
	return names.find((n) => !isCurrency(n, currency)) ?? names[0] ?? '';
}

/** A bundle as an arc writes it: `{"gold":5}`. */
function terms(bundle:CountMap):string {
	return JSON.stringify(pickBy(bundle, (count) => count > 0));
}

/**
 * Get and stay at least `keep` away from `call.args.from`: stand while far enough, else take the cheapest route out
 * of their range ({@link awayGoal}), which keeps wide of them. Ends once out of range for {@link FLEE_SAFE} seconds
 * in a row, or when they are gone; fails when cornered (no way out of range) or stuck.
 */
async function flee<TEntity>(call:Call<TEntity, 'flee'>, { director, world, mover }:On<TEntity>, keep:number):Promise<ArcResult> {
	const { from } = call.args;
	const threat = ():Vec | undefined => poseOf(world, from)?.point;
	const dest = {
		goal: () => {
			const at = threat();
			return at && awayGoal(at, keep * FLEE_MARGIN);
		},
		noWay: (why:NamingText):NamingText => (name) => {
			const blocked = showNamingText(why, name);
			return blocked ? `cornered by ${name(from)}, blocked on the way: ${blocked}` : `cornered by ${name(from)}`;
		},
	};
	let safeSince = director.time;
	for (;;) {
		const me = poseOf(world, call.runner.id)?.point;
		const at = threat();
		if (!me || !at) {
			return me ? { status: 'ok', verb: 'flee', reason: (name) => `${name(from)} ${isFallen(world, from) ? 'has fallen' : 'is gone'}` } : { status: 'failed', verb: 'flee', reason: 'not in this scene' };
		}
		if (distance(me, at) >= keep) {
			if (director.time - safeSince >= FLEE_SAFE) {
				return { status: 'ok', verb: 'flee', reason: (name) => `got away from ${name(from)}` };
			}
			const look = await call.wait(FLEE_LOOK);
			if (look.status !== 'ok') {
				return { ...look, verb: 'flee' };
			}
			continue;
		}
		const leg = await mover.go(call.runner.id, dest, 'flee');
		if (leg.status !== 'ok' && threat()) {
			return { ...leg, verb: 'flee' };
		}
		safeSince = director.time;
	}
}

/**
 * Roam for `seconds`, one leg at a time ({@link wanderLeg}), toward ground it has not covered. A graded `until` steers
 * each leg toward where it would fit best; the runtime ends the wander as soon as it holds. The result lists what came into sight.
 */
async function wander<TEntity>(call:Call<TEntity, 'wander'>, { director, world, mover }:On<TEntity>):Promise<ArcResult> {
	const until = !!call.args.until?.trim();
	const end = director.time + (call.args.seconds ?? (until ? 20 : 6));
	const saw = new Set<string>();
	const report = (met:boolean):ArcResult => {
		const found = met ? 'found what it looked for' : '';
		const seen = [...saw].slice(0, SAW_CAP);
		return { status: 'ok', verb: 'wander', reason: (found || seen.length > 0) ? (name) => [found, seen.length > 0 ? `saw ${seen.map(name).join(', ')}` : ''].filter(Boolean).join('; ') : undefined };
	};
	let lookAt = -Infinity;
	const check = ():string | undefined => {
		if (director.time >= lookAt) {
			lookAt = director.time + WANDER_LOOK;
			for (const seen of seenBy(director, call) ?? []) {
				saw.add(seen.id);
			}
		}
		return director.time >= end ? 'time' : undefined;
	};
	const start = poseOf(world, call.runner.id)?.point;
	const been = start ? [start] : [];
	for (let misses = 0; misses < WANDER_MISSES;) {
		if (check()) {
			return report(false);
		}
		const dest = wanderLeg(call, world, been, seenBy(director, call) ?? []);
		if (!dest) {
			break;
		}
		const leg = await mover.go(call.runner.id, { point: dest }, 'wander', { check });
		if (leg.status === 'stopped') {
			return call.signal.aborted && call.signal.reason !== 'stopped' ? report(call.signal.reason === 'until') : { ...leg, verb: 'wander' };
		}
		if (leg.status === 'ok' && leg.reason) {
			return report(false);
		}
		misses += leg.status === 'ok' ? 0 : 1;
	}
	return report(false);
}

/**
 * Where the next leg ends, added to `been` (where this wander has been). Each try scouts a heading over the routes
 * ({@link scout}) to the roomiest spot it passes past {@link WANDER_MIN}, never against a wall; the first leans away
 * from `been`. A graded `until` picks the best fit of several ends. In a cramped spot, the roomiest one near.
 */
export function wanderLeg<TEntity>(call:Call<TEntity, 'wander'>, world:HostWorld<unknown>, been:Vec[], seen:readonly SeenObject[]):Vec | undefined {
	const character = world.find(call.runner.id);
	const me = character === undefined ? undefined : world.geometry?.getPose(character)?.point;
	if (!me) {
		return undefined;
	}
	const grade = call.grader('until');
	const look = scout(world.routes!, character, me);
	const [e1, e2] = groundAxes(axesOf(world)!);
	const back = unit(sub(me, centroid(been) ?? me)) ?? e1.map(() => 0);
	// About one leg in three drifts toward something in sight not yet been near, stopping a short way before it.
	const lure = Math.random() < WANDER_LURE ? minBy(seen.filter((o) => (o.tags.includes(RESERVED_TAGS.landmark) || o.tags.includes(RESERVED_TAGS.item)) && !o.attachMode
		&& been.every((point) => distance(point, o.point) > WANDER_NEAR)), (o) => distance(me, o.point))?.point : undefined;
	const drift = lure && look(unit(sub(lure, me)) ?? e1, distance(me, lure) - WANDER_SHORT).at(-1)?.point;
	if (drift) {
		been.push(drift, lure!);
		return drift;
	}
	// The share of open steps around it first, then past WANDER_MIN: 3 is clear of walls and far enough.
	const room = (node:Scouted):number => 2 * node.openness + (node.gone >= WANDER_MIN ? 1 : 0);
	const ends:Scouted[] = [];
	const first = Math.random() * Math.PI * 2;
	// Until one is clear and far enough (a graded `until` tries them all), or three get somewhere, none far: a cramped spot.
	const done = (i:number):boolean => i >= (grade ? WANDER_GRADED : WANDER_TRIES) || (!grade && ends.some((end) => room(end) === 3))
		|| (i >= 3 && ends.length > 0 && ends.every((end) => end.gone < WANDER_MIN));
	for (let i = 0; !done(i); i++) {
		// The golden angle (2.4) apart, so a few tries face every way; each keeps the roomiest spot it passed, the farthest on a tie.
		const way = add(add(e1.map((v) => v * Math.cos(first + i * 2.4)), e2, Math.sin(first + i * 2.4)), back, i === 0 ? WANDER_AWAY : 0);
		ends.push(...look(unit(way) ?? e1, WANDER_LEG).reduce<Scouted[]>((best, node) => (!best[0] || room(node) >= room(best[0]) ? [node] : best), []));
	}
	// A graded `until` tells far spots apart; near ones, in a cramped spot, are much the same.
	const dest = ends.map((end) => ({ ...end, fit: grade && end.gone >= WANDER_MIN ? grade(end.point) : 0 })).sort((a, b) => b.fit - a.fit || room(b) - room(a))[0]?.point;
	been.push(...dest ? [dest] : []);
	return dest;
}

/** This character's place in its squad's formation: every one of them works out the same slots and takes its own. */
function formationVerb<TEntity>(call:RunnerCall<TEntity, Character<TEntity>>, world:HostWorld<unknown>):Promise<ArcResult> | ArcResult {
	const units = call.runner.squad.filter((id) => poseOf(world, id));
	const mine = units.indexOf(call.runner.id);
	if (mine < 0) {
		return { status: 'failed', verb: call.verb, reason: 'not in this scene' };
	}
	const placeOf = (key:string):Vec | undefined => {
		const id = call.args[key];
		return typeof id === 'string' && id ? poseOf(world, id)?.point : undefined;
	};
	const paces = typeof call.args.paces === 'number' && call.args.paces > 0 ? call.args.paces : FORMATION_PACES;
	const center = placeOf('around') ?? placeOf('at') ?? centroid(units.map((id) => poseOf(world, id)!.point));
	if (!center) {
		return { status: 'failed', verb: call.verb, reason: 'no place' };
	}
	const plane = groundAxes(axesOf(world)!);
	const facing = typeof call.args.facing === 'string' ? wayToward(world, [call.args.facing], center) : undefined;
	const offsets = call.verb === 'hold_line'
		? lineSlots(units.length, paces, (facing && acrossOf(facing, plane)) ?? plane[0])
		: ringSlots(units.length, call.verb === 'spread' ? spreadRadius(units.length, paces) : paces, plane);
	return goToPoint(call, add(center, offsets[mine]));
}
