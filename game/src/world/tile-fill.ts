/** Shared tile colors for the player minimap and NPC `see_map` snapshots. */

export function tileFill(def:string, blocked:boolean, height:number):number {
	if (def === 'water' || def === 'cliff_water') {
		return 0x3a6a8a;
	}
	if (blocked) {
		return 0x000000;
	}
	if (def === 'stairs') {
		return 0x8a7a5c;
	}
	if (height > 0) {
		return 0x6e5a44;
	}
	if (def === 'sand') {
		return 0xd8bd8a;
	}
	if (def === 'grass') {
		return 0x3d6e34;
	}
	return 0xc4a574;
}
