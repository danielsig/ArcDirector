import { lerpAngle, yawToward, type GameObject } from '@arc-director/kindling';
import { clamp } from 'arc-director/utils';
import { NPCInput } from '../characters/NPCInput';
import { PlayerInput } from '../characters/PlayerInput';
import { PlayerPilot } from '../characters/PlayerPilot';
import { Companion, HumanBody, Named } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { findObject } from './names';

/** How far a line is heard clearly, where sound passes (meters). */
export const CLEAR_RANGE = 8;
/** How far a line carries at all (meters). */
export const HEAR_RANGE = 16;
/** Speech bubble and glance toward a speaker last this long. */
export const SPEECH_LIFE = 4.8;

/** Hidden from NPCs unless a participant, except to the companion following them; the player as a camera, from all. */
export function talkNotices(viewer:GameObject, go:GameObject):boolean {
	const world = viewer.world;
	if (!world || world.isBodiless(go)) {
		return false;
	}
	if (world.npcCanSee(go)) {
		return true;
	}
	const bond = viewer.getComponent(Companion);
	return !!bond && (go.id === bond.targetID || go.getComponent(Named)?.id === bond.targetID);
}

export function talkFace(world:DemoWorld, who:string, toward:string):void {
	const character = findObject(world, who);
	const peer = findObject(world, toward);
	// Only someone with a body turns to whoever speaks; a stone spoken to stays as it stands. The player's character turns
	// only while one of its own arcs drives it (a line it says to someone), never out of the player's hands.
	const isSteered = !!character?.getComponent(PlayerInput) && !character.getComponent(PlayerPilot)?.claimed;
	if (!character || !peer || isSteered || !character.getComponent(HumanBody)) {
		return;
	}
	const dx = peer.transform.position.x - character.transform.position.x;
	const dz = peer.transform.position.z - character.transform.position.z;
	if (Math.hypot(dx, dz) < 0.05) {
		return;
	}
	character.transform.yaw = yawToward(dx, dz);
	character.getComponent(NPCInput)?.faceToward(toward, world.time + SPEECH_LIFE);
}

export function facePeer(character:GameObject, dt:number):void {
	const world = character.world;
	const npc = character.getComponent(NPCInput);
	if (!world || !npc?.faceName) {
		return;
	}
	if (Number.isFinite(npc.faceUntil) && world.time >= npc.faceUntil) {
		npc.faceName = null;
		npc.faceUntil = 0;
		return;
	}
	const peer = findObject(world, npc.faceName);
	if (!peer) {
		return;
	}
	const p = character.transform.position;
	const t = peer.transform.position;
	const dx = t.x - p.x;
	const dz = t.z - p.z;
	if (Math.hypot(dx, dz) < 0.05) {
		return;
	}
	character.transform.yaw = lerpAngle(
		character.transform.yaw,
		yawToward(dx, dz),
		clamp(dt * 10, 0, 1),
	);
}
