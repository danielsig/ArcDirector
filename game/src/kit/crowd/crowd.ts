import { Component } from '@arc-director/kindling';
import { seeded } from 'arc-director';
import { SFX } from '../../audio/sfx';
import { thingAt, type Thing } from '../thing';

/** How far off a crowd is heard, and how high its voices are. */
const HEAR = 11;
const VOICE_HEIGHT = 1.4;
/** How far from its middle each laugh and clink comes from, either way. */
const SPREAD = 3;
/** Seconds between one laugh or clink and the next, at the least and at the most. */
const PAUSE = { least: 1.5, most: 6 } as const;
/** How many in a hundred of them are a laugh rather than a clink of cups. */
const LAUGHS = 60;

/**
 * The sound of a room full of people: a steady murmur of talk, and laughs and clinking cups now here, now there round
 * it, each laugh in a voice of its own. Heard only near it; no one sees it.
 */
export class Crowd extends Component {
	public static override restsUnseen = true;
	private _next = 0;
	private _chance:(()=>number) | undefined;

	public override onEnable():void {
		const { x, y, z } = this.gameObject.transform.position;
		this.gameObject.world?.audio.playLoop(this.loopID(), SFX.murmur, { x, y: y + VOICE_HEIGHT, z, hear: HEAR, falloff: 0.3 });
	}

	public override onDisable():void {
		this.gameObject.world?.audio.stopLoop(this.loopID());
	}

	public override update():void {
		const world = this.gameObject.world;
		if (!world || world.time < this._next) {
			return;
		}
		const { x, y, z } = this.gameObject.transform.position;
		this._chance ??= seeded(Math.floor(x * 131 + z * 17));
		const roll = this._chance;
		const at = { x: x + (roll() * 2 - 1) * SPREAD, y: y + VOICE_HEIGHT, z: z + (roll() * 2 - 1) * SPREAD, hear: HEAR };
		if (roll() * 100 < LAUGHS) {
			world.audio.playSfx(SFX.laugh, { ...at, pitch: 0.7 + roll() * 0.8 });
		}
		else {
			world.audio.playSfx(SFX.clink, at);
		}
		this._next = world.time + PAUSE.least + roll() * (PAUSE.most - PAUSE.least);
	}

	private loopID():string {
		return `crowd:${this.gameObject.id}`;
	}
}

/** Where a crowd is heard: a tavern's room, a market's busy corner. */
export const crowd:Thing = {
	defs: ['crowd'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go = thingAt(chunk, { ...ent, name: undefined }, `crowd_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Crowd');
		go.addComponent(Crowd);
		world.add(go);
	}),
};
