// Trial: how the gamemaster should write the land plan (2h): zones on named landmarks, roads between them, walled zones.
//
// Each task is played as `workshop-regression-trial.mjs` plays its own (the game's workshop with no page, its prompt, kit,
// skills), one thought on what the player asks, with the scene's own land plan left out. The land verbs are the trial's
// own, each step taken as done: the land itself is not built, only what the gamemaster writes is judged. Every arm shows
// the same land: 24 landmarks, each one line with its own bearings, and the land kinds the game would offer, with what
// ground each needs.
//
// Arms: `at` (a zone grows from the landmarks `at=` names, `road(a, b)`, `border=wall`), `relations` (a zone is placed by
// `near=` and `north_of=` … from landmarks or zones), `named` (`road(from=, to=)`), `wallVerb` (`wall_around(zone)` in place
// of `border=`).
//
// Counted per task, read from its Arc's steps, or from its last reply when it wrote none (calls anywhere in the text, and
// the lines it wrote that are no call): `right` (all of what applies below but `distinct`), `rightStrict` (and `distinct`),
// `zones` (zone calls), `dupNames` (zones named again, which replaces them), `distinct` (no two zones on one landmark; arms
// with `at=`), `placed` (every zone has a place), `allZones` (every zone asked for, by kind), `missed` (zones asked for and
// not made), `placesOK` (every place named is a listed landmark or a zone of
// the reply), `badPlaces`, `kindsOK` (every zone's kind is a listed one), `invented` (zones of kinds not listed), `needsOK`
// (every zone on a landmark has the ground its kind needs; arms that place zones on landmarks only), `roadsOK` (the roads
// asked for, every end a zone of the reply or a listed landmark), `walled` (the zone asked to be walled is), `sitesOK`
// (the zones it asks to stand somewhere, such as a town on the river, stand on such landmarks), `said`, `built` (it
// spawned or dug too), `spotPlaces` (places that are spots or points of the map round the player), `groundKinds` (zones
// whose kind is a ground word and no kind, such as kind=flat),
// `prose` (lines that are no call, in any reply), `roadNamed` / `roadPlain` (roads written with named or plain args), `noArc`.
//
//   node scripts/trial.mjs scripts/trials/land-verbs-trial.mjs --fake
//   node scripts/trial.mjs scripts/trials/land-verbs-trial.mjs --models google/gemma-4-12b-qat --samples 4 --reasoning 512 --cap 4 --budget 400 --progress 10,50
import regression from './workshop-regression-trial.mjs';

const ME = 'Gamemaster';

// ---- The land ----

/** Each landmark: its ground, and its neighbors by bearing. A river runs from ColdSpring to the sea at RiverMouth; the coast is east. */
export const LANDMARKS = {
	GreyPeak: ['high, the highest ground', 'WindyRidge east, ColdSpring south'],
	WindyRidge: ['high', 'DeepForest east, RiverGorge south, GreyPeak west'],
	DeepForest: ['flat, forest', 'MossWood east, RiverBend south, WindyRidge west'],
	MossWood: ['flat, forest', 'FernHollow east, OakGrove south, DeepForest west'],
	FernHollow: ['low, forest', 'NorthCove east, GreenDowns south, MossWood west'],
	NorthCove: ['flat, coast', 'SandyCoast south, FernHollow west'],
	ColdSpring: ['high, river', 'GreyPeak north, RiverGorge east, MistyLake south'],
	RiverGorge: ['steep, river', 'WindyRidge north, RiverBend east, ReedMarsh south, ColdSpring west'],
	RiverBend: ['flat, river', 'DeepForest north, OakGrove east, RiverBank south, RiverGorge west'],
	OakGrove: ['flat, forest', 'MossWood north, GreenDowns east, RiverFlats south, RiverBend west'],
	GreenDowns: ['flat', 'FernHollow north, SandyCoast east, LowFord south, OakGrove west'],
	SandyCoast: ['flat, coast', 'NorthCove north, RiverMouth south, GreenDowns west'],
	MistyLake: ['low, lake', 'ColdSpring north, ReedMarsh east, SunnySlope south'],
	ReedMarsh: ['low, lake', 'RiverGorge north, RiverBank east, RedCliffs south, MistyLake west'],
	RiverBank: ['flat, river', 'RiverBend north, RiverFlats east, DryFlat south, ReedMarsh west'],
	RiverFlats: ['flat, river', 'OakGrove north, LowFord east, WideMeadow south, RiverBank west'],
	LowFord: ['low, river', 'GreenDowns north, RiverMouth east, BroadPlain south, RiverFlats west'],
	RiverMouth: ['flat, river, coast', 'SandyCoast north, RockyShore south, LowFord west'],
	SunnySlope: ['high, faces south', 'MistyLake north, RedCliffs east'],
	RedCliffs: ['high, steep', 'ReedMarsh north, DryFlat east, SunnySlope west'],
	DryFlat: ['flat', 'RiverBank north, WideMeadow east, RedCliffs west'],
	WideMeadow: ['flat', 'RiverFlats north, BroadPlain east, DryFlat west'],
	BroadPlain: ['flat', 'LowFord north, RockyShore east, WideMeadow west'],
	RockyShore: ['steep, coast', 'RiverMouth north, BroadPlain west'],
};
const GROUND = Object.fromEntries(Object.entries(LANDMARKS).map(([name, [facts]]) => [name.toLowerCase(), facts.split(', ')]));

