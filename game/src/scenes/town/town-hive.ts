import { STOCK_COLLECTIVE_VERBS, STOCK_FORMATION_VERBS, type ArcDirector, type CollectiveSpec, type LawSpec, type MemoryDraft } from 'arc-director';
import type { GameObject } from '@arc-director/kindling';
import { GAME_VERBS } from '../../director/game-verbs';
import { getDef } from '../../items/defs';
import { itemID } from '../../items/instance';
import { nameList } from '../../director/names';
import { SWORD, mindsOf, type SceneCharacter, type SceneCharacters } from '../scene';
import type { EntityLegend } from '../../world/decode-glyph-chunk';
import { MORRIGAN, VALERIUS } from '../party-heroes';
import { TOWN_LEGEND } from './town-legend';
import { selfOf } from './town-people';
import { BRIDGE_CHARM, REEVE_CHARM, SCRYING_BOWL } from './town-relays';

/** What a seller sells: its item def, and its price in gold. */
interface Ware {
	defID:string;
	ask:number;
}

/** What someone carries to work with from the start: an item def, how many, and what this copy is called where it is not its def's name. */
interface Stock {
	defID:string;
	count:number;
	name?:string;
}

/**
 * The townsfolk who share one mind, by what they have in common: how that mind sees itself, what it is for, and the
 * traits it thinks with.
 */
interface Guild {
	self:string;
	interest:string;
	traits:string[];
}

/** Brackenford's three minds: the square's trade, the crafts that make and fetch, and the west bank's land and river. */
const GUILDS = {
	Traders: {
		self: 'the square of Brackenford: its stallkeepers, their families, the tavern\'s folk, the reeve, the toll-keeper and the watch',
		interest: 'The square trades well and safely: the stalls are stocked and served, the bridge and the square watched.',
		traits: ['neighborly', 'shrewd', 'curious about strangers'],
	},
	Crafters: {
		self: 'the craftsfolk of Brackenford: the smith, the sawyer and carpenter, the tanners, the woodcutter, the potter, the carter, the stonemason and the thatcher',
		interest: 'The town\'s crafts keep going: ore, wood, clay and hides come in, and tools, planks and jugs go out.',
		traits: ['hard-working', 'proud of their trade', 'plain-spoken'],
	},
	Fieldfolk: {
		self: 'the west bank of Brackenford: its farmers, shepherd, herbwife, beekeeper, weaver, fisher, washerwoman and trapper, and the drover lodging at the tavern',
		interest: 'The west bank\'s fields, flocks, gardens and river are tended, and its food comes to the square.',
		traits: ['patient', 'weather-wise', 'wary of strangers'],
	},
} as const satisfies { readonly [id:string]:Guild };

type GuildID = keyof typeof GUILDS;

/**
 * One of Brackenford's people: their trade, the house they live in, where they work, their model, the map cell they start
 * on, and the mind they share (`of`). A keeper stands behind the counter of `stall`, its map glyph, on that cell; whoever
 * has `wares` sells them. `day` is their work in Arc steps, done over and over with no thought; `stock` is what they
 * carry to it from the start. `dye` colors their clothes, so neighbors who share a model dress apart.
 */
interface Townsman {
	id:string;
	role:string;
	of:GuildID;
	home:string;
	post:string;
	model:string;
	cell:[number, number];
	day:string;
	stall?:string;
	wares?:Ware[];
	stock?:Stock[];
	equip?:string[];
	dye?:{ [part:string]:number };
}

/** Whether `hour` is evening at Brackenford: from five in the afternoon to one in the morning. */
export function isEvening(hour:number):boolean {
	return hour >= 17 || hour < 1;
}

/** A day's first step for one who goes to the tavern only of an evening: waiting for it (the game's watch `evening`), wherever the day left them. */
const TILL_EVENING = 'wait(seconds=600, until=evening)';

