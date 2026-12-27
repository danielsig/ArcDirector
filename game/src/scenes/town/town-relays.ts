import type { ArcDirector, RelaySpec } from 'arc-director';
import type { GameObject } from '@arc-director/kindling';
import { findObject } from '../../director/names';
import type { GameHost } from '../../director/adapter';
import { idOf } from '../../engine/components';
import { itemID } from '../../items/instance';
import { findCarried } from '../../items/inventory';

/** The watchwoman's echo charm, carried at the bridge: an open mic. */
export const BRIDGE_CHARM = 'BridgeCharm';
/** The reeve's echo charm, the bridge charm's pair: push-to-talk, so what is said beside him stays there. */
export const REEVE_CHARM = 'ReeveCharm';
/** The reeve's scrying bowl: it shows whoever looks into it beside him what the raven on the bridge sees. */
export const SCRYING_BOWL = 'ScryingBowl';
/** The raven on the bridge, the town's first: the bowl's eye, which keeps ten minutes of what it sees. */
const RAVEN = 'Raven1';

/** Who of the cast carries `item` now, by id; no one while it lies about. */
function holderOf(host:GameHost, director:ArcDirector<GameObject>, item:string):string | undefined {
	return director.characters().map(({ id }) => id).find((id) => {
		const go = findObject(host.world, id);
		return !!go && !!findCarried(go, (carried) => itemID(carried) === item);
	});
}

/**
 * The watch's pair of echo charms, a handset each on the feed `watch`: whoever holds one says into it what the other's
 * holder hears, wherever they stand. A line the hero played hears over one shows on the screen's message line. And the
 * raven on the bridge, an eye on the feed `bridge`, which the reeve's scrying bowl shows whoever holds it and those beside them.
 */
export function addTownRelays(host:GameHost, director:ArcDirector<GameObject>):ArcDirector<GameObject> {
	const charm = (id:string, isPushToTalk:boolean):RelaySpec => ({ on: () => holderOf(host, director, id), feed: 'watch', hears: 0, plays: 0, isPushToTalk });
	const talk = director.getTalk()!;
	// Talk as the game set it up, with one more listener.
	talk.configure({
		...talk.sense,
		onHeard: (listenerID, line) => {
			const played = host.world.player;
			if (line.via && played && idOf(played) === listenerID) {
				host.world.setMessage(line.text, 8);
			}
		},
	});
	return director.addRelays({
		[BRIDGE_CHARM]: charm(BRIDGE_CHARM, false),
		[REEVE_CHARM]: charm(REEVE_CHARM, true),
		[RAVEN]: { feed: 'bridge', sees: 20, keeps: 600 },
		[SCRYING_BOWL]: { on: () => holderOf(host, director, SCRYING_BOWL), feed: 'bridge', shows: 2 },
	});
}
