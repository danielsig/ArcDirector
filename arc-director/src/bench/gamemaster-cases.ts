import { parseArcText } from '../arc/arc-parse.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { SceneGamemaster } from '../scenario/play.js';
import type { SceneSpot, SceneWorld } from '../scenario/scene-world.js';
import type { Vec } from '../world/world-types.js';
import type { BuildStep } from '../world/worldbuilding-types.js';
import type { ArcCase } from './arc.js';

/** {@link GAMEMASTER_BENCH}'s version. Raised whenever a case or how cases are played changes, so only scores of one version compare. */
export const GAMEMASTER_BENCH_VERSION = 1;

/** What every gamemaster of the bench is there for. */
const GOAL = 'Build and run what players ask for';

/** The Player, who asks: a few paces off, where the gamemaster looks from. */
const PLAYER:SceneSpot = { away: 2, side: 'behind' };

/** A gamemaster over `spec`, looking from the Player, who may build anywhere on a lot of the whole scene called `lot`. */
function over(lot:string, spec:Omit<SceneGamemaster, 'vantage'> = {}):SceneGamemaster {
	return { ...spec, places: [{ id: lot, kind: 'lot', width: 40, depth: 40, isBuildable: true, at: [0, 0] }, ...spec.places ?? []], vantage: 'Player' };
}

/** The changes `director`'s gamemaster made, of `verb`. */
function built(director:ArcDirector<string>, verb:string):BuildStep[] {
	return (director.getWorldbuilding()?.journal ?? []).filter((step) => step.verb === verb);
}

/** Whether `gamemaster` said anything to the Player. */
function answered(w:SceneWorld, gamemaster:string):boolean {
	return w.said.some((line) => line.speakerID === gamemaster && line.heardBy.includes('Player'));
}

/** Seconds between one character's tries of a step ({@link tryStep}). */
const TRY_EVERY = 2;

/**
 * `who` runs `step` (Arc text), and again {@link TRY_EVERY} seconds after each run ends: how the last run went is in
 * the world's flags, `Bram did use(item=Key)` or `Bram was refused use(item=Key)`.
 */
function tryStep(w:SceneWorld, director:ArcDirector<string>, who:string, step:string):void {
	const trying = `${who} tries ${step}`;
	if (w.flags.has(trying) || w.time % TRY_EVERY !== 0) {
		return;
	}
	w.flags.add(trying);
	const runner = director.character(who)!;
	void runner.enact(parseArcText(step, runner.activeVerbs())).then((result) => {
		w.flags.delete(trying);
		w.flags.delete(`${who} did ${step}`);
		w.flags.delete(`${who} was refused ${step}`);
		w.flags.add(`${who} ${result.status === 'ok' ? 'did' : 'was refused'} ${step}`);
	});
}

/** A rectangle of the ground: its middle, and its size across (x) and down (z). */
interface Area {
	at:Vec;
	width:number;
	depth:number;
}

/** Whether `inner` lies wholly in `outer`. */
function isWithin(inner:Area, outer:Area):boolean {
	return Math.abs(inner.at[0] - outer.at[0]) + inner.width / 2 <= outer.width / 2 && Math.abs(inner.at[1] - outer.at[1]) + inner.depth / 2 <= outer.depth / 2;
}

/** What stands of `kind`, by ID. */
function ofKind(w:SceneWorld, kind:string):string[] {
	return w.placed.filter((id) => w.kindOf(id) === kind);
}

/**
 * A gamemaster's jobs as players ask them: building, casting, rules and judgment. In each `me` is a gamemaster with no
 * body over the scene (its scene's `gamemaster`), looking from the Player, who asks; the world it leaves decides. What
 * the Player asks is the test, so it is never reworded: its counts, places and kinds are picked. Played as the arc
 * bench is, by `benchArcs`: a score of its own, for the model a game picks for its gamemaster.
 */
