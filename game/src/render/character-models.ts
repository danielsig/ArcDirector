import { registerToonClips, registerToonModel, type RecolorRule } from '@arc-director/kindling';
import { spaced } from '../spaced';

/** Built by `kindling/scripts/build-models.mjs` (config: `game/models.json`). */
const MODELS_URL = '/models/';

/**
 * A 3D character model: how tall it stands (hat included), whether its voice sits high and it may stand hands on hips
 * and jump for joy, and whether it is a beast: posed from code by a component of its own instead of the shared clips,
 * never the player's, with no pockets, purse or pack, and a collider of its own size (meters across, up and along). Its
 * `dyeable` parts are what a character's `dye` may color, each found by its color on the model's texture (and a mask,
 * where the part's color is found elsewhere too).
 */
export interface CharacterModelDef {
	height:number;
	feminine?:boolean;
	beast?:{ collider:{ x:number; y:number; z:number } };
	dyeable?:{ [part:string]:Omit<RecolorRule, 'to' | 'amount'> };
}

/** A rectangle of a texture, `[u0, v0, u1, v1]` from its top left corner. */
type TextureBox = [number, number, number, number];

function inBox(u:number, v:number, [u0, v0, u1, v1]:TextureBox):boolean {
	return u >= u0 && u <= u1 && v >= v0 && v <= v1;
}

/** A mask of the texture within `boxes`. */
function within(...boxes:TextureBox[]):(u:number, v:number)=>number {
	return (u, v) => (boxes.some((box) => inBox(u, v, box)) ? 1 : 0);
}

/** A mask of the texture outside `boxes`. */
function outside(...boxes:TextureBox[]):(u:number, v:number)=>number {
	return (u, v) => (boxes.some((box) => inBox(u, v, box)) ? 0 : 1);
}

/** Every 3D character, by mesh ID (the GLB's name). */
export const CHARACTER_MODELS:{ [id:string]:CharacterModelDef } = {
	Hero: { height: 1.7 },
	KnightMale: { height: 1.8 },
	KnightFemale: { height: 1.72, feminine: true },
	Rogue: { height: 1.72 },
	Scout: { height: 1.6, feminine: true },
	Sorceress: { height: 1.7, feminine: true },
	Witch: { height: 1.9, feminine: true },
	Shaman: { height: 1.8, feminine: true },
	Robe: { height: 1.75 },
	Merchant: { height: 1.7 },
	Blacksmith: { height: 1.75 },
	// The shirt's cream is in the whites of the eyes too: the faces are left out.
	VillagerMale: { height: 1.75, dyeable: { shirt: { from: 0xdcae83, threshold: 0.065, mask: outside([0.73, 0.42, 0.85, 0.56], [0.38, 0.88, 0.48, 0.99]) } } },
	// Her skin, hat and bodice are of the skirt's browns: only the skirt's piece of the texture is dyed.
	VillagerFemale: { height: 1.7, feminine: true, dyeable: { skirt: { from: 0x7f2b12, threshold: 0.1, mask: within([0, 0.55, 0.45, 1]) } } },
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
