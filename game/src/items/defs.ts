import { wordsOf } from 'arc-director';
import { upperFirst } from 'arc-director/utils';

export interface ItemDef {
	id:string;
	name:string;
	stackable?:boolean;
	maxStack?:number;
	meshID?:string;
	color?:number;
	/** What looking it over tells, beyond its name. */
	about?:string;
	/** What else it is called, lying about. */
	aliases?:string[];
	/** The def of the game's own it was made as (`makeDefLike`), whose look in the hand it has. */
	like?:string;
	components:{
		Key?:{ keyID:string };
		Equipable?:{ slots:string[]; hands:0 | 1 | 2 };
		Container?:{ size:number };
		Weapon?:{ damage:number; range:number };
		Blade?:{ readonly [key:string]:never };
		Bow?:{ readonly [key:string]:never };
		Armor?:{ defense:number; covers:string[] };
		Consumable?:{ effect:string; amount:number; consumeOnUse:boolean };
		Torch?:{ lit:boolean };
		Flame?:{ canIgnite:boolean };
		Goods?:{ ask:number };
		/** What reading it may turn up, a page at a time. */
		Book?:{ pages:string[] };
		/** What it turns into after `seconds` over a fire (`Campfire`). Without `Consumable` it is raw: cooked, it is food. */
		Cookable?:{ into:string; seconds:number };
		/**
		 * A draught in a glass flask (`item_draught`), with a `Consumable` potion (`POTIONS`): its liquid the def's `color`,
		 * as high as the copy's `remaining` (`showPotion`). The liquid glows `glow` by `glowAmount` (0: not at all, 1:
		 * bright), lighting the ground round it a little where it lies, while any is left.
		 */
		Potion?:{ glow:number; glowAmount:number };
		/**
		 * Drunk from a cup to fill the belly (ale, cider; a potion is none): carried by someone sat at a table, it is in a
		 * hand, sipped now and then, until it is drunk or dropped (`Drink`).
		 */
		Drink?:{ readonly [key:string]:never };
	};
}

const HELD = ['hands.left.held', 'hands.right.held'];
const WORN_HANDS = ['hands.left.worn', 'hands.right.worn'];

/** What one eats to be full, and nothing more. */
const MEAL = { effect: 'food', amount: 0, consumeOnUse: true };

/** What each potion's `Consumable.effect` does, as its holder reads it. A potion goes down without filling anyone. */
export const POTIONS:{ readonly [effect:string]:string } = { heal: 'heals you', mana: 'readies your spells' };

