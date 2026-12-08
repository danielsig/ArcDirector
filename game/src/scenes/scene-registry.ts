import type { Scene } from './scene';
import { CAMP } from './camp/camp-scene';
import { COMBAT } from './combat/combat-scene';
import { DUNGEON } from './dungeon/dungeon-scene';
import { GLEN } from './glen/glen-scene';
import { MARKETPLACE } from './marketplace/marketplace-scene';
import { WORKSHOP } from './workshop/workshop-scene';

/** The scenes the main menu shows, in its order. */
export const MENU_SCENES:Scene[] = [COMBAT, MARKETPLACE, GLEN, DUNGEON];

/** Every scene by id: the menu's, and those only a `scene` link opens (the workshop and the camp, which have no menu still). */
export const SCENES:{ [name:string]:Scene } = Object.fromEntries([...MENU_SCENES, WORKSHOP, CAMP].map((scene) => [scene.id, scene]));

export const DEFAULT_SCENE_ID = DUNGEON.id;

export function sceneByID(id:string):Scene {
	return SCENES[id] ?? DUNGEON;
}
