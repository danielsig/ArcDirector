import { seeded, seedOf, wordKey } from 'arc-director';
import { World, type GameObject, type XZ } from '@arc-director/kindling';
import type { EmotePart, ItemState } from 'arc-director';
import { Named } from './components';
import { PlayerInput } from '../characters/PlayerInput';
import { PerfHistory } from './PerfHistory';
import type { DemoChunk } from '../world/demo-chunk';
import { GlyphTerrain } from '../world/GlyphTerrain';
import type { Struck } from '../director/fight';
import { Weather } from '../director/weather';

/** Kindling hands back this game's world, chunks and terrain (`go.world`, `world.terrain`, `tileAtWorld`). */
declare module '@arc-director/kindling' {
	interface KindlingTypes {
		world:DemoWorld;
		chunk:DemoChunk;
		terrain:GlyphTerrain;
	}
}

/** ArcDirector hands verbs bare names (`bareName`), so only case and spacing are left to forgive. */
function nameQuery(name:string):{ want:string; compact:string } {
	const s = name.trim().toLowerCase();
	return { want: s, compact: wordKey(s) };
}

/** Each name's `wordKey`, worked out once: the name index is built again every frame. */
const looseKeys = new Map<string, string>();

type NameIndex = {
	time:number;
	objects:GameObject[];
	/** Exact id, name or alias → first object's place. */
	exact:Map<string, number>;
	/** Lowercase alias → first object's place. */
	alias:Map<string, number>;
	/** Every name, lowercase and as bare letters and digits, in world order. */
	loose:{ go:GameObject; lower:string; key:string }[];
};

/** A quest as its note on a board says it. */
export interface BoardQuest {
	name:string;
	text:string;
}

export class DemoWorld extends World {
	public override readonly terrain:GlyphTerrain = new GlyphTerrain(this);
	/** Where the mouse points on the ground (the crosshair while the pointer is locked). Set by `GroundPick`. */
	public groundHit:XZ | undefined;
	public hudMessage = '';
	public hudMessageTimestamp = 0;
	public hudMessageLife = 3.2;
	public playerImperceptible = false;
	/** What the sky is doing (`Weather`): the `weather` dial sets it, and `Snowfall` draws snow while it is `snow`. */
	public weather:Weather = Weather.Clear;
	/** Body ids this player has damaged. A party that owns one treats the player as a rival. */
	public playerHits = new Set<string>();
	public arcDirectorOn = true;
	/** Frame history for the stats overlay and `render_stats`. */
	public readonly perf = new PerfHistory();
	public sayOpen = false;
	/** A blow landed, was blocked or went wide (`wound`, `miss`). The host tells the minds, and takes a fallen body off the director. */
	public struck:(blow:Struck)=>void = () => undefined;
	/** The quests pinned to board `id`, that no one has taken. */
	public questsOn:(id:string)=>readonly BoardQuest[] = () => [];
	/** The player reads board `id`. */
	public readBoard:(id:string)=>void = () => {};
	/** The player's character runs this arc, as an NPC would. Rejects when it cannot: no director running, or no such verb here. */
	public enact:(arc:string)=>Promise<{ status:'ok' | 'failed' | 'stopped'; reason?:string }> = () => Promise.reject(new Error('no director'));
	/** `character` did a verb by the game's own hand (a player's click), not by an Arc: ArcDirector hears it as that verb's step (`ArcDirector.reportStep`). Without a director, nothing. */
	public reportStep:(character:GameObject, verb:string, args:{ readonly [arg:string]:string })=>void = () => undefined;
	/** Whether `viewer` knows what `holder` carries, as ArcDirector has it (`canSeeInventoryOf`). Without a director, no. */
	public canSeeInventoryOf:(viewer:GameObject, holder:GameObject)=>boolean = () => false;
	/** `character` just caught `name`, fishing. */
	public caught:(character:GameObject, name:string)=>void = () => undefined;
	/** Every value an item of def `defID` that keeps `state` has now, as ArcDirector works them out (`stateNow`). Without a director, `state`. */
	public itemStateNow:(defID:string, state:ItemState | undefined)=>ItemState = (defID, state) => state ?? {};
	/** `character`'s body ended the emote on `part` of it: it walks off, was hit, fell. */
	public emoteOver:(character:GameObject, part:EmotePart)=>void = () => undefined;
	/** What this world's chance is drawn from ({@link chance}): a stage of a trial sets its own, so its seed decides its fights. */
	public seed = 0;