export const ITEM_DEFS:{ [id:string]:ItemDef } = {
	brass_key: {
		id: 'brass_key',
		name: 'Brass key',
		stackable: true,
		maxStack: 9,
		meshID: 'item_key',
		color: 0xc4a35a,
		components: {
			Key: { keyID: 'brass' },
			Equipable: { slots: HELD, hands: 1 },
		},
	},
	iron_key: {
		id: 'iron_key',
		name: 'Iron key',
		stackable: true,
		maxStack: 9,
		meshID: 'item_key',
		color: 0x8a9098,
		components: {
			Key: { keyID: 'iron' },
			Equipable: { slots: HELD, hands: 1 },
		},
	},
	health_potion: {
		id: 'health_potion',
		name: 'Health potion',
		stackable: true,
		maxStack: 9,
		meshID: 'item_potion',
		color: 0xc23b4a,
		components: {
			Consumable: { effect: 'heal', amount: 2, consumeOnUse: true },
		},
	},
	// Two sips each, drunk by the item behaviors' `use` (`draughtBehaviors`): the game's own use, then a sip gone.
	healing_draught: {
		id: 'healing_draught',
		name: 'HealingDraught',
		stackable: true,
		maxStack: 9,
		meshID: 'item_draught',
		color: 0xc8283a,
		about: 'A round flask of red draught, enough for two sips. Each closes wounds.',
		components: {
			Goods: { ask: 8 },
			Consumable: { effect: 'heal', amount: 3, consumeOnUse: false },
			Potion: { glow: 0xff6a5a, glowAmount: 0.3 },
		},
	},
	mana_draught: {
		id: 'mana_draught',
		name: 'ManaDraught',
		stackable: true,
		maxStack: 9,
		meshID: 'item_draught',
		color: 0x2a5ad8,
		about: 'A round flask of blue draught that glows in the dark, enough for two sips. Each readies the drinker\'s spells.',
		components: {
			Goods: { ask: 10 },
			Consumable: { effect: 'mana', amount: 0, consumeOnUse: false },
			Potion: { glow: 0x5a9aff, glowAmount: 0.9 },
		},
	},
	bomb: {
		id: 'bomb',
		name: 'Bomb',
		stackable: true,
		maxStack: 9,
		meshID: 'item_bomb',
		color: 0x3a3230,
		components: {
			Weapon: { damage: 8, range: 3.5 },
		},
	},
	traveler_pack: {
		id: 'traveler_pack',
		name: "Traveler's pack",
		meshID: 'item_pack',
		color: 0x6b4423,
		components: {
			Equipable: { slots: ['back'], hands: 0 },
			Container: { size: 8 },
		},
	},
	wooden_torch: {
		id: 'wooden_torch',
		name: 'Wooden torch',
		meshID: 'item_torch',
		color: 0xb07a3a,
		components: {
			Equipable: { slots: HELD, hands: 1 },
			Torch: { lit: false },
			Flame: { canIgnite: true },
		},
	},
	iron_sword: {
		id: 'iron_sword',
		name: 'Iron sword',
		meshID: 'item_sword',
		color: 0xb8c0c8,
		components: {
			Equipable: { slots: ['hands.right.held', 'hands.left.held'], hands: 1 },
			Weapon: { damage: 3, range: 1.7 },
			Blade: {},
		},
	},
	bone_bow: {
		id: 'bone_bow',
		name: 'Bone bow',
		meshID: 'item_bow',
		color: 0xd8cfb8,
		components: {
			Equipable: { slots: HELD, hands: 2 },
			Weapon: { damage: 4, range: 12 },
			Bow: {},
		},
	},
	oak_staff: {
		id: 'oak_staff',
		name: 'Oak staff',
		meshID: 'Staff',
		color: 0x8a5a32,
		components: {
			Equipable: { slots: HELD, hands: 1 },
		},
	},
	shaman_staff: {
		id: 'shaman_staff',
		name: 'Shaman staff',
		meshID: 'ShamanStaff',
		color: 0x8a5a32,
		components: {
			Equipable: { slots: HELD, hands: 1 },
		},
	},
	short_bow: {
		id: 'short_bow',
		name: 'Short bow',
		meshID: 'item_bow',
		color: 0x8a5a32,
		components: {
			Equipable: { slots: HELD, hands: 2 },
			Weapon: { damage: 4, range: 12 },
			Bow: {},
		},
	},
	sun_crown: {
		id: 'sun_crown',
		name: 'Sun crown',
		meshID: 'item_key',
		color: 0xf2c84a,
		components: { Goods: { ask: 100 } },
	},
	ghoul_claw: {
		id: 'ghoul_claw',
		name: 'Ghoul claw',
		meshID: 'item_hook',
		about: 'A ghoul\'s claw: proof of the kill.',
		components: { Goods: { ask: 4 } },
	},
	bone_shard: {
		id: 'bone_shard',
		name: 'Bone shard',
		meshID: 'item_hook',
		about: 'A shard of a risen warrior\'s bone.',
		components: { Goods: { ask: 2 } },
	},
	grave_crown: {
		id: 'grave_crown',
		name: 'Grave crown',
		meshID: 'item_key',
		color: 0xb8b8c8,
		about: 'A dead king\'s crown.',
		components: { Goods: { ask: 40 } },
	},
	wooden_shield: {
		id: 'wooden_shield',
		name: 'Wooden shield',
		meshID: 'item_shield',
		color: 0x8a5a32,
		components: {
			Equipable: { slots: HELD, hands: 1 },
			Armor: { defense: 1, covers: HELD },
		},
	},
	leather_glove: {
		id: 'leather_glove',
		name: 'Leather glove',
		meshID: 'item_glove',
		color: 0x9a6b3c,
		components: {
			Equipable: { slots: WORN_HANDS, hands: 0 },
		},
	},
	gold_coin: {
		id: 'gold_coin',
		aliases: ['Gold Coin', 'coin'],
		name: 'Gold coin',
		stackable: true,
		maxStack: 9,
		meshID: 'item_key',
		color: 0xe6c34a,
		components: {},
	},
	almanac: {
		id: 'almanac',
		name: 'Almanac',
		meshID: 'item_key',
		color: 0x6b4423,
		about: 'An old almanac of tides, tolls and weather, thumbed soft at the corners.',
		components: {
			Book: { pages: [
				'A toll unpaid is a debt remembered.',
				'When the river runs high, raise the bridge before dusk.',
				'Trout bite best after rain, and worst for the impatient.',
				'Blue mushrooms favor the lucky, or make them so.',
				'He who crosses without paying will cross back without welcome.',
				'A red sky at evening means a dry morning for the bridge.',
			] },
		},
	},
	river_tales: {
		id: 'river_tales',
		name: 'RiverTales',
		meshID: 'item_key',
		color: 0x2f6f8f,
		about: 'Tall stories of the river, with a fish on every page.',
		components: {
			Book: { pages: [
				'The trout of the old falls grew so fat they wore the riverbed smooth.',
				'A boatman once bargained with the river, and it has kept his hat ever since.',
				'They say the water remembers every name said over it.',
				'No one has ever landed the great pike of the glen, though many have told of it.',
			] },
		},
	},
	toll_book: {
		id: 'toll_book',
		name: 'TollBook',
		meshID: 'item_key',
		color: 0x7a2f2f,
		about: 'Column after column of tolls paid at this bridge, some in a hand long dead.',
		components: {
			Book: { pages: [
				'Paid in full: one goat, in the year of the long frost.',
				'Refused passage: a tinker who offered a song.',
				'Ten gold, as ever. It has been ten gold longer than anyone remembers.',
				'A note in the margin: the keeper before me never once raised the toll.',
			] },
		},
	},
	mushroom_lore: {
		id: 'mushroom_lore',
		name: 'MushroomLore',
		meshID: 'item_key',
		color: 0xb5651d,
		about: 'A forager\'s notes on what grows under the trees, with small careful drawings.',
		components: {
			Book: { pages: [
				'The orange cap is warm to the hand even on a cold morning.',
				'The blue cap glows faintly at dusk, and is easiest found then.',
				'Never take the last one from a ring: it will not come back.',
				'What grows under the pine will not grow under the oak.',
			] },
		},
	},
	old_songs: {
		id: 'old_songs',
		name: 'OldSongs',
		meshID: 'item_key',
		color: 0x4f7a3a,
		about: 'Songs of the glen, written down by someone who could not quite carry a tune.',
		components: {
			Book: { pages: [
				'Low the river, high the moon, the keeper sleeps and wakes too soon.',
				'Come across and pay your due, the bridge goes down for me and you.',
				'A trout for you, a cap for me, and home before the owls are free.',
				'Sing it slow, for it is long, and no one knows the end of the song.',
			] },
		},
	},
	keepers_log: {
		id: 'keepers_log',
		name: 'KeepersLog',
		meshID: 'item_key',
		color: 0x3e3a2e,
		about: 'The log of every keeper of this bridge: floods, frosts and repairs, one dry line a day.',
		components: {
			Book: { pages: [
				'Spring flood. Water to the second step. Bridge raised. No one crossed. No one complained.',
				'Replaced the third plank from the north bank. The old one is firewood now.',
				'Ice on the lever. Thawed it with a kettle. Toll unchanged.',
				'My father\'s hand ends here. Mine begins the next morning.',
			] },
		},
	},
	glen_laws: {
		id: 'glen_laws',
		name: 'GlenLaws',
		meshID: 'item_key',
		color: 0x5a2a4a,
		about: 'The old laws of the glen, sealed in wax, on crossings, fishing rights and what is owed.',
		components: {
			Book: { pages: [
				'The keeper of the bridge shall lower it for any who pay, and for none who do not.',
				'A fee paid is a fee kept. A fee paid wrongly is returned the same day.',
				'The river belongs to no one. The fish in it belong to whoever is patient.',
				'No law of this glen may be changed by a stranger, nor by a keeper in a hurry.',
			] },
		},
	},
	knot_book: {
		id: 'knot_book',
		name: 'KnotBook',
		meshID: 'item_key',
		color: 0x8a7a4a,
		about: 'A thin book of knots for ropes, chains and nets, each drawn twice: tied and untied.',
		components: {
			Book: { pages: [
				'The bowline: a loop that holds under any load and comes undone when you ask it to.',
				'The clove hitch, for a post. Quick to tie, quicker to slip if you trust it too much.',
				'A chain is a knot that has already made up its mind.',
				'Never tie what you cannot untie in the dark.',
			] },
		},
	},
	river_chart: {
		id: 'river_chart',
		name: 'RiverChart',
		meshID: 'item_key',
		color: 0x3a6a7a,
		about: 'A folded chart of the river from the falls to the woods, its depths written in a small, exact hand.',
		components: {
			Book: { pages: [
				'Under the falls: deep and still. Boulders. Do not wade.',
				'At the bridge: shoulder deep in spring, waist deep by midsummer.',
				'East of the bridge the current quickens. The trout keep to the slow water by the banks.',
				'Where the river meets the forest, the chart stops. So should you.',
			] },
		},
	},
	riddle_book: {
		id: 'riddle_book',
		name: 'RiddleBook',
		meshID: 'item_key',
		color: 0x6a4a8a,
		about: 'Riddles for long evenings, the answers written upside down at the foot of each page.',
		components: {
			Book: { pages: [
				'What runs all day and never leaves its bed? The river.',
				'What is crossed by everyone and climbed by no one? A bridge.',
				'What has a mouth and never speaks, a bank and never pays? The river again.',
				'The more you take, the more you leave behind. Footsteps on the bridge.',
			] },
		},
	},
	echo_charm: {
		id: 'echo_charm',
		name: 'Echo charm',
		meshID: 'item_key',
		color: 0x8a9aa8,
		about: 'A small copper charm on a cord. What its holder says into it is heard in its pair, however far off, and what is said into its pair is heard in it.',
		components: {},
	},
	scrying_bowl: {
		id: 'scrying_bowl',
		name: 'Scrying bowl',
		meshID: 'item_bowl',
		color: 0x2e4a6a,
		about: 'A dark glazed bowl of still water. Whoever looks into it sees what the raven bound to it sees.',
		components: {},
	},
	bridge_crank: {
		id: 'bridge_crank',
		aliases: ['Bridge Crank', 'crank'],
		name: 'Bridge crank',
		meshID: 'item_key',
		color: 0x8a5a32,
		components: {
			Equipable: { slots: HELD, hands: 1 },
		},
	},
	fire_mushroom: {
		id: 'fire_mushroom',
		aliases: ['Fire Mushroom', 'mushroom'],
		name: 'FireMushroom',
		stackable: true,
		maxStack: 9,
		meshID: 'item_mushroom',
		color: 0xe07030,
		about: 'An orange cap, warm to the touch, smelling of smoke. They say it lightens the feet.',
		components: { Goods: { ask: 10 }, Consumable: { effect: 'swift', amount: 0.25, consumeOnUse: true } },
	},
	moon_mushroom: {
		id: 'moon_mushroom',
		aliases: ['Moon Mushroom', 'blue mushroom'],
		name: 'MoonMushroom',
		stackable: true,
		maxStack: 9,
		meshID: 'item_mushroom',
		color: 0x3a6ad8,
		about: 'A blue cap, cool and faintly glowing. They say whoever eats one has luck for a while.',
		components: { Goods: { ask: 1 }, Consumable: { effect: 'lucky', amount: 0.25, consumeOnUse: true } },
	},
	silver_trout: {
		id: 'silver_trout',
		aliases: ['Silver Trout', 'trout', 'fish'],
		name: 'Silver trout',
		stackable: true,
		maxStack: 9,
		meshID: 'item_trout',
		color: 0x9eb4c8,
		about: 'Bright scales and clear eyes: fresh from the river, and raw. It wants a fire before anyone eats it.',
		components: { Goods: { ask: 5 }, Cookable: { into: 'cooked_trout', seconds: 10 } },
	},
	cooked_trout: {
		id: 'cooked_trout',
		aliases: ['Cooked Trout', 'trout', 'fish'],
		name: 'Cooked trout',
		stackable: true,
		maxStack: 9,
		meshID: 'item_trout_cooked',
		color: 0xc8843a,
		about: 'Golden skin crackling off the flesh, smelling of woodsmoke. Leave it on the fire and it chars.',
		// Two minutes over the fire from raw, it is charcoal.
		components: { Goods: { ask: 6 }, Consumable: MEAL, Cookable: { into: 'burnt_trout', seconds: 110 } },
	},
	burnt_trout: {
		id: 'burnt_trout',
		aliases: ['Burnt Trout', 'trout', 'fish'],
		name: 'Burnt trout',
		stackable: true,
		maxStack: 9,
		meshID: 'item_trout_burnt',
		color: 0x2a2420,
		about: 'Black and brittle to the bone, left on the fire too long: not fit to eat.',
		components: {},
	},
	sushi: {
		id: 'sushi',
		name: 'Sushi',
		stackable: true,
		maxStack: 9,
		meshID: 'item_sushi',
		color: 0xf3efe4,
		about: 'Rice and raw fish, rolled tight: eaten at the stall, sitting down.',
		components: { Goods: { ask: 6 }, Consumable: MEAL },
	},
	loaf: {
		id: 'loaf',
		name: 'Loaf',
		stackable: true,
		maxStack: 9,
		meshID: 'item_loaf',
		color: 0xc4893a,
		components: { Goods: { ask: 5 }, Consumable: MEAL },
	},
	bun: {
		id: 'bun',
		name: 'Bun',
		stackable: true,
		maxStack: 9,
		meshID: 'item_bun',
		color: 0xe0b060,
		components: { Goods: { ask: 2 }, Consumable: MEAL },
	},
	pie: {
		id: 'pie',
		name: 'Pie',
		stackable: true,
		maxStack: 9,
		meshID: 'item_pie',
		color: 0xd4a05a,
		components: { Goods: { ask: 8 }, Consumable: MEAL },
	},
	cake: {
		id: 'cake',
		name: 'Cake',
		stackable: true,
		maxStack: 9,
		meshID: 'item_cake',
		color: 0xf3efe4,
		components: { Goods: { ask: 10 }, Consumable: MEAL },
	},
	scarf: {
		id: 'scarf',
		name: 'Scarf',
		stackable: true,
		maxStack: 9,
		meshID: 'item_scarf',
		color: 0xb03a4a,
		components: { Goods: { ask: 6 } },
	},
	hood: {
		id: 'hood',
		name: 'Hood',
		stackable: true,
		maxStack: 9,
		meshID: 'item_hood',
		color: 0x6a3058,
		components: { Goods: { ask: 9 } },
	},
	ribbon: {
		id: 'ribbon',
		name: 'Ribbon',
		stackable: true,
		maxStack: 9,
		meshID: 'item_ribbon',
		color: 0xd45078,
		components: { Goods: { ask: 3 } },
	},
	bowl: {
		id: 'bowl',
		name: 'Bowl',
		stackable: true,
		maxStack: 9,
		meshID: 'item_bowl',
		color: 0xc4885a,
		components: { Goods: { ask: 4 } },
	},
	jug: {
		id: 'jug',
		name: 'Jug',
		stackable: true,
		maxStack: 9,
		meshID: 'item_jug',
		color: 0xc47a4a,
		components: { Goods: { ask: 7 } },
	},
	kitchen_knife: {
		id: 'kitchen_knife',
		name: 'Knife',
		stackable: true,
		maxStack: 9,
		meshID: 'item_knife',
		color: 0xc5ced6,
		components: { Goods: { ask: 7 } },
	},
	cleaver: {
		id: 'cleaver',
		name: 'Cleaver',
		stackable: true,
		maxStack: 9,
		meshID: 'item_cleaver',
		color: 0xb0b8c0,
		components: { Goods: { ask: 11 } },
	},
	shears: {
		id: 'shears',
		name: 'Shears',
		stackable: true,
		maxStack: 9,
		meshID: 'item_shears',
		color: 0x9aa3ac,
		components: { Goods: { ask: 5 } },
	},
	hook: {
		id: 'hook',
		name: 'Hook',
		stackable: true,
		maxStack: 9,
		meshID: 'item_hook',
		color: 0x8a9098,
		components: { Goods: { ask: 6 } },
	},
	apple: {
		id: 'apple',
		name: 'Apple',
		stackable: true,
		maxStack: 9,
		meshID: 'item_apple',
		color: 0xc23b3a,
		components: { Goods: { ask: 3 }, Consumable: MEAL },
	},
	pear: {
		id: 'pear',
		name: 'Pear',
		stackable: true,
		maxStack: 9,
		meshID: 'item_pear',
		color: 0xb8c44a,
		components: { Goods: { ask: 4 }, Consumable: MEAL },
	},
	plum: {
		id: 'plum',
		name: 'Plum',
		stackable: true,
		maxStack: 9,
		meshID: 'item_plum',
		color: 0x5a2a6a,
		components: { Goods: { ask: 2 }, Consumable: MEAL },
	},
	tonic: {
		id: 'tonic',
		name: 'Tonic',
		stackable: true,
		maxStack: 9,
		meshID: 'item_tonic',
		color: 0x4ac27a,
		components: { Goods: { ask: 6 } },
	},
	salve: {
		id: 'salve',
		name: 'Salve',
		stackable: true,
		maxStack: 9,
		meshID: 'item_salve',
		color: 0xb8a060,
		components: { Goods: { ask: 4 } },
	},
	lavender: {
		id: 'lavender',
		name: 'Lavender',
		stackable: true,
		maxStack: 9,
		meshID: 'item_lavender',
		color: 0x8a6ac8,
		components: { Goods: { ask: 3 } },
	},
	soap: {
		id: 'soap',
		name: 'Soap',
		stackable: true,
		maxStack: 9,
		meshID: 'item_soap',
		color: 0xe8d8b8,
		components: { Goods: { ask: 2 } },
	},
	wooden_horse: {
		id: 'wooden_horse',
		name: 'WoodenHorse',
		stackable: true,
		maxStack: 9,
		meshID: 'item_wooden_horse',
		color: 0xa86a38,
		components: { Goods: { ask: 8 } },
	},
	doll: {
		id: 'doll',
		name: 'Doll',
		stackable: true,
		maxStack: 9,
		meshID: 'item_doll',
		color: 0xd89a7a,
		components: { Goods: { ask: 6 } },
	},
	whistle: {
		id: 'whistle',
		name: 'Whistle',
		stackable: true,
		maxStack: 9,
		meshID: 'item_whistle',
		color: 0xc8a050,
		components: { Goods: { ask: 2 } },
	},
	spinning_top: {
		id: 'spinning_top',
		name: 'SpinningTop',
		stackable: true,
		maxStack: 9,
		meshID: 'item_spinning_top',
		color: 0xc84a3a,
		components: { Goods: { ask: 3 } },
	},
	candle: {
		id: 'candle',
		name: 'Candle',
		stackable: true,
		maxStack: 9,
		meshID: 'item_torch',
		color: 0xe8d9a8,
		components: { Goods: { ask: 2 } },
	},
	greens: { id: 'greens', name: 'Greens', stackable: true, maxStack: 9, meshID: 'item_lavender', color: 0x5a9a3a, components: { Goods: { ask: 2 }, Consumable: MEAL } },
	ale: { id: 'ale', name: 'Ale', stackable: true, maxStack: 9, meshID: 'item_jug', color: 0xc8902f, components: { Goods: { ask: 2 }, Consumable: MEAL, Drink: {} } },
	cider: { id: 'cider', name: 'Cider', stackable: true, maxStack: 9, meshID: 'item_jug', color: 0xd8a23a, components: { Goods: { ask: 3 }, Consumable: MEAL, Drink: {} } },
	hide: { id: 'hide', name: 'Hide', stackable: true, maxStack: 9, meshID: 'item_scarf', color: 0x8a6440, components: { Goods: { ask: 4 } } },
	plank: { id: 'plank', name: 'Plank', stackable: true, maxStack: 20, meshID: 'item_wood', color: 0xc49a5a, components: {} },
	// What is gathered (`Deposit`), and the tools that gather it. A felled tree's wood is one stack.
	wood: { id: 'wood', name: 'Wood', stackable: true, maxStack: 20, meshID: 'item_wood', color: 0x8a5a32, components: {} },
	clay: { id: 'clay', name: 'Clay', stackable: true, maxStack: 20, meshID: 'item_clay', color: 0xb0683f, components: {} },
	iron_ore: { id: 'iron_ore', name: 'Iron ore', stackable: true, maxStack: 20, meshID: 'item_iron_ore', color: 0xa4552c, components: {} },
	iron: { id: 'iron', name: 'Iron', stackable: true, maxStack: 9, meshID: 'item_iron', color: 0x5a5a64, components: {} },
	axe: { id: 'axe', name: 'Axe', meshID: 'item_axe', color: 0x8a9098, components: {} },
	pickaxe: { id: 'pickaxe', name: 'Pickaxe', meshID: 'item_pickaxe', color: 0x8a9098, components: {} },
	shovel: { id: 'shovel', name: 'Shovel', meshID: 'item_shovel', color: 0x8a9098, components: {} },
};

