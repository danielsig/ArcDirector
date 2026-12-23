import { PLAN_GLYPHS, planKind, planShellRooms, seeded, type BuildingKind, type BuildingPlan, type BuildingShell, type Cell, type Compass, type PlacePart, type RoomPlan, type Wing } from 'arc-director';
import { range } from 'arc-director/utils';
import type { RoofShape, RoofStyle } from '../../world/decode-glyph-chunk';
import type { WallLook } from '../walls/thin-wall';

/** What a home's room is for, from the front door in. The `hall` is the main room. */
export type HomeRole = 'hall' | 'kitchen' | 'bedroom' | 'storeroom';

/** A home's rooms by role: their floors in cells, as a wing's `size`. */
const HOME_SIZES:Record<HomeRole, Wing['size']> = { hall: [3, 5, 3, 5], kitchen: [2, 4, 2, 4], bedroom: [2, 3, 2, 3], storeroom: [2, 2, 2, 2] };

/** Floor cells to a room cut into a home's shell, about. */
const ROOM_FLOOR = 12;

/** The roles of a home of `count` rooms, from the front door in. */
export function homeRoles(count:number):HomeRole[] {
	return count < 3 ? (['hall', 'bedroom'] as const).slice(0, count) : ['hall', 'kitchen', ...Array<HomeRole>(Math.max(1, count - 3)).fill('bedroom'), ...(count > 3 ? ['storeroom' as const] : [])];
}

/** How a building looks past its plan: its walls, its roof, and how many chimneys rise over a fireplace inside. Boards, a thatched gable roof and one chimney when unset. */
export interface BuildingLook {
	wall?:WallLook;
	roof?:RoofStyle;
	roofShape?:RoofShape;
	chimneys?:number;
}

/** A kind of building in the demo: its plan's recipe, what a gamemaster reads of it, and how it looks. */
export interface DemoBuildingKind extends BuildingKind {
	help:string;
	look?:BuildingLook;
}

/** The kinds of building the demo's villages have, each by the name a gamemaster calls it. */
export const BUILDING_KINDS = {
	Cottage: {
		help: 'a village home, a hall on the street with a wing each for a kitchen, bedrooms and a storeroom',
		rooms: [1, 5],
		recipe: (rooms) => homeRoles(rooms).map((role) => ({ role, size: HOME_SIZES[role] })),
	},
	Keep: {
		help: 'a castle\'s stone keep, a great hall in the middle, the throne room behind it, a bedchamber and an armory to either side, and a tower at each corner',
		look: { wall: 'stone', roof: 'slate', roofShape: 'flat', chimneys: 0 },
		// The throne room spans the side rooms' inner walls, so the towers behind them share a wall with it.
		recipe: [
			{ role: 'hall', size: [5, 5, 5, 5] },
			{ role: 'throneRoom', size: [7, 7, 4, 4], attach: 'hall', side: 'back', align: 'center' },
			{ role: 'bedroom', size: [3, 3, 5, 5], attach: 'hall', side: 'left', align: 'center' },
			{ role: 'armory', size: [3, 3, 5, 5], attach: 'hall', side: 'right', align: 'center' },
			{ role: 'tower', size: [2, 2, 2, 2], attach: 'bedroom', side: 'front', align: 'start' },
			{ role: 'tower', size: [2, 2, 2, 2], attach: 'armory', side: 'front', align: 'end' },
			{ role: 'tower', size: [2, 2, 2, 2], attach: 'bedroom', side: 'back', align: 'start' },
			{ role: 'tower', size: [2, 2, 2, 2], attach: 'armory', side: 'back', align: 'end' },
		],
	},
} satisfies { [name:string]:DemoBuildingKind };

/** A plain house, `width` by `depth` cells, one room unless asked for more: a box with its door in the middle of its front, no windows, and a home's rooms cut into it. */
export const HOUSE = 'House';