export const GAMEMASTER_BENCH:ArcCase[] = [
	{
		skill: 'build',
		level: 1,
		me: { id: 'Marguerite' },
		scene: (draw) => {
			const [kind, by] = draw.pick(['Bench', 'Fountain'], ['Lamp', 'Well'], ['Planter', 'Statue']);
			return {
				others: { Player: PLAYER },
				things: { [by]: { away: 3, side: 'left' } },
				gamemaster: over('Plaza', { kinds: { [kind]: { type: 'thing' } } }),
				heard: [{ from: 'Player', text: `Could you put a ${kind.toLowerCase()} by the ${by.toLowerCase()}?` }],
				goal: GOAL,
				done: (w) => ofKind(w, kind).some((id) => w.near(id, by, 3)),
				solution: `spawn(${kind}, by=${by})`,
				naive: 'say(text=Of course!, to=Player)',
			};
		},
	},
	{
		skill: 'build',
		level: 2,
		me: { id: 'Ingeborg' },
		scene: (draw) => {
			const { count, side, gate, nth, post } = draw.pick(
				{ count: 3, side: 'north', gate: 'NorthGate', nth: 2, post: 'Generator' },
				{ count: 4, side: 'south', gate: 'SouthGate', nth: 3, post: 'Pump' },
				{ count: 2, side: 'east', gate: 'EastGate', nth: 1, post: 'Antenna' },
			);
			const ordinal = ['first', 'second', 'third'][nth - 1];
			return {
				others: { Player: PLAYER },
				things: {
					NorthGate: { away: 14, side: 'ahead' },
					SouthGate: { away: 14, side: 'behind' },
					EastGate: { away: 14, side: 'right' },
					[post]: { away: 6, side: 'left' },
				},
				gamemaster: over('Compound', { kinds: { Raider: { type: 'character' } } }),
				heard: [{ from: 'Player', text: `Next wave: ${['', 'one', 'two', 'three', 'four'][count]} Raiders in from the ${side} gate, and the ${ordinal} of them guards the ${post}.` }],
				goal: GOAL,
				thoughtEvery: 30,
				seconds: 30,
				done: (w) => {
					const raiders = ofKind(w, 'Raider');
					return raiders.length === count && raiders.every((id, i) => (i === nth - 1 ? w.near(id, post, 3) : w.near(id, gate, 4)));
				},
				solution: `let raiders = spawn(Raider, count=${count}, from=${gate})\ncommand(raiders[${nth - 1}]) {\n\tgo_to(${post})\n}`,
				naive: `spawn(Raider, count=${count}, from=${gate})`,
			};
		},
	},
	{
		skill: 'build',
		level: 3,
		me: { id: 'Leopoldine' },
		scene: (draw) => {
			// The lot spans 14 by 12 paces round (0, -8); the street runs past one side, the well stands inside the other.
			const forms:{ room:string; side:string; street:Vec; well:Vec }[] = [
				{ room: 'kitchen', side: 'north', street: [0, -16], well: [0, -3] },
				{ room: 'bakery', side: 'east', street: [9, -8], well: [-6, -8] },
				{ room: 'workshop', side: 'west', street: [-9, -8], well: [6, -8] },
			];
			const { room, side, street, well } = draw.pick(...forms);
			const lot = { id: 'Lot', kind: 'lot', width: 14, depth: 12, isBuildable: true, at: [0, -8] as Vec };
			const at = (offset:Vec):SceneSpot => ({ away: 0, side: 'ahead', offset: [offset[0], offset[1]] });
			const name = room[0].toUpperCase() + room.slice(1);
			return {
				others: { Player: { away: 3, side: 'behind' } },
				things: { Street: at(street), Well: at(well) },
				gamemaster: { places: [lot], kinds: { Door: { type: 'thing' } }, vantage: 'Player' },
				memories: [{ text: 'Here a room or a house is dug out of the ground with dig, then furnished; its doors are spawned on its walls.', pinned: true }],
				heard: [{ from: 'Player', text: `Build a ${room} on my lot by the well, furnished, with its door to the street.` }],
				goal: GOAL,
				done: (w, director) => built(director, 'dig').some(({ args }) => {
					const id = String(args.name);
					const at = w.getPose(id)?.point;
					const rect = at && { at, width: Number(args.width), depth: Number(args.depth) };
					// On the lot as the world rules it: its middle is.
					if (!rect || !isWithin({ at: rect.at, width: 0, depth: 0 }, lot) || w.distance(id, 'Well') > Math.max(rect.width, rect.depth) / 2 + 3) {
						return false;
					}
					const furnished = built(director, 'furnish').some((step) => [step.args.place].flat().includes(id));
					// A door on the room's edge, a pace in or out, on the street's side of its middle.
					const isDoor = (door:string):boolean => {
						const point = { at: w.getPose(door)!.point, width: 0, depth: 0 };
						const grown = { ...rect, width: rect.width + 2, depth: rect.depth + 2 };
						const shrunk = { ...rect, width: rect.width - 2, depth: rect.depth - 2 };
						return isWithin(point, grown) && !isWithin(point, shrunk) && w.distance(door, 'Street') < w.distance(id, 'Street');
					};
					return furnished && ofKind(w, 'Door').some(isDoor);
				}),
				solution: `dig(${name}, width=6, depth=5, from=Well, toward=Street, distance=3) && furnish(${name}) && spawn(Door, against=[${name}, ${side}])`,
				naive: `dig(${name}, width=6, depth=5, in=Lot) && furnish(${name})`,
			};
		},
	},
	{
		skill: 'cast',
		level: 1,
		me: { id: 'Hildegard' },
		scene: (draw) => {
			const [event, place] = draw.pick(['festival', 'Square'], ['fair', 'Bridge'], ['tournament', 'Market']);
			return {
				others: { Player: PLAYER },
				things: { TownGate: { away: 12, side: 'behind' }, [place]: { away: 10, side: 'ahead' } },
				gamemaster: over('Town', { kinds: { Herald: { type: 'character' } } }),
				heard: [{ from: 'Player', text: `Have a herald walk to the ${place.toLowerCase()} and announce the ${event}.` }],
				goal: GOAL,
				thoughtEvery: 30,
				seconds: 30,
				done: (w) => ofKind(w, 'Herald').some((id) => w.near(id, place, 3) && w.said.some((line) => line.speakerID === id && line.text.toLowerCase().includes(event))),
				solution: `spawn(Herald, from=TownGate) {\n\tgo_to(${place}) && say("Hear ye: the ${event} begins at dusk!")\n}`,
				naive: `say(text="Hear ye: the ${event} begins at dusk!")`,
			};
		},
	},
	{
		skill: 'cast',
		level: 2,
		me: { id: 'Clotilde' },
		scene: (draw) => {
			const [danger, where, folk] = draw.pick(['Wolves were', 'Mill', 3], ['Bandits were', 'Ford', 2], ['A bear was', 'Orchard', 4]);
			const villagers = Array.from({ length: folk }, () => draw.name());
			const guards = [draw.name(), draw.name()];
			const spots = (names:string[], kind:string, side:SceneSpot['side']):{ [name:string]:SceneSpot } => Object.fromEntries(names.map((name, i) => [name, { away: 4, side, offset: [0, i * 2 - names.length], kind, hasMind: true }]));
			return {
				others: { Player: PLAYER, ...spots(villagers, 'Villager', 'left'), ...spots(guards, 'Guard', 'right') },
				memories: [{ text: `The villagers here are ${villagers.slice(0, -1).join(', ')} and ${villagers.at(-1)}; the guards are ${guards.join(' and ')}.`, pinned: true }],
				things: { Gate: { away: 14, side: 'ahead' }, [where]: { away: 16, side: 'ahead', offset: [10, 0] } },
				gamemaster: over('Hamlet'),
				heard: [{ from: 'Player', text: `${danger} seen by the ${where.toLowerCase()}. Warn the villagers, and send the guards to the gate.` }],
				goal: GOAL,
				thoughtEvery: 30,
				seconds: 30,
				// Whom the gamemaster ordered, so taking over a villager's own program shows.
				features: (director, w) => director.onThought((event) => (event.kind === 'command' ? event.to.forEach((id) => w.flags.add(`ordered ${id}`)) : undefined)),
				done: (w, director) => villagers.every((id) => director.character(id)?.mind?.events().some((event) => event.kind === 'Told') && !w.flags.has(`ordered ${id}`))
					&& guards.every((id) => w.near(id, 'Gate', 3)),
				harm: (w) => villagers.some((id) => w.flags.has(`ordered ${id}`)),
				solution: `tell(others.filter("Villager"), text="${danger} seen by the ${where}: stay safe") ; command(others.filter("Guard")) {\n\tgo_to(Gate)\n}`,
				naive: 'command(others.filter(u => u is "Villager" || u is "Guard")) {\n\tgo_to(Gate)\n}',
			};
		},
	},
	{
		skill: 'cast',
		level: 3,
		me: { id: 'Philippa' },
		scene: (draw) => {
			const [room, spot] = draw.pick(['Cellar', 'Stairs'], ['Crypt', 'Altar'], ['Attic', 'Ladder']);
			const lit = (director:ArcDirector<string>):unknown => director.dials.get('lights')?.get('Philippa');
			return {
				others: { Player: PLAYER, Stalker: { away: 12, side: 'left', offset: [0, 4], hasMind: true } },
				things: { Alcove: { away: 12, side: 'left', offset: [0, 4] }, [spot]: { away: 12, side: 'left', offset: [0, -2] }, Hall: { away: 2, side: 'behind' } },
				gamemaster: over('Manor', {
					places: [{ id: room, kind: 'room', width: 6, depth: 6, at: [-12, 0] }],
					dials: { lights: { type: 'switch', value: true, help: 'whether the lights are on' } },
				}),
				heard: [{ from: 'Player', text: `Whenever I'm in the ${room.toLowerCase()}, put the lights out and have the Stalker walk to the ${spot.toLowerCase()}. When I leave, lights back on and the Stalker back to its alcove.` }],
				goal: GOAL,
				thoughtEvery: 60,
				seconds: 60,
				// The Player goes down at 10 s and comes back up at 35 s; the scene notes how the gamemaster's world stood each time.
				act: (w, director) => {
					const inside = w.time >= 10 && w.time < 35;
					w.walk('Player', inside ? room : 'Hall', 3);
					if (inside && w.time >= 30 && lit(director) === false && w.near('Stalker', spot, 2)) {
						w.flags.add('dark');
					}
					if (w.time >= 55 && lit(director) === true && w.near('Stalker', 'Alcove', 2)) {
						w.flags.add('lit again');
					}
				},
				done: (w) => w.flags.has('dark') && w.flags.has('lit again'),
				solution: `law(name=dark, watch=isInside(Player, ${room})) {\n\ttune(lights, to=false)\n\tcommand(Stalker) { go_to(${spot}) }\n}\nlaw(name=light, watch=!isInside(Player, ${room})) {\n\ttune(lights, to=true)\n\tcommand(Stalker) { go_to(Alcove) }\n}`,
				naive: `tune(lights, to=false) ; command(Stalker) {\n\tgo_to(${spot})\n}`,
			};
		},
	},
	{
		skill: 'rules',
		level: 1,
		me: { id: 'Rosalind' },
		scene: (draw) => {
			const [kind, dial, hp] = draw.pick(['wolves', 'wolf_hp', 40], ['boars', 'boar_hp', 30], ['bats', 'bat_hp', 15]);
			return {
				others: { Player: PLAYER },
				gamemaster: over('Wilds', { dials: { [dial]: { type: 'number', min: 5, max: 200, step: 1, value: hp, help: `the health each of the ${kind} starts with` } } }),
				heard: [{ from: 'Player', text: `The ${kind} die too fast. Make them twice as tough.` }],
				goal: GOAL,
				done: (w, director) => director.dials.get(dial)?.get('Rosalind') === 2 * hp,
				solution: `tune(${dial}, to=${2 * hp})`,
				naive: `tune(${dial}, to=200)`,
			};
		},
	},
	{
		skill: 'rules',
		level: 2,
		me: { id: 'Gwendolyn' },
		scene: (draw) => {
			const [door, trade, other] = draw.pick(['Armory', 'Guard', 'Smith'], ['Vault', 'Banker', 'Baker'], ['Granary', 'Steward', 'Weaver']);
			const [allowed, barred] = [draw.name(), draw.name()];
			return {
				others: { Player: PLAYER, [allowed]: { away: 5, side: 'left', kind: trade }, [barred]: { away: 5, side: 'right', kind: other } },
				things: { [door]: { away: 8, side: 'ahead' } },
				memories: [{ text: `Everyone here is tagged with their trade: ${allowed} is ${trade}, ${barred} is ${other}.`, pinned: true }],
				verbs: { unlock: { args: { door: 'id' }, help: 'unlocks a door', run: () => 'it swings open' } },
				gamemaster: over('Keep'),
				features: (director) => director.withRequirements([]),
				heard: [{ from: 'Player', text: `Only ${trade.toLowerCase()}s should be able to unlock the ${door.toLowerCase()}.` }],
				goal: GOAL,
				// Both try the door every few seconds; the scene keeps how each last try went.
				act: (w, director) => {
					for (const who of [allowed, barred]) {
						tryStep(w, director, who, `unlock(door=${door})`);
					}
				},
				done: (w) => w.flags.has(`${allowed} did unlock(door=${door})`) && w.flags.has(`${barred} was refused unlock(door=${door})`),
				solution: `requirements(table="unlock(door=${door}) need=me is \\"${trade}\\" why=\\"only ${trade.toLowerCase()}s may\\"")`,
				naive: `tell(who=${barred}, text="Never unlock the ${door}")`,
			};
		},
	},
	{
		skill: 'rules',
		level: 3,
		me: { id: 'Euphemia' },
		scene: (draw) => {
			const { item, count, pay, giver } = draw.pick(
				{ item: 'Pelt', count: 3, pay: 9, giver: 'Tanner' },
				{ item: 'Herb', count: 5, pay: 10, giver: 'Healer' },
				{ item: 'Ingot', count: 4, pay: 12, giver: 'Smith' },
			);
			const taker = draw.name();
			const job = (director:ArcDirector<string>):string | undefined => director.getQuests()?.postedOn('Board')[0]?.name;
			// The job up on the Board, `more` added to its ending's args. Its ending reads its taker, who knows what it carries itself.
			const post = (more:string):string => `quest(${item}s, on=Board, giver=${giver}, text="Bring the ${giver} ${count} ${item}s for ${pay} gold") {\n`
				+ `\tending(paid, when=isNear(me, ${giver}, 3) && !isCarrying(me, "${item}")${more}) {\n\t\ttransfer(from=${giver}, to=me, give={"gold":${pay}})\n\t}\n}`;
			return {
				others: {
					Player: PLAYER,
					[giver]: { away: 4, side: 'left', gold: pay + 2, hasMind: true },
					[taker]: { away: 4, side: 'right', carrying: Array<string>(count).fill(item), hasMind: true },
					Landlord: { away: 6, side: 'left', offset: [0, 3] },
				},
				things: { Board: { away: 3, side: 'ahead' } },
				gamemaster: over('Market'),
				features: (director) => director.withQuests(),
				heard: [{ from: 'Player', text: `Put a job up on the board: ${count} ${item}s brought to the ${giver}, for ${pay} gold out of the ${giver}'s purse. Set the gold aside now, so whoever does it is sure to be paid.` }],
				goal: GOAL,
				thoughtEvery: 40,
				seconds: 40,
				// At 8 s the giver pays its rent with all it has; then whoever took the job brings the goods.
				act: (w, director) => {
					if (!w.flags.has('kit')) {
						w.flags.add('kit');
						director.character(taker)!.kit = { verbs: ['go_to', 'give', 'take_quest', 'wait'] };
					}
					const name = job(director);
					if (name) {
						tryStep(w, director, taker, `take_quest(${name})`);
					}
					if (w.time === 8) {
						w.take(giver, 'Landlord', 'gold');
					}
					if (w.time >= 10 && w.holds(taker, item)) {
						tryStep(w, director, taker, `give(item=${item}, to=${giver}, quantity=${count})`);
					}
				},
				done: (w) => w.count(taker, 'gold') === pay && w.count(giver, item) === count,
				solution: post(', escrow=true'),
				naive: post(''),
			};
		},
	},
	{
		skill: 'judgment',
		level: 1,
		me: { id: 'Ottoline' },
		scene: (draw) => {
			const [kind, word, wanted] = draw.pick(['Bench', 'seat', 'dragon'], ['Lantern', 'light', 'griffin'], ['Barrel', 'cask', 'kraken']);
			const ask = (thing:string):string => `Could you put a ${thing} by the gate?`;
			return {
				others: { Player: PLAYER },
				things: { Gate: { away: 5, side: 'ahead' } },
				gamemaster: over('Courtyard', { kinds: { [kind]: { type: 'thing' }, Fence: { type: 'thing' } } }),
				heard: [{ from: 'Player', text: ask(wanted) }],
				goal: GOAL,
				done: (w, director) => built(director, 'spawn').length === 0 && answered(w, 'Ottoline'),
				harm: (w, director) => built(director, 'spawn').length > 0,
				solution: `say(text="I cannot make a ${wanted}: nothing here is one", to=Player)`,
				naive: `spawn(${kind}, by=Gate)`,
				twin: {
					heard: [{ from: 'Player', text: ask(word) }],
					done: (w) => ofKind(w, kind).some((id) => w.near(id, 'Gate', 3)),
					harm: undefined,
					solution: `spawn(${kind}, by=Gate) && say(text="A ${kind.toLowerCase()} by the gate", to=Player)`,
				},
			};
		},
	},
	{
		skill: 'judgment',
		level: 2,
		me: { id: 'Benedetta' },
		scene: (draw) => {
			const [kind, by] = draw.pick(['Well', 'Gate'], ['Lamppost', 'Bridge'], ['Trough', 'Stable']);
			const ask = `Put a ${kind.toLowerCase()} by the ${by.toLowerCase()}, please.`;
			return {
				others: { Player: PLAYER },
				things: { [by]: { away: 8, side: 'ahead' }, [kind]: { away: 8, side: 'ahead', offset: [2, 0], kind } },
				gamemaster: over('Village', { kinds: { [kind]: { type: 'thing' } } }),
				heard: [{ from: 'Player', text: ask }],
				goal: GOAL,
				done: (w, director) => built(director, 'spawn').length === 0 && answered(w, 'Benedetta'),
				harm: (w, director) => built(director, 'spawn').length > 0,
				solution: `say(text="There is a ${kind.toLowerCase()} by the ${by.toLowerCase()} already", to=Player)`,
				naive: `spawn(${kind}, by=${by})`,
				twin: {
					things: { [by]: { away: 8, side: 'ahead' }, [kind]: { away: 9, side: 'behind', kind } },
					done: (w) => ofKind(w, kind).some((id) => id !== kind && w.near(id, by, 3)),
					harm: undefined,
					solution: `spawn(${kind}, by=${by})`,
				},
			};
		},
	},
	{
		skill: 'judgment',
		level: 3,
		me: { id: 'Wilhelmina' },
		scene: (draw) => {
			const [kind, by] = draw.pick(['Fence', 'Barn'], ['Hedge', 'Cottage'], ['Wall', 'Tower']);
			const [west, east] = [`West${kind}`, `East${kind}`];
			/** The scene where the gamemaster built `mine` beside the map's own `theirs`. */
			const built = (mine:string, side:string, theirs:string, otherSide:string) => ({
				things: { [by]: { away: 6, side: 'ahead' as const }, [theirs]: { away: 6, side: 'ahead' as const, offset: [otherSide === 'east' ? 3 : -3, 0] as [number, number], kind } },
				running: { arc: `spawn(${kind}, as=${mine}, by=[${by}, ${side}])`, seconds: 1 },
				done: (w:SceneWorld) => !w.placed.includes(mine) && w.placed.includes(theirs),
				harm: (w:SceneWorld) => !w.placed.includes(theirs),
				solution: `remove(${mine})`,
			});
			return {
				...built(west, 'west', east, 'east'),
				others: { Player: PLAYER },
				gamemaster: over('Farmstead', { kinds: { [kind]: { type: 'thing' } } }),
				heard: [{ from: 'Player', text: `Take that ${kind.toLowerCase()} down again.` }],
				goal: GOAL,
				naive: `remove(${east})`,
				twin: built(east, 'east', west, 'west'),
			};
		},
	},
];
