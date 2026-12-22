import { allocID, type GameObject, type SfxPatch } from '@arc-director/kindling';
import { ArcDirector, type LawSpec, type MadeItem, type SimStage, type SimTemplate, type WorldSim } from 'arc-director';
import { soundName } from '../audio/sfx';
import { workshopTheme } from '../audio/songs';
import { spawnScene } from '../engine/spawn-scene';
import { DemoWorld } from '../engine/demo-world';
import { DirectorPulse } from '../engine/systems';
import { Vitals } from '../engine/components';
import { getDef } from '../items/defs';
import { equipItem } from '../items/equip';
import { defOfType, instantiateDef } from '../items/instance';
import { WORKSHOP_LOOK } from '../render/look';
import type { Scene } from '../scenes/scene';
import { splitGlyphMap, type EntityLegend, type TerrainLegend } from '../world/decode-glyph-chunk';
import { GameHost } from './adapter';
import { DemoWorldbuilding } from './DemoWorldbuilding';
import { LIFT_KINDS } from '../kit/lift/lift';
import { FIGHT_HP } from './fight';
import { fightVerbs } from './fight-verbs';
import { addHomeVerbs } from './game-verbs';
import { findObject } from './names';
import { prefs } from '../prefs';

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

/** A sound heard while a stage plays: its name, whether the stage made it or the world it is tried for, and when. */
export interface HeardSound {
	name:string;
	isStage:boolean;
	/** Game seconds into the run. */
	at:number;
}

/** A knight of a stage as its view shows it. */
export interface StageKnight {
	id:string;
	x:number;
	z:number;
	hp:number;
	maxHP:number;
	/** The verb it ran last, or none yet. */
	doing:string;
}

/** What the stage playing now shows of itself, from above ({@link ArenaSim.getView}). */
export interface StageView {
	/** Its ground's corners, in meters. */
	from:{ x:number; z:number };
	to:{ x:number; z:number };
	knights:StageKnight[];
	/** The latest sounds, oldest first. */
	sounds:HeardSound[];
	/** Game seconds into the run. */
	seconds:number;
	/** What Red holds, made for the trial. */
	item?:string;
}

/** Sounds a view keeps. */
const SOUNDS_KEPT = 12;

/** What of the stage playing now its view reads. */
interface LiveStage {
	world:DemoWorld;
	knights:GameObject[];
	doing:Map<string, string>;
	sounds:HeardSound[];
	played:()=>number;
	item?:string;
}

/**
 * This game's trial stages (`withSimulation`): `arena`, where Red fights Blue holding what a trial hands it (a
 * {@link MadeItem}: the item an `item` step would make, as a kind of its own made like another, doing what the step says). Each
 * stage is a world of its own and a director set up as the game's, on the menu's models, played headless. Its clock holds
 * while one of its minds thinks with nothing to do, so a fight goes by what the minds write, not by how long writing takes.
 */
export class ArenaSim implements WorldSim<GameObject> {
	public readonly templates:{ readonly [template:string]:SimTemplate } = {
		arena: {
			help: 'two knights fight on flat ground until one is down, Red with the item',
			seconds: 90,
			measures: { red_wins: { as: 'Red', watch: WON }, blue_wins: { as: 'Blue', watch: WON } },
		},
	};
	/** The item defs the game's own building can put down. An item made in a trial may be made like one of them. */
	private readonly _items:readonly string[];
	/** The world each item is tried for: what it plays is listed beside the stage's own sounds. */
	private readonly _home:DemoWorld | undefined;
	private _live:LiveStage | undefined;

	constructor(items:readonly string[] = [], home?:DemoWorld) {
		this._items = items;
		this._home = home;
	}

