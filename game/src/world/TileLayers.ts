import { gridKey, type TileCoord } from '@arc-director/kindling';
import { getOrAdd, isEqual } from 'arc-director/utils';
import type { Tile } from './demo-chunk';
import type { GlyphTerrain } from './GlyphTerrain';

/** The layers drawn over the map's own ground, from the bottom up. */
export enum TileLayer {
	/** What the land plan draws, but its roads. */
	Land,
	/** Ground laid or cleared by hand: a beach, a pond, a dug place. */
	Laid,
	/** The land plan's roads. */
	Road,
	/** What stands on the ground: walls, houses, towers, and the gates and windows in them. */
	Built,
}

/** A tile, or what is made of the tile beneath: a road is a bridge over water. */
export type LayerTile = Tile | ((under:Tile)=>Tile);

/** One piece of a layer: a beach, a wall. In its layer, it lies over each piece of a lower `order`. */
export interface TileSheet {
	readonly layer:TileLayer;
	readonly order:number;
	/** Whose it is, where that is asked ({@link TileLayers.namesAt}). */
	readonly name?:string;
	readonly cells:Map<number, TileCoord>;
}

/** All that is drawn at one cell: the map's own tile, and over it each sheet's, the lowest first. */
interface Stack {
	at:TileCoord;
	ground:Tile;
	tiles:{ sheet:TileSheet; tile:LayerTile }[];
}

/**
 * The ground apart from what is laid and built on it. Every change to the map's tiles is a sheet drawn here, and the
 * terrain shows what all the sheets come to. So a piece taken up shows what is under it, whatever came or went since,
 * and one drawn again with the order it had goes back to its old place.
 */
export class TileLayers {
	private readonly _terrain:GlyphTerrain;
	private readonly _stacks = new Map<number, Stack>();
	/** The cells the terrain does not show as they are now, until the {@link batch} ends. */
	private readonly _stale = new Map<number, TileCoord>();
	private _batches = 0;
	private _nextOrder = 1;
	/** Told of the cells that came to show another tile, once the terrain shows it: what follows from them is drawn then. */
	private readonly _shown:((cells:readonly TileCoord[])=>void) | undefined;

	constructor(terrain:GlyphTerrain, shown?:(cells:readonly TileCoord[])=>void) {
		this._terrain = terrain;
		this._shown = shown;
	}

	/** An empty sheet of `layer`, over all that is there, or at the `order` another had. */
	public createSheet(layer:TileLayer, name?:string, order = this._nextOrder++):TileSheet {
		return { layer, order, name, cells: new Map() };
	}

	/** Each cell of `sheet` made its tile, or left to what is beneath where it is given none. A cell off the map is left out. */
	public draw(sheet:TileSheet, tiles:readonly (readonly [TileCoord, LayerTile | undefined])[]):void {
		this.batch(() => {
			for (const [at, tile] of tiles) {
				const key = gridKey(at.tx, at.tz);
				const ground = this.groundAt(at);
				if (!ground || (!tile && !sheet.cells.has(key))) {
					continue;
				}
				const stack = getOrAdd(this._stacks, key, () => ({ at, ground, tiles: [] }));
				stack.tiles = stack.tiles.filter((one) => one.sheet !== sheet);
				if (tile) {
					const over = stack.tiles.findIndex((one) => one.sheet.layer > sheet.layer || (one.sheet.layer === sheet.layer && one.sheet.order > sheet.order));
					stack.tiles.splice(over < 0 ? stack.tiles.length : over, 0, { sheet, tile });
					sheet.cells.set(key, at);
				}
				else {
					sheet.cells.delete(key);
				}
				this._stale.set(key, at);
			}
		});
	}

	/** All of `sheet` taken up. */
	public erase(sheet:TileSheet):void {
		this.draw(sheet, [...sheet.cells.values()].map((at) => [at, undefined]));
	}

	/** The map's own ground made each tile, under all that is drawn there. */
	public setGround(tiles:readonly (readonly [TileCoord, Tile])[]):void {
		this.batch(() => {
			for (const [at, ground] of tiles) {
				const key = gridKey(at.tx, at.tz);
				getOrAdd(this._stacks, key, () => ({ at, ground, tiles: [] })).ground = ground;
				this._stale.set(key, at);
			}
		});
	}

	/** The map's own ground at `at`, under all that is drawn there. Undefined off the map. */
	public groundAt(at:TileCoord):Tile | undefined {
		return this._stacks.get(gridKey(at.tx, at.tz))?.ground ?? this._terrain.tileAt(at);
	}

	/** The tile at `at`, with nothing over layer `top` drawn, nor the sheets `without`. Undefined off the map. */
	public tileAt(at:TileCoord, top = TileLayer.Built, without?:ReadonlySet<TileSheet>):Tile | undefined {
		const stack = this._stacks.get(gridKey(at.tx, at.tz));
		return stack ? stack.tiles.reduce((under, { sheet, tile }) => (sheet.layer > top || without?.has(sheet) ? under : typeof tile === 'function' ? tile(under) : tile), stack.ground) : this._terrain.tileAt(at);
	}

	/** The tile that `layer` itself draws at `at`. What it only makes of the tile beneath does not count. */
	public tileOn(layer:TileLayer, at:TileCoord):Tile | undefined {
		return this._stacks.get(gridKey(at.tx, at.tz))?.tiles.flatMap(({ sheet, tile }) => (sheet.layer === layer && typeof tile !== 'function' ? [tile] : [])).at(-1);
	}

	/** Whose named sheets lie at `at`, the topmost first. */
	public namesAt(at:TileCoord):string[] {
		return (this._stacks.get(gridKey(at.tx, at.tz))?.tiles ?? []).flatMap(({ sheet }) => sheet.name ?? []).reverse();
	}

	/** Every cell with something drawn on it. */
	public cells():TileCoord[] {
		return [...this._stacks.values()].map(({ at }) => at);
	}

	/** Runs `change`, and shows what it came to once it is done. Until then only this class knows of it, not the terrain. */
	public batch(change:()=>void):void {
		this._batches++;
		try {
			change();
		}
		finally {
			this._batches--;
			if (this._batches === 0) {
				this.show();
			}
		}
	}

	private show():void {
		const changed = [...this._stale].flatMap(([key, at]):[TileCoord, Tile][] => {
			const tile = this.tileAt(at)!;
			if (this._stacks.get(key)?.tiles.length === 0) {
				this._stacks.delete(key);
			}
			return isEqual(tile, this._terrain.tileAt(at)) ? [] : [[at, tile]];
		});
		this._stale.clear();
		if (changed.length > 0) {
			this._terrain.setTiles(changed);
			this._shown?.(changed.map(([at]) => at));
		}
	}
}
