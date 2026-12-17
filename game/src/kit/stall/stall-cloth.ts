import * as THREE from 'three';
import { toon } from '../../render/toon';

/**
 * How an awning's cloth is painted on a canvas `w` by `h` pixels: across the stall (u) and from its back edge to its
 * front (v), in `n` widths of `w / n` pixels each, one per scallop of its valance, the valance `edge` pixels at top and
 * bottom; `colors` are its look's.
 */
type AwningPainter = (g:CanvasRenderingContext2D, w:number, h:number, colors:readonly string[], n:number, edge:number)=>void;

/** Every way an awning is painted. */
const AWNING_PATTERNS = {
	/** A stripe a width, the colors in turn: two colors, or three. */
	stripes: (g, w, h, colors, n) => {
		const cell = w / n;
		for (let i = 0; i < n; i++) {
			g.fillStyle = colors[i % colors.length]!;
			g.fillRect(i * cell, 0, cell, h);
		}
	},
	/** A wide stripe of the first color and a narrow one of the second a width, a pinstripe of the third down the narrow one. */
	wideNarrow: (g, w, h, colors, n) => {
		const cell = w / n;
		g.fillStyle = colors[0]!;
		g.fillRect(0, 0, w, h);
		for (let i = 0; i < n; i++) {
			g.fillStyle = colors[1]!;
			g.fillRect((i + 0.68) * cell, 0, cell * 0.32, h);
			g.fillStyle = colors[2] ?? colors[0]!;
			g.fillRect((i + 0.81) * cell, 0, cell * 0.06, h);
		}
	},
	/** Squares a width across in the first two colors, as a gingham cloth. */
	checks: (g, w, h, colors, n) => {
		const cell = w / n;
		for (let j = 0; j * cell < h; j++) {
			for (let i = 0; i < n; i++) {
				g.fillStyle = colors[(i + j) % 2]!;
				g.fillRect(i * cell, j * cell, cell, cell);
			}
		}
	},
	/** Plain cloth of the first color, a broad border of the second, a third of a width broad, round its edge inside the valance, and a thin line of the third inside that. */
	border: (g, w, h, colors, n, edge) => {
		const band = w / n / 3;
		const rim = (inset:number, color:string):void => {
			g.fillStyle = color;
			g.fillRect(inset, edge + inset, w - 2 * inset, h - 2 * (edge + inset));
		};
		g.fillStyle = colors[1]!;
		g.fillRect(0, 0, w, h);
		rim(band, colors[2] ?? colors[0]!);
		rim(band * 1.35, colors[0]!);
	},
	/** Diamonds of the second color a width across on the first, a dot of the third between each four. */
	diamonds: (g, w, h, colors, n) => {
		const cell = w / n;
		g.fillStyle = colors[0]!;
		g.fillRect(0, 0, w, h);
		for (let j = 0; j * cell < h + cell; j++) {
			for (let i = 0; i < n; i++) {
				const x = (i + 0.5) * cell;
				const y = (j + 0.5) * cell;
				g.fillStyle = colors[1]!;
				g.beginPath();
				g.moveTo(x, y - cell * 0.5);
				g.lineTo(x + cell * 0.5, y);
				g.lineTo(x, y + cell * 0.5);
				g.lineTo(x - cell * 0.5, y);
				g.fill();
				g.fillStyle = colors[2] ?? colors[0]!;
				g.fillRect(i * cell - cell * 0.08, j * cell - cell * 0.08, cell * 0.16, cell * 0.16);
			}
		}
	},
	/** Bands across the stall in the colors in turn, each a zigzag of a tooth a width, pointing down the slope. */
	chevrons: (g, w, h, colors, n) => {
		const cell = w / n;
		const rise = cell * 0.5;
		for (let j = -1; j * cell * 0.5 < h; j++) {
			const y = j * cell * 0.5;
			g.fillStyle = colors[(j + colors.length) % colors.length]!;
			g.beginPath();
			g.moveTo(0, y);
			for (let i = 0; i < n; i++) {
				g.lineTo((i + 0.5) * cell, y + rise);
				g.lineTo((i + 1) * cell, y);
			}
			g.lineTo(w, y + cell * 0.5);
			for (let i = n; i > 0; i--) {
				g.lineTo((i - 0.5) * cell, y + rise + cell * 0.5);
				g.lineTo((i - 1) * cell, y + cell * 0.5);
			}
			g.fill();
		}
	},
} satisfies { [pattern:string]:AwningPainter };