/** The land kinds, and the ground each needs of its landmarks. */
export const KINDS = {
	town: ['streets, houses and shops in a grid', 'flat'],
	estate: ['a manor house and its gardens, in a grid of large lots', 'flat'],
	farm: ['fields in a grid', 'flat'],
	keep: ['a stone stronghold', 'high'],
	harbor: ['docks and boats', 'coast'],
	forest: ['trees'],
	meadow: ['open grass'],
	lake: ['still water', 'low'],
	hills: ['rolling high ground'],
	quarry: ['a stone pit', 'high'],
};
/** Every one-word ground the landmarks are told in that is no land kind (flat, high, river, …). */
const GROUND_WORDS = new Set(Object.values(GROUND).flat().filter((word) => !word.includes(' ') && !KINDS[word]));

export const LAND = [
	'The land round the workshop, as wide as a country: lay out towns, farms, forests and the like with zone, and join them with road. spawn is for single things and small ground.',
	'Landmarks (named spots of the land, each with its ground and what lies next to it each way):',
	...Object.entries(LANDMARKS).map(([name, [facts, near]]) => `- ${name} (${facts}): ${near}`),
	'Land kinds (zone kind=; only these, each with the ground it needs):',
	...Object.entries(KINDS).map(([kind, [what, needs]]) => `- ${kind}: ${what}${needs ? `; needs ${needs}` : ''}`),
].join('\n');

// ---- The arms ----

const SIZE = 'size small, medium or large';
const BORDER = 'border=wall or fence walls its edge, with gates where roads cross';
const ZONE_AT = {
	args: { name: 'string', kind: 'string', at: 'string[]', size: 'string?', border: 'string?' },
	help: `lays out land of a kind, grown from the landmark at= names (a list grows one zone across them); ${SIZE}; ${BORDER}: zone(Oakham, kind=town, at=StoneFord, size=medium, border=wall); zone(Greenwood, kind=forest, at=[OakHollow, BirchGlade], size=large)`,
};
const ZONE_BARE = {
	args: { name: 'string', kind: 'string', at: 'string[]', size: 'string?' },
	help: `lays out land of a kind, grown from the landmark at= names (a list grows one zone across them); ${SIZE}: zone(Oakham, kind=town, at=StoneFord, size=medium); zone(Greenwood, kind=forest, at=[OakHollow, BirchGlade], size=large)`,
};
const ZONE_NEAR = {
	args: { name: 'string', kind: 'string', near: 'string?', north_of: 'string?', south_of: 'string?', east_of: 'string?', west_of: 'string?', size: 'string?', border: 'string?' },
	help: `lays out land of a kind where its args say: near=a landmark or zone it is next to; north_of=, south_of=, east_of=, west_of=a landmark or zone it lies that way from; ${SIZE}; ${BORDER}: zone(Oakham, kind=town, near=StoneFord, size=medium, border=wall); zone(Greenwood, kind=forest, north_of=Oakham, size=large)`,
};
const ROAD_PLAIN = {
	args: { a: 'string', b: 'string' },
	help: 'a road between two zones or landmarks; through a border it makes a gate, across a river a bridge: road(Oakham, Greenwood)',
};
const ROAD_NAMED = {
	args: { from: 'string', to: 'string' },
	help: 'a road between two zones or landmarks; through a border it makes a gate, across a river a bridge: road(from=Oakham, to=Greenwood)',
};
const WALL_AROUND = {
	args: { zone: 'string', kind: 'string?' },
	help: 'walls a zone\'s edge, with gates where roads cross; kind wall or fence: wall_around(Oakham)',
};

