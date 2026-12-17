import { Rigidbody, type GameObject, type Vec3 } from '@arc-director/kindling';
import { clamp } from 'arc-director/utils';

/** How long what the HUD pins over a character takes to fade out once hidden, or back in once seen, s. */
const FADE = 0.2;
/** How far short of the point over the head the camera's line stops, m, so the character's own body never counts. */
const SHORT = 0.25;
/** Each character's moment in the second is a golden-ratio share past the one before, so no two checks land close. */
const GOLDEN = 0.618034;
/** Unshown this long, a character is looked for again as soon as it shows, s. */
const STALE = 0.5;
/** Unshown this long, a character is forgotten, s. */
const FORGET = 5;

/** What the camera last made of one character. */
interface Sighting {
	/** Its moment in each second, 0 to 1. */
	phase:number;
	/** The whole second, offset by `phase`, it was last looked for in. */
	slot:number;
	seen:boolean;
	/** How much shows, 0 to 1, easing toward `seen`. */
	shown:number;
	/** World time it last showed. */
	shownAt:number;
}

/** Whether `go` is `of` or something `of` holds. */
function isPartOf(go:GameObject, of:GameObject):boolean {
	for (let at:GameObject | undefined = go; at; at = at.parent) {
		if (at === of) {
			return true;
		}
	}
	return false;
}

/**
 * Whether the camera sees what the HUD pins over each character (names, bars, bubbles, slates): a `World.linecast`
 * from the camera to a point over the head, stopped by anything solid that does not move (walls, shut doors, rock),
 * never by a body. Each character is looked for once a second, at a moment of its own in the second, so the lines are
 * spread over the frames; between looks the answer is kept, and what shows fades toward it.
 */
export class OverheadSight {
	private readonly _sightings = new Map<GameObject, Sighting>();
	/** Characters met, which gives each next one its moment. */
	private _met = 0;
	/** The whole second the forgotten were last dropped in. */
	private _sweptIn = -1;
	/** Where the line ends, reused. */
	private readonly _to:Vec3 = { x: 0, y: 0, z: 0 };

	/**
	 * How much of what the HUD pins over `go`, at `at`, shows, 0 to 1, as the camera at `eye` sees it: looked for when
	 * its moment in the second comes, or at once when it first shows. Called each frame it shows; the fade moves on by
	 * the time since.
	 */
	public shownOf(go:GameObject, at:Vec3, eye:Vec3):number {
		const now = go.world?.time ?? 0;
		this.forgetUnshown(now);
		const sighting = this._sightings.get(go);
		const since = sighting ? now - sighting.shownAt : Infinity;
		if (!sighting || since < 0 || since > STALE) {
			return this.lookAnew(go, sighting, at, eye, now);
		}
		const slot = Math.floor(now + sighting.phase);
		if (slot !== sighting.slot) {
			sighting.slot = slot;
			sighting.seen = this.isSeen(go, at, eye);
		}
		const step = since / FADE;
		sighting.shown = clamp(sighting.shown + (sighting.seen ? step : -step), 0, 1);
		sighting.shownAt = now;
		return sighting.shown;
	}

	/** Looks for `go` now and shows it as found, without a fade: it was not showing. */
	private lookAnew(go:GameObject, known:Sighting | undefined, at:Vec3, eye:Vec3, now:number):number {
		const sighting = known ?? { phase: (this._met++ * GOLDEN) % 1, slot: 0, seen: true, shown: 1, shownAt: now };
		this._sightings.set(go, sighting);
		sighting.slot = Math.floor(now + sighting.phase);
		sighting.seen = this.isSeen(go, at, eye);
		sighting.shown = sighting.seen ? 1 : 0;
		sighting.shownAt = now;
		return sighting.shown;
	}

	/** Whether nothing solid and still stands on the line from `eye` to just short of `at`. */
	private isSeen(go:GameObject, at:Vec3, eye:Vec3):boolean {
		const world = go.world;
		const [dx, dy, dz] = [at.x - eye.x, at.y - eye.y, at.z - eye.z];
		const length = Math.hypot(dx, dy, dz);
		if (!world || length <= SHORT) {
			return true;
		}
		const k = (length - SHORT) / length;
		this._to.x = eye.x + dx * k;
		this._to.y = eye.y + dy * k;
		this._to.z = eye.z + dz * k;
		return !world.linecast(eye, this._to, { filter: (other) => !other.getComponent(Rigidbody) && !isPartOf(other, go) });
	}

	/** Drops, once a second, the characters that have not shown for a while. */
	private forgetUnshown(now:number):void {
		const second = Math.floor(now);
		if (second === this._sweptIn) {
			return;
		}
		this._sweptIn = second;
		for (const [go, sighting] of this._sightings) {
			if (now - sighting.shownAt > FORGET || now < sighting.shownAt) {
				this._sightings.delete(go);
			}
		}
	}
}
