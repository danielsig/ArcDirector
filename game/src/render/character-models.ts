import { registerToonClips, registerToonModel } from '@arc-director/kindling';
import { spaced } from '../spaced';

/** Built by `kindling/scripts/build-models.mjs` (config: `game/models.json`). */
const MODELS_URL = '/models/';

/**
 * A 3D character model: how tall it stands (hat included), whether its voice sits high and it may stand hands on hips
 * and jump for joy, and whether it is a beast: posed from code by a component of its own instead of the shared clips,
 * never the player's, with no pockets, purse or pack, and a collider of its own size (meters across, up and along). Its
 * `dyeable` parts are what a character's `dye` may color, and its `lips` where a cup is lifted to (meters ahead and up of
 * its head's joint, the head held as at rest) on a face lower or higher than most (`Drink`). Its `look` is how it looks in
 * a few words (a man or a woman, about how old, hair, clothes), so what a gamemaster writes of one in it fits.
 */
export interface CharacterModelDef {
	height:number;
	look?:string;
	feminine?:boolean;
	beast?:{ collider:{ x:number; y:number; z:number } };
	dyeable?:{ [part:string]:DyeablePart };
	lips?:{ ahead:number; up:number };
}

/**
 * A part of a model a `dye` colors: its colors near `from`, as near as `threshold` reaches (as a recolor rule's does),
 * and where other parts share its colors, only on the body's `band` of heights (`bandMask`).
 */
export interface DyeablePart {
	from:number;
	threshold:number;
	band?:readonly [number, number];
}

/** Every 3D character, by mesh ID (the GLB's name). */
export const CHARACTER_MODELS:{ [id:string]:CharacterModelDef } = {
	Hero: { height: 1.7 },
	KnightMale: { height: 1.8, look: 'a young man with short dark hair, in dark plate armor and a cloak', lips: { ahead: 0.108, up: -0.035 } },
	KnightFemale: { height: 1.72, look: 'a young woman with a blond ponytail, in white plate armor', feminine: true, dyeable: { armor: { from: 0x8a8494, threshold: 0.06 } } },
	Rogue: { height: 1.72, look: 'a young man with slicked dark hair, in a dark hooded tunic, a dagger on each hip' },
	Scout: { height: 1.6, look: 'a young woman with short red hair, in a short teal tunic', feminine: true },
	Sorceress: { height: 1.7, look: 'a young woman with red skin and long dark hair, in gold beads and loose purple trousers', feminine: true },
	Witch: { height: 1.9, look: 'a young woman with a long dark braid and a wide black hat, in dark armor over a long gown', feminine: true },
	Shaman: { height: 1.8, look: 'a young woman with white braids, face paint and a feathered headdress, in red patterned cloth', feminine: true },
	Robe: { height: 1.75, look: 'a man in a purple hooded robe, his face hidden in shadow but for glowing eyes', dyeable: { robe: { from: 0x2e1a62, threshold: 0.1 } } },
	Merchant: { height: 1.7, look: 'a man with a red beard and a flat cap, in a red vest over a white shirt' },
	Blacksmith: { height: 1.75, look: 'a young man with a short beard and tousled brown hair, in a leather apron' },
	// The shirt's cream is in the whites of the eyes too: the head is above its band.
	VillagerMale: { height: 1.75, look: 'a young man with a short beard and a straw hat, in a white shirt', dyeable: { shirt: { from: 0xd6a67c, threshold: 0.075, band: [0.38, 0.8] } } },
	// Her skin, hair and hat are of the skirt's browns: only what she wears from the waist to the hem is dyed.
	VillagerFemale: { height: 1.7, look: 'a young woman with a braid and a straw hat, in an apron over a long red skirt', feminine: true, dyeable: { skirt: { from: 0x72220e, threshold: 0.045, band: [0.175, 0.6] } } },
	Ghoul: { height: 1.75 },
	SkeletonWarrior: { height: 1.75 },
	SkeletonArcher: { height: 1.7 },
	SkeletonKing: { height: 2.1 },
	// About 0.8 m at the shoulder.
	Wolf: { height: 1, beast: { collider: { x: 0.5, y: 0.85, z: 0.5 } } },
};

/** Models that are not characters, by mesh ID: what characters hold, and the raven. Height in meters. */
export const PROP_MODELS:{ [id:string]:number } = {
	Sword: 1,
	Staff: 1.7,
	ShamanStaff: 1.6,
	ShamanBow: 1.2,
	SkeletalBow: 1.2,
	ShamanArrow: 0.75,
	SkeletalArrow: 0.75,
	Raven: 0.45,
};

/** Whether `meshID` is a built model (a character or a prop), which registers itself with Kindling. */
export function isModel(meshID:string):boolean {
	return !!CHARACTER_MODELS[meshID] || meshID in PROP_MODELS;
}

export function characterModel(meshID:string):CharacterModelDef | undefined {
	return CHARACTER_MODELS[meshID];
}

let pending:Promise<void> | null = null;

/** Registers every character and prop model and the shared clip library, once. */
export function loadCharacterModels():Promise<void> {
	pending ??= Promise.all([
		registerToonClips(`${MODELS_URL}clips.glb`),
		...Object.entries(CHARACTER_MODELS).map(([id, def]) => registerToonModel(id, `${MODELS_URL}${id}.glb`, { height: def.height })),
		...Object.entries(PROP_MODELS).map(([id, height]) => registerToonModel(id, `${MODELS_URL}${id}.glb`, { height })),
	]).then(() => undefined).catch((err:unknown) => {
		pending = null;
		throw err;
	});
	return pending;
}

/** Who the player is when no choice is saved. The player's alone: no NPC wears it. */
export const PLAYER_MODEL = 'Hero';

/** The characters the player can be, for the menu. */
export function characterOptions():{ id:string; label:string }[] {
	return Object.keys(CHARACTER_MODELS)
		.filter((id) => !CHARACTER_MODELS[id]!.beast)
		.map((id) => ({ id, label: spaced(id) }))
		.sort((a, b) => a.label.localeCompare(b.label));
}

/** A saved player choice if it is still a character, else {@link PLAYER_MODEL}. */
export function resolvePlayerKind(kind:string | null | undefined):string {
	const id = kind?.trim() ?? '';
	return CHARACTER_MODELS[id] && !CHARACTER_MODELS[id].beast ? id : PLAYER_MODEL;
}
