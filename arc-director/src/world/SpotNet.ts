import { SiteLattice } from '../land/SiteLattice.js';
import { fromLattice, groundAxes, toLattice, type Axes } from './axes.js';
import { Ground } from './points.js';
import type { Vec } from './world-types.js';
import type { Side } from './worldbuilding-types.js';

/**
 * A net of named spots over the ground (`Spot12`), landmarks where nothing stands, which never move: the cells of a
 * {@link SiteLattice} of `pitch` paces drawn from `seed`, each spot the ground nearer its site than any other. All worked
 * out from the names, so none is kept or saved.
 */
export class SpotNet {
	private readonly _lattice:SiteLattice;
	private readonly _axes:Axes;

	constructor(axes:Axes, pitch:number, seed:number) {
		this._lattice = new SiteLattice(pitch, seed);
		this._axes = axes;
	}

	/** The spot `point` lies in. */
	public nameAt(point:Vec):string {
		return nameOf(this._lattice.cellAt(toLattice(point, this._axes).map(Math.floor)));
	}

	/** The spots next to `spot`, each by the side it lies on. */
	public neighborsOf(spot:string):[Side, string][] {
		return Object.entries(this._lattice.sidesOf(cellOf(spot)!)).map(([side, cell]) => [side, nameOf(cell)]);
	}

	/** Where the spot called `name` lies and the ground it takes; none for any other word. */
	public find(name:string):Ground | undefined {
		const cell = cellOf(name);
		if (cell === undefined) {
			return undefined;
		}
		const [east, north] = groundAxes(this._axes);
		const extent = east.map((v, k) => (Math.abs(v) + Math.abs(north[k])) * this._lattice.pitch);
		return new Ground({ point: fromLattice(this._lattice.siteOf(cell), this._axes) }, [{ type: 'box', extent }]);
	}
}

/** The spot of lattice cell `cell`. */
function nameOf(cell:number):string {
	return `Spot${cell + 1}`;
}

/** {@link nameOf} undone; none for a word that is no spot's name. */
function cellOf(name:string):number | undefined {
	const n = Number(name.match(/^Spot([1-9]\d*)$/)?.[1] ?? 0) - 1;
	return n < 0 ? undefined : n;
}