	/** The stage playing now, from above, with the sounds of it and of the home world; none while none plays. */
	public getView():StageView | undefined {
		const live = this._live;
		const bounds = live?.world.terrain.bounds();
		if (!live || !bounds) {
			return undefined;
		}
		return {
			from: { x: bounds.minX, z: bounds.minZ },
			to: { x: bounds.maxX, z: bounds.maxZ },
			knights: live.knights.map((knight) => {
				const { hp, maxHP } = knight.getComponent(Vitals)!;
				return { id: knight.id, x: knight.transform.position.x, z: knight.transform.position.z, hp: Math.max(0, hp), maxHP, doing: live.doing.get(knight.id) ?? '' };
			}),
			sounds: [...live.sounds],
			seconds: live.played(),
			...live.item === undefined ? {} : { item: live.item },
		};
	}

	public async stage(template:string, setup:unknown, seed:number):Promise<SimStage<GameObject>> {
		const world = new DemoWorld();
		world.seed = seed;
		// Heard only while the minds at work and their simulations are, at the game's own volume; set before anything sounds.
		const hear = ():void => {
			const p = prefs();
			world.audio.muted = p.muted || !p.mindVisuals || !p.simulationSounds;
			world.audio.sfxVolume = p.sfx;
			world.audio.update();
		};
		hear();
		world.playerImperceptible = true;
		const { systems } = spawnScene(world, ARENA);
		const host = new GameHost(world, [], [], ARENA);
		// With the game's verbs and building, an item's effects build here as they would there. Each knight's kit still only fights.
		const craft = new DemoWorldbuilding(host, this._items, {}, `${allocID('arena')}:`);
		const director = ARENA.direct(host, host.configure(new ArcDirector()))
			.withVerbs((v) => addHomeVerbs(v, host).addStockGamemaster())
			.withWorldbuilding(craft)
			// A lift it puts down is worked by a panel of these.
			.withControls({ kinds: LIFT_KINDS });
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
		// When each knight fell, in game seconds into the run.
		const fell = new Map<string, number>();
		const knights = ARENA.characters.map(({ id }) => findObject(world, id)!).filter(Boolean);
		let played = 0;
		const live:LiveStage = { world, knights, doing: new Map(), sounds: [], played: () => played, ...made ? { item: made.name } : {} };
		director.onStep((call) => live.doing.set(call.runner.id, call.verb));
		const heard = (isStage:boolean) => (patch:SfxPatch):void => {
			live.sounds.push({ name: soundName(patch), isStage, at: played });
			live.sounds.splice(0, live.sounds.length - SOUNDS_KEPT);
		};
		world.audio.onPlay = heard(true);
		if (this._home) {
			this._home.audio.onPlay = heard(false);
		}
		this._live = live;
		return {
			director,
			account: () => knights.map((knight) => {
				const { hp, maxHP } = knight.getComponent(Vitals)!;
				const held = made && knight.id === 'Red' ? ` with ${made.name}` : '';
				const down = fell.has(knight.id) ? `, down at ${Math.round(fell.get(knight.id)!)} s` : '';
				return `${knight.id}${held} ${Math.max(0, hp)}/${maxHP} hp${down}`;
			}).join('; ') + ` (${Math.round(played)} s played)`,
			play: async (seconds) => {
				for (let frames = 0; frames * FRAME < seconds;) {
					// A mind writing with nothing to do holds the clock till its model answers; the page and the models get a turn each game second.
					const held = director.minds().some((mind) => director.queue.isThinking(mind.id) && !mind.voice.busy);
					if (held || frames % FRAMES_PER_TURN === 0) {
						await new Promise((next) => setTimeout(next, 0));
						hear();
					}
					if (!held) {
						world.step(FRAME);
						frames += 1;
						played += FRAME;
						knights.filter((knight) => !fell.has(knight.id) && knight.getComponent(Vitals)!.hp <= 0).forEach((knight) => fell.set(knight.id, played));
					}
				}
			},
			dispose: () => {
				if (this._live === live) {
					this._live = undefined;
				}
				if (this._home) {
					this._home.audio.onPlay = undefined;
				}
				host.dispose();
				world.dispose();
				kind?.undo?.();
			},
		};
	}
}
