import type { Dial } from 'arc-director';
import { prefs, setPrefs, type PlayerMode } from '../prefs';

/** How the player takes part, as a gamemaster sets it: seen and heard with a body, or watching unseen. */
const TAKES_PART = { participant: 'participant', observer: 'observer' } as const;

/**
 * The `player` dial: whether the player is a `participant` (a body others see, hear and reach) or an `observer`
 * (unseen by all). Back to observer, a player who watched as a bodiless camera before becomes one again.
 */
export function playerDial():Dial<unknown> {
	let unseen:PlayerMode = prefs().player === 'participant' ? 'observer' : prefs().player;
	return {
		options: Object.values(TAKES_PART),
		help: 'how the Player takes part: participant, with a body others see, hear and reach; observer, unseen. Set participant only when trying out what you made needs a body (to be hit, carried or seen), and only once the Reviewer has approved it',
		get: () => (prefs().player === 'participant' ? TAKES_PART.participant : TAKES_PART.observer),
		set: (value) => {
			const before = prefs().player;
			if (before !== 'participant') {
				unseen = before;
			}
			setPrefs({ player: value === TAKES_PART.participant ? 'participant' : unseen });
			return { ok: true, undo: () => {
				setPrefs({ player: before });
			} };
		},
	};
}
