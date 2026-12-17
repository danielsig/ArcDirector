import type { EmoteCall, EmoteDef, EmotesOptions, NamingText, Pose, StepArg } from 'arc-director';
import { EmoteKind } from 'arc-director';
import { mapValues } from 'arc-director/utils';
import type { GameObject } from '@arc-director/kindling';
import { idOf } from '../engine/components';
import { CharacterPose } from '../characters/CharacterPose';
import { EMOTES, type EmoteRow } from '../characters/emote-rows';
import { HeldProps } from '../characters/HeldProps';
import { Seated } from '../characters/Seated';
import { spotBy, wallSpot } from '../characters/wall-spots';
import type { GameHost } from './adapter';
import { isRival } from './fight';
import type { CharacterCtx } from './game-types';
import { findObject, isLiving } from './names';

/** How far from the edge of a thing an emote is done by it, where its row does not say (m). */
const BY_GAP = 0.8;

type Call = EmoteCall<CharacterCtx>;
type Args = { readonly [arg:string]:StepArg };

/** How this game shows emotes, for `withEmotes`: `rows` by each body's `EmoteMove`. */
export function emoteHost(host:GameHost, rows:{ readonly [emote:string]:EmoteRow } = EMOTES):EmotesOptions<CharacterCtx> {
	host.world.emoteOver = (character, part) => host.arc?.getEmotes()?.end(character.id, part);
	const show = (row:EmoteRow, { ctx, target, spot, isResumed }:Call, { duration }:Args, isWaiting?:boolean):number => {
		const [x, z] = spot?.facing ?? [];
		const durations = row.durations ?? {};
		const [first] = Object.values(durations);
		// Asleep, it neither reacts nor is made to.
		return ctx.character.getComponent(Seated)?.asleep ? 0 : ctx.character.getComponent(CharacterPose)?.emote.play({
			row,
			target: target === undefined ? undefined : findObject(host.world, target),
			facing: x === undefined || z === undefined ? undefined : { x, z },
			seconds: durations[String(duration)] ?? first,
			isWaiting,
			isResumed,
		}) ?? 0;
	};
	const spotFor = (row:EmoteRow, { ctx, target }:Call):Pose | undefined => {
		const at = target === undefined ? undefined : findObject(host.world, target);
		const spot = row.side ? wallSpot(ctx.character, row.side, at) : spotBy(ctx.character, at, row.gap ?? BY_GAP);
		return spot && { point: [spot.at.x, spot.at.z], facing: [spot.facing.x, spot.facing.z] };
	};
	return {
		emotes: mapValues(rows, (row):EmoteDef<CharacterCtx> => {
			const shown = {
				...row.durations ? { args: { duration: Object.keys(row.durations) } } : {},
				play: (call:Call, args:Args) => show(row, call, args),
			};
			return row.kind === EmoteKind.With ? { ...row, ...shown, invite: (call:Call, args:Args) => void show(row, call, args, true) }
				: row.kind === EmoteKind.At ? { ...row, ...shown, getSpot: (call:Call) => spotFor(row, call) }
					: { ...row, ...shown };
		}),
		stop: (character, part) => findObject(host.world, character.id)?.getComponent(CharacterPose)?.emote.stop(part),
		// The player answers by an emote of its own; whoever has no mind to answer with joins in.
		canJoinUnasked: (partner) => !partner.mind && partner !== host.playerCharacter,
	};
}

/** Why `character` cannot do the emote `args` name, by the bodies there are: none for it, its hands full, or a partner who cannot or will not. */
export function emoteRefusal(host:GameHost, character:GameObject, { action, target }:{ readonly [name:string]:unknown }, rows:{ readonly [emote:string]:EmoteRow } = EMOTES):NamingText | undefined {
	const row = typeof action === 'string' && Object.hasOwn(rows, action) ? rows[action] : undefined;
	if (!row) {
		return undefined;
	}
	const partner = row.kind === EmoteKind.With && typeof target === 'string' ? findObject(host.world, target) : undefined;
	if (!character.getComponent(CharacterPose)?.emote.canShow(row)) {
		return 'your body cannot do that';
	}
	if (hasFull(character, row)) {
		return 'your hands are full';
	}
	if (!partner) {
		return undefined;
	}
	const id = idOf(partner);
	if (!isLiving(partner) || partner.getComponent(Seated)?.asleep || isRival(host, character, partner)) {
		return (name) => `${name(id)} does not join`;
	}
	if (!partner.getComponent(CharacterPose)?.emote.canShow(row)) {
		return (name) => `${name(id)} cannot do that`;
	}
	return hasFull(partner, row) ? (name) => `${name(id)}'s hands are full` : undefined;
}

/** Whether a hand `row` takes holds something. */
function hasFull(character:GameObject, row:EmoteRow):boolean {
	const held = character.getComponent(HeldProps);
	return !!row.hands?.some((hand) => held?.prop(hand));
}