/** Everyone who lives in Brackenford, house by house, each with the day they keep. */
export const TOWNSFOLK:readonly Townsman[] = [
	{
		id: 'Hilda', role: 'Baker', of: 'Traders', home: 'RiverHouse', post: 'BakerStall', model: 'VillagerFemale', cell: [53, 28], dye: { skirt: 0x5a6e8a }, stall: '1',
		wares: [{ defID: 'loaf', ask: 5 }, { defID: 'bun', ask: 2 }],
		day: `wait(seconds=150)
			say("Fresh loaves for five, buns for two!")`,
	},
	{
		id: 'Osric', role: 'Baker\'s husband', of: 'Traders', home: 'RiverHouse', post: 'BakerStall', model: 'VillagerMale', cell: [54, 25],
		stock: [{ defID: 'loaf', count: 20 }, { defID: 'bun', count: 20 }],
		day: `go_to(RiverHouseDoor)
			wait(seconds=60)
			give(item=Loaf, to=Hilda, quantity=2)
			give(item=Bun, to=Hilda, quantity=3)
			go_to(Fountain)
			wait(seconds=20)`,
	},
	{
		id: 'Maud', role: 'Greengrocer', of: 'Traders', home: 'GrocerHouse', post: 'GreenStall', model: 'VillagerFemale', cell: [60, 27], dye: { skirt: 0x4a6a3a }, stall: '2',
		wares: [{ defID: 'apple', ask: 3 }, { defID: 'greens', ask: 2 }],
		day: `wait(seconds=170)
			say("Crisp apples, and greens from the west bank!")`,
	},
	{
		id: 'Tam', role: 'Greengrocer\'s father', of: 'Traders', home: 'GrocerHouse', post: 'Fountain', model: 'Robe', cell: [57, 33], dye: { robe: 0x4e5a34 },
		day: `sit(FountainBench)
			wait(seconds=120)
			offer(to=Maud, give={"gold":3}, get={"Apple":1})
			use(item=Apple)
			wander(seconds=30)`,
	},
	{
		id: 'Garrick', role: 'Tavern keeper', of: 'Traders', home: 'StagTavern', post: 'AleStall', model: 'Merchant', cell: [66, 29], stall: '3',
		wares: [{ defID: 'cider', ask: 3 }, { defID: 'pie', ask: 8 }],
		day: `wait(seconds=160)
			say("Hot pies and cider, from the Stag's own kitchen!")`,
	},
	{
		id: 'Berta', role: 'Tavern keeper\'s wife and serving woman', of: 'Traders', home: 'StagTavern', post: 'StagTavern', model: 'VillagerFemale', cell: [70, 23],
		stock: [{ defID: 'ale', count: 60 }, { defID: 'pie', count: 20 }],
		day: `go_to(Bar)
			wait(seconds=12)
			give(item=Ale, to=Ivo)
			go_to(Bar)
			wait(seconds=12)
			give(item=Ale, to=Mabel)
			go_to(Bar)
			wait(seconds=12)
			give(item=Ale, to=Oswin)
			go_to(Bar)
			wait(seconds=12)
			give(item=Pie, to=Ivo)
			go_to(Bar)
			wait(seconds=12)
			give(item=Ale, to=Wilf)`,
	},
	{
		id: 'Ned', role: 'Barman', of: 'Traders', home: 'StagTavern', post: 'Bar', model: 'VillagerMale', cell: [67, 18], dye: { shirt: 0x7a2a2a }, stall: ']',
		wares: [{ defID: 'ale', ask: 2 }],
		day: `wait(seconds=55)
			say("Three hundred, last night, Ivo.", to=Ivo)
			wait(seconds=85)
			say("Ale, two gold a mug, poured fresh!")`,
	},
	{
		id: 'Ivo', role: 'Old soldier', of: 'Traders', home: 'StagTavern', post: 'StagTavern', model: 'Blacksmith', cell: [70, 21],
		stock: [{ defID: 'ale', count: 6 }],
		day: `sit()
			use(item=Ale)
			wait(seconds=30)
			say("Ned! Did I tell you of the battle of the ford? Four hundred of them, and me with one spear!", to=Ned)
			wait(seconds=40)
			emote(cheer, target=Ned)
			say("And the arrow went in right here, and still I fought on!", as=laugh)
			wait(seconds=50)`,
	},
	{
		id: 'Mabel', role: 'Gossip', of: 'Fieldfolk', home: 'WashCottage', post: 'StagTavern', model: 'VillagerFemale', cell: [71, 20], dye: { skirt: 0x8a5a4a },
		stock: [{ defID: 'ale', count: 6 }],
		day: `sit()
			wait(seconds=25)
			say("You did not hear this from me, Oswin, but Rolf tore another shirt today, just to see Isolde!", to=Oswin)
			wait(seconds=45)
			use(item=Ale)
			say("And Jory went red as a beet again!", as=laugh)
			wait(seconds=60)`,
	},
	{
		id: 'Aldous', role: 'Reeve', of: 'Traders', home: 'GuildHouse', post: 'Fountain', model: 'Robe', cell: [58, 31], dye: { robe: 0x34465e },
		stock: [{ defID: 'echo_charm', count: 1, name: REEVE_CHARM }, { defID: 'scrying_bowl', count: 1, name: SCRYING_BOWL }],
		day: `go_to(Fountain)
			wait(seconds=30)
			go_to(AleStall)
			wait(seconds=20)
			go_to(FishStall)
			wait(seconds=20)
			go_to(Bar)
			sit()
			say("Ivo, by rule nine of this town, no battle may be fought twice in one evening!", to=Ivo)
			wait(seconds=60)
			go_to(GuildHouseDoor)
			wait(seconds=30)`,
	},
	{
		id: 'Wynne', role: 'Watchwoman', of: 'Traders', home: 'GuildHouse', post: 'Bridge', model: 'KnightFemale', cell: [50, 44], equip: SWORD, dye: { armor: 0x464852 },
		stock: [{ defID: 'echo_charm', count: 1, name: BRIDGE_CHARM }],
		day: `go_to(Bridge)
			say("Bridge watch to the reeve: all quiet at the bridge.", to=${BRIDGE_CHARM})
			wait(seconds=30)
			go_to(BridgeGate)
			wait(seconds=20)
			go_to(Fountain)
			wait(seconds=30)
			go_to(StagTavernDoor)
			wait(seconds=20)`,
	},
	{
		id: 'Godric', role: 'Cooper and chandler', of: 'Traders', home: 'CooperHouse', post: 'CooperStall', model: 'VillagerMale', cell: [67, 40], dye: { shirt: 0xc9a54a }, stall: '4',
		wares: [{ defID: 'candle', ask: 2 }, { defID: 'wooden_torch', ask: 4 }, { defID: 'jug', ask: 7 }],
		day: `wait(seconds=180)
			say("Candles and torches for the road, and good jugs!")`,
	},
	{
		id: 'Edith', role: 'Cooper\'s wife', of: 'Traders', home: 'CooperHouse', post: 'CooperHouse', model: 'VillagerFemale', cell: [71, 41], dye: { skirt: 0x8a7a4a },
		day: `go_to(CooperStall)
			wait(seconds=60)
			offer(to=Hilda, give={"gold":2}, get={"Bun":1})
			use(item=Bun)
			wander(seconds=20)`,
	},
	{
		id: 'Wat', role: 'Fishmonger', of: 'Traders', home: 'FishHouse', post: 'FishStall', model: 'VillagerMale', cell: [68, 49], dye: { shirt: 0x4a6a9a }, stall: '5',
		wares: [{ defID: 'silver_trout', ask: 5 }],
		day: `wait(seconds=150)
			say("Silver trout, fresh from the river!")`,
	},
	{
		id: 'Nan', role: 'Fishmonger\'s daughter', of: 'Traders', home: 'FishHouse', post: 'FishStall', model: 'Scout', cell: [50, 40],
		day: `fish()
			wait(seconds=150)
			give(item=SilverTrout, to=Wat)`,
	},
	{
		id: 'Hob', role: 'Sawyer', of: 'Crafters', home: 'SawyerHouse', post: 'Sawhorse', model: 'VillagerMale', cell: [83, 12], dye: { shirt: 0x6b7b3a },
		wares: [{ defID: 'axe', ask: 6 }], stock: [{ defID: 'wood', count: 4 }],
		day: `make(item=Plank, quantity=2)
			give(item=Plank, to=Joan, quantity=2)
			wait(seconds=40)`,
	},
	{
		id: 'Joan', role: 'Carpenter', of: 'Crafters', home: 'CarpenterHouse', post: 'Sawhorse', model: 'VillagerFemale', cell: [85, 12], dye: { skirt: 0x6a5a4a },
		day: `go_to(Sawhorse)
			emote(tinker, target=Sawhorse)
			wait(seconds=60)
			go_to(CarpenterHouseDoor)
			wait(seconds=40)`,
	},
	{
		id: 'Ragnald', role: 'Tanner', of: 'Crafters', home: 'Tannery', post: 'Tannery', model: 'VillagerMale', cell: [86, 37], dye: { shirt: 0x8a5a3a },
		wares: [{ defID: 'hide', ask: 4 }],
		day: `go_to(HideBeam)
			emote(tinker, target=HideBeam)
			wait(seconds=60)
			wander(seconds=20)`,
	},
	{
		id: 'Tib', role: 'Tanner\'s apprentice', of: 'Crafters', home: 'Tannery', post: 'Tannery', model: 'Rogue', cell: [87, 40],
		stock: [{ defID: 'hide', count: 20 }],
		day: `go_to(TanVat)
			emote(crouch, target=TanVat)
			wait(seconds=30)
			give(item=Hide, to=Ragnald, quantity=2)
			wait(seconds=40)`,
	},
	{
		id: 'Dunstan', role: 'Woodcutter', of: 'Crafters', home: 'WoodcutterHouse', post: 'EastWoods', model: 'VillagerMale', cell: [94, 40], dye: { shirt: 0x3e5e3a }, equip: ['axe'],
		stock: [{ defID: 'wood', count: 20 }],
		day: `go_to(ChoppingBlock)
			emote(tinker, target=ChoppingBlock)
			wait(seconds=40)
			give(item=Wood, to=Hob, quantity=4)
			offer(to=Hilda, give={"gold":2}, get={"Bun":1})
			use(item=Bun)
			go_to(WoodcutterHouseDoor)
			wait(seconds=30)`,
	},
	{
		id: 'Ingram', role: 'Blacksmith', of: 'Crafters', home: 'Smithy', post: 'Anvil', model: 'Blacksmith', cell: [66, 10],
		wares: [{ defID: 'pickaxe', ask: 8 }, { defID: 'shovel', ask: 5 }], stock: [{ defID: 'iron_ore', count: 8 }, { defID: 'wood', count: 10 }],
		day: `make(item=Iron, quantity=2)
			make(item=Pickaxe)
			wait(seconds=40)`,
	},
	{
		id: 'Huw', role: 'Carter', of: 'Crafters', home: 'CarterHouse', post: 'HandCart', model: 'VillagerMale', cell: [61, 50], dye: { shirt: 0xa0522d },
		stock: [{ defID: 'iron_ore', count: 20 }, { defID: 'clay', count: 20 }],
		day: `go_to(Quarry)
			wait(seconds=30)
			give(item=IronOre, to=Ingram, quantity=4)
			give(item=Clay, to=Greta, quantity=4)
			offer(to=Garrick, give={"gold":8}, get={"Pie":1})
			go_to(Hearth)
			sit()
			use(item=Pie)
			say("Wilf! Did I tell you of the bear on the south road? Twice the size of this hearth!", to=Wilf)
			wait(seconds=40)
			go_to(HandCart)
			emote(tinker, target=HandCart)
			wait(seconds=40)`,
	},
	{
		id: 'Greta', role: 'Potter', of: 'Crafters', home: 'PotterCottage', post: 'PottersWheel', model: 'VillagerFemale', cell: [26, 25], dye: { skirt: 0x4a5a7a },
		stock: [{ defID: 'clay', count: 6 }],
		day: `make(item=Jug)
			give(item=Jug, to=Godric)
			go_to(PottersWheel)
			emote(tinker, target=PottersWheel)
			wait(seconds=60)`,
	},
	{
		id: 'Colm', role: 'Shepherd', of: 'Fieldfolk', home: 'ShepherdCottage', post: 'WestGate', model: 'VillagerMale', cell: [6, 46], dye: { shirt: 0x9a968c },
		day: `go_to(WestGate)
			wander(seconds=60)
			go_to(ShepherdCottageDoor)
			wait(seconds=40)`,
	},
	{
		id: 'Sibyl', role: 'Herbwife', of: 'Fieldfolk', home: 'HerbCottage', post: 'HerbBeds', model: 'Shaman', cell: [13, 11],
		day: `go_to(HerbBeds)
			emote(crouch, target=HerbBeds)
			wait(seconds=80)
			wander(seconds=20)`,
	},
	{
		id: 'Rolf', role: 'Farmer', of: 'Fieldfolk', home: 'FarmCottage', post: 'FarmBeds', model: 'VillagerMale', cell: [18, 5], dye: { shirt: 0x7a9a6a },
		stock: [{ defID: 'greens', count: 20 }],
		day: `go_to(FarmBeds)
			emote(tinker, target=FarmBeds)
			wait(seconds=60)
			give(item=Greens, to=Maud, quantity=3)
			go_to(FarmCottageDoor)
			wait(seconds=30)`,
	},
	{
		id: 'Alaric', role: 'River fisher', of: 'Fieldfolk', home: 'FisherCottage', post: 'FisherCottage', model: 'VillagerMale', cell: [38, 10], dye: { shirt: 0x3a7a7a },
		day: `fish()
			wait(seconds=180)
			give(item=SilverTrout, to=Wat)
			go_to(FisherCottageDoor)
			wait(seconds=40)`,
	},
	{
		id: 'Isolde', role: 'Weaver', of: 'Fieldfolk', home: 'WeaverCottage', post: 'Loom', model: 'VillagerFemale', cell: [26, 18], dye: { skirt: 0x2a3a6a },
		day: `go_to(Loom)
			wait(seconds=90)
			offer(to=Hilda, give={"gold":5}, get={"Loaf":1})
			go_to(WeaverCottageDoor)`,
	},
	{
		id: 'Bertram', role: 'Yeoman', of: 'Fieldfolk', home: 'Farmstead', post: 'Farmstead', model: 'Merchant', cell: [18, 22],
		stock: [{ defID: 'ale', count: 12 }],
		day: `go_to(Farmstead)
			wait(seconds=30)
			go_to(FarmCottage)
			wait(seconds=20)
			go_to(BeeCottage)
			wait(seconds=20)
			go_to(Bar)
			sit()
			use(item=Ale)
			say("Mabel, did I ever tell you I own forty-two acres?", to=Mabel)
			wait(seconds=60)`,
	},
	{
		id: 'Marta', role: 'Yeoman\'s wife', of: 'Fieldfolk', home: 'Farmstead', post: 'GreenStall', model: 'VillagerFemale', cell: [20, 23], dye: { skirt: 0x6a2a2a },
		stock: [{ defID: 'apple', count: 20 }],
		day: `give(item=Apple, to=Maud, quantity=4)
			offer(to=Hilda, give={"gold":2}, get={"Bun":1})
			go_to(FarmsteadDoor)
			wait(seconds=90)`,
	},
	{
		id: 'Odo', role: 'Beekeeper', of: 'Fieldfolk', home: 'BeeCottage', post: 'Beehives', model: 'Robe', cell: [10, 16], dye: { robe: 0x8a6a3a },
		day: `go_to(Beehives)
			emote(crouch, target=Beehives)
			wait(seconds=70)
			wander(seconds=30)`,
	},
	{
		id: 'Jory', role: 'Farmhand', of: 'Fieldfolk', home: 'HandCottage', post: 'FarmsteadBeds', model: 'VillagerMale', cell: [12, 28], dye: { shirt: 0x8a9ab0 },
		day: `go_to(FarmsteadBeds)
			emote(crouch, target=FarmsteadBeds)
			wait(seconds=60)
			offer(to=Garrick, give={"gold":3}, get={"Cider":1})
			go_to(Hearth)
			sit()
			use(item=Cider)
			say("Oswin, is it true you drove your cows all the way to the sea?", to=Oswin)
			wait(seconds=50)
			go_to(HandCottageDoor)
			wait(seconds=40)`,
	},
	{
		id: 'Agnes', role: 'Washerwoman', of: 'Fieldfolk', home: 'WashCottage', post: 'WashTub', model: 'VillagerFemale', cell: [33, 44], dye: { skirt: 0x6a7f8a },
		day: `go_to(WashTub)
			emote(tinker, target=WashTub)
			wait(seconds=90)
			go_to(WashCottageDoor)
			wait(seconds=40)`,
	},
	{
		id: 'Wilf', role: 'Thatcher', of: 'Crafters', home: 'CarterHouse', post: 'StagTavern', model: 'VillagerMale', cell: [69, 21], dye: { shirt: 0xc8a858 },
		stock: [{ defID: 'ale', count: 12 }],
		day: `go_to(Bar)
			sit()
			use(item=Ale)
			wait(seconds=35)
			say("Too wet to thatch today. Too wet every day!", as=laugh)
			wait(seconds=55)
			say("My roofs never leak, Gerold or no Gerold!")
			offer(to=Ned, give={"gold":2}, get={"Ale":1})
			wait(seconds=45)`,
	},
	{
		id: 'Oswin', role: 'Drover', of: 'Fieldfolk', home: 'StagTavern', post: 'StagTavern', model: 'VillagerMale', cell: [73, 20], dye: { shirt: 0x5a6470 },
		stock: [{ defID: 'ale', count: 12 }],
		day: `sit()
			use(item=Ale)
			wait(seconds=40)
			say("Rolf and Isolde? My best cow had a quicker courtship, Mabel!", to=Mabel, as=laugh)
			emote(cheer, target=Mabel)
			wait(seconds=50)
			say("Moo, my lovelies, the road is long and the ale is cold!", as=sing)
			wait(seconds=40)`,
	},
	{
		id: 'Hamo', role: 'Trapper', of: 'Fieldfolk', home: 'ShepherdCottage', post: 'StagTavern', model: 'Scout', cell: [64, 25],
		stock: [{ defID: 'hide', count: 40 }, { defID: 'ale', count: 24 }],
		day: `go_to(TanneryDoor)
			give(item=Hide, to=Ragnald)
			go_to(Hearth)
			sit()
			use(item=Ale)
			wait(seconds=30)
			say("Mabel, the boar I caught today was as big as a cart! Bigger!", to=Mabel)
			wait(seconds=50)
			emote(cheer, target=Oswin)
			say("To boars as big as carts!", as=laugh)
			wait(seconds=60)`,
	},
	{
		id: 'Gerold', role: 'Stonemason', of: 'Crafters', home: 'SawyerHouse', post: 'Bridge', model: 'Blacksmith', cell: [80, 21],
		stock: [{ defID: 'ale', count: 24 }],
		day: `${TILL_EVENING}
			go_to(Hearth)
			sit()
			use(item=Ale)
			wait(seconds=30)
			say("Wilf! Your roofs leak, and my walls hold them up!", to=Wilf, as=laugh)
			emote(cheer, target=Wilf)
			wait(seconds=60)
			use(item=Ale)
			say("I could lift this whole tavern, hearth and all!")
			wait(seconds=50)
			go_to(Bridge)
			emote(tinker, target=Bridge)
			wait(seconds=40)`,
	},
	{
		id: 'Fulk', role: 'Toll-keeper', of: 'Traders', home: 'GuildHouse', post: 'Bridge', model: 'Merchant', cell: [65, 25],
		stock: [{ defID: 'ale', count: 24 }],
		day: `${TILL_EVENING}
			go_to(Bar)
			sit()
			say("Ivo, that is three mugs you owe me, and I count everything!", to=Ivo)
			wait(seconds=45)
			use(item=Ale)
			say("A toll on every tale, that is what this tavern needs!", as=laugh)
			wait(seconds=60)
			go_to(Bridge)
			wait(seconds=40)`,
	},
];

