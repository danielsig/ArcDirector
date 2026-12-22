import { seeded, seedOf, wordKey } from 'arc-director';
import { getOrAdd } from 'arc-director/utils';
import { World, type GameObject, type XZ } from '@arc-director/kindling';
import type { ControlView, EmotePart, ItemState, JsonValue, PanelView } from 'arc-director';
import { Bodiless, Named } from './components';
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

/** Each name's `wordKey`, worked out once: the name index is built again whenever a name changes. */
const looseKeys = new Map<string, string>();

/** The names `go` answers to: its `Named` id, its own id and name, then its aliases. */
function namesOf(go:GameObject):(string | undefined)[] {
	const named = go.getComponent(Named);
	return [named?.id, go.id, go.name, ...named?.aliases ?? []];
}

type NameIndex = {
	/** The frame it was last found to hold at. */
	time:number;
	objects:GameObject[];
	/** What each object answered to as it was built ({@link namesOf}). */
	names:(string | undefined)[][];
	/** Exact id, name or alias → first object's place. */
	exact:Map<string, number>;
	/** The id minds know each object by (`idOf`) → every object of it, in world order. */
	known:Map<string, GameObject[]>;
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

/** A thing's controls as the player's panel shows them. */
export interface ControlPanel {
	thing:string;
	rows:readonly ControlView[];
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
	/** How dark the sky is, 0 in daylight to 1 at night (`SkyClock`): street lamps burn from half. Daylight where no clock runs. */
	public darkness = 0;
	/** Body ids this player has damaged. A party that owns one treats the player as a rival. */
	public playerHits = new Set<string>();
	public arcDirectorOn = true;
	/** Frame history for the stats overlay and `render_stats`. */
	public readonly perf = new PerfHistory();
	public sayOpen = false;
	/** The chat window is open with no say box under it: the arrow keys step through it, and the player walks by WASD alone. */
	public chatTakesArrows = false;
	/** A blow landed, was blocked or went wide (`wound`, `miss`). The host tells the minds, and takes a fallen body off the director. */
	public struck:(blow:Struck)=>void = () => undefined;
	/** The quests pinned to board `id`, that no one has taken. */
	public questsOn:(id:string)=>readonly BoardQuest[] = () => [];
	/** The player reads board `id`. */
	public readBoard:(id:string)=>void = () => {};
	/** The controls on thing `id`, as they stand now for the player; none where it has none. */
	public controlsOn:(id:string)=>readonly ControlView[] = () => [];
	/** The panels on the player's screen, as they stand now. */
	public screenPanels:()=>readonly PanelView[] = () => [];
	/** The player works control `control` of panel `id` (a thing's, or one on the screen) by hand: sets it `to` a value, else presses it. What came of it to tell, if anything. */
	public useControl:(id:string, control:string, to?:JsonValue)=>Promise<string | undefined> = () => Promise.resolve('no director');
	/** The player's hand holds control `control` of panel `id` at `to` this frame (`ControlsFeature.use`, which a value it holds already asks nothing): why not, if refused. */
	public holdControl:(id:string, control:string, to:JsonValue)=>string | undefined = () => 'no director';
	/** The player's hand lets go of control `control` of panel `id` (`ControlsFeature.release`). */
	public releaseControl:(id:string, control:string)=>void = () => {};
	/** The player opens the controls of thing `id`. */
	public openControls:(id:string)=>void = () => {};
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
	private _player:GameObject | undefined;

	/** The body the player drives now: the one that holds {@link PlayerInput}. */
	public get player():GameObject | undefined {
		const held = this._player;
		if (held?.world === this && held.getComponent(PlayerInput)) {
			return held;
		}
		this._player = this.objects.find((go) => go.getComponent(PlayerInput));
		return this._player;
	}

	/**
	 * A number from 0 up to 1 for what `key` decides now (`Bram hit`): the same for the same key, game time and {@link seed}, so
	 * a run can be played again. Whatever chance decides that minds see draws from it: blows, catches, shoppers.
	 */
	public chance(key:string):number {
		return seeded(seedOf(`${this.seed} ${key}`, Math.round(this.time * 1000)))();
	}

	/** Whether `go` has no body ({@link Bodiless}), as the player as a camera: no mind perceives it, a gamemaster's neither, though it is found where it looks from. */
	public isBodiless(go:GameObject):boolean {
		return !!go.getComponent(Bodiless);
	}

	public npcCanSee(go:GameObject):boolean {
		return !this.isBodiless(go) && !(this.playerImperceptible && go === this.player && this.playerHits.size === 0);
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

	/** Every object minds know as `id` (`idOf`), in world order. */
	public knownAs(id:string):readonly GameObject[] {
		return this.nameIndex().known.get(id)?.filter((go) => go.world === this) ?? [];
	}

	private lookUpName(name:string):GameObject | undefined {
		// ArcDirector hands verbs bare names (`bareName`), so only case and spacing are left to forgive.
		const want = name.trim().toLowerCase();
		const index = this.nameIndex();
		const hit = Math.min(index.exact.get(name) ?? Infinity, index.alias.get(want) ?? Infinity);
		if (hit < Infinity) {
			return index.objects[hit];
		}
		const compact = wordKey(want);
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

	/**
	 * Every name each object answers to, by its place in the world: checked once a frame, and built again when objects
	 * have come or gone or one answers to other names.
	 */
	private _names:NameIndex | null = null;

	private nameIndex():NameIndex {
		const old = this._names;
		if (old && old.objects.length === this.objects.length && (old.time === this.time || this.namesHold(old))) {
			old.time = this.time;
			return old;
		}
		const index:NameIndex = { time: this.time, objects: [...this.objects], names: this.objects.map(namesOf), exact: new Map(), known: new Map(), alias: new Map(), loose: [] };
		index.objects.forEach((go, i) => {
			const aliases = index.names[i].slice(3) as string[];
			getOrAdd(index.known, index.names[i][0] || go.id, () => []).push(go);
			for (const id of index.names[i]) {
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

	/** Whether the objects `index` was built from are the world's still, each answering to the same names. */
	private namesHold(index:NameIndex):boolean {
		return index.objects.every((go, i) => {
			const was = index.names[i];
			const named = go.getComponent(Named);
			const aliases = named?.aliases ?? [];
			return go === this.objects[i] && was[0] === named?.id && was[1] === go.id && was[2] === go.name
				&& was.length === 3 + aliases.length && aliases.every((alias, n) => alias === was[3 + n]);
		});
	}
}
