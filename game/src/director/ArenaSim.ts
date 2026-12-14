import { allocID } from '@arc-director/kindling';
import { ArcDirector, type LawSpec, type MadeItem, type SimStage, type SimTemplate, type WorldSim } from 'arc-director';
import { workshopTheme } from '../audio/songs';
import { spawnScene } from '../engine/spawn-scene';
import { DemoWorld } from '../engine/demo-world';
import { DirectorPulse } from '../engine/systems';
import { getDef } from '../items/defs';
import { equipItem } from '../items/equip';
import { defOfType, instantiateDef } from '../items/instance';
import { WORKSHOP_LOOK } from '../render/look';
import type { Scene } from '../scenes/scene';
import { splitGlyphMap, type EntityLegend, type TerrainLegend } from '../world/decode-glyph-chunk';
import { GameHost, type CharacterCtx } from './adapter';
import { DemoWorldbuilding } from './DemoWorldbuilding';
import { FIGHT_HP } from './fight';
import { fightVerbs } from './fight-verbs';
import { addHomeVerbs } from './game-verbs';
import { findObject } from './names';

const LEGEND:{ [glyph:string]:TerrainLegend | EntityLegend } = {
	'F': { def: 'forest', height: 0, blocked: true },
	'.': { def: 'grass', height: 0 },
	'@': { kind: 'entity', def: 'player_start', over: '.' },
};

/** A ring of flat grass in the woods, the player's start (a camera no one sees) in a corner. */
const ARENA_CHUNKS = splitGlyphMap('arena', LEGEND, [
	'FFFFFFFFFFFFFFFF',
	'F@.............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'F..............F',
	'FFFFFFFFFFFFFFFF',
]);

/** Blue fights of itself, as a monster does: it goes for whoever is its foe, until none is left. */
const FIGHT:LawSpec = { name: 'fight', watch: 'some(others.filter("enemy"))', arc: 'loop { attack() }', pinned: true };

/** Two knights a few paces apart, facing each other: Red, who thinks, and carries what a trial hands it; Blue, a monster's foe to it. */
const ARENA:Scene = {
	id: 'arena',
	title: 'Arena',
	blurb: 'Two knights on flat ground.',
	look: WORKSHOP_LOOK,
	music: workshopTheme(),
	knowledge: [],
	chunks: ARENA_CHUNKS,
	characters: [
		{
			id: 'Red',
			tags: ['Knight'],
			identity: { role: 'a knight in an arena, against the knight Blue: fight until one of you is down' },
			mind: {},
			kit: { verbs: ['attack', 'cleave', 'stab', 'block', 'wait'] },
			body: { meshID: 'KnightMale', cell: [5, 8], yaw: -Math.PI / 2, hp: FIGHT_HP.Knight },
		},
		{
			id: 'Blue',
			tags: ['Knight', 'Monster'],
			laws: [FIGHT],
			kit: { verbs: ['attack'] },
			body: { meshID: 'KnightFemale', cell: [10, 8], yaw: Math.PI / 2, hp: FIGHT_HP.Knight, equip: ['iron_sword'], evasive: false },
		},
	],
	ambient: 'An arena in the woods.',
	brief: 'Two knights fight on flat ground until one is down.',
	player: { mode: 'camera' },
	direct: (host, director) => director.withRPG(fightVerbs(host)),
};

/** What a run is won by, read as the winner: it stands, and no foe does. */
const WON = 'me.hp > 0 && !some(others.filter("enemy"))';

/** Game seconds a frame of a stage moves on. */
const FRAME = 0.05;

/** Frames a stage plays between turns it gives the page and the models. */
const FRAMES_PER_TURN = 20;

/**
 * This game's trial stages (`withSimulation`): `arena`, where Red fights Blue holding what a trial hands it (a
 * {@link MadeItem}: the item an `item` step would make, as a kind of its own made like another, doing what the step says). Each
 * stage is a world of its own and a director set up as the game's, on the menu's models, played headless. Its clock holds
 * while one of its minds thinks with nothing to do, so a fight goes by what the minds write, not by how long writing takes.
 */
export class ArenaSim implements WorldSim<CharacterCtx> {
	public readonly templates:{ readonly [template:string]:SimTemplate } = {
		arena: {
			help: 'two knights fight on flat ground until one is down, Red with the item',
			seconds: 90,
			measures: { red_wins: { as: 'Red', watch: WON }, blue_wins: { as: 'Blue', watch: WON } },
		},
	};
	/** The item defs the game's own building can put down. An item made in a trial may be made like one of them. */
	private readonly _items:readonly string[];

	constructor(items:readonly string[] = []) {
		this._items = items;
	}

	public async stage(template:string, setup:unknown, seed:number):Promise<SimStage<CharacterCtx>> {
		const world = new DemoWorld();
		world.seed = seed;
		world.playerImperceptible = true;
		const { systems } = spawnScene(world, ARENA);
		const host = new GameHost(world, [], [], ARENA);
		// With the game's verbs and building, an item's effects build here as they would there. Each knight's kit still only fights.
		const craft = new DemoWorldbuilding(host, this._items, {}, `${allocID('arena')}:`);
		const director = ARENA.direct(host, host.configure(new ArcDirector()))
			.withVerbs((v) => addHomeVerbs(v, host).addStockGamemaster())
			.withWorldbuilding(craft);
		const made = setup as MadeItem | undefined;
		// The item is a kind of its own while the stage lasts, so Blue's sword stays a plain one.
		const kind = made?.like === undefined ? undefined : craft.makeItemKind(made.name, made.like);
		const def = kind?.def === undefined ? made && defOfType(made.name) : getDef(kind.def);
		if (made && def) {
			director.withItemBehaviors({ [made.name]: made.behavior });
			equipItem(findObject(world, 'Red')!, instantiateDef(def), world);
		}
		host.bind(director);
		systems.addComponent(DirectorPulse, { director: host });
		world.add(systems);
		await director.connect();
		return {
			director,
			play: async (seconds) => {
				for (let frames = 0; frames * FRAME < seconds;) {
					// A mind writing with nothing to do holds the clock till its model answers; the page and the models get a turn each game second.
					const held = director.minds().some((mind) => director.queue.isThinking(mind.id) && !mind.voice.busy);
					if (held || frames % FRAMES_PER_TURN === 0) {
						await new Promise((next) => setTimeout(next, 0));
					}
					if (!held) {
						world.step(FRAME);
						frames += 1;
					}
				}
			},
			dispose: () => {
				host.dispose();
				world.dispose();
				kind?.undo?.();
			},
		};
	}
}