/** What one of `ware` is called. */
const wareName = (ware:Ware):string => itemID(getDef(ware.defID));

/** The two strangers in town: whoever of them stands this close to someone at work has their attention, and their work waits. */
const HEEDED = [VALERIUS.id, MORRIGAN.id].map((id) => `isNear(me, ${id}, 2.5)`).join(' || ');

/**
 * `townsman` as their collective gets them: who they are inside (`selfOf`), at their cell, selling their wares, keeping
 * to their day. A keeper stands in its stall behind the counter, facing out, and serves across it whoever lines up at
 * its front. Their day is their routine: whenever nothing else is asked of them they keep to it, with no thought, and
 * pick it up where they left off.
 */
function unit(townsman:Townsman):SceneCharacter {
	const { id, role, of, post, model, cell, stall, wares = [], stock = [], equip, dye, day } = townsman;
	const stallYaw = stall === undefined ? undefined : (TOWN_LEGEND[stall] as EntityLegend).yaw ?? 0;
	return {
		id,
		of,
		tags: [role],
		...selfOf(townsman),
		...stall === undefined ? {} : { crowd: 'line' },
		offers: wares.map((ware) => ({ give: { [wareName(ware)]: 1 }, get: { gold: ware.ask } })),
		routine: { arc: day, until: HEEDED },
		body: {
			meshID: model,
			cell,
			wallet: 30,
			equip,
			dye,
			packLoot: [
				...wares.map((ware) => ({ defID: ware.defID, name: wareName(ware), count: 20 })),
				...stock.map(({ defID, count, name }) => ({ defID, name: name ?? itemID(getDef(defID)), count })),
			],
			...stallYaw === undefined ? {} : { yaw: stallYaw + Math.PI, marketplaceNPC: { post } },
		},
	};
}