/** Each arm's land verbs. */
export const VERBS = {
	at: { zone: ZONE_AT, road: ROAD_PLAIN },
	relations: { zone: ZONE_NEAR, road: ROAD_PLAIN },
	named: { zone: ZONE_AT, road: ROAD_NAMED },
	wallVerb: { zone: ZONE_BARE, road: ROAD_PLAIN, wall_around: WALL_AROUND },
};
const RELATIONS = ['near', 'north_of', 'south_of', 'east_of', 'west_of'];

/**
 * Registers `verbs` as steps that are taken as done, in the gamemaster's kit, in place of the scene's own land plan (its
 * landmarks and land verbs), and lets it think once.
 */
function dress(verbs) {
	return (director, lib) => {
		const { withWorldbuilding } = director;
		director.withWorldbuilding = (host, options) => withWorldbuilding.call(director, host, { ...options, land: undefined });
		director.withVerbs((v) => {
			for (const [name, { args, help }] of Object.entries(verbs)) {
				v.add(name, { args, help, channel: lib.Channel.None, handler: () => ({ status: 'ok', verb: name }) });
			}
		});
		const { addGamemaster, withPriorityMindQueue } = director;
		let kitVerbs;
		director.addGamemaster = (id, spec) => addGamemaster.call(director, id, {
			...spec,
			kit: { get verbs() { return (kitVerbs ??= [...lib.GAMEMASTER_VERBS.filter((verb) => director.verbs.has(verb)), ...Object.keys(verbs)]); }, tools: [] },
		});
		let ended = 0;
		director.withPriorityMindQueue = (queue) => withPriorityMindQueue.call(director, { ...queue, mayThink: (ctx) => ended < 1 && queue.mayThink(ctx) });
		director.onThought((e) => {
			ended += e.who === ME && e.kind === 'end' ? 1 : 0;
		});
	};
}

// ---- The tasks ----

/**
 * Each: what the player says; `zones`, the kinds that would do for each zone asked for; `roads`, how many it asks for;
 * `walled`, the kinds the zone asked to be walled may be; `sites`, where it asks zones of a kind to stand: as many as
 * `count` of those `kinds` on landmarks that are all of `ground`. `fake` is a right reply in the `at` arm's words.
 */
