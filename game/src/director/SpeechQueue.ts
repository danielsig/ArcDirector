import { Speaker, distanceXZ, type GameObject } from '@arc-director/kindling';
import { clamp } from 'arc-director/utils';
import { SpeechBubble } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { prefs } from '../prefs';
import { HEAR_RANGE } from './talk-attend';

/** A breath between one speaker finishing and the next one in earshot starting. */
const TURN_GAP = 0.25;
/** Bubbles stay up as long as the text takes to read, within these bounds (seconds). */
const READ_CHARS_PER_SECOND = 16;
const MIN_SECONDS = 1;
const MAX_SECONDS = 8;
/** A bubble stays up this many times as long as its line takes to say, so it can still be read once the voice is done. */
const BUBBLE_LINGER = 1.5;

type Line = { go:GameObject; text:string };

/**
 * People in earshot of each other speak in turn. A line waits while anyone within
 * `HEAR_RANGE` is still speaking, or still waiting ahead of it; then its speaker's bubble shows
 * it for as long as it takes to read, and with voices on its babble is fitted to last exactly
 * as long. Only presentation waits: the line was already said (heard, logged, chatted).
 */
export class SpeechQueue {
	private readonly _world:DemoWorld;
	private readonly _waiting:Line[] = [];
	private _speaking:{ go:GameObject; until:number }[] = [];

	constructor(world:DemoWorld) {
		this._world = world;
	}

	/** Queue a line. The player never waits: their line starts now, and people in earshot wait for it. */
	public enqueue(go:GameObject, text:string):void {
		if (go === this._world.player) {
			this.start({ go, text }, this._world.time);
			return;
		}
		this._waiting.push({ go, text });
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

	private start({ go, text }:Line, now:number):void {
		const seconds = clamp(text.length / READ_CHARS_PER_SECOND, MIN_SECONDS, MAX_SECONDS);
		const bubble = go.getOrAddComponent(SpeechBubble);
		bubble.text = text;
		bubble.timestamp = now;
		bubble.until = now + seconds * BUBBLE_LINGER;
		if (prefs().voices) {
			const speaker = go.getComponent(Speaker);
			speaker?.say(speaker.line(text, seconds));
		}
		this._speaking.push({ go, until: now + seconds });
	}
}