export const TOWNSFOLK_CHARACTERS:SceneCharacters = TOWNSFOLK.map(unit);

/**
 * The verbs of everyone in town: no laws of their own, which the scene's and the gamemaster's are. `think_for_yourself` is
 * a townsman's alone: one whose own mind writes its programs is never offered it.
 */
export const TOWN_VERBS = [...GAME_VERBS.filter((verb) => verb !== 'law' && verb !== 'unlaw'), 'offer', 'sit', 'sleep', 'open', 'close', 'read', 'make', 'fish', 'operate', 'think_for_yourself'];

/** The watch: whoever of it sees a wolf near thinks for itself a while, to keep the town safe. */
const WOLF_SIGHTED:LawSpec = {
	name: 'wolf_sighted',
	who: 'units.filter("Watchwoman")',
	watch: 'some(others.filter("enemy").nearby(20))',
	arc: 'think_for_yourself("A wolf is near: keep the townsfolk safe", within=90)',
};

/** What a collective orders its people with. No formations: townsfolk do not march. */
const ORDERS = STOCK_COLLECTIVE_VERBS.filter((verb) => !(STOCK_FORMATION_VERBS as readonly string[]).includes(verb));

/** What everyone in town knows of each who sells: where, what, and for how much. */
const PRICES:MemoryDraft[] = TOWNSFOLK.filter((townsman) => townsman.wares).map(({ id, post, wares }) => ({
	text: `${id} sells ${nameList(wares!.map((ware) => `${wareName(ware)} for ${ware.ask} gold`))}, at ${post}.`,
	tags: ['backstory', id, ...wares!.map(wareName)],
	pinned: true,
}));