type AwningPattern = keyof typeof AWNING_PATTERNS;

/**
 * An awning's look: its `pattern` in its `colors`, the first its ground; `trim` its valance's scallops in a color of
 * their own, `fringe` tassels along their edge; `bunting` the pennants strung under its front eave, in turn.
 */
interface AwningLook {
	pattern:AwningPattern;
	colors:readonly number[];
	trim?:number;
	fringe?:number;
	bunting:readonly number[];
}

/** Cloth dyed as it was before bright dyes: with madder, woad, weld, oak galls and lichen, or left undyed. */
const DYE = {
	madder: 0xa4402e,
	madderPink: 0xb8766a,
	madderBrown: 0x9a5a3a,
	woad: 0x4a6a8c,
	indigo: 0x34405a,
	weld: 0xc9a646,
	ochre: 0xb8863a,
	oakGall: 0x5a4030,
	lichen: 0x6e4a6a,
	sage: 0x6f7f4a,
	moss: 0x4a6040,
	verdigris: 0x4f8078,
	ash: 0x6a6a66,
	linen: 0xe2d4b4,
} as const;

/** Every awning, in the colors of what its stall sells, and its bunting in dyes of the same hues. */
const AWNINGS = {
	/** Wheat and cream gingham, crust-brown scallops. */
	bakery: { pattern: 'checks', colors: [0xe0b45a, 0xf6ead0], trim: 0x7a4a26, bunting: [DYE.weld, DYE.oakGall, DYE.madder, DYE.linen] },
	/** Purple, sage and gold stripes, gold tassels: herbs and potions. */
	herbalist: { pattern: 'stripes', colors: [0x5b3a7e, 0x7fa55a, 0xe2b93f], fringe: 0xe2b93f, bunting: [DYE.lichen, DYE.sage, DYE.weld, DYE.linen] },
	/** Deep green with amber and a cream pinstripe, amber scallops: ale. */
	alehouse: { pattern: 'wideNarrow', colors: [0x24553a, 0xd89a2c, 0xf0e2b8], trim: 0xd89a2c, bunting: [DYE.moss, DYE.ochre, DYE.oakGall, DYE.linen] },
	/** Wax yellow and deep red chevrons, red scallops: candles and lanterns. */
	chandler: { pattern: 'chevrons', colors: [0xf0d77a, 0x8e2a2a], trim: 0x8e2a2a, bunting: [DYE.madder, DYE.weld, DYE.linen] },
	/** Sea blue, teal and white stripes, navy scallops: the catch. */
	fishmonger: { pattern: 'stripes', colors: [0x2a5f8f, 0x3a9a98, 0xf4f2ea], trim: 0x1c3a5a, bunting: [DYE.woad, DYE.verdigris, DYE.linen] },
	/** Rose diamonds on blush with plum dots, plum tassels: cloth. */
	weaver: { pattern: 'diamonds', colors: [0xf5d4dc, 0xc45a8a, 0x6a2a5a], fringe: 0x6a2a5a, bunting: [DYE.madderPink, DYE.lichen, DYE.linen] },
	/** Terracotta and clay chevrons, ochre scallops: pots. */
	potter: { pattern: 'chevrons', colors: [0xb8592e, 0xeedcb8], trim: 0xd9a441, bunting: [DYE.madderBrown, DYE.ochre, DYE.oakGall, DYE.linen] },
	/** Steel cloth in a silver border and an iron line, iron scallops: blades. */
	cutler: { pattern: 'border', colors: [0x4a6a8a, 0xd8dde4, 0x2e3238], trim: 0x2e3238, bunting: [DYE.woad, DYE.ash, DYE.linen] },
	/** Indigo and white stripes, red scallops. */
	sushi: { pattern: 'stripes', colors: [0x2a3550, 0xf3efe4], trim: 0xb83a32, bunting: [DYE.indigo, DYE.madder, DYE.linen] },
} satisfies { [name:string]:AwningLook };

export type AwningName = keyof typeof AWNINGS;

/** Colors as one key, in order: two lists with the same key look the same. */
const schemeOf = (colors:readonly (number | undefined)[]):string => colors.map((c) => c?.toString(16) ?? '-').join(' ');

/** Every color an awning shows, ground first, as one key: two awnings with the same key look the same. */
export function awningScheme(name:AwningName):string {
	const look:AwningLook = AWNINGS[name];
	return schemeOf([...look.colors, look.trim, look.fringe]);
}