	/**
	 * A number from 0 up to 1 for what `key` decides now (`Bram hit`): the same for the same key, game time and {@link seed}, so
	 * a run can be played again. Whatever chance decides that minds see draws from it: blows, catches, shoppers.
	 */
	public chance(key:string):number {
		return seeded(seedOf(`${this.seed} ${key}`, Math.round(this.time * 1000)))();
	}

	/** Whether `go` is the player as a camera, with no body: no mind perceives it, a gamemaster's neither, though it is found where it looks from. */
	public isBodiless(go:GameObject):boolean {
		return go.getComponent(PlayerInput)?.embodied === false;
	}

	public npcCanSee(go:GameObject):boolean {
		return !this.isBodiless(go) && !(this.playerImperceptible && go.id === 'Player' && this.playerHits.size === 0);
	}

	public setMessage(text:string, life = 3.2):void {
		this.hudMessage = text;
		this.hudMessageTimestamp = this.time;
		this.hudMessageLife = life;
	}

	/**
	 * The object called `name`: an exact id, name or alias first (aliases also in any case), else
	 * the first whose name loosely matches (same letters and digits, or a long name inside a query of several words).
	 * Earlier objects win. Looked up in {@link nameIndex}, not by scanning the world.
	 */
	public findNamed(name:string):GameObject | undefined {
		const found = this.lookUpName(name);
		if (found && found.world !== this) {
			// Swapped out since the index was built (as many removed as added this frame).
			this._names = null;
			return this.lookUpName(name);
		}
		return found;
	}

	private lookUpName(name:string):GameObject | undefined {
		const { want, compact } = nameQuery(name);
		const index = this.nameIndex();
		const hit = Math.min(index.exact.get(name) ?? Infinity, index.alias.get(want) ?? Infinity);
		if (hit < Infinity) {
			return index.objects[hit];
		}
		// A query of one word (`MeadowBench`) is a thing's own name, and a numbered one (`Chest 7`) is one of many. Neither is
		// matched by a name inside it (`Meadow`, `Chest`), so a thing that is gone is not found, and a free number stays free.
		const isOwn = /\d/.test(compact) || !/\s/.test(want.trim());
		for (const entry of index.loose) {
			if (entry.lower === want || entry.key === compact || (!isOwn && entry.key.length >= 5 && compact.includes(entry.key))) {
				return entry.go;
			}
		}
		return undefined;
	}

	/** Every name each object answers to, by its place in the world; built once a frame and again when objects come or go. */
	private _names:NameIndex | null = null;

	private nameIndex():NameIndex {
		const old = this._names;
		if (old && old.time === this.time && old.objects.length === this.objects.length) {
			return old;
		}
		const index:NameIndex = { time: this.time, objects: [...this.objects], exact: new Map(), alias: new Map(), loose: [] };
		index.objects.forEach((go, i) => {
			const named = go.getComponent(Named);
			const aliases = named?.aliases ?? [];
			for (const id of [named?.id, go.id, go.name, ...aliases]) {
				if (!id) {
					continue;
				}
				if (!index.exact.has(id)) {
					index.exact.set(id, i);
				}
				const lower = id.toLowerCase();
				index.loose.push({ go, lower, key: looseKeys.get(lower) ?? looseKeys.set(lower, wordKey(lower)).get(lower)! });
			}
			for (const alias of aliases) {
				const lower = alias.toLowerCase();
				if (!index.alias.has(lower)) {
					index.alias.set(lower, i);
				}
			}
		});
		this._names = index;
		return index;
	}
}
