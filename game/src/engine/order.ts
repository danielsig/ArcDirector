/** Kindling dispatch order. Physics runs between `update` and `lateUpdate`. */
export const Order = {
	pick: -10,
	playerInput: 0,
	director: 10,
	npcInput: 20,
	appearance: 30,
	motor: 40,
	/** After the motor sets a step, before physics takes it. */
	leash: 42,
	hurt: 45,
	door: 50,
	torch: 60,
	/** A room's fill, after the light it fills for is set. */
	fill: 70,
	light: 80,
	mesh: 90,
	celebrating: 0,
	camera: 20,
	present: 30,
	hud: 40,
	persist: 50,
} as const;