/** Its bunting's colors as one key, as {@link awningScheme}. */
export function buntingScheme(name:AwningName):string {
	return schemeOf(AWNINGS[name].bunting);
}

/** The colors of awning `name`'s bunting, a pennant of each in turn. */
export function buntingOf(name:AwningName):readonly number[] {
	return AWNINGS[name].bunting;
}

/** An emblem drawn as a path round the origin in a box `s` across, filled and outlined in whatever the canvas holds. */
type EmblemPainter = (g:CanvasRenderingContext2D, s:number)=>void;

/** What a banner can show of a stall's wares. */
const EMBLEMS = {
	/** A loaf with three scores across its crust. */
	loaf: (g, s) => {
		g.beginPath();
		g.ellipse(0, 0, s * 0.48, s * 0.26, 0, 0, Math.PI * 2);
		g.fill();
		g.stroke();
		for (const x of [-0.2, 0, 0.2]) {
			g.beginPath();
			g.moveTo((x - 0.06) * s, -0.14 * s);
			g.lineTo((x + 0.06) * s, 0.1 * s);
			g.stroke();
		}
	},
	/** A round potion bottle, a long neck and a cork. */
	bottle: (g, s) => {
		g.beginPath();
		g.arc(0, s * 0.18, s * 0.28, -Math.PI * 0.36, Math.PI * 1.36);
		g.lineTo(-s * 0.08, -s * 0.32);
		g.lineTo(s * 0.08, -s * 0.32);
		g.closePath();
		g.fill();
		g.stroke();
		g.strokeRect(-s * 0.1, -s * 0.46, s * 0.2, s * 0.14);
	},
	/** A candle in a dish, its flame lit. */
	candle: (g, s) => {
		g.fillRect(-s * 0.12, -s * 0.18, s * 0.24, s * 0.52);
		g.strokeRect(-s * 0.12, -s * 0.18, s * 0.24, s * 0.52);
		g.beginPath();
		g.ellipse(0, s * 0.36, s * 0.34, s * 0.07, 0, 0, Math.PI * 2);
		g.fill();
		g.stroke();
		g.beginPath();
		g.moveTo(0, -s * 0.48);
		g.quadraticCurveTo(s * 0.12, -s * 0.28, 0, -s * 0.22);
		g.quadraticCurveTo(-s * 0.12, -s * 0.28, 0, -s * 0.48);
		g.fill();
		g.stroke();
	},
	/** A fish nose to the left, its tail fanned and its eye ringed. */
	fish: (g, s) => {
		g.beginPath();
		g.ellipse(-s * 0.06, 0, s * 0.34, s * 0.17, 0, 0, Math.PI * 2);
		g.moveTo(s * 0.24, 0);
		g.lineTo(s * 0.48, -s * 0.18);
		g.lineTo(s * 0.48, s * 0.18);
		g.closePath();
		g.fill();
		g.stroke();
		g.beginPath();
		g.arc(-s * 0.26, -s * 0.04, s * 0.035, 0, Math.PI * 2);
		g.stroke();
	},
	/** A round-bellied pot with a flared rim. */
	pot: (g, s) => {
		g.beginPath();
		g.moveTo(-s * 0.22, -s * 0.38);
		g.lineTo(s * 0.22, -s * 0.38);
		g.lineTo(s * 0.14, -s * 0.26);
		g.bezierCurveTo(s * 0.5, -s * 0.1, s * 0.4, s * 0.36, s * 0.16, s * 0.4);
		g.lineTo(-s * 0.16, s * 0.4);
		g.bezierCurveTo(-s * 0.4, s * 0.36, -s * 0.5, -s * 0.1, -s * 0.14, -s * 0.26);
		g.closePath();
		g.fill();
		g.stroke();
	},
} satisfies { [name:string]:EmblemPainter };

export type Emblem = keyof typeof EMBLEMS;

const css = (color:number):string => `#${color.toString(16).padStart(6, '0')}`;

/** A canvas `w` by `h`, painted by `paint`, as a shared texture its v running down the canvas. */
function canvasTexture(w:number, h:number, paint:(g:CanvasRenderingContext2D)=>void):THREE.CanvasTexture {
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	paint(canvas.getContext('2d')!);
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.flipY = false;
	tex.anisotropy = 4;
	tex.userData.shared = true;
	return tex;
}

const clothes = new Map<string, THREE.Material>();

