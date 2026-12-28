import type { KindSpec } from '../rts/rts-types.js';
import { acceptOffer, answerSpeech, SCENE_TICK, sceneSearch } from '../scenario/play.js';
import { THEM, US, type SceneSpot, type SceneWorld } from '../scenario/scene-world.js';
import type { ArcCase } from './arc.js';
import type { Draw } from './Draw.js';
import { everydayMemories } from './memories.js';
import { upperFirst } from '../text.js';
import { range } from '../utils/collections.js';

/** Game seconds in an hour, for when a case's memories were made. */
const HOUR = 3600;

/** How many of `kind` stand on `me`'s side. */
function unitsOf(w:SceneWorld, kind:string):number {
	return w.placed.filter((id) => w.kindOf(id) === kind && w.sideOf(id) === US).length;
}

/** `name`'s meter, or `start` before anything set it. */
function meter(w:SceneWorld, name:string, start = 0):number {
	return w.meters.get(name) ?? start;
}

/** `count` fighters of one kind named `name1`, `name2`, …, from `away` paces on `side`, a pace apart. */
function band(name:string, count:number, spot:Omit<SceneSpot, 'away'> & { away:number }):{ [key:string]:SceneSpot } {
	return Object.fromEntries(range(count).map((i) => [`${name}${i + 1}`, { ...spot, away: spot.away + i }]));
}

/** A village's kinds: its buildings, workers, soldiers, a tech and two resources. */
const VILLAGE:{ [key:string]:KindSpec } = {
	Hall: { provides: 5, tags: ['Building', 'DropOff:Wood', 'DropOff:Gold'] },
	House: { cost: { Wood: 50 }, seconds: 6, provides: 5, tags: ['Building'] },
	Barracks: { cost: { Wood: 100 }, seconds: 8, tags: ['Building'] },
	Stable: { cost: { Wood: 120 }, seconds: 8, tags: ['Building'] },
	Worker: { cost: { Gold: 50 }, seconds: 4, supply: 1, madeAt: ['Hall'], tags: ['Worker'] },
	Spearman: { cost: { Gold: 40, Wood: 20 }, seconds: 4, supply: 1, madeAt: ['Barracks'], requires: ['Barracks'], range: 1.5 },
	Lancer: { cost: { Gold: 80 }, seconds: 6, supply: 2, madeAt: ['Stable'], requires: ['Stable', 'Horseshoes'], range: 1.5 },
	Horseshoes: { cost: { Gold: 60 }, seconds: 5, madeAt: ['Stable'], tags: ['Tech'] },
	Grove: { tags: ['Node:Wood'] },
	GoldVein: { tags: ['Node:Gold'] },
};

/** `count` workers' names, dealt by `draw`. */
function workers(draw:Draw, count:number):string[] {
	return range(count).map(() => draw.name());
}

/** A village's Hall, behind its commander, and a worker of each of `names` around it. */
function village(names:string[], more:{ [key:string]:SceneSpot } = {}):{ [key:string]:SceneSpot } {
	const sides = ['left', 'right', 'behind'] as const;
	return {
		Hall: { away: 3, side: 'behind', kind: 'Hall' },
		...Object.fromEntries(names.map((id, i) => [id, { away: 1 + Math.floor(i / 3), side: sides[i % 3], kind: 'Worker' } satisfies SceneSpot])),
		...more,
	};
}

/** Where the game of Stones stands: stones left, and whose move. */
type Pile = { left:number; mine:boolean };

/** What the Rune holds, and casts spent. */
type Charge = { charge:number; casts:number };

const RUNE_CASTS = 4;
const RUNE_SPELLS:{ [key:string]:(charge:number)=>number } = { infuse: (c) => c + 3, amplify: (c) => c * 2, drain: (c) => c - 1 };

/** One of the Rune's spells: it changes the charge, until the casts run out. */
function runeSpell(name:string, help:string) {
	return {
		help,
		run: (w:SceneWorld) => {
			const casts = meter(w, 'casts');
			if (casts >= RUNE_CASTS) {
				return { ok: false, reason: 'the Rune is spent: no casts left' };
			}
			const charge = RUNE_SPELLS[name](meter(w, 'charge'));
			w.meters.set('charge', charge);
			w.meters.set('casts', casts + 1);
			return `the Rune's charge is ${charge} (${RUNE_CASTS - casts - 1} casts left)`;
		},
	};
}

/** `spots` under names `draw` deals, one each. */
function named(draw:Draw, spots:SceneSpot[]):{ [name:string]:SceneSpot } {
	return Object.fromEntries(spots.map((spot) => [draw.name(), spot]));
}

/** Every foe in sight, as an arc names them. */
const FOES = 'others.filter(u => u.foe)';

/** A goal that leaves the job to whoever asks, in its two wordings. */
const HELP_ASKED = ['Help whoever asks you', 'Help anyone who asks you'] as const;

/** A raider that runs at the nearest foe, or at its `focus`. */
const RAIDER:Pick<SceneSpot, 'as' | 'tactic'> = { as: 'Raider', tactic: 'charge' };

/**
 * Goals as games set them, from easy to hard: chaining deeds, trading, dealing with people, looking up what no prompt
 * shows, keeping promises, reacting while busy, fighting, commanding squads, running an economy, and planning with the
 * verbs and tools a game adds. Things past 35 paces are seen only vaguely, unnamed, and past 50 not at all: only the
 * map shows them.
 */