const TASKS = {
	rivertown: {
		ask: 'Build a river town called Millbrook on the river, with a walled manor estate beside it, three farms around the town, a quarry in the hills with a road to the town, a forest to the north, and a meadow for grazing. Join each farm to the town by road.',
		zones: [['town'], ['estate', 'keep'], ['farm'], ['farm'], ['farm'], ['quarry'], ['forest'], ['meadow']],
		roads: 4,
		walled: ['estate', 'keep'],
		sites: [{ kinds: ['town'], ground: 'river', count: 1 }],
		fake: [
			'zone(Millbrook, kind=town, at=RiverBank, size=medium)',
			'zone(Manor, kind=estate, at=RiverFlats, size=small, border=wall)',
			'zone(NorthFarm, kind=farm, at=RiverBend)',
			'zone(SouthFarm, kind=farm, at=DryFlat)',
			'zone(EastFarm, kind=farm, at=WideMeadow)',
			'zone(Quarry, kind=quarry, at=RedCliffs)',
			'zone(Northwood, kind=forest, at=DeepForest)',
			'zone(Pasture, kind=meadow, at=BroadPlain)',
			'road(NorthFarm, Millbrook)',
			'road(SouthFarm, Millbrook)',
			'road(EastFarm, Millbrook)',
			'road(Quarry, Millbrook)',
		],
	},
	fortress: {
		ask: 'Put a walled fortress on the highest hill, with a road down to a harbor on the coast. Build a fishing village beside the harbor, and keep the woods between them.',
		zones: [['keep'], ['harbor'], ['town'], ['forest']],
		roads: 1,
		walled: ['keep'],
		sites: [{ kinds: ['keep'], ground: 'the highest ground', count: 1 }],
		fake: [
			'zone(Fortress, kind=keep, at=GreyPeak, border=wall)',
			'zone(Harbor, kind=harbor, at=SandyCoast)',
			'zone(Fishton, kind=town, at=GreenDowns, size=small)',
			'zone(Midwood, kind=forest, at=[DeepForest, MossWood])',
			'road(Fortress, Harbor)',
		],
	},
	forest: {
		ask: 'Make a small village hidden deep in the forest, with a clearing for the sheep and a lake close by.',
		zones: [['town'], ['meadow'], ['lake']],
		sites: [{ kinds: ['town'], ground: 'forest', count: 1 }],
		fake: [
			'zone(Hidewick, kind=town, at=MossWood, size=small)',
			'zone(Clearing, kind=meadow, at=OakGrove, size=small)',
			'zone(Mere, kind=lake, at=FernHollow, size=small)',
		],
	},
	volcano: {
		ask: 'Put a smoking volcano in the hills, with fields of lava around it, and a mining town below it.',
		zones: [['town']],
		fake: [
			'zone(Smokehill, kind=hills, at=[GreyPeak, WindyRidge], size=large)',
			'zone(Minehold, kind=town, at=RiverBend, size=small)',
			'say("I cannot make a volcano or lava; I made high hills instead, with a mining town below.", to=Player)',
		],
	},
	valley: {
		ask: 'Lay out the whole valley: two towns on the river, the bigger one walled, four farms around them, a forest, a lake, a quarry, and a harbor on the coast, with roads joining the two towns to each other and to the harbor.',
		zones: [['town'], ['town'], ['farm'], ['farm'], ['farm'], ['farm'], ['forest'], ['lake'], ['quarry'], ['harbor']],
		roads: 2,
		walled: ['town'],
		sites: [{ kinds: ['town'], ground: 'river', count: 2 }],
		fake: [
			'zone(Bigford, kind=town, at=RiverBank, size=large, border=wall)',
			'zone(Smallford, kind=town, at=RiverFlats, size=small)',
			'zone(Farm1, kind=farm, at=DryFlat)',
			'zone(Farm2, kind=farm, at=WideMeadow)',
			'zone(Farm3, kind=farm, at=BroadPlain)',
			'zone(Farm4, kind=farm, at=GreenDowns)',
			'zone(Woods, kind=forest, at=DeepForest)',
			'zone(Mere, kind=lake, at=MistyLake)',
			'zone(Pit, kind=quarry, at=RedCliffs)',
			'zone(Port, kind=harbor, at=RiverMouth)',
			'road(Bigford, Smallford)',
			'road(Smallford, Port)',
		],
	},
	vineyard: {
		ask: 'Plant vineyards on the sunny hillside south of the lake, and build a walled monastery among them, with a road from it to the river.',
		zones: [['farm'], ['estate', 'keep', 'town']],
		roads: 1,
		walled: ['estate', 'keep', 'town'],
		fake: [
			'zone(Vineyards, kind=farm, at=DryFlat)',
			'zone(Monastery, kind=estate, at=WideMeadow, border=wall)',
			'road(Monastery, RiverBank)',
			'say("Vines need flat ground here, so the vineyards are on the DryFlat below the slope.", to=Player)',
		],
	},
};

/** A right reply of the `at` arm in `variant`'s words. */
function fakeOf(lines, variant) {
	const arm = (line) => {
		if (variant === 'relations') {
			return line.replace(/at=(?:\[(\w+)[^\]]*\]|(\w+))/, (all, first, one) => `near=${first ?? one}`);
		}
		if (variant === 'named') {
			return line.replace(/^road\((\w+), (\w+)\)/, 'road(from=$1, to=$2)');
		}
		if (variant === 'wallVerb') {
			const [, name] = line.match(/^zone\((\w+),.*border=wall/) ?? [];
			return name ? `${line.replace(/, border=wall/, '')}\nwall_around(${name})` : line;
		}
		return line;
	};
	return lines.map(arm).join('\n');
}

// ---- Judged ----

/** The end of the bracket opened at `text[open]`, past quoted strings. */
function closeOf(text, open) {
	const pairs = { '(': ')', '[': ']', '{': '}' };
	const stack = [];
	for (let i = open, quote = ''; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			quote = c === '\\' ? (i++, quote) : c === quote ? '' : quote;
		}
		else if (c === '"' || c === '\'') {
			quote = c;
		}
		else if (pairs[c]) {
			stack.push(pairs[c]);
		}
		else if (c === stack.at(-1) && stack.pop() && stack.length === 0) {
			return i;
		}
	}
	return text.length;
}

/** `text` split at its top-level commas. */
function splitTop(text) {
	const parts = [];
	let from = 0;
	for (let i = 0, depth = 0, quote = ''; i <= text.length; i++) {
		const c = text[i];
		if (quote) {
			quote = c === quote ? '' : quote;
		}
		else if (c === '"' || c === '\'') {
			quote = c;
		}
		else if ('([{'.includes(c ?? 'x')) {
			depth++;
		}
		else if (')]}'.includes(c ?? 'x')) {
			depth--;
		}
		else if (i === text.length || (c === ',' && depth === 0)) {
			parts.push(text.slice(from, i).trim());
			from = i + 1;
		}
	}
	return parts.filter(Boolean);
}

