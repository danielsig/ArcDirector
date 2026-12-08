import { Component, captureWorld, resetTime, restoreWorld, saveWorld, Time, type WorldState } from '@arc-director/kindling';
import type { GameHost } from '../director/adapter';
import type { HudUI } from '../ui/hud-model';
import { readSave, respawn, writeSave, type GameSave } from './game-save';
import type { PlayerPose } from './PlayerPose';

/** The scene's one save: the world as a diff of the scene as built, the director, the clock and the player's pose. */
export class SaveSlot extends Component {
	public hud!:HudUI;
	public director!:GameHost;
	public sceneID!:string;
	public pose!:PlayerPose;
	/** The scene as built, before play. Saves are a diff against it. */
	private _fresh:WorldState = {};

	/**
	 * Takes the scene as built, then applies the save when booting from it (minds restore when ArcDirector starts), else
	 * replays the scene's `build` (a save holds it already). Whether it loaded the save.
	 */
	public boot():boolean {
		const world = this.gameObject.world!;
		this._fresh = captureWorld(world);
		const save = readSave(this.sceneID);
		this.hud.savedUTC = save?.savedUTC ?? '';
		if (!save || this.hud.bootFrom !== 'save') {
			const { build } = this.director.scene;
			if (build) {
				this.director.arc?.getWorldbuilding()?.replay(build);
			}
			return false;
		}
		restoreWorld(world, save.world, (recipe) => respawn(world, recipe));
		resetTime(save.time);
		Object.assign(this.director.sceneState(), save.scene);
		this.director.arc?.load(save.director);
		this.pose.apply(save.pose);
		return true;
	}

	public save():GameSave | undefined {
		const world = this.gameObject.world;
		const pose = this.pose.read() ?? undefined;
		const save:GameSave | undefined = world && pose && {
			savedUTC: new Date().toISOString(),
			time: Time.time,
			scene: structuredClone(this.director.sceneState()),
			pose,
			world: saveWorld(world, this._fresh),
			director: this.director.arc?.toJSON() ?? { characters: {}, collectives: {}, memories: [] },
		};
		if (!save || !writeSave(this.sceneID, save)) {
			this.hud.menuNotice = 'Save failed';
			return undefined;
		}
		this.hud.savedUTC = save.savedUTC;
		this.hud.menuNotice = 'Saved';
		return save;
	}
}