/** What one of an item is worth in gold, if it is goods: what it sells for. */
export function worthOf(defID:string):number | undefined {
	return ITEM_DEFS[defID]?.components.Goods?.ask;
}

/** The books on a house's bookshelves, by item def, where its door's legend names none (`EntityLegend.books`). */
export const BOOKS = ['almanac', 'river_tales', 'toll_book', 'mushroom_lore', 'old_songs'];

export function getDef(defID:string):ItemDef {
	const def = ITEM_DEFS[defID];
	if (!def) {
		throw new Error(`unknown item def '${defID}'`);
	}
	return def;
}

/**
 * A new def for the item `name` (`CursedStaff`: `cursed_staff`, called `Cursed staff`), made as def `like` is; one made
 * so before under that name is replaced. Its id, after `prefix`, and what takes it away again, putting back the one it
 * replaced; none where an item of the game's own has that id without the prefix.
 */
export function makeDefLike(like:string, name:string, prefix = ''):{ id:string; undo:()=>void } | undefined {
	const words = wordsOf(name);
	const plain = words.replaceAll(' ', '_');
	const own = ITEM_DEFS[plain];
	if (own && !own.like) {
		return undefined;
	}
	const id = prefix + plain;
	const before = ITEM_DEFS[id];
	const model = getDef(like);
	ITEM_DEFS[id] = { ...structuredClone(model), id, name: upperFirst(words), like: model.like ?? like };
	return { id, undo: () => {
		if (before) {
			ITEM_DEFS[id] = before;
		}
		else {
			delete ITEM_DEFS[id];
		}
	} };
}

/** Takes away every def made in play (`makeDefLike`), so the next game knows only the game's own. */
export function forgetMadeDefs():void {
	for (const [id, def] of Object.entries(ITEM_DEFS)) {
		if (def.like) {
			delete ITEM_DEFS[id];
		}
	}
}
