import { isCountMap, type CountMap } from '../arc/arc-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { Collective } from '../collective/Collective.js';
import { Feature, type PromptPart } from '../director/Feature.js';
import { isRecord, type JsonValue } from '../json.js';
import type { Mind } from '../mind/mind.js';
import { SightFeature } from '../perception/SightFeature.js';
import { internalsOf } from '../internals.js';
import { inLineOfSight } from './lookup.js';
import { isEmpty, lots, offerText, sameGoods, times, type Offer, type OfferMatch } from './offers.js';

/**
 * Every open offer in the scene (`director.offers`, saved with the director). Characters make them with the `offer` verb, a
 * character spec's `offers` stand from the start, and the host may post its own. Each mind is shown each offer by or to
 * a character it thinks for, and the standing offers of those one of them could make an offer to now ({@link canOffer}):
 * what is sold farther off, it learns as it learns of the world.
 */
export class OffersFeature<TEntity = unknown> extends Feature<TEntity> {
	private _offers:Offer[] = [];

	/** Every offer, standing ones and ones to someone, those the features stand behind (`Feature.standingOffers`) too. */
	public get all():readonly Offer[] {
		return [...this._offers, ...internalsOf(this.director).features.flatMap((feature) => feature.standingOffers())];
	}

	/**
	 * Make `offer`, in place of what its maker offered the same one before: an offer to someone replaces the last one
	 * to them, and a standing offer replaces the standing one of the same goods. Giving and getting nothing withdraws
	 * every such offer: to `to`, or each standing one.
	 */
	public post(offer:Offer):void {
		const withdraw = isEmpty(offer.give) && isEmpty(offer.get);
		this._offers = this._offers.filter((old) => old.from !== offer.from || old.to !== offer.to
			|| (offer.to === undefined && !withdraw && !sameGoods(old, offer)));
		if (!withdraw) {
			this._offers.push({ ...offer, give: { ...offer.give }, get: { ...offer.get } });
		}
	}

	/**
	 * `maker`'s offer that a taker who gives `give` for `get` agrees to: the one it made to `taker`, else a standing one.
	 * Undefined when none does.
	 */
	public match(taker:string, maker:string, give:CountMap, get:CountMap):OfferMatch | undefined {
		const theirs = this.all.filter((offer) => offer.from === maker && (offer.to === taker || offer.to === undefined));
		theirs.sort((a, b) => Number(a.to === undefined) - Number(b.to === undefined));
		for (const offer of theirs) {
			const n = lots(offer, give, get);
			if (n > 0) {
				return { offer, pay: times(offer.get, n), receive: times(offer.give, n) };
			}
		}
		return undefined;
	}

	/** `taker` took `match`: an offer made to them is used up, and so is theirs back. A standing offer stays. */
	public settle(taker:string, match:OfferMatch):void {
		const maker = match.offer.from;
		this._offers = this._offers.filter((offer) => offer !== match.offer || offer.to === undefined)
			.filter((offer) => offer.from !== taker || offer.to !== maker);
	}

	/** Keep only the offers `live` passes. */
	public prune(live:(offer:Offer)=>boolean):void {
		this._offers = this._offers.filter(live);
	}

	public override readonly saveKey = 'offers';

	public override toJSON():Offer[] {
		return structuredClone(this._offers);
	}

	/** Every well-formed offer in `json` (a list of {@link Offer}), and no other. */
	public override load(json:JsonValue | undefined):void {
		this._offers = [];
		for (const offer of Array.isArray(json) ? json : []) {
			if (!isRecord(offer) || typeof offer.from !== 'string' || (offer.to !== undefined && typeof offer.to !== 'string') || !isCountMap(offer.give) || !isCountMap(offer.get)) {
				continue;
			}
			this.post({ from: offer.from, ...offer.to === undefined ? {} : { to: offer.to }, give: offer.give, get: offer.get, ...isItemRows(offer.rows) ? { rows: structuredClone(offer.rows) } : {} });
		}
	}

	/**
	 * Whether character `fromID` may make an offer to `toID`: the host's `canOffer` where it answers; else, a deal being
	 * spoken, `toID` makes out its words, in talk's range (`withTalk`) or by hearing's measure (`withHearing`); else it
	 * is in its sight, else in its line of sight, else yes.
	 */
	public canOffer(fromID:string, toID:string):boolean {
		const director = this.director;
		const world = director.world;
		const [from, to] = [world?.find(fromID), world?.find(toID)];
		const said = from === undefined || to === undefined ? undefined : world?.transfers?.canOffer?.(from, to);
		if (said !== undefined) {
			return said;
		}
		const talk = director.getTalk();
		if (talk) {
			return talk.sense.inRange(fromID, toID) && talk.clear(fromID, toID);
		}
		const hearing = director.getHearing();
		if (hearing) {
			return hearing.speech(fromID, toID) === 'words';
		}
		return director.getFeature(SightFeature)?.sees(fromID, toID) ?? inLineOfSight(world, fromID, toID);
	}

	/** Why an offer to `name` cannot be made where {@link canOffer} says no: out of earshot where words decide it, else out of sight. */
	public outOfRange(name:string):string {
		const director = this.director;
		const spoken = director.getTalk() ?? director.getHearing();
		return `${name} is out of ${spoken ? 'earshot' : 'sight'}`;
	}

	/** The offers, without those to someone their maker may no longer make. */
	public live():this {
		this.prune((offer) => offer.to === undefined || this.canOffer(offer.from, offer.to));
		return this;
	}

	/** Its offers go with a character that left the scene. */
	public override runnerRemoved(runner:ArcRunner<TEntity>):void {
		this.prune((offer) => offer.from !== runner.id && offer.to !== runner.id);
	}

	/**
	 * A collective with no body of its own does not have `offer` (its units do), and it still has to see the prices to
	 * send them: a standing offer shows while any of its characters could take it.
	 */
	public override promptPart(mind:Mind<TEntity>):PromptPart {
		const owner = mind.owner;
		const traders = owner instanceof Collective ? [owner, ...owner.characters] : [owner];
		if (!traders.some((runner) => runner.activeVerbs().has('offer'))) {
			return {};
		}
		const mine = new Set(traders.map((runner) => runner.id));
		const voice = mind.voice.id;
		const name = (id:string):string => (id === voice ? 'you' : mind.nameOf(id));
		const canReach = (maker:string):boolean => traders.some((runner) => this.canOffer(runner.id, maker));
		const offers = this.live().all
			.filter((offer) => mine.has(offer.from) || (offer.to === undefined ? canReach(offer.from) : mine.has(offer.to)))
			.map((offer) => {
				const who = offer.from === voice ? 'You offer' : `${name(offer.from)} offers`;
				return offer.to === undefined
					? `- ${who} ${offerText(offer)} to anyone`
					: `- ${who} ${name(offer.to)} ${offerText(offer)}`;
			});
		return { offers: offers.join('\n') };
	}
}

/** Whether `v` reads as the item rows of an {@link Offer}: each with its ID and type, and a count, name and note if it has them. */
function isItemRows(v:unknown):v is NonNullable<Offer['rows']> {
	return isRecord(v) && Object.values(v).every((row) => isRecord(row) && typeof row.id === 'string' && typeof row.type === 'string'
		&& (row.name === undefined || typeof row.name === 'string') && (row.note === undefined || typeof row.note === 'string') && (row.count === undefined || typeof row.count === 'number')
		&& (row.state === undefined || (isRecord(row.state) && Object.values(row.state).every((one) => ['string', 'number', 'boolean'].includes(typeof one)))));
}