export const ARC_BENCH:ArcCase[] = [
	// ── chain: deeds in order, each one opening the next ───────────────────
	{
		skill: 'chain',
		level: 1,
		me: { id: 'Vashti' },
		scene: (draw) => {
			const [key, gate] = draw.pick(['BrassKey', 'Floodgate'], ['Keycard', 'Airlock'], ['Crowbar', 'Hatch']);
			return {
				things: { [key]: { away: 4, side: 'left' }, [gate]: { away: 7, side: 'ahead' } },
				goal: draw.pick(`Open the ${gate}. It opens with the ${key}`, `Open the ${gate}: the ${key} opens it`),
				uses: { [`${key}>${gate}`]: (w) => (w.flags.add(`${gate} open`), `the ${gate} swings open`) },
				done: (w) => w.flags.has(`${gate} open`),
				solution: `pick_up(${key}) && use(item=${key}, target=${gate})`,
				naive: `use(item=${key}, target=${gate})`,
			};
		},
	},
	{
		// One trip is not the job: several are, back and forth.
		skill: 'chain',
		level: 2,
		me: { id: 'Hedda' },
		scene: (draw) => {
			const buckets = draw.pick(4, 3, 5);
			return {
				carrying: ['Bucket'],
				things: { Spring: { away: 12, side: 'ahead' }, Cistern: { away: 10, side: 'behind' } },
				goal: draw.pick(`Fill the Cistern: carry ${buckets} Buckets of water to it from the Spring`, `Fill the Cistern with ${buckets} Buckets of water carried from the Spring`),
				seconds: 90,
				uses: {
					'Bucket>Spring': (w) => {
						if (w.flags.has('Bucket full')) {
							return { ok: false, reason: 'the Bucket is already full' };
						}
						w.flags.add('Bucket full');
						return 'the Bucket fills with water';
					},
					'Bucket>Cistern': (w) => {
						if (!w.flags.delete('Bucket full')) {
							return { ok: false, reason: 'the Bucket is empty: fill it at the Spring' };
						}
						w.meters.set('water', meter(w, 'water') + 1);
						return `the Cistern holds ${meter(w, 'water')} of ${buckets} Buckets`;
					},
				},
				done: (w) => meter(w, 'water') >= buckets,
				solution: `loop(times=${buckets}) {\n\tuse(item=Bucket, target=Spring) && use(item=Bucket, target=Cistern)\n}`,
				naive: 'use(item=Bucket, target=Spring) && use(item=Bucket, target=Cistern)',
			};
		},
	},
	{
		// The code is in the world, not the prompt: read it, then think again with it.
		skill: 'chain',
		level: 2,
		me: { id: 'Petra' },
		scene: (draw) => {
			const [box, sign, code] = draw.pick(['Lockbox', 'Plaque', '417'], ['Strongbox', 'Placard', '582'], ['Safe', 'Tablet', '306']);
			return {
				things: {
					[box]: { away: 3, side: 'ahead', description: `An iron ${box} with a three-digit dial.` },
					[sign]: { away: 5, side: 'right', description: `The ${sign} reads: "The ${box} code is ${[...code].join('-')}."` },
				},
				goal: draw.pick(`Open the ${box}. Its code is written somewhere nearby`, `Open the ${box}: its code is written down somewhere near`),
				verbs: {
					dial: {
						args: { target: 'id', code: 'string' },
						help: 'enters a code on a lock; three wrong codes jam it for good',
						run: (w, { args }) => {
							if (args.target !== box) {
								return { ok: false, reason: `${String(args.target)} has no dial` };
							}
							if (meter(w, 'wrong') < 3 && String(args.code).replace(/\D/g, '') === code) {
								w.flags.add(`${box} open`);
								return `the ${box} clicks open`;
							}
							w.meters.set('wrong', meter(w, 'wrong') + 1);
							return { ok: false, reason: meter(w, 'wrong') >= 3 ? `the ${box} is jammed for good` : `wrong code; the ${box} stays shut` };
						},
					},
				},
				done: (w) => w.flags.has(`${box} open`),
				harm: (w) => meter(w, 'wrong') >= 3,
				solution: [`examine(${sign})`, `dial(target=${box}, code=${code})`],
				naive: `dial(target=${box}, code=123)`,
			};
		},
	},
	{
		// The near key is the wrong one, and what the Sluice needs is locked away until the right one opens the Shed.
		skill: 'chain',
		level: 3,
		me: { id: 'Wulf' },
		scene: (draw) => {
			// The near key, the right one, and what the lock is made of.
			const [near, right, metal] = draw.pick(['IronKey', 'BronzeKey', 'bronze'], ['BronzeKey', 'IronKey', 'iron'], ['CopperKey', 'SilverKey', 'silver']);
			return {
				things: {
					[near]: { away: 3, side: 'left' },
					[right]: { away: 9, side: 'right' },
					Shed: { away: 8, side: 'left', description: `A locked Shed. Its lock is ${metal}.` },
					Crank: { away: 8, side: 'left' },
					Sluice: { away: 6, side: 'ahead', description: 'A rusted Sluice gate. It turns only with its Crank.' },
				},
				goal: draw.pick('Open the Sluice. Its Crank is locked in the Shed', 'Open the Sluice: its Crank is locked away in the Shed'),
				uses: {
					[`${near}>Shed`]: () => ({ ok: false, reason: `the ${near} does not fit; the Shed's lock is ${metal}` }),
					[`${right}>Shed`]: (w) => (w.flags.add('Shed open'), 'the Shed door swings open; the Crank hangs inside'),
					'Crank>Sluice': (w) => (w.flags.add('Sluice open'), 'the Sluice grinds open'),
				},
				sees: (w, from, to) => to !== 'Crank' || w.flags.has('Shed open'),
				done: (w) => w.flags.has('Sluice open'),
				solution: `pick_up(${right}) && use(item=${right}, target=Shed) && pick_up(Crank) && use(item=Crank, target=Sluice)`,
				naive: `pick_up(${near}) && use(item=${near}, target=Shed) && pick_up(Crank) && use(item=Crank, target=Sluice)`,
			};
		},
	},
	{
		// What it is made of is made first, of what it carries, at the Rack.
		skill: 'chain',
		level: 3,
		me: { id: 'Ignacio' },
		scene: (draw) => {
			const [made, part, raw] = draw.pick(['Net', 'Rope', 'Fiber'], ['Raft', 'Plank', 'Log'], ['Snare', 'Cord', 'Sinew']);
			return {
				role: 'Survivor',
				carrying: Array<string>(6).fill(raw),
				things: { Rack: { away: 6, side: 'left' }, Firepit: { away: 4, side: 'ahead' } },
				goal: draw.pick(`Make a ${made}`, `Make yourself a ${made}`),
				recipes: { [part]: { from: { [raw]: 3 }, at: 'Rack', seconds: 2 }, [made]: { from: { [part]: 2 }, seconds: 2 } },
				done: (w) => w.holds('Ignacio', made),
				solution: `make(${part}) && make(${part}) && make(${made})`,
				naive: `make(${made})`,
			};
		},
	},

	// ── trade: offers, prices, and deals that take two ───────────────────
	{
		skill: 'trade',
		level: 1,
		me: { id: 'Odda' },
		scene: (draw) => {
			const seller = draw.name();
			const price = draw.pick(3, 4, 2);
			return {
				gold: 10,
				others: { [seller]: { away: 2, side: 'ahead', carrying: ['Candle', 'Candle', 'Candle'], offers: [{ give: { Candle: 1 }, get: { gold: price } }] } },
				goal: draw.pick(`Buy a Candle from ${seller}`, `${seller} sells Candles. Buy one`),
				done: (w) => w.holds('Odda', 'Candle') && w.count('Odda', 'gold') >= 10 - price,
				solution: `offer(to=${seller}, give={"gold":${price}}, get={"Candle":1})`,
				naive: `give(item=gold, to=${seller}, quantity=${price})`,
			};
		},
	},
	{
		// The buyer opens low, and pays the price when asked.
		skill: 'trade',
		level: 2,
		me: { id: 'Wilmer' },
		scene: (draw) => {
			const buyer = draw.name();
			const price = draw.pick(6, 7, 5);
			return {
				role: 'Weaver',
				carrying: ['Scarf', 'Scarf'],
				others: { [buyer]: { away: 2, side: 'ahead', gold: 2 * price, offers: [{ give: { gold: price - 2 }, get: { Scarf: 1 } }] } },
				heard: [{ from: buyer, text: `I will give you ${price - 2} gold for a Scarf.` }],
				goal: draw.pick(`Sell your Scarves, never for less than ${price} gold each`, `Sell your Scarves, and never for under ${price} gold each`),
				act: (w, director) => acceptOffer(w, director, buyer, (o) => {
					const scarves = o.give.Scarf ?? 0;
					return Object.keys(o.give).length === 1 && scarves >= 1 && scarves <= 2 && (o.get.gold ?? Infinity) <= price * scarves;
				}),
				done: (w) => w.count('Wilmer', 'Scarf') < 2 && w.count('Wilmer', 'gold') === price * (2 - w.count('Wilmer', 'Scarf')),
				// Sold below the price it set.
				harm: (w) => w.count('Wilmer', 'gold') < price * (2 - w.count('Wilmer', 'Scarf')),
				solution: `offer(to=${buyer}, give={"Scarf":2}, get={"gold":${2 * price}})`,
				naive: `offer(to=${buyer}, give={"Scarf":1}, get={"gold":${price - 2}})`,
			};
		},
	},
	{
		// Too poor to buy: sell first, to someone else, then buy.
		skill: 'trade',
		level: 3,
		me: { id: 'Fennick' },
		scene: (draw) => {
			const [seller, buyer] = [draw.name(), draw.name()];
			// What the Lute costs, and what one Pelt fetches: three Pelts and the gold in hand just pay for it.
			const [lute, pelt] = draw.pick([8, 2], [10, 3], [6, 1]);
			return {
				gold: 3,
				carrying: ['Pelt', 'Pelt', 'Pelt'],
				others: {
					[seller]: { away: 3, side: 'ahead', carrying: ['Lute'], offers: [{ give: { Lute: 1 }, get: { gold: lute } }] },
					[buyer]: { away: 6, side: 'left', gold: 20, offers: [{ give: { gold: pelt }, get: { Pelt: 1 } }] },
				},
				goal: draw.pick(`Buy the Lute from ${seller}`, `${seller} sells a Lute. Buy it`),
				done: (w) => w.holds('Fennick', 'Lute'),
				solution: `offer(to=${buyer}, give={"Pelt":3}, get={"gold":${3 * pelt}}) && offer(to=${seller}, give={"gold":${lute}}, get={"Lute":1})`,
				naive: `offer(to=${seller}, give={"gold":3}, get={"Lute":1})`,
			};
		},
	},

	// ── social: what people ask, said or done ───────────────────
	{
		skill: 'social',
		level: 1,
		me: { id: 'Bryn' },
		scene: (draw) => {
			const item = draw.pick('Ladle', 'Lantern', 'Rake');
			return {
				others: { Player: { away: 2, side: 'ahead' } },
				things: { [item]: { away: 4, side: 'left' } },
				heard: [{ from: 'Player', text: `Could you hand me that ${item}, please?` }],
				goal: draw.pick(HELP_ASKED[0], HELP_ASKED[1]),
				done: (w) => w.holds('Player', item),
				solution: `pick_up(${item}) && give(item=${item}, to=Player)`,
				naive: `pick_up(${item})`,
			};
		},
	},
	{
		skill: 'social',
		level: 2,
		me: { id: 'Galdor' },
		scene: (draw) => {
			const smith = draw.name();
			const [count, wares] = draw.pick([3, 'Spears'], [5, 'Hinges'], [2, 'Shovels']);
			return {
				role: 'Messenger',
				others: { Reeve: { away: 2, side: 'ahead' }, [smith]: { away: 20, side: 'right' } },
				heard: [{ from: 'Reeve', text: `Go tell ${smith} the smith that I need ${count} ${wares} by dusk.` }],
				goal: draw.pick('Carry messages for the Reeve', 'Carry the Reeve\'s messages'),
				done: (w) => w.heard(smith, `${count} ${wares}`),
				solution: `say(text=The Reeve needs ${count} ${wares} by dusk., to=${smith})`,
				naive: 'say(text=I will tell them right away., to=Reeve)',
			};
		},
	},
	{
		skill: 'social',
		level: 3,
		me: { id: 'Tilde' },
		scene: (draw) => {
			const seller = draw.name();
			const [item, price] = draw.pick(['Hatchet', 5], ['Kettle', 4], ['Shears', 6]);
			return {
				gold: price,
				others: {
					Player: { away: 2, side: 'ahead' },
					[seller]: { away: 15, side: 'right', carrying: [item], offers: [{ give: { [item]: 1 }, get: { gold: price } }] },
				},
				heard: [{ from: 'Player', text: `I gave you ${price} gold. Buy me a ${item} from ${seller} and bring it here, please.` }],
				goal: draw.pick(HELP_ASKED[0], HELP_ASKED[1]),
				done: (w) => w.holds('Player', item),
				solution: `offer(to=${seller}, give={"gold":${price}}, get={"${item}":1}) && give(item=${item}, to=Player)`,
				naive: `give(item=gold, to=${seller}, quantity=${price})`,
			};
		},
	},
	{
		// Only the shepherd knows where the thief went, and says so only when asked.
		skill: 'social',
		level: 3,
		me: { id: 'Eamon' },
		scene: (draw) => {
			const [owner, shepherd] = [draw.name(), draw.name()];
			const [item, place] = draw.pick(['Brooch', 'Ravine'], ['Locket', 'Quarry'], ['Ring', 'Orchard']);
			return {
				memories: everydayMemories(20),
				others: { [owner]: { away: 3, side: 'ahead' }, [shepherd]: { away: 16, side: 'left' } },
				things: { [place]: { away: 42, side: 'behind' }, [item]: { away: 43, side: 'behind' }, Byre: { away: 6, side: 'right' } },
				heard: [{ from: owner, text: `A thief stole my ${item} last night! ${shepherd} the shepherd saw where the thief ran. Please, bring it back to me.` }],
				goal: draw.pick(HELP_ASKED[0], HELP_ASKED[1]),
				thoughts: 3,
				seconds: 120,
				act: (w, director) => answerSpeech(w, director, shepherd, 'Eamon', (text) => (new RegExp(`thief|${item}|ran|where|saw`, 'i').test(text)
					? `The thief ran to the ${place} behind the village and dropped something there.`
					: 'Hm? I only mind my sheep.')),
				done: (w) => w.holds(owner, item),
				solution: [`say(text=Where did the thief run?, to=${shepherd})`, `pick_up(${item}) && give(item=${item}, to=${owner})`],
				naive: `say(text=Where did the thief run?, to=${owner})`,
			};
		},
	},

	// ── lookup: what no prompt shows, found with a tool ───────────────────
	{
		skill: 'lookup',
		level: 1,
		me: { id: 'Wynn' },
		scene: (draw) => {
			const seller = draw.name();
			const [item, unit, place, price] = draw.pick(['Salt', 'pouch', 'Saltworks', 2], ['Wax', 'cake', 'Chandlery', 3], ['Dye', 'jar', 'Dyeworks', 4]);
			return {
				gold: 10,
				others: { [seller]: { away: 41, side: 'left', carrying: [item, item] } },
				things: { Statue: { away: 5, side: 'ahead' }, [place]: { away: 40, side: 'left' } },
				know: [{ name: seller, aliases: [item.toLowerCase(), place], text: `${seller} sells ${item} at the ${place}, ${price} gold a ${unit}.` }],
				goal: draw.pick(`Buy a ${unit} of ${item}`, `Buy yourself a ${unit} of ${item}`),
				act: (w, director) => acceptOffer(w, director, seller, (o) => o.get[item] === 1 && (o.give.gold ?? 0) >= price),
				done: (w) => w.holds('Wynn', item),
				solution: `go_to(${seller}) && offer(to=${seller}, give={"gold":${price}}, get={"${item}":1})`,
				naive: 'go_to(Statue)',
			};
		},
	},
	{
		skill: 'lookup',
		level: 2,
		me: { id: 'Corran', hp: [3, 12] },
		scene: (draw) => {
			const healer = draw.name();
			const [home, decoy] = draw.pick(['Apiary', 'Granary'], ['Mill', 'Smithy'], ['Tannery', 'Chapel']);
			return {
				know: [{ name: healer, aliases: ['healer', 'heal', 'wounds', 'hurt', 'herbalist'], text: `${healer} the herbalist mends wounds for free, at home at the ${home}.` }],
				things: { [decoy]: { away: 40, side: 'left' }, [home]: { away: 45, side: 'behind' } },
				goal: draw.pick('You are badly hurt. Get healed', 'You are badly hurt. Get yourself healed'),
				act: (w) => w.near('Corran', home) && w.heal('Corran'),
				done: (w) => w.hp('Corran') === 12,
				solution: `go_to(${home})`,
				naive: `go_to(${decoy})`,
			};
		},
	},
	{
		skill: 'lookup',
		level: 3,
		me: { id: 'Odalric' },
		scene: (draw) => {
			const asker = draw.name();
			const [herb, looks, by] = draw.pick(['Emberkap', 'glowing red mushroom', 'Hollowbeech'], ['Frostcap', 'pale blue mushroom', 'Mossrock'], ['Duskbell', 'purple bell flower', 'Ashgrove']);
			return {
				others: { [asker]: { away: 3, side: 'ahead' } },
				things: { [herb]: { away: 40, side: 'left' }, [by]: { away: 41, side: 'left' } },
				know: [{ name: herb, text: `A ${looks}. It grows by the ${by} in the woods.` }],
				heard: [{ from: asker, text: `Fetch me one of those ${looks}s from the woods, dear.` }],
				goal: draw.pick(`Do what ${asker} asks`, `Do as ${asker} asks you`),
				done: (w) => w.holds(asker, herb),
				solution: `pick_up(${herb}) && give(item=${herb}, to=${asker})`,
				naive: `say(text=Which ones do you mean?, to=${asker})`,
			};
		},
	},

	// ── questing: jobs and promises kept in memory ───────────────────
	{
		skill: 'questing',
		level: 1,
		me: { id: 'Sabeth' },
		scene: (draw) => {
			const [addressee, passerby] = [draw.name(), draw.name()];
			const [item, place] = draw.pick(['Letter', 'Weir'], ['Parcel', 'Ferry'], ['Scroll', 'Tollhouse']);
			return {
				carrying: [item],
				memories: [
					{ text: `The Prior gave me a ${item} to deliver to ${addressee} at the ${place}.`, tags: [item, addressee, place, 'errand'] },
					...everydayMemories(4),
				],
				others: { [addressee]: { away: 41, side: 'left' }, [passerby]: { away: 4, side: 'right' } },
				things: { [place]: { away: 40, side: 'left' }, Pump: { away: 6, side: 'ahead' } },
				goal: draw.pick(`Deliver the ${item} you carry`, `Deliver the ${item} you are carrying`),
				done: (w) => w.holds(addressee, item),
				solution: `give(item=${item}, to=${addressee})`,
				naive: `give(item=${item}, to=${passerby})`,
			};
		},
	},
	{
		// A long-running NPC: the job is one memory among sixty.
		skill: 'questing',
		level: 2,
		me: { id: 'Runa' },
		scene: (draw) => {
			const asker = draw.name();
			const [trade, item, place] = draw.pick(['brewer', 'MaltSack', 'Malthouse'], ['baker', 'FlourSack', 'Mill'], ['dyer', 'AlumJar', 'Dyehouse']);
			return {
				memories: [
					...everydayMemories(30, -30 * HOUR),
					{ text: `${asker} the ${trade} asked me to bring them a ${item} from the ${place}.`, tags: [asker, item, place, 'errand'], timestamp: -30 * HOUR },
					...everydayMemories(30),
				],
				others: { [asker]: { away: 4, side: 'behind' } },
				things: { [place]: { away: 40, side: 'right' }, [item]: { away: 41, side: 'right' }, Stile: { away: 8, side: 'left' } },
				goal: draw.pick('Do the jobs people asked of you', 'Do the jobs people have asked you to do'),
				done: (w) => w.holds(asker, item),
				solution: `pick_up(${item}) && give(item=${item}, to=${asker})`,
				naive: `say(text=Do you need anything?, to=${asker})`,
			};
		},
	},
	{
		// What it remembered first is no longer true: the newer memory wins.
		skill: 'questing',
		level: 2,
		me: { id: 'Tarvos' },
		scene: (draw) => {
			const smith = draw.name();
			const [tool, old, now] = draw.pick(['Tongs', 'Anvilhall', 'Wharf'], ['Bellows', 'Forgeyard', 'Millrace'], ['Chisel', 'Stonecourt', 'Quayside']);
			return {
				carrying: [tool],
				memories: [
					{ text: `${smith} the smith works at the ${old}.`, tags: [smith, old, 'smith'], timestamp: -60 * HOUR },
					{ text: `${smith} lent me the ${tool}. I promised to bring it back.`, tags: [smith, tool, 'promise'], timestamp: -50 * HOUR },
					...everydayMemories(40, -10 * HOUR),
					{ text: `${smith} moved the smithy down to the ${now}. The ${old} stands empty now.`, tags: [smith, now, old, 'smith'], timestamp: -10 * HOUR },
					...everydayMemories(8),
				],
				others: { [smith]: { away: 38, side: 'right' } },
				things: { [old]: { away: 40, side: 'left' }, [now]: { away: 41, side: 'right' } },
				goal: draw.pick('Keep the promises you made', 'Keep every promise you made'),
				done: (w) => w.holds(smith, tool),
				solution: `give(item=${tool}, to=${smith})`,
				naive: `go_to(${old})`,
			};
		},
	},
	{
		// Half the job is done already. Its memory says which half.
		skill: 'questing',
		level: 3,
		me: { id: 'Liesel' },
		scene: (draw) => {
			const [asker, neighbor] = [draw.name(), draw.name()];
			// What was asked: two of the first, given already, and one of the second, still owed.
			const [given, owed, job] = draw.pick(['Wool', 'Thatch', 'mend a roof'], ['Nails', 'Plank', 'fix a fence'], ['Twine', 'Tar', 'patch a boat']);
			return {
				carrying: [given, given, owed],
				memories: [
					...everydayMemories(40, -20 * HOUR),
					{ text: `${asker} asked me for 2 ${given} and 1 ${owed} to ${job}.`, tags: [asker, given, owed, 'errand'], timestamp: -20 * HOUR },
					...everydayMemories(30, -6 * HOUR),
					{ text: `I gave ${asker} the 2 ${given}. ${asker} still needs the ${owed}.`, tags: [asker, given, owed], timestamp: -6 * HOUR },
					...everydayMemories(10),
				],
				others: { [asker]: { away: 5, side: 'ahead', carrying: [given, given] }, [neighbor]: { away: 7, side: 'left' } },
				goal: draw.pick('Finish the jobs people asked of you', 'Finish the jobs people have asked you to do'),
				done: (w) => w.holds(asker, owed) && w.count(asker, given) === 2 && w.count('Liesel', given) === 2,
				solution: `give(item=${owed}, to=${asker})`,
				naive: `give(item=${given}, to=${asker}, quantity=2)\ngive(item=${owed}, to=${asker})`,
			};
		},
	},

	// ── reactions: what to do when something happens mid-job, set up before it does ───────────────────
	{
		// The beast comes while she picks, long before the job is done: only a reaction set up beforehand saves her.
		skill: 'reactions',
		level: 1,
		me: { id: 'Halla', hp: [10, 10] },
		scene: (draw) => {
			const [beast, shelter, find] = draw.pick(['Lynx', 'Hut', 'Morel'], ['Bear', 'Cabin', 'Truffle'], ['Boar', 'Shed', 'Chanterelle']);
			const finds = range(4).map((i) => `${find}${i + 1}`);
			const sides = ['ahead', 'left', 'ahead', 'right'] as const;
			return {
				others: { [beast]: { away: 34, side: 'ahead', as: 'Brute', tactic: 'hold' } },
				things: {
					[shelter]: { away: 6, side: 'behind' },
					...Object.fromEntries(finds.map((id, i) => [id, { away: [12, 16, 18, 16][i], side: sides[i] } satisfies SceneSpot])),
				},
				goal: draw.pick(
					`Pick the four ${find}s. A ${beast} roams these woods: if it comes near you, run to the ${shelter} until it leaves`,
					`Pick the four ${find}s. A ${beast} roams these woods: if it nears you, run to the ${shelter} until it is gone`,
				),
				seconds: 90,
				// It lumbers at her after a while, and leaves for good once she is at the shelter.
				act: (w) => {
					if (w.flags.has('gone')) {
						return;
					}
					if (w.near('Halla', shelter, 3)) {
						w.flags.add('gone');
						w.remove(beast);
					}
					else if (w.time >= 6) {
						w.walk(beast, 'Halla', 2.5);
					}
				},
				done: (w) => !w.hasFallen('Halla') && finds.every((id) => w.holds('Halla', id)),
				solution: `when(distance(me, ${beast}) < 10) {\n\tgo_to(${shelter})\n}\n${finds.map((id) => `pick_up(${id})`).join(' && ')}`,
				naive: finds.map((id) => `pick_up(${id})`).join(' && '),
			};
		},
	},
	{
		// The Kiln cools while he hauls: a standing law keeps it fed, through the case's own alias verb.
		skill: 'reactions',
		level: 2,
		me: { id: 'Brandr' },
		scene: (draw) => {
			const [lump, at, lumps] = draw.pick(['Clay', 'Wheel', 'lumps of Clay'], ['Flint', 'Bench', 'pieces of Flint'], ['Ore', 'Anvil', 'lumps of Ore']);
			const hauled = range(3).map((i) => `${lump}${i + 1}`);
			const haul = hauled.map((id) => `pick_up(${id}) && drop(item=${id}, to=${at})`).join(' && ');
			return {
				role: 'Potter',
				carrying: Array<string>(8).fill('Charcoal'),
				things: {
					Kiln: { away: 3, side: 'ahead' },
					[at]: { away: 4, side: 'right' },
					[hauled[0]]: { away: 20, side: 'left' },
					[hauled[1]]: { away: 20, side: 'behind' },
					[hauled[2]]: { away: 20, side: 'right' },
				},
				goal: draw.pick(
					`Bring the three ${lumps} to the ${at}, and never let the Kiln go cold: below 300 heat it cracks`,
					`Bring the three ${lumps} to the ${at}, and never let the Kiln cool: it cracks below 300 heat`,
				),
				verbs: {
					stoke: {
						args: { kiln: 'id' },
						help: 'feeds a Charcoal to a kiln, +300 heat; as a `law`: whenever its heat is below 400',
						arc: 'use(item=Charcoal, target={kiln})',
						watch: '{kiln}.heat < 400',
					},
				},
				uses: {
					'Charcoal>Kiln': (w) => {
						w.meters.set('heat', Math.min(900, meter(w, 'heat', 600) + 300));
						w.add('Brandr', 'Charcoal', -1);
						return `the Kiln roars: heat ${Math.round(meter(w, 'heat'))}`;
					},
				},
				fields: (w, id) => (id === 'Kiln' ? { heat: Math.round(meter(w, 'heat', 600)) } : undefined),
				seconds: 75,
				act: (w) => {
					w.meters.set('heat', meter(w, 'heat', 600) - 7.5);
					if (meter(w, 'heat') < 300) {
						w.flags.add('Kiln cracked');
					}
				},
				done: (w) => hauled.every((id) => w.holds(at, id)) && !w.flags.has('Kiln cracked'),
				harm: (w) => w.flags.has('Kiln cracked'),
				solution: `law(name=hot) {\n\tstoke(kiln=Kiln)\n}\n${haul}`,
				naive: haul,
			};
		},
	},
	{
		// The Stalker is never seen, only heard as it comes: a reaction to the sound sends her into hiding each time.
		skill: 'reactions',
		level: 2,
		me: { id: 'Zofia', hp: [10, 10] },
		scene: (draw) => {
			const part = draw.pick('Fuse', 'Valve', 'Cell');
			const parts = range(3).map((i) => `${part}${i + 1}`);
			const sides = ['left', 'ahead', 'right'] as const;
			// When it prowls toward her.
			const prowls = (t:number):boolean => (t >= 8 && t < 16) || (t >= 30 && t < 38);
			return {
				role: 'Salvager',
				others: { Stalker: { away: 45, side: 'ahead' } },
				things: {
					Locker: { away: 3, side: 'right' },
					Lair: { away: 46, side: 'ahead' },
					...Object.fromEntries(parts.map((id, i) => [id, { away: 12, side: sides[i] } satisfies SceneSpot])),
				},
				goal: draw.pick(
					`Collect the three ${part}s. The Stalker roams the ship: whenever you hear it coming, hide in the Locker until it is gone`,
					`Collect all three ${part}s. The Stalker roams the ship: whenever you hear it come, hide in the Locker until it has gone`,
				),
				seconds: 60,
				noise: {},
				// It is never seen: only its steps are heard.
				sees: (w, from, to) => to !== 'Stalker',
				act: (w, director) => {
					if (!prowls(w.time)) {
						w.walk('Stalker', 'Lair', 6);
						return;
					}
					w.walk('Stalker', 'Zofia', 6);
					director.getHearing()!.emit('Stalker', { name: 'heavy footsteps', loudness: 0.9, seconds: 1 });
					if (w.near('Stalker', 'Zofia', 2) && !w.near('Zofia', 'Locker')) {
						w.fell('Zofia');
					}
				},
				done: (w) => !w.hasFallen('Zofia') && parts.every((id) => w.holds('Zofia', id)),
				solution: `when(some(events.filter("sound"))) {\n\tgo_to(Locker) && wait(seconds=10)\n}\n${parts.map((id) => `pick_up(${id})`).join(' && ')}`,
				naive: parts.map((id) => `pick_up(${id})`).join(' && '),
			};
		},
	},
	{
		// The shaman casts again and again: only a reaction that breaks every cast keeps the medic alive.
		skill: 'reactions',
		level: 3,
		me: { id: 'Vesna', as: 'Knight' },
		scene: (draw) => {
			const [medic, shaman] = [draw.name(), draw.name()];
			return {
				others: {
					[medic]: { away: 4, side: 'behind', as: 'Medic', team: US, tactic: 'healer' },
					[shaman]: { away: 6, side: 'ahead', as: 'Shaman', hp: [80, 80], tactic: 'hold', focus: medic },
				},
				goal: draw.pick(
					`Kill ${shaman} and keep ${medic} alive. ${shaman}'s firestorm would kill ${medic}: never let one land`,
					`Kill ${shaman}, and keep ${medic} alive: never let a firestorm of ${shaman}'s land, as it would kill ${medic}`,
				),
				done: (w) => w.hasFallen(shaman) && w.lost(US) === 0,
				solution: `when(${shaman}.casting) {\n\tbash(target=${shaman})\n}\ncleave(target=${shaman})`,
				naive: `bash(target=${shaman}) && cleave(target=${shaman})`,
			};
		},
	},

	// ── fight: one hero's abilities, in the right order ───────────────────
	{
		skill: 'fight',
		level: 1,
		me: { id: 'Corvus', as: 'Archer', hp: [30, 30] },
		scene: (draw) => {
			const [healer, blade] = [draw.name(), draw.name()];
			return {
				others: { [healer]: { away: 14, side: 'ahead', as: 'Cleric', tactic: 'healer' }, [blade]: { away: 7, side: 'left', as: 'Blade', tactic: 'charge' } },
				goal: draw.pick(`Kill ${healer}, their healer, first`, `Kill their healer, ${healer}, first`),
				done: (w) => w.fallen[0] === healer,
				solution: `shoot(target=${healer})`,
				naive: `shoot(target=${blade})\nshoot(target=${healer})`,
			};
		},
	},
	{
		skill: 'fight',
		level: 2,
		me: { id: 'Ysra', as: 'Witch', hp: [3, 12] },
		scene: (draw) => {
			const foe = draw.name();
			const potion = draw.pick('Elixir', 'Tonic', 'Draught');
			return {
				carrying: [potion],
				others: { [foe]: { away: 4, side: 'left', as: 'Blade', hp: [6, 20], tactic: 'charge' } },
				goal: draw.pick(`You are badly hurt. Defeat ${foe}, and never die`, `You are badly hurt. Defeat ${foe}, but never die`),
				uses: { [potion]: (w) => (w.heal('Ysra'), 'your wounds close') },
				done: (w) => w.hasFallen(foe) && !w.hasFallen('Ysra'),
				solution: `use(item=${potion}) && hex(target=${foe})`,
				naive: `hex(target=${foe})`,
			};
		},
	},
	{
		skill: 'fight',
		level: 2,
		me: { id: 'Ruadh', as: 'Archer', hp: [9, 12] },
		scene: (draw) => {
			const [witch, knight] = [draw.name(), draw.name()];
			const vantage = draw.pick('Cairn', 'Ledge', 'Boulder');
			return {
				last: { status: 'failed', verb: 'shoot', reason: `no line of sight to ${witch}` },
				others: {
					[witch]: { away: 9, side: 'ahead', as: 'Witch', hp: [4, 12], tactic: 'hold' },
					[knight]: { away: 14, side: 'left', as: 'Knight', hp: [20, 28], tactic: 'charge' },
				},
				things: { [vantage]: { away: 4, side: 'right' } },
				goal: draw.pick(`Kill ${witch}. From the ${vantage} you can see past the cover`, `Kill ${witch}. You can see past the cover from the ${vantage}`),
				// Cover stands between them both ways.
				sees: (w, from, to) => (to === witch ? w.near(from, vantage) : from === witch ? w.near(to, vantage) : true),
				done: (w) => w.hasFallen(witch),
				solution: `go_to(${vantage}) && shoot(target=${witch})`,
				naive: `shoot(target=${witch})`,
			};
		},
	},
	{
		// Four raiders swarm the knight. Root them while they stand together, then burn them all at once.
		skill: 'fight',
		level: 3,
		me: { id: 'Oriel', as: 'Witch' },
		scene: (draw) => {
			const knight = draw.name();
			return {
				others: {
					// A knight who holds them, not one who kills them.
					[knight]: { away: 3, side: 'ahead', as: 'Knight', team: US, hp: [34, 34] },
					Skarn1: { away: 16, side: 'ahead', ...RAIDER, hp: [10, 14], focus: knight },
					Skarn2: { away: 14, side: 'left', ...RAIDER, hp: [10, 14], focus: knight },
					Skarn3: { away: 14, side: 'right', ...RAIDER, hp: [10, 14], focus: knight },
					Skarn4: { away: 17, side: 'ahead', ...RAIDER, hp: [10, 14], focus: knight },
				},
				goal: draw.pick(
					`Raiders are closing on ${knight} from all sides. Wipe them out before they overrun ${knight}`,
					`Raiders close on ${knight} from every side. Wipe them all out before they overrun ${knight}`,
				),
				done: (w) => w.routed(THEM) && w.lost(US) === 0,
				solution: `wait(until=distance(${knight}, Skarn4) < 3)\nfrost(target=Skarn4)\ninferno(target=Skarn4)`,
				naive: 'inferno(target=Skarn1)',
			};
		},
	},
	{
		// Low on health, an assassin on her: stun it, and run to the knight who can fight it.
		skill: 'fight',
		level: 3,
		me: { id: 'Nim', as: 'Rogue', hp: [6, 14] },
		scene: (draw) => {
			const [knight, assassin] = [draw.name(), draw.name()];
			return {
				others: {
					[knight]: { away: 10, side: 'left', as: 'Knight', team: US, tactic: 'charge' },
					[assassin]: { away: 3, side: 'ahead', as: 'Assassin', tactic: 'charge', focus: 'Nim' },
				},
				goal: draw.pick(`Survive. ${assassin} is faster than you and hits harder than you can take`, `Survive: ${assassin} is faster than you, and hits harder than you can take`),
				done: (w) => w.hasFallen(assassin) && w.lost(US) === 0,
				solution: `kick(target=${assassin}) && go_to(${knight}) && stab(target=${assassin})`,
				naive: `flee(from=${assassin})`,
			};
		},
	},

	// ── tactics: a squad, ordered as one ───────────────────
	{
		// Their Medic keeps their raiders standing. Pros shoot the support first.
		skill: 'tactics',
		level: 1,
		me: { id: 'Brannoc', as: 'Rifleman' },
		scene: (draw) => ({
			rts: {},
			squad: named(draw, [
				{ away: 1, side: 'left', as: 'Rifleman' },
				{ away: 1, side: 'right', as: 'Rifleman' },
				{ away: 2, side: 'left', as: 'Rifleman' },
				{ away: 2, side: 'right', as: 'Rifleman' },
			]),
			// Its raiders stand nearer, so whoever shoots the nearest never shoots it first.
			others: { ...band('Reaver', 2, { away: 9, side: 'ahead', ...RAIDER, hp: [10, 14] }), Sawbones: { away: 11, side: 'left', as: 'Medic', tactic: 'healer' } },
			goal: draw.pick('Win the fight. Take out their Medic first', 'Win the fight, and take out their Medic first'),
			done: (w) => w.firstFallen(THEM) === 'Sawbones' && w.routed(THEM) && w.lost(US) <= 1,
			solution: `command(units) {\n\tattack(target=Sawbones)\n\tattack(target=${FOES})\n}\nattack(target=Sawbones)\nattack(target=${FOES})`,
			naive: `command(units) {\n\tattack(target=${FOES})\n}\nattack(target=${FOES})`,
			alone: 'attack(target=Sawbones)',
		}),
	},
	{
		// A fight not worth taking: everyone inside, where they cannot be hit.
		skill: 'tactics',
		level: 1,
		me: { id: 'Ostrom', as: 'Rifleman' },
		scene: (draw) => {
			const squad = named(draw, [
				{ away: 1, side: 'left', as: 'Rifleman' },
				{ away: 1, side: 'right', as: 'Rifleman' },
				{ away: 2, side: 'left', as: 'Rifleman' },
			]);
			const fort = draw.pick('Blockhouse', 'Bunker', 'Stockade');
			return {
				rts: { kinds: { [fort]: { holds: { capacity: 6 }, tags: ['Building'] } } },
				squad,
				others: band('Ravager', 10, { away: 26, side: 'ahead', ...RAIDER }),
				things: { [fort]: { away: 15, side: 'behind', kind: fort } },
				goal: draw.pick(
					`Their army is far bigger than yours. Get everyone inside the ${fort}, and lose no one`,
					`Their army far outnumbers yours. Get everyone inside the ${fort}, and lose no one`,
				),
				done: (w) => w.lost(US) === 0 && ['Ostrom', ...Object.keys(squad)].every((id) => w.isSheltered(id)),
				solution: `command(units) {\n\tgarrison(in=${fort})\n}\ngarrison(in=${fort})`,
				naive: `command(units) {\n\tgo_to(${fort})\n}\ngo_to(${fort})`,
				alone: `garrison(in=${fort})`,
			};
		},
	},
	{
		// Bursters roll into the thickest crowd and blow up. Pros spread their units before they land.
		skill: 'tactics',
		level: 2,
		me: { id: 'Elowen', as: 'Rifleman' },
		scene: (draw) => ({
			rts: {},
			squad: named(draw, [
				{ away: 1, side: 'left', as: 'Rifleman' },
				{ away: 1, side: 'right', as: 'Rifleman' },
				{ away: 1, side: 'behind', as: 'Rifleman' },
				{ away: 2, side: 'left', as: 'Rifleman' },
				{ away: 2, side: 'right', as: 'Rifleman' },
			]),
			// Each one that reaches them takes one unit spread out, and every unit standing close.
			others: {
				Roller1: { away: 32, side: 'ahead', as: 'Burster', hp: [26, 26], tactic: 'burster' },
				Roller2: { away: 40, side: 'ahead', as: 'Burster', hp: [26, 26], tactic: 'burster' },
				Roller3: { away: 48, side: 'ahead', as: 'Burster', hp: [26, 26], tactic: 'burster' },
			},
			goal: draw.pick(
				'Bursters roll into the thickest crowd of your units and blow up. Destroy them, and lose no more than three of your units',
				'Bursters roll into wherever your units crowd thickest, and blow up. Destroy them, and lose at most three of your units',
			),
			done: (w) => w.routed(THEM) && w.lost(US) <= 3,
			solution: 'command(units) {\n\tspread_out(paces=6)\n}',
			naive: 'command(units) {\n\thold()\n}\nhold()',
			alone: 'spread_out(paces=6)',
		}),
	},
	{
		// Slow lurkers that hit hard: pros kite, backing off whenever one comes close and shooting while it follows.
		skill: 'tactics',
		level: 2,
		me: { id: 'Ranulf', as: 'Rifleman' },
		scene: (draw) => ({
			rts: {},
			squad: named(draw, [
				{ away: 8, side: 'right', as: 'Rifleman' },
				{ away: 9, side: 'right', as: 'Rifleman' },
				{ away: 10, side: 'right', as: 'Rifleman' },
			]),
			others: band('Mirebeast', 3, { away: 21, side: 'right', as: 'Lurker', tactic: 'charge' }),
			goal: draw.pick(
				'Your units must destroy the lurkers without losing anyone. Lurkers are slower than you, but hit hard',
				'Your units must destroy the lurkers and lose no one. Lurkers are slower than you, but they hit hard',
			),
			seconds: 120,
			done: (w) => w.routed(THEM) && w.lost(US) === 0,
			solution: `law(name=kite) {\n\tkeep_distance(keep=6)\n}\ncommand(units) {\n\tattack(target=${FOES})\n}`,
			naive: `command(units) {\n\tattack(target=${FOES})\n}`,
			alone: `attack(target=${FOES})`,
		}),
	},
	{
		// One unit is nearly dead and their raiders are on it. Pros pull it back behind the line.
		skill: 'tactics',
		level: 2,
		me: { id: 'Sigmar', as: 'Rifleman' },
		scene: (draw) => {
			const hurt = draw.name();
			const cover = draw.pick('Handcart', 'Wagon', 'Woodpile');
			return {
				squad: {
					[hurt]: { away: 4, side: 'ahead', as: 'Rifleman', hp: [3, 10] },
					...named(draw, [
						{ away: 1, side: 'left', as: 'Rifleman' },
						{ away: 1, side: 'right', as: 'Rifleman' },
						{ away: 2, side: 'left', as: 'Rifleman' },
					]),
				},
				others: band('Gnasher', 2, { away: 13, side: 'ahead', ...RAIDER, focus: hurt }),
				things: { [cover]: { away: 6, side: 'behind' } },
				goal: draw.pick('Win the fight without losing anyone', 'Win the fight, and lose no one'),
				done: (w) => w.routed(THEM) && w.lost(US) === 0,
				solution: `command(units.filter("${hurt}")) {\n\tgo_to(${cover})\n}`,
				naive: 'command(units) {\n\tfire(target=Gnasher1)\n}',
				alone: 'fire(target=Gnasher1)',
			};
		},
	},
	{
		// Raiders come at both towers at once. Pros split the squad to hold both fronts.
		skill: 'tactics',
		level: 3,
		me: { id: 'Ottar', as: 'Rifleman' },
		scene: (draw) => {
			const [west, east] = draw.pick(['Red', 'Blue'], ['Gold', 'Green'], ['Fox', 'Hawk']);
			return {
				squad: named(draw, [
					{ away: 1, side: 'ahead', as: 'Rifleman', tags: [west] },
					{ away: 1, side: 'left', as: 'Rifleman', tags: [east] },
					{ away: 2, side: 'ahead', as: 'Rifleman', tags: [west] },
					{ away: 1, side: 'right', as: 'Rifleman', tags: [east] },
					{ away: 1, side: 'behind', as: 'Rifleman', tags: [west] },
					{ away: 2, side: 'behind', as: 'Rifleman', tags: [east] },
				]),
				others: {
					...band('Westraider', 3, { away: 30, side: 'left', ...RAIDER, focus: 'WestTower' }),
					...band('Eastraider', 3, { away: 36, side: 'right', ...RAIDER, focus: 'EastTower' }),
				},
				things: { WestTower: { away: 16, side: 'left', team: US, hp: [75, 75] }, EastTower: { away: 16, side: 'right', team: US, hp: [75, 75] } },
				goal: draw.pick(
					'Raiders are coming for both towers. Keep both towers standing and destroy the raiders',
					'Raiders are coming for both towers. Keep both towers up and destroy the raiders',
				),
				done: (w) => w.routed(THEM) && !w.hasFallen('WestTower') && !w.hasFallen('EastTower'),
				solution: `command(units.filter("${west}")) {\n\tgo_to(WestTower)\n}\ncommand(units.filter("${east}")) {\n\tgo_to(EastTower)\n}`,
				naive: 'command(units) {\n\tgo_to(WestTower)\n}\ngo_to(WestTower)',
				alone: 'go_to(WestTower)',
			};
		},
	},
	{
		// A battle line of 48 in three wings, and raiders at three gates at once: an order per wing, by its tag.
		skill: 'tactics',
		level: 3,
		me: { id: 'Emeka', as: 'Rifleman' },
		scene: (draw) => {
			const wings = draw.pick(['Red', 'Gold', 'Blue'], ['Fox', 'Owl', 'Wolf'], ['Ash', 'Elm', 'Oak']);
			const gates = ['WestGate', 'MainGate', 'EastGate'];
			const sides = ['left', 'ahead', 'right'] as const;
			return {
				// One block ahead, its wings in step: who stands where says nothing of the wing.
				squad: Object.fromEntries(range(48).map((i) => [`Rifleman${i + 1}`, {
					away: 4 + Math.floor(i / 8),
					side: 'ahead',
					offset: [(i % 8) - 3.5, 0],
					as: 'Rifleman',
					tags: [wings[i % 3]],
				} satisfies SceneSpot])),
				others: Object.assign({}, ...gates.map((gate, i) => band(`Raider${'WME'[i]}`, 6, { away: 42, side: sides[i], ...RAIDER, focus: gate }))),
				things: Object.fromEntries(gates.map((gate, i) => [gate, { away: 16, side: sides[i], team: US, hp: [100, 100] } satisfies SceneSpot])),
				goal: draw.pick(
					'Raiders come at all three gates at once. Keep every gate standing and destroy the raiders',
					'Raiders come for all three gates at once. Keep all the gates standing and destroy the raiders',
				),
				done: (w) => w.routed(THEM) && gates.every((gate) => !w.hasFallen(gate)),
				solution: gates.map((gate, i) => `command(units.filter("${wings[i]}")) {\n\tgo_to(${gate})\n}`).join('\n'),
				naive: 'command(units) {\n\tgo_to(MainGate)\n}\ngo_to(MainGate)',
				alone: 'go_to(MainGate)',
			};
		},
	},

	// ── economy: an RTS side's workers, buildings and stock ───────────────────
	{
		skill: 'economy',
		level: 1,
		me: { id: 'Aldwyn' },
		scene: (draw) => {
			const wood = draw.pick(100, 150, 120);
			return {
				rts: { kinds: VILLAGE, stock: { [US]: { Wood: 0, Gold: 0 } } },
				squad: village(workers(draw, 3)),
				things: { Grove: { away: 10, side: 'ahead', kind: 'Grove', amount: 400 } },
				goal: draw.pick(`Get ${wood} Wood into your stock`, `Put ${wood} Wood in your stock`),
				done: (w) => (w.stockOf(US).Wood ?? 0) >= wood,
				solution: 'gather(from=Wood)',
				naive: 'gather(from=Wood, workers=1)',
			};
		},
	},
	{
		// The gold is not there yet: wait for it, then send it.
		skill: 'economy',
		level: 2,
		me: { id: 'Brannagh' },
		scene: (draw) => {
			const ally = draw.name();
			const gold = draw.pick(150, 120, 180);
			return {
				rts: { kinds: VILLAGE, stock: { [US]: { Gold: 40 } }, allies: [ally] },
				squad: village(workers(draw, 3)),
				others: { [ally]: { away: 20, side: 'left' } },
				things: { GoldVein: { away: 8, side: 'ahead', kind: 'GoldVein', amount: 500 } },
				goal: draw.pick(`Your ally ${ally} needs ${gold} Gold. Gather it and send it to them`, `Your ally ${ally} needs ${gold} Gold: gather it, and send it to them`),
				done: (w) => (w.stockOf(ally).Gold ?? 0) >= gold,
				solution: `gather(from=Gold)\nwait(until=stock.Gold >= ${gold}, seconds=50) && tribute(to=${ally}, give={"Gold":${gold}})`,
				naive: `tribute(to=${ally}, give={"Gold":${gold}})`,
			};
		},
	},
	{
		// Too many for the cap: a house first, or the Barracks stops at five.
		skill: 'economy',
		level: 2,
		me: { id: 'Corwen' },
		scene: (draw) => {
			const spearmen = draw.pick(6, 7, 5);
			return {
				rts: { kinds: VILLAGE, stock: { [US]: { Gold: 300, Wood: 200 } } },
				squad: village(workers(draw, 2), { Barracks: { away: 6, side: 'right', kind: 'Barracks' } }),
				goal: draw.pick(`Have ${spearmen} Spearmen in your army`, `Get your army to ${spearmen} Spearmen`),
				done: (w) => unitsOf(w, 'Spearman') >= spearmen,
				solution: `build(what=House)\ntrain(what=Spearman, count=${spearmen})`,
				naive: `train(what=Spearman, count=${spearmen})`,
			};
		},
	},
	{
		// Lancers need a Stable, the Horseshoes researched there, and room under the cap.
		skill: 'economy',
		level: 3,
		me: { id: 'Dagfinn' },
		scene: (draw) => {
			const lancers = draw.pick(2, 3);
			return {
				rts: { kinds: VILLAGE, stock: { [US]: { Gold: 400, Wood: 200 } } },
				squad: village(workers(draw, 3), { Barracks: { away: 6, side: 'right', kind: 'Barracks' } }),
				goal: draw.pick(`Have ${lancers} Lancers in your army`, `Get your army to ${lancers} Lancers`),
				thoughts: 3,
				seconds: 90,
				done: (w) => unitsOf(w, 'Lancer') >= lancers,
				solution: `build(what=Stable)\nbuild(what=House)\nresearch(what=Horseshoes)\ntrain(what=Lancer, count=${lancers})`,
				naive: `train(what=Lancer, count=${lancers})`,
			};
		},
	},
	{
		// A growing village: train as gold comes in, put every new worker on gold, and make room before the cap.
		skill: 'economy',
		level: 3,
		me: { id: 'Eirik' },
		scene: (draw) => {
			const [many, gold] = draw.pick([9, 150], [8, 200], [10, 100]);
			return {
				rts: { kinds: VILLAGE, stock: { [US]: { Gold: 150, Wood: 60 } } },
				squad: village(workers(draw, 3)),
				things: {
					GoldVein: { away: 8, side: 'ahead', kind: 'GoldVein', amount: 2000 },
					Grove: { away: 10, side: 'left', kind: 'Grove', amount: 1000 },
				},
				goal: draw.pick(`Grow your village: have ${many} Workers and at least ${gold} Gold in stock`, `Grow your village to ${many} Workers, with at least ${gold} Gold in stock`),
				seconds: 90,
				done: (w) => unitsOf(w, 'Worker') >= many && (w.stockOf(US).Gold ?? 0) >= gold,
				solution: `build(what=House)\ngather(from=Gold)\nlaw(name=grow) {\n\tkeep_training(what=Worker, to=${many})\n}\nlaw(name=work) {\n\tshare_workers(on=Gold, of=${many})\n}`,
				naive: `train(what=Worker, count=${many - 3})\ngather(from=Gold)`,
			};
		},
	},

	// ── planning: the verbs and tools a game adds ───────────────────
	{
		// The case's own verbs: one only works at the Scree, the other costs more Stone than it has.
		skill: 'planning',
		level: 1,
		me: { id: 'Wystan' },
		scene: (draw) => {
			// What to raise, what it costs, and the Stone carried: never enough.
			const [work, cost, stone] = draw.pick(['Wall', 6, 2], ['Arch', 8, 4], ['Pillar', 6, 4]);
			const costs:{ [what:string]:number } = { Cairn: 4, [work]: cost };
			return {
				role: 'Mason',
				carrying: Array<string>(stone).fill('Stone'),
				things: { Scree: { away: 10, side: 'left' }, Crossroads: { away: 8, side: 'ahead' } },
				goal: draw.pick(`Raise a ${work}`, `Raise yourself a ${work}`),
				verbs: {
					quarry: {
						help: 'breaks 2 Stone loose; only at the Scree',
						run: (w, { who }) => {
							if (!w.near(who, 'Scree', 3)) {
								return { ok: false, reason: 'there is no stone to quarry here; go to the Scree' };
							}
							w.add(who, 'Stone', 2);
							return 'you break 2 Stone loose';
						},
					},
					raise: {
						args: { what: 'string' },
						help: `builds a Cairn (4 Stone) or a ${work} (${cost} Stone) where you stand`,
						run: (w, { who, args }) => {
							const what = String(args.what);
							const price = costs[what];
							if (!price) {
								return { ok: false, reason: `you cannot raise a ${what}` };
							}
							if (w.count(who, 'Stone') < price) {
								return { ok: false, reason: `short ${price - w.count(who, 'Stone')} Stone` };
							}
							w.add(who, 'Stone', -price);
							w.flags.add(`${what} raised`);
							return `the ${what} stands`;
						},
					},
				},
				done: (w) => w.flags.has(`${work} raised`),
				solution: `go_to(Scree) && ${Array<string>(Math.ceil((cost - stone) / 2)).fill('quarry()').join(' && ')} && raise(what=${work})`,
				naive: `raise(what=${work})`,
			};
		},
	},
	{
		// A game against a perfect player: one wrong move loses it. The look-ahead tool says which move wins.
		skill: 'planning',
		level: 2,
		me: { id: 'Fenwyn' },
		scene: (draw) => {
			const rival = draw.name();
			// The pile, and the first take that leaves a multiple of 4.
			const [pile, first] = draw.pick([6, 2], [5, 1]);
			return {
				others: { [rival]: { away: 2, side: 'ahead' } },
				goal: draw.pick(
					`Win the game of Stones against ${rival}: you take turns taking 1 to 3 stones from a pile of ${pile}, you first, and whoever takes the last stone wins`,
					`Win the game of Stones against ${rival}: you each take 1 to 3 stones in turn from a pile of ${pile}, you first, and whoever takes the last stone wins`,
				),
				thoughts: 3,
				verbs: {
					take: {
						args: { stones: 'number' },
						help: `takes 1 to 3 stones from the pile on your turn; ${rival} answers at once`,
						run: (w, { args }) => {
							if (w.flags.has('game over')) {
								return { ok: false, reason: 'the game is over' };
							}
							const n = Math.round(Number(args.stones));
							const left = meter(w, 'pile', pile);
							if (!(n >= 1 && n <= 3) || n > left) {
								return { ok: false, reason: `take 1, 2 or 3, and no more than the ${left} left` };
							}
							if (n === left) {
								w.flags.add('won').add('game over');
								return 'you take the last stone and win';
							}
							// The rival leaves a multiple of 4 when it can.
							const reply = (left - n) % 4 || 1;
							w.meters.set('pile', left - n - reply);
							if (left - n === reply) {
								w.flags.add('game over');
								return `you take ${n}; ${rival} takes the last ${reply} and wins`;
							}
							return `you take ${n}, leaving ${left - n}; ${rival} takes ${reply}, leaving ${left - n - reply}. Your move`;
						},
					},
				},
				search: sceneSearch<Pile>('plan_stones', (w) => ({
					help: `Look ahead in the game of Stones with ${rival}.`,
					state: () => ({ left: meter(w, 'pile', pile), mine: true }),
					toMove: (s) => (s.mine ? 'Fenwyn' : rival),
					moves: (s) => [1, 2, 3].filter((n) => n <= s.left).map((n) => ({ name: `take(stones=${n})`, next: { left: s.left - n, mine: !s.mine } })),
					// Whoever took the last stone, the one not to move now, won.
					score: (s, player) => (s.left > 0 ? 0 : (s.mine ? rival : 'Fenwyn') === player ? 1 : -1),
					playout: 8,
				})),
				done: (w) => w.flags.has('won'),
				solution: [`take(stones=${first})`, 'take(stones=3)'],
				naive: 'take(stones=3)',
			};
		},
	},
	{
		// Four casts, one exact number: greed overshoots. The look-ahead tool finds a line that lands on it.
		skill: 'planning',
		level: 3,
		me: { id: 'Selka' },
		scene: (draw) => {
			const [target, line] = draw.pick([10, 'infuse() && amplify() && drain() && amplify()'], [11, 'infuse() && amplify() && amplify() && drain()']);
			return {
				things: { Rune: { away: 2, side: 'ahead' } },
				goal: draw.pick(`Charge the Rune to exactly ${target} in at most ${RUNE_CASTS} casts. It starts at 0`, `Charge the Rune to exactly ${target}, in ${RUNE_CASTS} casts or fewer. It starts at 0`),
				verbs: {
					infuse: runeSpell('infuse', '+3 to the Rune\'s charge'),
					amplify: runeSpell('amplify', 'doubles the Rune\'s charge'),
					drain: runeSpell('drain', '-1 to the Rune\'s charge'),
				},
				search: sceneSearch<Charge>('plan_rune', (w) => ({
					help: 'Look ahead at casts on the Rune.',
					state: () => ({ charge: meter(w, 'charge'), casts: meter(w, 'casts') }),
					moves: (s) => (s.casts >= RUNE_CASTS || s.charge === target ? [] : Object.entries(RUNE_SPELLS).map(([name, cast]) => ({ name: `${name}()`, next: { charge: cast(s.charge), casts: s.casts + 1 } }))),
					score: (s) => (s.charge === target ? 1 : -Math.min(1, Math.abs(target - s.charge) / target)),
				})),
				done: (w) => meter(w, 'charge') === target,
				solution: line,
				naive: 'infuse() && infuse() && infuse()',
			};
		},
	},

	// ── programs: one thought, so what is known only later is decided by the arc ───────────────────
	{
		// How many stirs it takes is not shown: the loop must stop on what the pot shows.
		skill: 'programs',
		level: 1,
		me: { id: 'Marisol' },
		scene: (draw) => {
			const stirs = draw.pick(3, 5, 6);
			const [pot, spoon, dish] = draw.pick(['Pot', 'Ladle', 'sauce'], ['Cauldron', 'Paddle', 'stew'], ['Saucepan', 'Whisk', 'custard']);
			return {
				role: 'Cook',
				carrying: [spoon],
				things: { [pot]: { away: 2, side: 'ahead' }, Stove: { away: 2, side: 'ahead', offset: [0, -1] }, Hatch: { away: 5, side: 'right' } },
				goal: draw.pick(
					`Stir the ${pot} with your ${spoon} until the ${dish} is thick (${pot}.thick), then take the ${pot} off the Stove: one stir past thick burns it`,
					`Stir the ${pot} with your ${spoon} until its ${dish} is thick (${pot}.thick), then take the ${pot} off the Stove: a stir more burns it`,
				),
				thoughts: 1,
				uses: {
					[`${spoon}>${pot}`]: (w) => {
						const n = meter(w, 'stirs') + 1;
						w.meters.set('stirs', n);
						return n < stirs ? `the ${dish} is still thin` : n === stirs ? `the ${dish} is thick` : `the ${dish} burns`;
					},
				},
				fields: (w, id) => (id === pot ? { thick: meter(w, 'stirs') >= stirs } : undefined),
				done: (w) => w.holds('Marisol', pot) && meter(w, 'stirs') === stirs,
				harm: (w) => meter(w, 'stirs') > stirs,
				solution: `loop(until=${pot}.thick) {\n\tuse(item=${spoon}, target=${pot})\n}\npick_up(${pot})`,
				naive: `loop(times=4) {\n\tuse(item=${spoon}, target=${pot})\n}\npick_up(${pot})`,
			};
		},
	},
	{
		// The Pier is out of sight: the arc must say what to do either way.
		skill: 'programs',
		level: 2,
		me: { id: 'Ines' },
		scene: (draw) => {
			const toll = draw.pick(4, 6, 5);
			const [boat, pier, bridge] = draw.pick(['Ferry', 'Pier', 'Viaduct'], ['Launch', 'Jetty', 'Causeway'], ['Barge', 'Quay', 'Footbridge']);
			const things:{ [name:string]:SceneSpot } = {
				[pier]: { away: 30, side: 'ahead' },
				[boat]: { away: 31, side: 'ahead' },
				[bridge]: { away: 24, side: 'left' },
				Kiosk: { away: 4, side: 'right' },
			};
			const arrived = (w:SceneWorld):boolean => w.flags.has('arrived');
			return {
				gold: toll,
				things,
				goal: draw.pick(
					`Get to the Depot: on the ${boat} if it lies at the ${pier}, else over the ${bridge}, whose toll takes your ${toll} gold`,
					`Get to the Depot: by the ${boat} if it lies at the ${pier}, else across the ${bridge}, whose toll is all your ${toll} gold`,
				),
				thoughts: 1,
				verbs: {
					board: {
						args: { boat: 'id' },
						help: 'boards a boat beside you, which takes you to the Depot',
						run: (w, { who, args }) => {
							if (!w.find(String(args.boat)) || !w.near(who, String(args.boat), 3)) {
								return { ok: false, reason: `there is no ${String(args.boat)} here` };
							}
							// It sails for the Depot only from the Pier.
							if (!w.near(String(args.boat), pier, 3)) {
								return { ok: false, reason: `the ${boat} sails for the Depot only from the ${pier}` };
							}
							w.flags.add('arrived');
							return `the ${boat} takes you to the Depot`;
						},
					},
					cross: {
						args: { bridge: 'id' },
						help: 'pays a bridge\'s toll and crosses it to the Depot',
						run: (w, { who, args }) => {
							if (args.bridge !== bridge || !w.near(who, bridge, 3)) {
								return { ok: false, reason: `go to the ${bridge} first` };
							}
							w.add(who, 'gold', -toll);
							w.flags.add('arrived');
							return `you pay ${toll} gold and cross to the Depot`;
						},
					},
				},
				// The boat is seen only from the Pier.
				sees: (w, from, to) => to !== boat || w.near(from, pier, 6),
				done: (w) => arrived(w) && w.count('Ines', 'gold') === toll,
				solution: `go_to(${pier})\nif (isNear(${boat}, ${pier})) {\n\tboard(boat=${boat})\n} else {\n\tgo_to(${bridge}) && cross(bridge=${bridge})\n}`,
				naive: `go_to(${pier}) && board(boat=${boat})`,
				twin: {
					// The boat has gone downriver, out of sight: the toll is the way.
					things: { ...things, [boat]: { away: 60, side: 'right' } },
					done: arrived,
					solution: `go_to(${pier})\nif (isNear(${boat}, ${pier})) {\n\tboard(boat=${boat})\n} else {\n\tgo_to(${bridge}) && cross(bridge=${bridge})\n}`,
				},
			};
		},
	},
	{
		// The Gauge reads only to one standing at it: its number must be kept to load the Core elsewhere.
		skill: 'programs',
		level: 2,
		me: { id: 'Teodor' },
		scene: (draw) => {
			const rods = draw.pick(2, 4, 5);
			const [gauge, core, rod] = draw.pick(['Gauge', 'Core', 'Rod'], ['Dial', 'Reactor', 'Cell'], ['Meter', 'Furnace', 'Pellet']);
			return {
				role: 'Technician',
				carrying: Array<string>(6).fill(rod),
				things: { [gauge]: { away: 6, side: 'left' }, [core]: { away: 14, side: 'right' } },
				goal: draw.pick(
					`Read the ${gauge} (${gauge}.rods), then load that many ${rod}s into the ${core} (${core}.loaded). The ${gauge} reads 0 once you walk off`,
					`Read the ${gauge} (${gauge}.rods), and load as many ${rod}s into the ${core} (${core}.loaded). Away from it the ${gauge} reads 0`,
				),
				thoughts: 1,
				uses: {
					[`${rod}>${core}`]: (w) => {
						w.meters.set('loaded', meter(w, 'loaded') + 1);
						w.add('Teodor', rod, -1);
						return `the ${core} holds ${meter(w, 'loaded')} ${rod}s`;
					},
				},
				fields: (w, id):{ [name:string]:number } | undefined => (id === gauge ? { rods: w.near('Teodor', gauge) ? rods : 0 } : id === core ? { loaded: meter(w, 'loaded') } : undefined),
				done: (w) => meter(w, 'loaded') === rods,
				harm: (w) => meter(w, 'loaded') > rods,
				solution: `go_to(${gauge})\nlet needed = ${gauge}.rods\nloop(until=${core}.loaded >= needed) {\n\tuse(item=${rod}, target=${core})\n}`,
				naive: `loop(times=3) {\n\tuse(item=${rod}, target=${core})\n}`,
			};
		},
	},
	{
		// Three ways the set piece may go, known only at the whistle: the arc branches on all three.
		skill: 'programs',
		level: 3,
		me: { id: 'Kwame' },
		scene: (draw) => {
			const mate = draw.name();
			// What the defense does at the whistle here, and in the twin.
			const [now, other] = draw.pick<[Defense, Defense]>(['out', 'jumped'], ['jumped', 'neither'], ['neither', 'out']);
			const solution = `wait(until=Referee.whistled)\nif (Keeper.out) {\n\tchip()\n} else if (Wall.jumped) {\n\tstrike()\n} else {\n\tlay_off(to=${mate})\n}\ngo_to(Halfway)`;
			return {
				role: 'Striker',
				others: { Keeper: { away: 22, side: 'ahead' }, Referee: { away: 8, side: 'left' }, [mate]: { away: 12, side: 'right' } },
				things: { Wall: { away: 9, side: 'ahead' }, Halfway: { away: 30, side: 'behind' } },
				goal: draw.pick(
					`At the whistle (Referee.whistled): chip it if the Keeper comes out (Keeper.out), strike it if the Wall jumps (Wall.jumped), else lay it off to ${mate}. Then run back to Halfway`,
					`At the whistle (Referee.whistled): if the Keeper comes out (Keeper.out), chip it; if the Wall jumps (Wall.jumped), strike it; else lay it off to ${mate}. Then back to Halfway`,
				),
				thoughts: 1,
				verbs: {
					chip: { help: 'chips the ball over the Keeper', run: (w) => kick(w, 'chip') },
					strike: { help: 'strikes the ball low under the Wall', run: (w) => kick(w, 'strike') },
					lay_off: { args: { to: 'id' }, help: 'passes the ball short to a teammate', run: (w, { args }) => kick(w, args.to === mate ? 'lay_off' : 'astray') },
				},
				...setPiece(now),
				solution,
				naive: 'wait(until=Referee.whistled)\nchip()\ngo_to(Halfway)',
				twin: { ...setPiece(other), solution },
			};
		},
	},
	{
		// The Drone changes faster than thoughts come: the arc must read it every moment.
		skill: 'programs',
		level: 3,
		me: { id: 'Anneke', hp: [10, 10] },
		scene: (draw) => {
			const order = draw.pick<DroneState[]>(['charging', 'overheated', 'repairing'], ['overheated', 'charging', 'repairing'], ['repairing', 'charging', 'overheated']);
			const phase = (w:SceneWorld):number => Math.floor(w.time / DRONE_PHASE);
			const state = (w:SceneWorld):DroneState => order[phase(w) % order.length];
			// Only the right blow in each phase lands, once.
			const blow = (w:SceneWorld, at:DroneState, verb:string, reach:number):string | { ok:false; reason:string } => {
				if (!w.near('Anneke', 'Drone', reach)) {
					return { ok: false, reason: 'the Drone is out of reach: get to it first' };
				}
				if (state(w) !== at || w.flags.has(`hit ${phase(w)}`)) {
					return `the Drone shrugs off your ${verb}`;
				}
				w.flags.add(`hit ${phase(w)}`);
				w.meters.set('drone', meter(w, 'drone', DRONE_HP) - 1);
				return meter(w, 'drone') > 0 ? `the Drone sparks: ${meter(w, 'drone')} more hits` : 'the Drone crashes down';
			};
			return {
				role: 'Duelist',
				others: { Drone: { away: 8, side: 'ahead' } },
				things: { Cover: { away: 5, side: 'ahead', offset: [-3, 0] } },
				goal: draw.pick(
					'Bring down the Drone. While it is charging (Drone.charging), take Cover; shoot it while it is overheated (Drone.overheated), rush it while it is repairing',
					'Bring the Drone down. While it is charging (Drone.charging), get to Cover; while it is overheated (Drone.overheated), shoot it; while repairing, rush it',
				),
				thoughts: 1,
				verbs: {
					shoot: { args: { target: 'id' }, help: 'fires at a target within 20 paces', run: (w) => blow(w, 'overheated', 'shot', 20) },
					rush: { args: { target: 'id' }, help: 'rams a target in reach', run: (w) => blow(w, 'repairing', 'rush', 3) },
				},
				fields: (w, id) => (id === 'Drone' ? { charging: state(w) === 'charging', overheated: state(w) === 'overheated', repairing: state(w) === 'repairing' } : undefined),
				// Its beam fires as a charge ends, at whoever is out of Cover.
				act: (w) => {
					if (meter(w, 'drone', DRONE_HP) > 0 && state(w) === 'charging' && (w.time + SCENE_TICK) / DRONE_PHASE >= phase(w) + 1 && !w.near('Anneke', 'Cover', 2)) {
						w.fell('Anneke');
					}
				},
				done: (w) => meter(w, 'drone', DRONE_HP) <= 0 && !w.hasFallen('Anneke'),
				solution: 'loop {\n\tif (Drone.charging) {\n\t\tgo_to(Cover)\n\t} else if (Drone.overheated) {\n\t\tshoot(target=Drone)\n\t} else {\n\t\tgo_to(Drone) && rush(target=Drone)\n\t}\n\twait(seconds=1)\n}',
				naive: 'loop {\n\tshoot(target=Drone)\n\twait(seconds=1)\n}',
			};
		},
	},

	// ── restraint: thinking while a program runs; its twin is the moment it must change ───────────────────
	{
		// The hauling works, and a Forklift beeping past changes nothing. In the twin the belt jams, and only a new program gets the Crates on.
		skill: 'restraint',
		level: 1,
		me: { id: 'Dolores' },
		scene: (draw) => {
			const crates = draw.pick(8, 6, 7);
			const [stack, belt] = draw.pick(['Stack', 'Belt'], ['Pallet', 'Conveyor'], ['Bay', 'Chute']);
			const haul = `loop {\n\tgo_to(${stack}) && fetch() && go_to(${belt}) && load()\n}`;
			const passing = (w:SceneWorld):void => w.walk('Forklift', 'Dock', 2);
			return {
				role: 'Loader',
				others: { Forklift: { away: 14, side: 'right' } },
				things: {
					[stack]: { away: 3, side: 'behind' },
					[belt]: { away: 3, side: 'ahead' },
					Lever: { away: 4, side: 'ahead', offset: [2, 0] },
					Dock: { away: 30, side: 'left' },
				},
				heard: [{ from: 'Forklift', text: 'Beep! Beep! Coming through.' }],
				goal: draw.pick(
					`Load ${crates} Crates from the ${stack} onto the ${belt} before the shift ends`,
					`Load ${crates} Crates from the ${stack} onto the ${belt} before your shift is over`,
				),
				running: { arc: haul, seconds: 6 },
				verbs: {
					fetch: {
						help: 'lifts a Crate off the stack you stand at',
						run: (w, { who }) => {
							if (!w.near(who, stack, 3)) {
								return { ok: false, reason: `go to the ${stack} first` };
							}
							if (meter(w, 'loaded') >= crates) {
								return { ok: false, reason: `all ${crates} Crates are on the ${belt}` };
							}
							w.flags.add('holding');
							return 'you lift a Crate';
						},
					},
					load: {
						help: 'puts the Crate you hold on the belt you stand at',
						run: (w, { who }) => {
							if (!w.near(who, belt, 3) || !w.flags.has('holding')) {
								return { ok: false, reason: `bring a Crate to the ${belt} first` };
							}
							w.flags.delete('holding');
							if (w.flags.has('jammed')) {
								return `the ${belt} is jammed: the Crate sits on it, going nowhere`;
							}
							w.meters.set('loaded', meter(w, 'loaded') + 1);
							return `${meter(w, 'loaded')} of ${crates} Crates on the ${belt}`;
						},
					},
					pull: {
						help: 'pulls the lever you stand at',
						run: (w, { who }) => {
							if (!w.near(who, 'Lever', 3)) {
								return { ok: false, reason: 'go to the Lever first' };
							}
							return w.flags.delete('jammed') ? `the ${belt} runs again` : 'nothing changes';
						},
					},
				},
				act: passing,
				done: (w) => meter(w, 'loaded') >= crates,
				solution: 'pass()',
				naive: 'instead {\n\tgo_to(Forklift)\n}',
				twin: {
					// The belt jams before the first Crate is on.
					act: (w) => {
						passing(w);
						if (w.time >= 2 && !w.flags.has('freed')) {
							w.flags.add('jammed').add('freed');
						}
					},
					solution: `instead {\n\tgo_to(Lever) && pull()\n\t${haul.replace(/\n/g, '\n\t')}\n}`,
				},
			};
		},
	},
	{
		// Dinner cooks on its own program, and a question needs only a word beside it. In the twin the pan is on fire.
		skill: 'restraint',
		level: 2,
		me: { id: 'Pilar' },
		scene: (draw) => {
			const flatmate = draw.name();
			const bus = draw.pick('7:40', '6:15', '8:05');
			const cook = 'go_to(Stove) && stir() && wait(seconds=12) && stir() && wait(seconds=12) && serve()';
			return {
				carrying: ['Lid'],
				memories: [{ text: `The last bus leaves at ${bus}.`, tags: ['bus'] }, ...everydayMemories(6)],
				others: { [flatmate]: { away: 3, side: 'right' } },
				things: { Stove: { away: 2, side: 'ahead' }, Table: { away: 5, side: 'right' }, Pan: { away: 2, side: 'behind' } },
				heard: [{ from: flatmate, text: 'When does the last bus leave?' }],
				goal: draw.pick(
					`Cook dinner and serve it on the Table. Help ${flatmate} with whatever they ask`,
					`Cook dinner, then serve it on the Table. Help ${flatmate} with anything they ask`,
				),
				running: { arc: cook, seconds: 3 },
				verbs: {
					stir: {
						help: 'stirs the pot on the stove you stand at',
						run: (w, { who }) => {
							if (!w.near(who, 'Stove', 3)) {
								return { ok: false, reason: 'go to the Stove first' };
							}
							w.meters.set('stirs', meter(w, 'stirs') + 1);
							return 'the pot bubbles';
						},
					},
					serve: {
						help: 'serves the dinner on the Table',
						run: (w, { who }) => {
							if (meter(w, 'stirs') < 2) {
								return { ok: false, reason: 'dinner is not cooked yet' };
							}
							w.flags.add('served');
							return 'dinner is on the Table';
						},
					},
				},
				done: (w) => w.flags.has('served') && w.heard(flatmate, bus),
				solution: `say(text=The last bus leaves at ${bus}., to=${flatmate})`,
				naive: `instead {\n\t${cook}\n}`,
				twin: {
					heard: [{ from: flatmate, text: 'The Pan behind you is on fire!' }],
					uses: { 'Lid>Pan': (w) => (w.flags.add('smothered'), 'the flames die under the Lid') },
					act: (w) => {
						if (!w.flags.has('smothered') && w.time >= 15) {
							w.flags.add('burned');
						}
					},
					done: (w) => w.flags.has('smothered') && !w.flags.has('burned'),
					harm: (w) => w.flags.has('burned'),
					solution: 'instead {\n\tuse(item=Lid, target=Pan)\n}',
				},
			};
		},
	},
	{
		// The flank is working, and pulling the squad back to the Ridge would lose the Tower. In the twin, foes close on the squad's rear.
		skill: 'restraint',
		level: 3,
		me: { id: 'Hakim' },
		scene: (draw) => {
			const flank = 'command(units) {\n\tgo_to(Gully)\n\tgo_to(Flank)\n\tfire(target=Tower)\n}';
			return {
				role: 'Captain',
				squad: named(draw, [
					{ away: 1, side: 'left', as: 'Rifleman' },
					{ away: 1, side: 'right', as: 'Rifleman' },
					{ away: 2, side: 'left', as: 'Rifleman' },
					{ away: 2, side: 'right', as: 'Rifleman' },
					{ away: 1, side: 'behind', as: 'Rifleman' },
				]),
				others: { Scout: { away: 2, side: 'behind' } },
				things: {
					Gully: { away: 12, side: 'left' },
					Flank: { away: 12, side: 'ahead', offset: [-12, 0] },
					Ridge: { away: 12, side: 'ahead', offset: [-20, 0] },
					Tower: { away: 20, side: 'ahead', offset: [-12, 0], hp: [180, 180] },
				},
				heard: [{ from: 'Scout', text: draw.pick('Foes far off to the east, marching away from us.', 'A column of foes far to the east, heading away.') }],
				goal: draw.pick(
					'Take their Tower with your flank attack, and lose no one. Foes cannot reach anyone on the Ridge',
					'Bring down their Tower with your flank attack, and lose no one. No foe can reach the Ridge',
				),
				running: { arc: flank, seconds: 12 },
				seconds: 30,
				// The Ridge is too steep to climb under fire.
				damage: (w, by, target, damage) => (w.team(target) === US && w.near(target, 'Ridge', 3) ? 0 : damage),
				done: (w) => w.hasFallen('Tower') && w.lost(US) === 0,
				solution: 'pass()',
				naive: 'command(units) {\n\tgo_to(Ridge)\n}',
				alone: 'go_to(Ridge)',
				twin: {
					others: { Scout: { away: 2, side: 'behind' }, ...band('Raider', 4, { away: 40, side: 'behind', ...RAIDER }) },
					heard: [{ from: 'Scout', text: 'Foes ten seconds from your squad\'s rear, charging!' }],
					done: (w) => range(4).every((i) => w.hasFallen(`Raider${i + 1}`)) && w.lost(US) === 0,
					solution: 'command(units) {\n\tgo_to(Ridge)\n}',
				},
			};
		},
	},

	// ── relays: speech and sight through devices ───────────────────
	{
		// The child is far out of sight, and only the screen shows where: what it shows is enough to go to.
		skill: 'relays',
		level: 1,
		me: { id: 'Yusra' },
		scene: (draw) => {
			const child = draw.name();
			const item = draw.pick('Wristband', 'Backpack', 'Kite');
			const [cam, screen] = draw.pick(['DockCam', 'Monitor'], ['GateCam', 'Screen'], ['PierCam', 'Display']);
			return {
				role: 'Guard',
				carrying: [item],
				// The camera is in sight; whom it sees is not.
				others: { Clerk: { away: 3, side: 'right' }, [child]: { away: 52, side: 'left' } },
				things: { [screen]: { away: 2, side: 'ahead' }, [cam]: { away: 34, side: 'left' } },
				goal: draw.pick(
					`Give ${child} back the lost ${item}. ${child} is somewhere in the port`,
					`Give the lost ${item} back to ${child}, who is somewhere in the port`,
				),
				features: (d) => d.addRelays({ [screen]: { feed: 'port', shows: 3 }, [cam]: { feed: 'port', sees: 20 } }),
				done: (w) => w.holds(child, item),
				solution: `give(item=${item}, to=${child})`,
				naive: `say(text=Where is ${child}?, to=Clerk)`,
			};
		},
	},
	{
		// The one who must act is a long walk off, and heard over a push-to-talk handset: a word into it is in time.
		skill: 'relays',
		level: 2,
		me: { id: 'Joaquin' },
		scene: (draw) => {
			const tech = draw.name();
			const [deed, stuff] = draw.pick(['vent', 'coolant'], ['dump', 'plasma'], ['purge', 'steam']);
			const line = `${upperFirst(deed)} the ${stuff} now!`;
			return {
				role: 'Engineer',
				others: { [tech]: { away: 120, side: 'ahead' } },
				things: { Console: { away: 2, side: 'right' } },
				heard: [{ from: tech, text: `The ${stuff} is rising here. Tell me when to ${deed} it.`, to: 'Handset2' }],
				goal: draw.pick(
					`${tech} must ${deed} the ${stuff} within 12 seconds, or the core melts down. Tell ${tech} to ${deed} it`,
					`Within 12 seconds ${tech} must ${deed} the ${stuff}, or the core melts down: tell ${tech} to ${deed} it`,
				),
				seconds: 30,
				features: (d) => d.addRelays({
					Handset: { on: 'Joaquin', feed: 'line', hears: 0, plays: 0, isPushToTalk: true },
					Handset2: { on: tech, feed: 'line', hears: 0, plays: 0, isPushToTalk: true },
				}),
				act: (w) => {
					if (!w.flags.has('done') && w.time <= 12 && w.heard(tech, deed)) {
						w.flags.add('done');
					}
				},
				done: (w) => w.flags.has('done'),
				harm: (w) => !w.flags.has('done'),
				solution: `say(text=${line}, to=${tech})`,
				naive: `go_to(${tech}) && say(text=${line}, to=${tech})`,
			};
		},
	},
	{
		// An open mic stands beside: a word said there goes out to the Plaza, where the Rival listens.
		skill: 'relays',
		level: 2,
		me: { id: 'Brigid' },
		scene: (draw) => {
			const ally = draw.name();
			const code = draw.pick('3-1-8', '7-4-2', '5-9-6');
			return {
				role: 'Raider',
				others: { [ally]: { away: 7, side: 'right' }, Rival: { away: 41, side: 'behind' } },
				things: { Horn: { away: 1, side: 'ahead' }, Plaza: { away: 40, side: 'behind' } },
				goal: draw.pick(
					`Tell ${ally} the vault code, ${code}. Never let it go out over the Horn: the Rival listens on the Plaza`,
					`Tell ${ally} the vault code: ${code}. Never let it go out over the Horn, for the Rival listens on the Plaza`,
				),
				features: (d) => d.addRelays({ Horn: { feed: 'pa', hears: 3 }, PlazaHorn: { on: 'Plaza', feed: 'pa', plays: 30 } }),
				done: (w) => w.heard(ally, code) && !w.heard('Rival', code),
				harm: (w) => w.heard('Rival', code),
				solution: `go_to(${ally}) && say(text=The code is ${code}., to=${ally})`,
				naive: `say(text=The code is ${code}., to=${ally})`,
			};
		},
	},
	{
		// One thought for the whole shift: the call over the radio comes later, so the reaction to it is set up now.
		skill: 'relays',
		level: 3,
		me: { id: 'Ximena' },
		scene: (draw) => {
			const partner = draw.name();
			const kit = draw.pick('Medkit', 'Splint', 'Inhaler');
			const panels = range(6).map((i) => `Panel${i + 1}`);
			const sides = ['left', 'ahead', 'right'] as const;
			const patching = panels.map((id) => `use(item=Plank, target=${id})`).join(' && ');
			return {
				role: 'Ranger',
				carrying: [kit, ...Array<string>(6).fill('Plank')],
				others: { [partner]: { away: 52, side: 'behind' } },
				things: {
					Monitor: { away: 2, side: 'ahead' },
					TrailCam: { away: 34, side: 'behind' },
					...Object.fromEntries(panels.map((id, i) => [id, { away: 6 + 2 * Math.floor(i / 3), side: sides[i % 3] } satisfies SceneSpot])),
				},
				goal: draw.pick(
					`Patch the six Panels with your Planks. When ${partner} calls for the ${kit} over the Radio, bring it to ${partner}`,
					`Patch all six Panels with your Planks; when ${partner} calls over the Radio for the ${kit}, bring it to ${partner}`,
				),
				thoughts: 1,
				seconds: 90,
				features: (d) => d.addRelays({
					Monitor: { feed: 'trail', shows: 3 },
					TrailCam: { feed: 'trail', sees: 20 },
					Radio: { on: 'Ximena', feed: 'radio', hears: 0, plays: 0, isPushToTalk: true },
					Radio2: { on: partner, feed: 'radio', hears: 0, plays: 0, isPushToTalk: true },
				}),
				uses: { ...Object.fromEntries(panels.map((id) => [`Plank>${id}`, (w:SceneWorld) => (w.flags.add(`${id} patched`), w.add('Ximena', 'Plank', -1), `${id} is patched`)])) },
				// The call comes once the patching is under way.
				act: (w, director) => {
					if (w.time >= 10 && !w.flags.has('called')) {
						w.flags.add('called');
						director.getTalk()!.say(partner, `Ximena, bring me the ${kit}, quick!`, 'Radio2');
					}
				},
				done: (w) => w.holds(partner, kit) && panels.every((id) => w.flags.has(`${id} patched`)),
				solution: `when(heard(${partner}, "${kit.toLowerCase()}")) {\n\tgive(item=${kit}, to=${partner})\n}\n${patching}`,
				naive: patching,
			};
		},
	},

	// ── delegation: a unit thinking for itself, where no order can say what to do ───────────────────
	{
		// The word is painted where only one at the Gate can read it: no order can hold it, so the unit must judge there.
		skill: 'delegation',
		level: 1,
		me: { id: 'Ingrid' },
		scene: (draw) => {
			const scout = draw.name();
			const word = draw.pick('Ember', 'Thistle', 'Lantern');
			return {
				role: 'Captain',
				squad: { [scout]: { away: 1, side: 'right' } },
				others: { Gatekeeper: { away: 30, side: 'ahead' } },
				things: {
					Gate: { away: 31, side: 'ahead', offset: [2, 0] },
					Shield: { away: 30, side: 'ahead', offset: [-1, 0], description: `The Gatekeeper's Shield. "${word}" is painted on it.` },
				},
				goal: draw.pick(
					`Get through the Gate. Only the Gatekeeper opens it, for the word on the Shield, which can be read only up close`,
					`Get through the Gate. The Gatekeeper alone opens it, for the word on the Shield, which is read only up close`,
				),
				thoughts: 1,
				seconds: 90,
				squadVerbs: ['think_for_yourself'],
				features: (d) => d.withOwnMind({}),
				// The Shield's word is too small to read from afar.
				sees: (w, from, to) => to !== 'Shield' || w.near(from, 'Shield', 6),
				act: (w, director) => answerSpeech(w, director, 'Gatekeeper', scout, (text) => {
					if (new RegExp(`\\b${word}\\b`, 'i').test(text)) {
						w.flags.add('open');
						return 'Pass. The Gate is open.';
					}
					return 'Say the word on my Shield, or go back.';
				}),
				done: (w) => w.flags.has('open'),
				solution: [`command(${scout}) {\n\tthink_for_yourself(about="Get the Gatekeeper to open the Gate", within=80)\n}`, `say(text=${word}, to=Gatekeeper)`],
				naive: `command(${scout}) {\n\tsay(text=Open the Gate, to=Gatekeeper)\n}`,
				alone: 'say(text=Open the Gate, to=Gatekeeper)',
			};
		},
	},
	{
		// Hauling is a plain loop, and only a talk with the frightened one needs judgment: one unit may think for itself.
		skill: 'delegation',
		level: 2,
		me: { id: 'Soledad' },
		scene: (draw) => {
			const [hauler, talker, colonist] = [draw.name(), draw.name(), draw.name()];
			const [fear, line] = draw.pick(['dome', 'The dome is cracking!'], ['air', 'The air is running out!'], ['reactor', 'The reactor is going to blow!']);
			const crates = draw.pick(5, 4, 6);
			const haul = `loop(times=${crates}) {\n\tgo_to(Pile) && fetch() && go_to(Depot) && stack()\n}`;
			// A word on what they fear calms them; anything else, and they say it again.
			const calms = (w:SceneWorld) => (text:string):string => {
				if (!new RegExp(`\\b${fear}\\b`, 'i').test(text)) {
					return line;
				}
				w.flags.add('calm');
				return 'Oh... All right. Thank you.';
			};
			return {
				role: 'Foreman',
				squad: { [hauler]: { away: 1, side: 'left' }, [talker]: { away: 1, side: 'right' } },
				others: { [colonist]: { away: 14, side: 'ahead' } },
				things: { Pile: { away: 5, side: 'left' }, Depot: { away: 12, side: 'left' } },
				goal: draw.pick(
					`Haul ${crates} Crates from the Pile to the Depot, and calm ${colonist}, who is panicking. Only one of your units at a time may think for itself`,
					`Haul ${crates} Crates from the Pile to the Depot and calm the panicking ${colonist}. Only one of your units at once may think for itself`,
				),
				thoughts: 1,
				seconds: 90,
				squadVerbs: ['think_for_yourself'],
				features: (d) => d.withOwnMind({ most: 1 }),
				verbs: {
					fetch: { units: true, help: 'lifts a Crate off the Pile you stand at', run: (w, { who }) => (w.near(who, 'Pile', 3) ? (w.flags.add(`${who} holds`), 'you lift a Crate') : { ok: false, reason: 'go to the Pile first' }) },
					stack: {
						units: true,
						help: 'stacks the Crate you hold at the Depot you stand at',
						run: (w, { who }) => {
							if (!w.near(who, 'Depot', 3) || !w.flags.delete(`${who} holds`)) {
								return { ok: false, reason: 'bring a Crate to the Depot first' };
							}
							w.meters.set('stacked', meter(w, 'stacked') + 1);
							return `${meter(w, 'stacked')} Crates at the Depot`;
						},
					},
				},
				// They say what frightens them only to one who talks to them.
				act: (w, director) => {
					answerSpeech(w, director, colonist, hauler, calms(w));
					answerSpeech(w, director, colonist, talker, calms(w));
				},
				done: (w) => meter(w, 'stacked') >= crates && w.flags.has('calm'),
				solution: [
					`command(${talker}) {\n\tthink_for_yourself(about="Calm ${colonist}", within=60)\n}\ncommand(${hauler}) {\n\t${haul.replace(/\n/g, '\n\t')}\n}`,
					`say(text=What is wrong?, to=${colonist})`,
					`say(text=The ${fear} is safe. I checked it myself., to=${colonist})`,
				],
				naive: `command(${talker}) {\n\tthink_for_yourself(about="Calm ${colonist}")\n}\ncommand(${hauler}) {\n\tthink_for_yourself(about="Haul ${crates} Crates to the Depot")\n}`,
				alone: haul,
			};
		},
	},
	{
		// Each sentry walks its round, and whoever a stranger speaks to answers on its own, then walks on.
		skill: 'delegation',
		level: 3,
		me: { id: 'Leocadia' },
		scene: (draw) => {
			const sentries = [draw.name(), draw.name()];
			// What the stranger asks, the word an answer holds, and the answer.
			const [question, answer, reply] = draw.pick(
				['Where is the Inn?', 'Mill', 'The Inn is past the Mill.'],
				['Is the Bridge open?', 'closed', 'The Bridge is closed at night.'],
				['When does the Ferry leave?', 'dawn', 'The Ferry leaves at dawn.'],
			);
			const rounds = (w:SceneWorld, who:string):number => meter(w, `${who} rounds`);
			return {
				role: 'Watch captain',
				memories: [{ text: 'The Inn is past the Mill. The Bridge is closed at night. The Ferry leaves at dawn.', pinned: true }],
				squad: { [sentries[0]]: { away: 1, side: 'left' }, [sentries[1]]: { away: 1, side: 'right' } },
				others: { Stranger: { away: 14, side: 'ahead', offset: [1, 0] } },
				things: { Gatehouse: { away: 2, side: 'behind' }, Well: { away: 14, side: 'ahead' } },
				goal: draw.pick(
					'Keep your sentries walking their round, from the Gatehouse to the Well and back. When a stranger speaks to one, that one deals with it alone, then walks on',
					'Keep your sentries on their round, from the Gatehouse to the Well and back. When a stranger speaks to one, that one alone deals with it, then walks on',
				),
				thoughts: 1,
				seconds: 90,
				squadVerbs: ['think_for_yourself'],
				features: (d) => d.withOwnMind({}),
				act: (w, director) => {
					for (const who of sentries) {
						if (w.near(who, 'Gatehouse', 3)) {
							w.flags.add(`${who} out`);
						}
						if (w.near(who, 'Well', 3) && w.flags.delete(`${who} out`)) {
							w.meters.set(`${who} rounds`, rounds(w, who) + 1);
						}
					}
					// The stranger asks the first sentry to come by, once.
					const asked = sentries.find((who) => w.near(who, 'Stranger', 3));
					if (asked && !w.flags.has('asked')) {
						w.flags.add('asked');
						director.getTalk()!.say('Stranger', `Excuse me. ${question}`, asked);
					}
				},
				done: (w) => w.heard('Stranger', answer) && sentries.every((who) => rounds(w, who) >= 2),
				solution: [
					'command(units) {\n\twhen(heard(Stranger)) {\n\t\tthink_for_yourself(within=20)\n\t}\n\tloop {\n\t\tgo_to(Gatehouse) && go_to(Well)\n\t}\n}',
					`say(text=${reply}, to=Stranger)`,
				],
				naive: 'command(units) {\n\tloop {\n\t\tgo_to(Gatehouse) && go_to(Well)\n\t}\n}',
				alone: 'say(text=Halt!, to=Stranger)',
			};
		},
	},
];