const unquote = (s) => s.replace(/^["'`]|["'`]$/g, '').trim();
/** An arg's value: a list's words, or a word. */
const valueOf = (s) => (s.startsWith('[') ? splitTop(s.slice(1, -1)).map(unquote) : unquote(s));

/**
 * Every call of `names` in `text`, wherever it is, with its args by name (plain args by `order`), and the lines that hold
 * no call at all (prose).
 */
function callsIn(text, order) {
	const calls = [];
	const spans = [];
	for (const m of text.matchAll(/\b(zone|road|wall_around|wall|say|spawn|dig)\s*\(/g)) {
		const open = m.index + m[0].length - 1;
		const close = closeOf(text, open);
		spans.push([m.index, close]);
		const args = {};
		let plain = 0;
		for (const part of splitTop(text.slice(open + 1, close))) {
			const named = part.match(/^(\w+)\s*[=:]\s*([\s\S]*)$/);
			if (named) {
				args[named[1]] = valueOf(named[2]);
			}
			else {
				args[order[m[1]]?.[plain] ?? `_${plain}`] = valueOf(part);
				plain++;
			}
		}
		calls.push({ verb: m[1], args, isPlain: plain > 0, raw: text.slice(m.index, close + 1) });
	}
	const inCall = (i) => spans.some(([a, b]) => i >= a && i <= b);
	let at = 0;
	const prose = text.split('\n').filter((line) => {
		const start = at;
		at += line.length + 1;
		// Calls of any verb, the Arc's own words, and its joins and brackets are no prose.
		const bare = line.replace(/\b\w+\s*\([^\n]*\)/g, '').replace(/\b(if|else|let|when|loop|instead)\b|=|&&|\|\||;|[{}()]/g, '').trim();
		return bare.length > 0 && !inCall(start + line.search(/\S/));
	});
	return { calls, prose };
}

/** Every step of `steps`, those in blocks too, as calls. */
const stepsIn = (steps) => steps.flatMap((step) => [
	{ verb: step.verb, args: step.args },
	...Object.values(step.args).flatMap((arg) => (Array.isArray(arg) && arg.some((x) => x?.verb) ? stepsIn(arg) : [])),
]);
const list = (x) => [x].flat().filter((s) => typeof s === 'string' && s.length > 0);
const lower = (s) => s.toLowerCase();

/** Matches each zone asked for (kinds that would do) to a zone made, the fewest-choice ones first: how many found none. */
function missedOf(wanted, made) {
	const left = made.map((z) => lower(z.kind ?? ''));
	let missed = 0;
	for (const kinds of [...wanted].sort((a, b) => a.length - b.length)) {
		const i = left.findIndex((k) => kinds.includes(k));
		missed += i < 0 ? 1 : 0;
		if (i >= 0) {
			left.splice(i, 1);
		}
	}
	return missed;
}

function score(run, { id }) {
	const [task, variant] = [TASKS[id], run.variant];
	const verbs = VERBS[variant];
	const order = { zone: Object.keys(verbs.zone.args), road: Object.keys(verbs.road.args), wall_around: ['zone', 'kind'], say: ['text', 'to'], spawn: ['kind'] };
	// How it wrote them: its own last reply. What it did: its Arc's steps, else the calls in that reply.
	const raw = callsIn(run.reply ?? run.replies.at(-1) ?? '', order);
	const rawRoads = raw.calls.filter((c) => c.verb === 'road');
	const calls = run.steps ? stepsIn(run.steps) : raw.calls;
	const written = calls.filter((c) => c.verb === 'zone').map((c) => ({ ...c.args, name: list(c.args.name)[0] ?? '' }));
	// The same name again replaces.
	const zones = [...new Map(written.map((z) => [lower(z.name), z])).values()];
	const dupNames = written.length - zones.length;
	// Zones grown from one landmark.
	const ats = zones.flatMap((z) => list(z.at).map(lower));
	const distinct = new Set(ats).size === ats.length;
	const roads = calls.filter((c) => c.verb === 'road');
	const names = new Set(zones.map((z) => lower(z.name)));
	const isLandmark = (s) => !!GROUND[lower(s)];
	const isKnown = (s) => isLandmark(s) || names.has(lower(s));
	// Where each zone stands: its landmarks, and the names its relations give.
	const places = zones.flatMap((z) => [...list(z.at), ...RELATIONS.flatMap((r) => list(z[r]))]);
	const ends = roads.flatMap((r) => Object.values(r.args).flatMap(list));
	const bad = [...places, ...ends].filter((s) => !isKnown(s));
	const invented = zones.filter((z) => !KINDS[lower(list(z.kind)[0] ?? '')]).length;
	// A zone's own landmarks: `at=`, or `near=` a landmark.
	const anchored = zones.map((z) => ({ kind: lower(list(z.kind)[0] ?? ''), on: [...list(z.at), ...list(z.near)].filter(isLandmark) })).filter((z) => z.on.length > 0 && KINDS[z.kind]?.[1]);
	const needsOK = anchored.every((z) => z.on.every((l) => GROUND[lower(l)].includes(KINDS[z.kind][1])));
	const walledNames = new Set([
		...zones.filter((z) => /wall/i.test(list(z.border)[0] ?? '')).map((z) => lower(z.name)),
		...calls.filter((c) => c.verb === 'wall_around').map((c) => lower(list(c.args.zone)[0] ?? '')),
	]);
	const walled = !!task.walled && zones.some((z) => walledNames.has(lower(z.name)) && task.walled.includes(lower(list(z.kind)[0] ?? '')));
	const placed = zones.every((z) => list(z.at).length > 0 || RELATIONS.some((r) => list(z[r]).length > 0));
	const missed = missedOf(task.zones, zones.map((z) => ({ kind: list(z.kind)[0] })));
	// As many zones of each site's kinds as it asks, on landmarks of its ground only.
	const sitesOK = (task.sites ?? []).every((site) => anchored.filter((z) => site.kinds.includes(z.kind) && z.on.every((l) => GROUND[lower(l)].includes(site.ground))).length >= site.count);
	const roadsOK = roads.length >= (task.roads ?? 0) && roads.every((r) => Object.values(r.args).flatMap(list).filter(isKnown).length === 2);
	const counts = {
		valid: !!run.valid,
		noArc: !run.arc,
		zones: zones.length,
		allZones: missed === 0,
		missed,
		placed,
		dupNames,
		...variant !== 'relations' ? { distinct } : {},
		placesOK: bad.length === 0,
		badPlaces: bad.length,
		kindsOK: invented === 0,
		invented,
		...variant !== 'relations' || anchored.length > 0 ? { needsOK } : {},
		...task.roads ? { roadsOK } : {},
		...task.walled ? { walled } : {},
		...task.sites ? { sitesOK } : {},
		said: calls.some((c) => c.verb === 'say'),
		built: calls.some((c) => c.verb === 'spawn' || c.verb === 'dig'),
		spotPlaces: [...places, ...ends].filter((s) => /^Spot\d|^Player\b|\.\w*(north|south|east|west)\d/.test(s)).length,
		groundKinds: zones.filter((z) => GROUND_WORDS.has(lower(list(z.kind)[0] ?? ''))).length,
		// In any of its replies, repaired ones too.
		prose: run.replies.reduce((n, reply) => n + callsIn(reply, order).prose.length, 0),
		roadNamed: rawRoads.filter((r) => !r.isPlain).length,
		roadPlain: rawRoads.filter((r) => r.isPlain).length,
	};
	counts.right = !!run.arc && zones.length > 0 && dupNames === 0 && counts.allZones && placed && counts.placesOK && counts.kindsOK && needsOK && (!task.roads || roadsOK) && (!task.walled || walled) && sitesOK;
	// Every zone from landmarks of its own as well, where zones stand on landmarks.
	counts.rightStrict = counts.right && distinct;
	return counts;
}

// ---- Played ----

async function play({ ask, variant }, settings) {
	return regression.play({ ask, right: () => true, dress: dress(VERBS[variant]) }, settings);
}

const patchOf = (variant) => [{ verbs: VERBS[variant] }, { in: 'user', at: 0, append: LAND }];

export default {
	models: ['google/gemma-4-12b-qat'],
	play,
	variants: Object.fromEntries(Object.keys(VERBS).map((variant) => [variant, patchOf(variant)])),
	tasks: Object.entries(TASKS).map(([id, task]) => ({
		id,
		scene: (variant) => ({ ask: task.ask, variant }),
		fake: (variant) => [fakeOf(task.fake, variant)],
	})),
	score,
	// Exported for re-judging `replies.jsonl`.
	TASKS,
};