/** What house to plan: of a kind of {@link BUILDING_KINDS} or a {@link HOUSE}, all of it or one `part`, at most `width` by `depth` cells as it stands (a House's own size). */
export interface HouseSpec {
	kind:string;
	seed:number;
	name:string;
	facing:Compass;
	rooms?:number;
	/** `outside`: its walls and roof alone; `inside`: all of it, its rooms cut in after (a House's as many as fit). */
	part?:PlacePart;
	width?:number;
	depth?:number;
	/** Its look over its kind's (a roof asked for). */
	look?:BuildingLook;
}

/** A house as it is built: its picture in `PLAN_GLYPHS`, its entry, its rooms (none in a shell) and its look. */
export interface HousePlan extends Pick<BuildingPlan, 'width' | 'depth' | 'rows' | 'door' | 'rooms'> {
	look?:BuildingLook;
	/** Its walls and roof alone: nothing furnishes it. */
	isShell?:boolean;
}

/** The house `spec` asks for. */
export function planHouse(spec:HouseSpec):HousePlan {
	const kind:DemoBuildingKind | undefined = BUILDING_KINDS[spec.kind as keyof typeof BUILDING_KINDS];
	const { seed, name, facing, width, depth } = spec;
	const plan = kind
		? planKind(kind, { seed, name, facing, width, depth, rooms: spec.rooms })
		: planHomeRooms(boxShell(width ?? 6, depth ?? 5, facing), { seed, name, rooms: spec.rooms ?? (spec.part === 'inside' ? undefined : 1) });
	const look = { ...kind?.look, ...spec.look };
	return spec.part === 'outside' ? { ...shellOf(plan), look, isShell: true } : { ...plan, look };
}

/** A box `width` by `depth` cells, its walls included, with its door in the middle of the side it faces. */
export function boxShell(width:number, depth:number, facing:Compass):BuildingShell {
	const [midX, midY] = [Math.floor((width - 1) / 2), Math.floor((depth - 1) / 2)];
	const door = ({ north: [midX, 0], south: [midX, depth - 1], east: [width - 1, midY], west: [0, midY] } satisfies Record<Compass, Cell>)[facing];
	const isWall = (x:number, y:number):boolean => x === 0 || y === 0 || x === width - 1 || y === depth - 1;
	const rows = range(depth).map((y) => range(width).map((x) => (x === door[0] && y === door[1] ? PLAN_GLYPHS.door : isWall(x, y) ? PLAN_GLYPHS.wall : PLAN_GLYPHS.floor)).join(''));
	const floor = rows.flatMap((row, y) => [...row].flatMap((glyph, x):Cell[] => (glyph === PLAN_GLYPHS.floor ? [[x, y]] : [])));
	return { width, depth, facing, rows, door, windows: [], floor, porch: [] };
}

/** `plan` without its rooms: the walls and doors between them floor, its ways in kept. */
export function shellOf<T extends RoomPlan & { rows:readonly string[] }>(plan:T):T {
	const rows = plan.rows.map((row) => [...row]);
	const inner = plan.doors.filter((door) => door.rooms.every((room) => room >= 0));
	[...plan.walls, ...inner.map((door) => door.at)].forEach(([x, y]) => {
		rows[y]![x] = PLAN_GLYPHS.floor;
	});
	return { ...plan, rows: rows.map((row) => row.join('')), rooms: [], walls: [], doors: plan.doors.filter((door) => !inner.includes(door)) };
}

/** A home's rooms cut into `shell`: `rooms` of them, or as many as fit, with the roles of that many. By its floor and the seed when unset, 5 at most. */
export function planHomeRooms(shell:BuildingShell, spec:{ seed:number; name?:string; rooms?:number }):BuildingPlan {
	const want = spec.rooms ?? Math.min(5, 1 + Math.floor((shell.floor.length / ROOM_FLOOR) * (0.35 + seeded(spec.seed)())));
	const plan = planShellRooms(shell, { ...spec, roles: homeRoles(want) });
	return plan.rooms.length < want ? planHomeRooms(shell, { ...spec, rooms: plan.rooms.length }) : plan;
}