/** One shared material per key, made once. */
function shared(key:string, make:()=>THREE.Material):THREE.Material {
	let mat = clothes.get(key);
	if (!mat) {
		mat = make();
		mat.userData.shared = true;
		clothes.set(key, mat);
	}
	return mat;
}

/** How many pixels a width of awning is painted in. */
const WIDTH_PIXELS = 48;

/**
 * Awning `name`'s cloth, for an awning of `n` widths, `aspect` times as long from edge to edge as it is wide, whose
 * valance takes `band` of that length at either edge.
 */
export function awningMaterial(name:AwningName, n:number, aspect:number, band:number):THREE.Material {
	const look:AwningLook = AWNINGS[name];
	const w = n * WIDTH_PIXELS;
	const h = Math.round(w * aspect);
	return shared(`awning:${name}:${n}:${h}`, () => toon(0xffffff, {
		side: THREE.DoubleSide,
		rim: 0.15,
		map: canvasTexture(w, h, (g) => {
			const edge = Math.ceil(band * h);
			AWNING_PATTERNS[look.pattern](g, w, h, look.colors.map(css), n, edge);
			if (look.trim !== undefined) {
				g.fillStyle = css(look.trim);
				g.fillRect(0, 0, w, edge);
				g.fillRect(0, h - edge, w, edge);
			}
			if (look.fringe !== undefined) {
				// Tassels down the outer half of the valance.
				g.fillStyle = css(look.fringe);
				for (let x = 1; x < w; x += 5) {
					g.fillRect(x, 0, 2, edge * 0.5);
					g.fillRect(x, h - edge * 0.5, 2, edge * 0.5);
				}
			}
		}),
	}));
}

/** A color's lightness, 0 to 1. */
const lightness = (color:number):number => new THREE.Color(color).getHSL({ h: 0, s: 0, l: 0 }).l;

/**
 * A banner's colors from its stall's awning: its ground the awning's, its emblem and border whichever of the awning's
 * colors stands farthest from that in lightness, so the emblem reads from across the square.
 */
function bannerColors(name:AwningName):{ ground:number; emblem:number } {
	const look:AwningLook = AWNINGS[name];
	const ground = look.colors[0]!;
	const others = [...look.colors.slice(1), look.trim, look.fringe].filter((c) => c !== undefined);
	const emblem = others.reduce((best, c) => (Math.abs(lightness(c) - lightness(ground)) > Math.abs(lightness(best) - lightness(ground)) ? c : best));
	return { ground, emblem };
}

/** How many pixels across a banner is painted in, and how deep its tasseled hem is. */
const BANNER_PIXELS = 320;
const HEM_PIXELS = 10;

/**
 * The banner cloth hung down a counter's front, `aspect` times as wide as it is high: `emblem` on its awning's ground,
 * in a border, tassels along its hem.
 */
export function bannerMaterial(name:AwningName, emblem:Emblem, aspect:number):THREE.Material {
	const { ground, emblem: ink } = bannerColors(name);
	const w = BANNER_PIXELS;
	const h = Math.round(w / aspect);
	const body = h - HEM_PIXELS;
	return shared(`banner:${name}:${emblem}:${h}`, () => toon(0xffffff, {
		map: canvasTexture(w, h, (g) => {
			g.fillStyle = css(ground);
			g.fillRect(0, 0, w, h);
			g.strokeStyle = css(ink);
			g.lineWidth = 5;
			g.strokeRect(9, 9, w - 18, body - 14);
			g.fillStyle = css(ink);
			for (let x = 4; x < w; x += 8) {
				g.fillRect(x, body, 3, HEM_PIXELS);
			}
			g.save();
			g.translate(w / 2, body / 2 + 2);
			g.fillStyle = css(ink);
			g.strokeStyle = css(new THREE.Color(ground).multiplyScalar(0.35).getHex());
			g.lineWidth = 3;
			g.lineJoin = 'round';
			EMBLEMS[emblem](g, body * 0.72);
			g.restore();
		}),
	}));
}

/** Plain cloth of one `color`, both its sides shown: a pennant, or the string it hangs from. */
export function clothMaterial(color:number):THREE.Material {
	return shared(`cloth:${color}`, () => toon(color, { side: THREE.DoubleSide }));
}

/** The cloth laid over a counter's top under a banner, its ground. */
export function counterClothMaterial(name:AwningName):THREE.Material {
	return clothMaterial(bannerColors(name).ground);
}
