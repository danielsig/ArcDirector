import { Speaker, distanceXZ, type AudioClip, type GameObject } from '@arc-director/kindling';
import { secondsOf, secondsToSay } from 'arc-director';
import { clamp } from 'arc-director/utils';
import { SpeechBubble } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { prefs } from '../prefs';
import { HEAR_RANGE } from './talk-attend';

/** A breath between one speaker finishing and the next one in earshot starting. */
const TURN_GAP = 0.25;
/** A line is spoken as long as it takes to say, within these bounds (seconds). */
const MIN_SECONDS = 1;
const MAX_SECONDS = 8;
/** A bubble stays up this many times as long as its line takes to say, so it can still be read once the voice is done. */
const BUBBLE_LINGER = 3;

type Line = { go:GameObject; text:string; clip?:AudioClip };

/**
 * People in earshot of each other speak in turn. A line waits while anyone within
 * `HEAR_RANGE` is still speaking, or still waiting ahead of it; then its speaker's bubble shows
 * it for as long as it takes to read, and its voice plays: its own clip where it was voiced, for as long as the clip,
 * else a babble fitted to last as long as the line takes to say. Only presentation waits: the line was already said
 * (heard, logged, chatted).
 */
export class SpeechQueue {
	private readonly _world:DemoWorld;
	private readonly _waiting:Line[] = [];
	private _speaking:{ go:GameObject; until:number }[] = [];

	constructor(world:DemoWorld) {
		this._world = world;
	}

	/** Queue a line, voiced as `clip` if it was. The player never waits: their line starts now, and people in earshot wait for it. */
	public enqueue(go:GameObject, text:string, clip?:AudioClip):void {
		if (go === this._world.player) {
			this.start({ go, text, clip }, this._world.time);
			return;
		}
		this._waiting.push({ go, text, clip });
		this.update();
	}

	/** Start every waiting line that nobody in earshot is in the way of. Call every frame. */
	public update():void {
		const now = this._world.time;
		this._speaking = this._speaking.filter((s) => now < s.until + TURN_GAP && s.go.world === this._world);
		const held:Line[] = [];
		for (const line of this._waiting.splice(0)) {
			if (line.go.world !== this._world) {
				continue;
			}
			const near = (other:GameObject):boolean => distanceXZ(line.go, other) <= HEAR_RANGE;
			if (this._speaking.some((s) => near(s.go)) || held.some((h) => near(h.go))) {
				held.push(line);
				continue;
			}
			this.start(line, now);
		}
		this._waiting.push(...held);
	}

	/** The seconds `text` is spoken for: its voice, and the `say` step that says it (`withTalk({ lasts })`). */
	public static secondsFor(text:string):number {
		return clamp(secondsToSay(text), MIN_SECONDS, MAX_SECONDS);
	}

	private start({ go, text, clip }:Line, now:number):void {
		const seconds = clip ? secondsOf(clip) : SpeechQueue.secondsFor(text);
		const bubble = go.getOrAddComponent(SpeechBubble);
		bubble.text = text;
		bubble.timestamp = now;
		bubble.until = now + seconds * BUBBLE_LINGER;
		const speaker = go.getComponent(Speaker);
		if (clip && prefs().voices === 'spoken') {
			speaker?.playClip(clip);
		}
		else if (prefs().voices !== 'off') {
			speaker?.say(speaker.line(text, seconds));
		}
		this._speaking.push({ go, until: now + seconds });
	}
}
