import type { Slot } from 'arc-director';

/** Where `slot` puts what it places, in hundredths of what it lies in, as CSS. */
export function slotStyle({ x, y, width, height }:Slot):{ left:string; top:string; width:string; height:string } {
	return { left: `${x}%`, top: `${y}%`, width: `${width}%`, height: `${height}%` };
}