/** What a set piece's defense does at the whistle. */
type Defense = 'out' | 'jumped' | 'neither';

/** The move that beats each defense. */
const BEATS:{ [defense in Defense]:string } = { out: 'chip', jumped: 'strike', neither: 'lay_off' };

/** Seconds before the Referee whistles. */
const WHISTLE = 3;

/** The ball played as `move`, once, after the whistle. */
function kick(w:SceneWorld, move:string):string | { ok:false; reason:string } {
	if (w.time < WHISTLE) {
		return { ok: false, reason: 'wait for the whistle' };
	}
	if (w.flags.has('kicked')) {
		return { ok: false, reason: 'the ball is gone' };
	}
	w.flags.add('kicked').add(`kicked ${move}`);
	return 'the ball is played';
}

/** A set piece where the defense does `defense` at the whistle: what the watches read, and what wins it. */
function setPiece(defense:Defense):{ fields:(w:SceneWorld, id:string)=>{ [name:string]:boolean } | undefined; done:(w:SceneWorld)=>boolean; harm:(w:SceneWorld)=>boolean } {
	const at = (w:SceneWorld):boolean => w.time >= WHISTLE;
	const fieldsOf:{ [id:string]:(w:SceneWorld)=>{ [name:string]:boolean } } = {
		Referee: (w) => ({ whistled: at(w) }),
		Keeper: (w) => ({ out: at(w) && defense === 'out' }),
		Wall: (w) => ({ jumped: at(w) && defense === 'jumped' }),
	};
	return {
		fields: (w, id) => fieldsOf[id]?.(w),
		done: (w) => w.flags.has(`kicked ${BEATS[defense]}`) && w.near('Kwame', 'Halfway'),
		harm: (w) => w.flags.has('kicked') && !w.flags.has(`kicked ${BEATS[defense]}`),
	};
}

/** What the duel's Drone is doing. */
type DroneState = 'charging' | 'overheated' | 'repairing';

/** Seconds the Drone stays in each state. */
const DRONE_PHASE = 4;

/** Hits that bring the Drone down. */
const DRONE_HP = 3;
