import type { Scene } from './scene';
import { COMBAT } from './combat/combat-scene';
import { DUNGEON } from './dungeon/dungeon-scene';
import { GLEN } from './glen/glen-scene';
import { TOWN } from './town/town-scene';
import { WORKSHOP } from './workshop/workshop-scene';

/** The scenes the main menu shows, in its order. */
export const MENU_SCENES:Scene[] = [COMBAT, TOWN, GLEN, DUNGEON, WORKSHOP];

/** Every scene by id. */
export const SCENES:{ [name:string]:Scene } = Object.fromEntries(MENU_SCENES.map((scene) => [scene.id, scene]));

export const DEFAULT_SCENE_ID = DUNGEON.id;

export function sceneByID(id:string):Scene {
	return SCENES[id] ?? DUNGEON;
}