/**
 * The mind `id` shares among its people: no commander, and their days run without it, so its thoughts go to talk and to
 * what is out of the ordinary. It thinks after every hero's and the gamemaster's (`precedence`).
 */
function collective(id:GuildID):CollectiveSpec<GameObject> {
	const { self, interest, traits } = GUILDS[id];
	return {
		kit: { verbs: [...TOWN_VERBS, ...ORDERS] },
		laws: [WOLF_SIGHTED],
		// One townsman per order: a filter would march them all.
		maxUnitsPerCommand: 1,
		identity: { role: 'Hive', traits },
		mind: { skipStrategic: true, rethinkInterval: 60, precedence: -1 },
		goals: [{
			text: `${interest} Each of your people knows their own day's work and keeps to it unasked; order one only for what is out of the ordinary.`,
			priority: 2,
		}, {
			text: 'Your people talk as they pass. When two stand near each other, order one to say a line to the other, and the other to answer it a little later, both at once: the day\'s trade, the river, the road, a neighbor. One plain sentence each, in their own voice, never about the hive.',
			priority: 1,
		}],
		// A pinned memory replaces the one with its first two tags: each line its own second tag.
		memories: [
			...Object.entries({
				self: `I am ${self}, their one mind, not a person in the town.`,
				town: 'Brackenford is a river town. Bridge crosses the river from the west bank\'s cottages onto the cobbled square, with Fountain, five stalls and the tall houses round it. Past the town\'s east edge are the wilds.',
				strangers: 'Two strangers came into town at sunset, a knight and a witch, and have a room at StagTavern. Nobody here knows them yet.',
				smith: 'Ingram the smith smelts and forges for whoever pays him: Iron from IronOre at Forge, tools and swords from Iron at Anvil.',
				charms: `Wynne of the watch carries ${BRIDGE_CHARM} and Aldous the reeve ${REEVE_CHARM}, a pair of echo charms: whoever holds one hears what is said into the other, however far off.`,
				bowl: `Aldous the reeve carries ${SCRYING_BOWL}, which shows what the raven on Bridge sees.`,
			}).map(([key, text]) => ({ text, tags: ['backstory', key], pinned: true })),
			...PRICES,
		],
		characters: mindsOf(TOWNSFOLK_CHARACTERS, id, { kit: { verbs: TOWN_VERBS } }),
	};
}

/** Adds Brackenford's three collectives of townsfolk to `director`. */
export function addTownsfolk<D extends ArcDirector<GameObject>>(director:D):D {
	for (const id of Object.keys(GUILDS) as GuildID[]) {
		director.addCollective(id, collective(id));
	}
	return director;
}
