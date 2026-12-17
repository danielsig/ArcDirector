import type { GameObject } from '@arc-director/kindling';
import type { NamingText, Transfer } from 'arc-director';
import { CharacterPose } from '../../characters/CharacterPose';
import { Seated } from '../../characters/Seated';
import { findObject, nameList } from '../../director/names';
import { HumanBody, idOf, Lock } from '../../engine/components';
import type { DemoWorld } from '../../engine/demo-world';
import { Interior } from '../houses/interior';
import { Furniture, occupantNames } from './furniture';

/** How long a bed holds a sleeper who did not say, game seconds. */
export const SLEEP_SECONDS = 300;

/** The body a move gets in or out of a holder: the character it moves, where its thing is one. */
export function bodyOf(world:DemoWorld, move:Transfer<GameObject>):GameObject | undefined {
	const body = findObject(world, move.thing);
	return body?.getComponent(HumanBody) ? body : undefined;
}

/** The id of the `Furniture` that `id`'s body rests on, if it does: what holds it (`WorldTransfers.getHolder`). */
export function bodyHolder(world:DemoWorld, id:string):string | undefined {
	const seated = findObject(world, id)?.getComponent(Seated);
	const seat = seated?.resting ? world.findByID(seated.seatID) : undefined;
	return seat && idOf(seat);
}

/**
 * Why `body` may not get in or out by `move`: it is a body nothing seats (a beast), or into what is no `Furniture` (a
 * house is gone into on foot), a full one, or a locked one; a gamemaster's `move` opens any lock.
 */
export function holdRefusal(body:GameObject, move:Transfer<GameObject>):NamingText | undefined {
	if (!body.getComponent(Seated)) {
		return (name) => `${name(idOf(body))} cannot get in or out of things`;
	}
	const { to } = move;
	const furniture = to?.getComponent(Furniture);
	if (to && !furniture) {
		return to.getComponent(Interior) ? (name) => `go_to ${name(idOf(to))} to go inside` : (name) => `${name(idOf(to))} holds no one`;
	}
	if (to && furniture!.placeFor(body) < 0) {
		const on = occupantNames(to);
		return (name) => `${nameList(on.map(name))} ${on.length > 1 ? 'are' : 'is'} ${furniture!.kind === 'cart' ? 'in' : 'on'} ${name(idOf(to))}`;
	}
	const shut = [move.from, to].find((holder) => holder !== body && holder?.getComponent(Lock)?.locked);
	return shut && move.verb !== 'move' ? (name) => `${name(idOf(shut))} is locked` : undefined;
}

/**
 * `body` into the holder `move` takes it to, or out of the one it is in: in a posture the verb picks (a rod out to
 * `fish`), a bed's sleeper waking after {@link SLEEP_SECONDS}. Its undo puts it back as it was. Only a body
 * {@link holdRefusal} lets by.
 */
export function hold(body:GameObject, move:Transfer<GameObject>):()=>void {
	const seated = body.getComponent(Seated)!;
	const was = seated.resting ? body.world?.findByID(seated.seatID) : undefined;
	const settle = (seat:GameObject, verb:string):void => {
		body.getComponent(CharacterPose)?.emote.drop();
		seated.settle(seat, { rod: verb === 'fish', seconds: seat.getComponent(Furniture)!.kind === 'bed' ? SLEEP_SECONDS : 0 });
	};
	if (move.to) {
		settle(move.to, move.verb);
	}
	else {
		seated.stand();
	}
	return () => (was ? settle(was, '') : seated.stand());
}
