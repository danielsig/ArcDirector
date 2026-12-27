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

/** How a line sounds: its voice where it was voiced, and whether it was said into a microphone. */
interface LineSound {
	clip?:AudioClip;
	isSpoken?:boolean;
}

interface Line extends LineSound {
	go:GameObject;
	text:string;
}

/**
 * People in earshot of each other speak in turn. A line waits while anyone within
 * `HEAR_RANGE` is still speaking, or still waiting ahead of it; then its speaker's bubble shows
 * it for as long as it takes to read, and its voice plays as the menu's Voices say: spoken, its own clip where it was
 * voiced, for as long as the clip, and nothing where not (out of the player's hearing, or no voice made in time), or a
 * babble with no speech model at all; babble,
 * a murmur fitted to last as long as the line takes to say. A line said into a microphone plays nothing: whoever said
 * it already did. Only presentation waits: the line was already said (heard, logged, chatted).
 */
export class SpeechQueue {
	private readonly _world:DemoWorld;
	/** Whether there is a speech model to voice lines; without one, Spoken babbles as Babble does. */
	private readonly _canSpeak:()=>boolean;
	private readonly _waiting:Line[] = [];
	private _speaking:{ go:GameObject; until:number }[] = [];

	constructor(world:DemoWorld, canSpeak:()=>boolean) {
		this._world = world;
		this._canSpeak = canSpeak;
	}

	/** Queue a line, sounding as `sound` says. The player never waits: their line starts now, and people in earshot wait for it. */
	public enqueue(go:GameObject, text:string, sound:LineSound = {}):void {
		if (go === this._world.player) {
			this.start({ go, text, ...sound }, this._world.time);
			return;
		}
		this._waiting.push({ go, text, ...sound });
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

	private start({ go, text, clip, isSpoken }:Line, now:number):void {
		const seconds = clip ? secondsOf(clip) : SpeechQueue.secondsFor(text);
		const bubble = go.getOrAddComponent(SpeechBubble);
		bubble.text = text;
		bubble.timestamp = now;
		bubble.until = now + seconds * BUBBLE_LINGER;
		const speaker = go.getComponent(Speaker);
		if (clip && prefs().voices === 'spoken') {
			speaker?.playClip(clip);
		}
		else if ((prefs().voices === 'babble' || (prefs().voices === 'spoken' && !this._canSpeak())) && !isSpoken) {
			speaker?.say(speaker.line(text, seconds));
		}
		this._speaking.push({ go, until: now + seconds });
	}
}
