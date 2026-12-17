import { CameraRig, type GameObject } from '@arc-director/kindling';
import { lookYaw } from '../characters/look-yaw';
import { NPCInput } from '../characters/NPCInput';
import { PlayerInput } from '../characters/PlayerInput';
import { PlayerPilot } from '../characters/PlayerPilot';
import { idOf } from '../engine/components';
import type { GameHost } from './adapter';

/** Switches the mind of `id`, if it has one, on or off, and says so in the AI log as `why`. */
function setMindOn(host:GameHost, id:string, isOn:boolean, why:string):void {
	const arc = host.arc;
	if (!arc?.character(id)?.mind) {
		return;
	}
	arc.queue.setAiOn(id, isOn);
	arc.log({ name: id, message: why });
}

/** Leaves `body` standing where it is: nowhere to walk to. */
function halt(body:GameObject):void {
	const npc = body.getComponent(NPCInput);
	if (npc) {
		npc.destinationPoint = null;
	}
}

/**
 * The player takes over `to` from the body it drives now ({@link DemoWorld.player}). The mind of the body taken stops
 * thinking and what it was doing ends; the player's input and pilot move across, looking the way `to` faces; the one
 * left stands where it is, and its mind is on again, thinking at its next wake. Neither queues a thought. The camera
 * and every gamemaster that looked from the one left follow `to`, and the scene's state keeps whom the player plays.
 */
export function playAs(host:GameHost, to:GameObject):void {
	const world = host.world;
	const from = world.player;
	if (!from || from === to) {
		return;
	}
	const toID = idOf(to);
	const fromID = idOf(from);
	host.sceneState().played = to.id;
	setMindOn(host, toID, false, 'played, mind off');
	host.arc?.character(toID)?.replaceProgram();
	halt(to);
	from.getComponent(PlayerPilot)?.interrupt();
	from.removeComponent(PlayerPilot);
	from.removeComponent(PlayerInput);
	halt(from);
	const yaw = lookYaw(to);
	to.addComponent(PlayerInput, { lookYaw: yaw });
	to.addComponent(PlayerPilot);
	setMindOn(host, fromID, true, 'mind on');
	world.findByID('MainCamera')?.getComponent(CameraRig)?.follow(to.id, yaw);
	for (const gamemaster of host.arc?.gamemasters() ?? []) {
		if (gamemaster.vantage === fromID) {
			gamemaster.vantage = toID;
		}
	}
}

/** The player plays again whichever of the scene's heroes its state says it played (a loaded save's). */
export function playSaved(host:GameHost):void {
	const id = host.sceneState().played;
	const hero = id !== undefined && host.scene.heroes?.includes(id) ? host.world.findByID(id) : undefined;
	if (hero) {
		playAs(host, hero);
	}
}
