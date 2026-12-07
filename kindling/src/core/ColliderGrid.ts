import type { BoxCollider } from './BoxCollider.js';

/** A collider in the grid: the cells its footprint covered where it was last placed, and the last walk that met it. */
interface Placed {
	readonly col:BoxCollider;
	minTx:number;
	minTz:number;
	maxTx:number;
	maxTz:number;
	walk:number;
}

/** Cells the table starts with room for; it doubles whenever half its slots are taken. */
const START_SLOTS = 1 << 12;

/** Where in the table cell `tx`, `tz` is looked for first. */
function hashOf(tx:number, tz:number):number {
	return Math.imul(tx, 73856093) ^ Math.imul(tz, 19349663);
}

/**
 * A world's colliders, each in every grid cell its footprint (pad included) touches, as of where it was last
 * `place`d: `BoxCollider` places itself when enabled and leaves when disabled, and `World.reindex` places every
 * enabled one again, which moves it only when it has crossed into other cells. Cells are the terrain's tiles. A cell
 * is an open-addressing slot keyed by its tile coordinates; it keeps its list once made, and a collider leaves a
 * list by swapping in the list's last.
 */
export class ColliderGrid {
	private readonly _placed = new Map<BoxCollider, Placed>();
	private _size:number;
	private _tx = new Int32Array(START_SLOTS);
	private _tz = new Int32Array(START_SLOTS);
	private _cells:(Placed[] | undefined)[] = new Array(START_SLOTS);
	private _used = 0;
	private _walk = 0;

	constructor(
		/** The cell edge: the terrain's tile size. When it changes, every collider is placed again. */
		private readonly _cellSize:()=>number,
	) {
		this._size = _cellSize();
	}

	/** Whether `col` is in the grid. */
	public holds(col:BoxCollider):boolean {
		return this._placed.has(col);
	}

	/** Puts `col` in the cells its footprint touches where it stands now, moving it only when those changed. */
	public place(col:BoxCollider):void {
		this.sync();
		const p = col.gameObject.transform.position;
		const round = col.shape === 'cylinder';
		const hx = (round ? Math.max(col.size.x, col.size.z) : col.size.x) * 0.5 + col.pad;
		const hz = (round ? Math.max(col.size.x, col.size.z) : col.size.z) * 0.5 + col.pad;
		const size = this._size;
		const [minTx, minTz] = [Math.floor((p.x - hx) / size), Math.floor((p.z - hz) / size)];
		const [maxTx, maxTz] = [Math.floor((p.x + hx) / size), Math.floor((p.z + hz) / size)];
		let placed = this._placed.get(col);
		if (placed && placed.minTx === minTx && placed.minTz === minTz && placed.maxTx === maxTx && placed.maxTz === maxTz) {
			return;
		}
		if (placed) {
			this.unlink(placed);
			Object.assign(placed, { minTx, minTz, maxTx, maxTz });
		}
		else {
			placed = { col, minTx, minTz, maxTx, maxTz, walk: 0 };
			this._placed.set(col, placed);
		}
		this.link(placed);
	}

	/** Takes `col` out of the grid. */
	public drop(col:BoxCollider):void {
		const placed = this._placed.get(col);
		if (placed) {
			this.unlink(placed);
			this._placed.delete(col);
		}
	}

	/** Calls `fn` once with each collider in any cell from `minTx`, `minTz` to `maxTx`, `maxTz`, inclusive. */
	public forEachIn(minTx:number, minTz:number, maxTx:number, maxTz:number, fn:(col:BoxCollider)=>void):void {
		this.sync();
		for (let tz = minTz; tz <= maxTz; tz++) {
			for (let tx = minTx; tx <= maxTx; tx++) {
				const cell = this.cell(tx, tz, false);
				for (let i = 0; cell && i < cell.length; i++) {
					const placed = cell[i]!;
					// Once: in the first cell of the range that it covers.
					if (tx === Math.max(placed.minTx, minTx) && tz === Math.max(placed.minTz, minTz)) {
						fn(placed.col);
					}
				}
			}
		}
	}

	/** Starts a walk over cells: {@link forEachNew} then gives each collider once in it. */
	public newWalk():number {
		this.sync();
		return ++this._walk;
	}

	/** Calls `fn` with each collider in cell `tx`, `tz` that walk `walk` has not met yet (met again only after another walk ran in between). */
	public forEachNew(tx:number, tz:number, walk:number, fn:(col:BoxCollider)=>void):void {
		const cell = this.cell(tx, tz, false);
		for (let i = 0; cell && i < cell.length; i++) {
			const placed = cell[i]!;
			if (placed.walk !== walk) {
				placed.walk = walk;
				fn(placed.col);
			}
		}
	}

	/** Places every collider again when the cell size has changed. */
	private sync():void {
		const size = this._cellSize();
		if (size === this._size) {
			return;
		}
		this._size = size;
		const all = [...this._placed.keys()];
		this._placed.clear();
		this._cells = new Array(this._cells.length);
		this._used = 0;
		all.forEach((col) => this.place(col));
	}

	private link(placed:Placed):void {
		for (let tz = placed.minTz; tz <= placed.maxTz; tz++) {
			for (let tx = placed.minTx; tx <= placed.maxTx; tx++) {
				this.cell(tx, tz, true)!.push(placed);
			}
		}
	}

	private unlink(placed:Placed):void {
		for (let tz = placed.minTz; tz <= placed.maxTz; tz++) {
			for (let tx = placed.minTx; tx <= placed.maxTx; tx++) {
				const cell = this.cell(tx, tz, false)!;
				const last = cell.pop()!;
				if (last !== placed) {
					cell[cell.indexOf(placed)] = last;
				}
			}
		}
	}

	/** The list of cell `tx`, `tz`, made when `make` and there is none. */
	private cell(tx:number, tz:number, make:boolean):Placed[] | undefined {
		const mask = this._cells.length - 1;
		for (let slot = hashOf(tx, tz) & mask; ; slot = (slot + 1) & mask) {
			const cell = this._cells[slot];
			if (!cell) {
				return make ? this.made(slot, tx, tz) : undefined;
			}
			if (this._tx[slot] === tx && this._tz[slot] === tz) {
				return cell;
			}
		}
	}

	private made(slot:number, tx:number, tz:number):Placed[] {
		if ((this._used + 1) * 2 > this._cells.length) {
			this.grow();
			return this.cell(tx, tz, true)!;
		}
		this._used++;
		this._tx[slot] = tx;
		this._tz[slot] = tz;
		return this._cells[slot] = [];
	}

	private grow():void {
		const [cells, txs, tzs] = [this._cells, this._tx, this._tz];
		this._cells = new Array(cells.length * 2);
		this._tx = new Int32Array(cells.length * 2);
		this._tz = new Int32Array(cells.length * 2);
		const mask = this._cells.length - 1;
		cells.forEach((cell, i) => {
			let slot = hashOf(txs[i]!, tzs[i]!) & mask;
			while (this._cells[slot]) {
				slot = (slot + 1) & mask;
			}
			[this._cells[slot], this._tx[slot], this._tz[slot]] = [cell, txs[i]!, tzs[i]!];
		});
	}
}
