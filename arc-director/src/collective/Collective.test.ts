import { showNamingText } from '../character/text-with-ids.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import { formatArc } from '../arc/arc-format.js';
import { chatContentText } from '../inference/provider.js';
import { parseArc } from '../arc/wire.js';
import { BlockedArcError, isArc, type Arc, type ArcResult } from '../arc/arc-types.js';
import { VerbRegistry, STOCK_VERB_DEFS, STOCK_VERBS } from '../arc/stock-verbs.js';
import { dummyEntity } from '../expr/natives.js';
import {
	formatSightClauses,
	joinSightClauses,
	mergeHiveClauses,
	orderSightClauses,
} from '../perception/sight.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { CollectiveSpec, RunnerCall } from '../director/director-types.js';
import type { Collective, CollectiveJSON } from './Collective.js';
import type { Law } from '../arc/laws.js';
import { STOCK_COLLECTIVE_VERB_DEFS, STOCK_COLLECTIVE_VERBS } from './collective-verbs.js';
import { squadTag } from './tags.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { HostWorld, WorldGeometry } from '../world/world-types.js';
import { Axes } from '../world/axes.js';
import { Mind } from '../mind/mind.js';
import { TalkFeature } from '../mind/TalkFeature.js';
import { KnowledgeFeature } from '../mind/KnowledgeFeature.js';
import type { MindEvent, ThoughtEvent } from '../mind/mind-types.js';
import { Feature } from '../director/Feature.js';
import type { Character } from '../character/Character.js';
import { sleep } from '../turn.js';
import { internalsOf } from '../internals.js';
import { MemorySharing } from '../memory/store.js';
import { stablePrefix } from '../mind/prompt.js';
import { uniq } from '../utils/collections.js';
import { ArcFormat } from '../mind/mind-types.js';

type Body = { id:string };

async function waitFor(fn:()=>boolean, ms = 400):Promise<void> {
	const t0 = Date.now();
	while (!fn()) {
		if (Date.now() - t0 > ms) {
			throw new Error('timeout');
		}
		await sleep(10);
	}
}

function collectiveVerbs():VerbRegistry {
	return new VerbRegistry().addAll(STOCK_VERB_DEFS).addAll(STOCK_COLLECTIVE_VERB_DEFS);
}

const COLLECTIVE_KIT = { verbs: [...STOCK_VERBS, ...STOCK_COLLECTIVE_VERBS] };

/** Where the hive stands: Tomas 4 paces east of everyone else, and near is within 8. */
const HIVE_GEOMETRY:WorldGeometry<Body> = { axes: Axes.Plane, getPose: ({ id }) => ({ point: [id === 'Tomas' ? 4 : 0, 0] }), nearRadius: 8 };

/** The world's say on the hive's health: those `hurt` at 1 of 5 hp, the rest whole. */
function health<TEntity extends Body | string>(hurt:Set<string> = new Set()):Pick<HostWorld<TEntity>, 'getHealth'> {
	return { getHealth: (body) => (hurt.has(typeof body === 'string' ? body : body.id) ? { hp: 1, maxHP: 5 } : { hp: 5, maxHP: 5 }) };
}

async function hiveOf(opts:{
	calls?:RunnerCall<Body, Character<Body>>[];
	hurt?:Set<string>;
	slow?:boolean;
	/** Calls that never finish on their own: still running however long a test takes to look, till they are stopped. */
	hold?:(call:RunnerCall<Body, Character<Body>>)=>boolean;
	kit?:{ verbs:string[] };
	commander?:string;
} = {}):Promise<ArcDirector<Body>> {
	const director = await new ArcDirector<Body>()
		.withPriorityMindQueue({ processInterval: 0 })
		.withMind({ rethinkInterval: 100 })
		.withIntervals({ watch: 0, think: 0 })
		// Its mind writes nothing that runs, so what its units do is what a test orders.
		.addFake({ chat: () => ({ content: '', toolCalls: [] }) })
		.withVerbs((v) => v.addStock()
			.addStockCollective())
		.withDefaultKit(COLLECTIVE_KIT)
		.withSight({ limit: 16 })
		.onVerb(async (call) => {
			opts.calls?.push(call);
			if (opts.hold?.(call)) {
				return call.wait(Number.MAX_SAFE_INTEGER);
			}
			if (opts.slow) {
				await sleep(40);
			}
			return { status: 'ok', verb: call.verb };
		})
		.withWorld({ ...health(opts.hurt), find: (id) => ({ id }), geometry: HIVE_GEOMETRY })
		.addCollective('Hive', {
			mind: { rethinkingThreshold: 0 },
			kit: opts.kit ?? COLLECTIVE_KIT,
			identity: { role: 'Keeps the square moving.' },
			pinnedSightFocus: ['isHurt(it)'],
			sightFocus: ['isNear(it, Player)'],
			characters: {
				Mira: { tags: ['Guard'] },
				Tomas: { tags: ['Guard'] },
			},
			laws: [{
				name: 'flee',
				who: 'units.filter(u => !u.busy)',
				watch: 'isHurt(me)',
				arc: 'go_to(Keep)',
				pinned: true,
			}],
			commander: opts.commander,
		})
		.connect();
	return director;
}

/** The hive the tests build with `hiveOf`. */
function hive(director:ArcDirector<Body>):Collective<Body> {
	return director.collective('Hive')!;
}

async function hangingDawn():Promise<{
	director:ArcDirector<Body>;
	party:Collective<Body>;
	calls:RunnerCall<Body, Character<Body>>[];
	pending:Promise<unknown>;
	release:()=>void;
}> {
	const calls:RunnerCall<Body, Character<Body>>[] = [];
	let release:()=>void = () => undefined;
	const hang = new Promise<void>((resolve) => {
		release = resolve;
	});
	const director = await new ArcDirector<Body>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.addFake({ chat: async () => {
			await hang;
			return { content: 'go_to(Keep)', toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock()
			.addStockCollective())
		.withDefaultKit(COLLECTIVE_KIT)
		.onVerb((call) => {
			calls.push(call);
			return { status: 'ok', verb: call.verb };
		})
		.withWorld({ ...health(), find: (id) => ({ id }) })
		.addCollective('DawnParty', {
			mind: { rethinkingThreshold: 0 },
			kit: COLLECTIVE_KIT,
			commander: 'Dawn',
			identity: { role: 'Leads.' },
			characters: { Dawn: {}, Wisp: {} },
		})
		.connect();
	const party = director.collective('DawnParty')!;
	const pending = party.mind.tick(1);
	await sleep(20);
	return { director, party, calls, pending, release };
}

type Hang = Awaited<ReturnType<typeof hangingDawn>>;

describe('Collective chain', () => {
	it('addStockCollectiveVerbs registers; kit must still grant when', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit({ verbs: ['wait'] })
			.withWorld({ find: (id) => ({ id }) })
			.addCollective('Hive', {
				mind: { rethinkingThreshold: 0 },
				kit: { verbs: ['wait'] },
				identity: { role: 'Waits.' },
				characters: { Mira: {} },
			})
			.connect();
		const hive = director.collective('Hive')!;
		assert.ok(hive.verbs.has('command'));
		assert.equal(hive.activeVerbs().has('command'), false);
		assert.ok(hive.verbs.has('when'));
		director.dispose();
	});

	it('refuses a spec with more laws than its maxLaws, rather than dropping the rest', async () => {
		const laws = ['a', 'b', 'c'].map((name) => ({ name, watch: '1 > 0', arc: 'wait()' }));
		await assert.rejects(async () => {
			await new ArcDirector<Body>()
				.addFake()
				.withVerbs((v) => v.addStock()
					.addStockCollective())
				.withDefaultKit({ verbs: ['wait'] })
				.withWorld({ find: (id) => ({ id }) })
				.addCollective('Hive', { maxLaws: 2, laws, kit: { verbs: ['wait'] }, identity: { role: 'Waits.' }, characters: { Mira: {} } })
				.connect();
		}, /Hive: law c is past its 2 laws/);
	});

	it('addCharacter and addLaw stay open after connect', async () => {
		const director = await hiveOf();
		const pike = hive(director).addCharacter('Pike', { tags: ['Flank'] }).character('Pike')!;
		hive(director).addLaw({
			name: 'follow',
			who: 'units.filter("Pike")',
			watch: 'isNear(me, Player)',
			arc: 'follow(Player)',
		});
		assert.equal(hive(director).character('Pike'), pike);
		assert.equal(director.character('Pike'), pike);
		assert.equal(pike.collective, hive(director));
		assert.ok(hive(director).laws.some((s) => s.name === 'follow'));
		assert.deepEqual(pike.tags, ['Flank']);
		assert.throws(() => hive(director).addCharacter('Mira'), /already a runner/);
		director.dispose();
	});

	it('evaluate and holds take a collective id, seeing as its laws do', async () => {
		const director = await hiveOf();
		assert.equal(director.evaluate('Hive', 'units').error, undefined);
		assert.equal(director.isMet('Hive', 'units.filter("Pike")'), false);
		hive(director).addCharacter('Pike', { tags: ['Flank'] });
		assert.equal(director.isMet('Hive', 'units.filter("Flank")'), true);
		director.dispose();
	});

	it('removeCharacter drops them from the roster and command who', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		hive(director).removeCharacter('Mira');
		const hive1 = hive(director);
		assert.equal(hive1.character('Mira'), undefined);
		assert.equal(director.character('Mira'), undefined);
		const text = hive1.promptSection(hive1.mind);
		assert.equal(/Mira/.test(text), false);
		await hive1.enact(parseArc('command(who=allUnits, arc=go_to(Keep))', hive1.verbs));
		await waitFor(() => calls.some((c) => c.verb === 'go_to'));
		assert.equal(calls.some((c) => c.runner.id === 'Mira'), false);
		assert.equal(calls.some((c) => c.runner.id === 'Tomas' && c.verb === 'go_to'), true);
		director.dispose();
	});

	it('removeCharacter leaves the host\'s spec whole for the next director', async () => {
		const party:CollectiveSpec<Body> = {
			mind: { rethinkingThreshold: 0 },
			kit: { verbs: ['wait'] },
			commander: 'Dawn',
			characters: { Dawn: {}, Wisp: {} },
		};
		const build = ():Promise<ArcDirector<Body>> => new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit({ verbs: ['wait'] })
			.withWorld({ find: (id) => ({ id }) })
			.addCollective('DawnParty', party)
			.connect();
		const first = await build();
		first.removeCharacter('Dawn');
		first.dispose();
		const next = await build();
		assert.equal(next.collective('DawnParty')?.commander?.id, 'Dawn');
		next.dispose();
	});

	it('a character keeps its own kit in a collective; the roster says what it alone can do and what it cannot', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.withWorld({ find: (id) => ({ id }) })
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.withDefaultKit({ verbs: ['go_to', 'follow'] })
			.addCharacter('Tom', { kit: { verbs: ['go_to', 'wander'] } })
			.addCollective('DawnParty', {
				mind: { rethinkingThreshold: 0 },
				kit: { verbs: ['go_to', 'follow', 'command'] },
				characters: { Ann: {} },
			})
			.connect();
		const party = director.collective('DawnParty')!;
		const verbsOf = (id:string) => director.character(id)!.activeVerbs().list().map((v) => v.name).sort();
		assert.deepEqual(verbsOf('Ann'), ['follow', 'go_to']);
		director.character('Tom')!.collective = party;
		assert.deepEqual(verbsOf('Tom'), ['go_to', 'wander']);
		const roster = party.promptSection(party.mind);
		assert.match(roster, /^\| Ann \| [^|]* \| [^|]* \| idle \| — \| — \| — \|$/m);
		assert.match(roster, /^\| Tom \| [^|]* \| [^|]* \| idle \| — \| — \| wander; not follow \|$/m);
		director.dispose();
	});

	it('offers a collective think and set_identity only from a kit of its own', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockCollective())
			.withDefaultKit({ verbs: [...STOCK_VERBS, 'command'] })
			.withWorld({ find: (id) => ({ id }) })
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.addCollective('Shared', { mind: { rethinkingThreshold: 0 }, characters: { Ann: {} } })
			.addCollective('Own', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['think', 'set_identity', 'command'] }, characters: { Bo: {} } })
			.connect();
		const offers = (id:string, verb:string) => director.collective(id)!.promptVerbs().has(verb);
		assert.equal(offers('Shared', 'think'), false);
		assert.equal(offers('Shared', 'set_identity'), false);
		assert.equal(offers('Own', 'think'), true);
		assert.equal(offers('Own', 'set_identity'), true);
		director.dispose();
	});

	it('names units ordered together a group: its own name or a letter, kept by its larger part, one row in the roster', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.onVerb(() => new Promise<ArcResult>(() => undefined))
			.addCollective('Host', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['go_to', 'command'] }, characters: Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F'].map((id) => [id, { tags: ['Blade'] }])) })
			.connect();
		const host = director.collective('Host')!;
		const [a, b, c, d, e, f] = ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => director.character(id)!);
		const march:Arc = [{ verb: 'go_to', args: { target: 'Ford' } }];
		const groupOf = (character:typeof a):string[] => character.tags.filter((t) => host.ownsTag(t)).map((t) => host.shortOf(t));
		assert.equal(host.command([a, b, c, d, e, f], march, 'Pack'), 'Pack');
		assert.deepEqual(groupOf(a), ['Pack']);
		assert.match(host.promptSection(host.mind), /^\| Pack \| 6 Blade \|/m, 'one row for the group, its kind without its name');
		assert.equal(host.command([a, b], march), 'Pack2', 'a few split off unnamed are named after it');
		assert.equal(host.command([c, d, e], march), 'Pack', 'most of it, unnamed, keeps its name');
		assert.deepEqual(groupOf(f), [], 'and the one left behind loses it');
		host.command([d], march);
		assert.deepEqual(groupOf(d), [], 'one sent alone leaves its group');
		assert.equal(host.command([d, f], march), 'Alpha', 'from no group: a letter');
		host.command([c], march);
		assert.deepEqual(groupOf(e), ['Pack'], 'the last one left keeps its tag');
		assert.match(host.promptSection(host.mind), /^\| E \| Blade \|/m, 'but shows by its own name');
		const result = await host.enact(parseArc('command(who=units.filter(u => u is "Blade"), arc=go_to(Ford))', host.verbs));
		assert.equal(result.reason, 'no group= given: called them Bravo', 'told the name it was given');
		host.command([a, b, c, d, e], march, 'Bravo2');
		assert.equal(host.command([a, b], march), 'Bravo3', 'a split off a split counts on from its name, not onto it');
		director.dispose();
	});

	it('keeps its groups in a save: a load names a new group apart, and moving a unit takes its old tag off', async () => {
		const build = () => new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.onVerb(() => new Promise<ArcResult>(() => undefined))
			.addCollective('Host', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['go_to', 'command'] }, characters: Object.fromEntries(['A', 'B', 'C', 'D'].map((id) => [id, {}])) })
			.connect();
		const march:Arc = [{ verb: 'go_to', args: { target: 'Ford' } }];
		const first = await build();
		assert.equal(first.collective('Host')!.command(['A', 'B'].map((id) => first.character(id)!), march), 'Alpha');
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();
		const second = await build();
		second.load(saved);
		const host = second.collective('Host')!;
		const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((id) => second.character(id)!);
		const groupOf = (character:typeof a):string[] => character.tags.filter((t) => host.ownsTag(t)).map((t) => host.shortOf(t));
		assert.equal(host.command([c, d], march), 'Bravo', 'Alpha is taken');
		assert.equal(host.command([a, b], march, 'Pack'), 'Pack');
		assert.deepEqual(groupOf(a), ['Pack'], 'out of Alpha');
		second.dispose();
	});

	it('says on each roster line what the unit is at: its step in its verb\'s words, or how its program ended and its last step', async () => {
		let release:((r:ArcResult)=>void) | undefined;
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.withWorld({ find: (id) => ({ id }) })
			.onVerb(({ verb }) => (verb === 'go_to'
				? new Promise<ArcResult>((done) => {
					release = done;
				})
				: { status: 'failed', verb, reason: 'no target' }))
			.addCollective('DawnParty', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['go_to', 'follow', 'command'] }, characters: { Ann: {}, Bo: {} } })
			.connect();
		const party = director.collective('DawnParty')!;
		void director.character('Ann')!.enact([{ verb: 'go_to', args: { target: 'Cottage' } }]);
		await director.character('Bo')!.enact([{ verb: 'follow', args: { target: 'Ann' } }]);
		const roster = party.promptSection(party.mind);
		assert.match(roster, /^\| Ann \| [^|]* \| [^|]* \| going to Cottage \|/m);
		// How its program ended is said once, in its program file.
		assert.match(roster, /^\| Bo \| [^|]* \| [^|]* \| idle \| — \|/m);
		assert.match(roster, /programs\/Bo\.arc \(units\.filter\("Bo"\) = Bo; ended\)\n.*\n\/\/ failed: no target$/m);
		assert.equal(roster.match(/no target/g)?.length, 1, 'said once');
		release?.({ status: 'ok', verb: 'go_to' });
		director.dispose();
	});

	it('enact on a character runs the arc on that character and returns the result', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const mira = hive(director).character('Mira');
		assert.ok(mira);
		const result = await mira.enact(parseArc('go_to(Keep)', mira.verbs));
		assert.equal(result.status === 'ok', true);
		assert.equal(result.verb, 'go_to');
		assert.equal(calls.some((c) => c.runner.id === 'Mira' && c.verb === 'go_to'), true);
		assert.equal(calls.some((c) => c.runner.id === 'Tomas'), false);
		director.dispose();
	});
});

describe('command(who)', () => {
	it('parses unquoted who= and nested arc=', () => {
		const registry = collectiveVerbs();
		const arc = parseArcText(
			'command(who=units.filter("Loaf").filter(u => !u.busy), arc=go_to(BakerStall)) '
			+ '; command(who=units.filter("Guard"), arc=go_to(Tomas) && give(item=Loaf, to=Tomas))',
			registry,
		);
		assert.equal(arc[0].verb, 'command');
		assert.equal(arc[0].args.who, 'units.filter("Loaf").filter(u => !u.busy)');
		assert.equal(isArc(arc[0].args.arc), true);
		assert.deepEqual((arc[0].args.arc as Arc).map((step) => step.verb), ['go_to']);
		assert.equal(arc[1].verb, 'command');
		assert.equal(arc[0].then, 'always');
		assert.deepEqual((arc[1].args.arc as Arc).map((step) => step.verb), ['go_to', 'give']);
		assert.match(formatArc(arc), /command\(/);
	});

	it('is instantaneous and fans out to each character', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, slow: true });
		const hive = director.collective('Hive')!;
		const t0 = Date.now();
		const result = await hive.enact(parseArc(
			'command(who=units.filter("Guard"), arc=go_to(Keep))',
			hive.verbs,
		));
		assert.ok(Date.now() - t0 < 30);
		assert.equal(result.status === 'ok', true);
		assert.equal(result.verb, 'command');
		await waitFor(() => calls.some((c) => c.verb === 'go_to' && c.runner.id === 'Mira'));
		assert.ok(calls.some((c) => c.verb === 'go_to' && c.runner.id === 'Tomas'));
		assert.equal(calls.some((c) => c.verb === 'command'), false);
		director.dispose();
	});

	it('queues orders after what a unit does with append=true, its follow stopping at once; a plain command replaces it', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, hold: (call) => call.verb === 'follow' || call.args.target === 'Gate' });
		const hive = director.collective('Hive')!;
		const mira = director.character('Mira')!;
		const did = ():string[] => calls.filter((c) => c.runner.id === 'Mira').map((c) => `${c.verb} ${String(c.args.target ?? '')}`);
		await hive.enact(parseArc('command(units.filter("Mira")) {\n\tgo_to(Keep)\n\tfollow(Tomas)\n}', hive.verbs));
		await waitFor(() => did().includes('follow Tomas'));
		await hive.enact(parseArc('command(units.filter("Mira"), append=true) {\n\texamine(Tomas)\n}', hive.verbs));
		await waitFor(() => did().includes('examine Tomas'));
		assert.deepEqual(did(), ['go_to Keep', 'follow Tomas', 'examine Tomas'], 'after the follow, nothing above it again');
		await hive.enact(parseArc('command(units.filter("Mira")) {\n\tfollow(Tomas)\n}', hive.verbs));
		await waitFor(() => did().filter((call) => call === 'follow Tomas').length === 2);
		await hive.enact(parseArc('command(units.filter("Mira")) {\n\tgo_to(Gate)\n}', hive.verbs));
		await waitFor(() => did().includes('go_to Gate'));
		assert.deepEqual(mira.arc?.map((step) => step.verb), ['go_to'], 'the follow is gone at once');
		director.dispose();
	});

	it('queues orders after a unit\'s loop once it ends its round', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, slow: true });
		const hive = director.collective('Hive')!;
		const did = ():string[] => calls.filter((c) => c.runner.id === 'Mira').map((c) => `${c.verb} ${String(c.args.target ?? '')}`);
		await hive.enact(parseArc('command(units.filter("Mira")) {\n\tloop {\n\t\tgo_to(Keep)\n\t\texamine(Tomas)\n\t}\n}', hive.verbs));
		await waitFor(() => did().includes('go_to Keep'), 2000);
		await hive.enact(parseArc('command(units.filter("Mira"), append=true) {\n\tgo_to(Gate)\n}', hive.verbs));
		// A loop's round ends as the director ticks.
		await waitFor(() => {
			director.tick(0.1);
			return did().includes('go_to Gate');
		}, 2000);
		await sleep(150);
		const gate = did().indexOf('go_to Gate');
		assert.equal(did()[gate - 1], 'examine Tomas', 'the round ends first');
		assert.equal(did().length, gate + 1, 'and the loop does not start another');
		director.dispose();
	});

	it('offers and teaches append only to a mind whose offerAppendedCommands is on', async () => {
		const director = await hiveOf();
		const hive = director.collective('Hive')!;
		const taught = ():boolean => stablePrefix('Hive', {}, hive.promptVerbs(), { arcFormat: ArcFormat.Unconstrained }).includes('add append=true to command');
		const appended = 'command(units.filter("Mira"), append=true) {\n\tgo_to(Gate)\n}';
		assert.equal(taught(), false);
		assert.throws(() => parseArc(appended, hive.activeVerbs()), /no arg 'append'/);
		director.withMind({ offerAppendedCommands: true });
		assert.equal(taught(), true);
		assert.equal(parseArc(appended, hive.activeVerbs())[0].args.append, true);
		director.dispose();
	});

	it('command ; command starts both groups without waiting on characters', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, slow: true });
		const hive = director.collective('Hive')!;
		const result = await hive.enact(parseArc(
			'command(who=units.filter("Mira"), arc=go_to(WestGate)) '
			+ '; command(who=units.filter("Tomas"), arc=go_to(EastGate))',
			hive.verbs,
		));
		assert.equal(result.status === 'ok', true);
		await waitFor(() => (
			calls.some((c) => c.runner.id === 'Mira' && String(c.args.target) === 'WestGate')
			&& calls.some((c) => c.runner.id === 'Tomas' && String(c.args.target) === 'EastGate')
		));
		const goals = { Mira: 'WestGate', Tomas: 'EastGate' } as { [id:string]:string };
		assert.ok(calls.filter((c) => c.verb === 'go_to').every((c) => String(c.args.target) === goals[c.runner.id]), 'each keeps its own order');
		director.dispose();
	});

	it('inner arc= is sequential per unit', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc(
			'command(who=units.filter("Mira"), arc=go_to(Tomas) && examine(Tomas))',
			hive.verbs,
		));
		await waitFor(() => calls.filter((c) => c.runner.id === 'Mira').length >= 2);
		const mine = calls.filter((c) => c.runner.id === 'Mira').map((c) => c.verb);
		assert.deepEqual(mine.slice(0, 2), ['go_to', 'examine']);
		director.dispose();
	});

	it('who= uses units not others; later when interrupts that unit only', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, hold: (call) => call.args.target === 'Keep' });
		const hive = director.collective('Hive')!;
		void hive.enact(parseArc(
			'command(who=units.filter("Guard"), arc=go_to(Keep))',
			hive.verbs,
		));
		await waitFor(() => hive.character('Mira')?.busy === true);
		await hive.enact(parseArc(
			'command(who=units.filter("Mira"), arc=go_to(Home))',
			hive.verbs,
		));
		await waitFor(() => calls.some((c) => c.runner.id === 'Mira' && String(c.args.target) === 'Home'));
		assert.ok(hive.character('Tomas')?.busy);
		director.dispose();
	});

	it('meetup wander(until) uses inner me = unit', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc(
			// Not near yet: an until that already holds would end the wander before it began.
			'command(who=units.filter("Mira"), arc=wander(until=isNear(me, Tomas, 1))) '
			+ '; command(who=units.filter("Tomas"), arc=wander(until=isNear(me, Mira, 1)))',
			hive.verbs,
		));
		await waitFor(() => calls.filter((c) => c.verb === 'wander').length >= 2);
		const mira = calls.find((c) => c.runner.id === 'Mira' && c.verb === 'wander');
		const tomas = calls.find((c) => c.runner.id === 'Tomas' && c.verb === 'wander');
		assert.equal(mira?.args.until, 'isNear(me, Tomas, 1)');
		assert.equal(tomas?.args.until, 'isNear(me, Mira, 1)');
		director.dispose();
	});

	it('each character issued a formation takes its own place in the same squad', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc(
			'command(who=units.filter("Guard"), arc=hold_line(at=WestGate, facing=Player))',
			hive.verbs,
		));
		await waitFor(() => calls.filter((c) => c.verb === 'hold_line').length === 2);
		const lines = calls.filter((c) => c.verb === 'hold_line');
		assert.deepEqual(lines.map((c) => c.runner.id).sort(), ['Mira', 'Tomas']);
		for (const line of lines) {
			assert.deepEqual(line.runner.squad, ['Mira', 'Tomas']);
		}
		director.dispose();
	});
});

describe('laws and tags', () => {
	it('hurt unit gets go_to without a thought; no per-tick restart; when(who) wins', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const hurt = new Set(['Mira']);
		const director = await hiveOf({ calls, hurt, slow: true });
		const hive = director.collective('Hive')!;
		assert.equal(hive.mind.lastArc, undefined);
		director.tick(1);
		await waitFor(() => calls.some((c) => c.runner.id === 'Mira' && c.verb === 'go_to'));
		assert.equal(hive.mind.lastArc, undefined);
		const n = calls.filter((c) => c.runner.id === 'Mira' && c.verb === 'go_to').length;
		director.tick(1);
		await sleep(20);
		assert.equal(calls.filter((c) => c.runner.id === 'Mira' && c.verb === 'go_to').length, n);
		await hive.enact(parseArc(
			'command(who=units.filter("Mira"), arc=go_to(Home))',
			hive.verbs,
		));
		await waitFor(() => calls.some((c) => c.runner.id === 'Mira' && String(c.args.target) === 'Home'));
		director.dispose();
	});

	it('tags are namespaced per conductor', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Red', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				identity: { role: 'Commands red.' },
				characters: { Able: { tags: ['Guard'] } },
			})
			.addCollective('Blue', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				identity: { role: 'Commands blue.' },
				characters: { Baker: { tags: ['Guard'] } },
			})
			.connect();
		const red = director.collective('Red')!;
		const blue = director.collective('Blue')!;
		assert.deepEqual(red.character('Able')?.tags, ['Guard']);
		await red.enact(parseArc('command(who=units.filter("Guard"), arc=go_to(Keep))', red.verbs));
		await waitFor(() => calls.some((c) => c.runner.id === 'Able'));
		assert.equal(calls.some((c) => c.runner.id === 'Baker'), false);
		await red.enact(parseArc('tag(who=units.filter("Able"), name=Flank)', red.verbs));
		assert.ok(red.character('Able')?.tags.includes(squadTag('Red', 'Flank')));
		assert.equal(blue.character('Baker')?.tags.includes(squadTag('Red', 'Flank')), false);
		await red.enact(parseArc('untag(who=units.filter("Able"), name=Flank)', red.verbs));
		assert.deepEqual(red.character('Able')?.tags, ['Guard']);
		director.dispose();
	});
});

describe('commander and sightFocus', () => {
	it('commander mixes own go_to with when(who)', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Guards', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				identity: { role: 'Leads.' },
				commander: 'Captain',
				characters: { Captain: {}, Mira: { tags: ['Guard'] } },
			})
			.connect();
		const captain = director.collective('Guards')!.voice;
		assert.equal(captain, director.character('Captain'));
		await captain.enact(parseArc(
			'command(who=units.filter("Mira"), arc=go_to(Keep)) ; go_to(WestGate)',
			captain.verbs,
		));
		await waitFor(() => (
			calls.some((c) => c.runner.id === 'Mira' && c.verb === 'go_to')
			&& calls.some((c) => c.runner.id === 'Captain' && String(c.args.target) === 'WestGate')
		));
		director.dispose();
	});

	it('pinnedSightFocus stays; focus edits extras; sightLimit slices clauses', async () => {
		const clauses = [
			{ text: 'A damp hall', claimedIDs: [] as string[], ambient: true },
			{ text: 'pebble', claimedIDs: ['Pebble'] },
			{ text: 'Mira hurt', claimedIDs: ['Mira'] },
			{ text: 'Player near', claimedIDs: ['Player'] },
			{ text: 'Door', claimedIDs: ['Door'] },
		];
		const scores = new Map([['Mira', 1], ['Player', 0.8], ['Pebble', 0], ['Door', 0]]);
		const ranked = orderSightClauses(clauses, scores, 2).shown;
		assert.equal(ranked[0].ambient, true);
		assert.equal(ranked[1].text, 'Mira hurt');
		assert.equal(ranked[2].text, 'Player near');
		assert.equal(ranked.length, 3);
		const director = await hiveOf();
		const conductor = hive(director);
		assert.deepEqual(conductor.persona.pinnedSightFocus, ['isHurt(it)']);
		assert.deepEqual(conductor.persona.sightFocus, ['isNear(it, Player)']);
		assert.equal((await conductor.perform({ verb: 'focus', args: { expr: 'isHurt(it)' } })).status === 'ok', false);
		await conductor.perform({ verb: 'focus', args: { expr: 'isNear(it, EastGate)' } });
		await conductor.perform({ verb: 'unfocus', args: { expr: 'isNear(it, Player)' } });
		assert.deepEqual(conductor.persona.pinnedSightFocus, ['isHurt(it)']);
		assert.deepEqual(conductor.persona.sightFocus, ['isNear(it, EastGate)']);
		director.dispose();
	});

	it('hive merge keeps disjoint stalls and fromName leftovers', () => {
		const west = formatSightClauses({
			self: { id: 'Mira', point: [0, 0] },
			ambient: 'A square.',
			objects: [
				{ id: 'WestStall', point: [2, 0], tags: ['landmark', 'stall'], interactable: true, movable: false },
				{ id: 'Door', point: [8, 0], tags: ['door'], interactable: true, movable: false },
			],
		}, { fromName: 'Mira' });
		const east = formatSightClauses({
			self: { id: 'Tomas', point: [40, 0] },
			ambient: 'A square.',
			objects: [
				{ id: 'EastStall', point: [42, 0], tags: ['landmark', 'stall'], interactable: true, movable: false },
			],
		}, { fromName: 'Tomas', skipAmbient: true });
		const merged = mergeHiveClauses([
			{ unitID: 'Mira', clauses: west },
			{ unitID: 'Tomas', clauses: east },
		]);
		const text = joinSightClauses(merged);
		assert.match(text, /WestStall/);
		assert.match(text, /EastStall/);
		assert.match(text, /from Mira/);
		assert.equal((text.match(/A square/g) ?? []).length, 1);
		const overlap = mergeHiveClauses([
			{ unitID: 'Mira', clauses: [{ text: 'Mira holding Loaf', claimedIDs: ['Mira', 'Loaf'] }] },
			{ unitID: 'Tomas', clauses: [{ text: 'Mira nearby', claimedIDs: ['Mira'] }] },
		]);
		assert.equal(overlap.length, 1);
		assert.deepEqual(overlap[0].knownBy, ['Mira'], 'Tomas saw Mira but not her loaf: the clause kept is Mira\'s alone');
		assert.deepEqual(mergeHiveClauses([
			{ unitID: 'Mira', clauses: [{ text: 'Bo by the well', claimedIDs: ['Bo'] }] },
			{ unitID: 'Tomas', clauses: [{ text: 'Bo by the gate', claimedIDs: ['Bo'] }] },
		])[0].knownBy, ['Mira', 'Tomas'], 'the same one seen by both');
		assert.deepEqual(merged.find((clause) => clause.text.includes('EastStall'))?.knownBy, ['Tomas']);
	});

	it('keeps each unit\'s vague sightings when it pools their sight, each under a label of its own', async () => {
		const figure = (x:number) => ({ id: `Stranger${x}`, point: [x, -3], tags: ['character'], clarity: 0.1 });
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockCollective())
			.withDefaultKit({ verbs: ['wait', 'command'] })
			.withSight({ look: ({ id }) => (id === 'Mira'
				? { self: { id, point: [0, 0], facing: [0, -1] }, objects: [figure(0)] }
				: { self: { id, point: [40, 0], facing: [0, -1] }, objects: [figure(40)] }) })
			.withWorld({ find: (id) => (id === 'Mira' || id === 'Tomas' ? { id } : undefined) })
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, characters: { Mira: {}, Tomas: {} } })
			.connect();
		const hive = director.collective('Hive')!;
		const sight = String(director.senses.all.sight({ id: 'Mira' }, hive.mind!));
		assert.deepEqual(sight.match(/Figure[A-Z]+/g)?.sort(), ['FigureA', 'FigureB'], sight);
		assert.equal(/Stranger|\?/.test(sight), false, 'no ID');
		director.dispose();
	});
});

describe('characters, laws, dummy me', () => {
	it('when(who) does not drop laws', async () => {
		const director = await hiveOf();
		const hive = director.collective('Hive')!;
		assert.ok(hive.laws.some((l) => l.name === 'flee'));
		await hive.enact(parseArc(
			'command(who=units.filter("Mira"), arc=say("hold"))',
			hive.verbs,
		));
		assert.ok(hive.laws.some((l) => l.name === 'flee'));
		director.dispose();
	});

	it('a unit reads itself as me in its law, not its commander', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, hurt: new Set(['Tomas']), commander: 'Mira' });
		director.tick(1);
		// Only Tomas is hurt: read as the unhurt commander, his law would never start.
		await waitFor(() => calls.some((c) => c.runner.id === 'Tomas' && c.verb === 'go_to'));
		director.dispose();
	});

	it('watch false aborts a running law', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const hurt = new Set(['Mira']);
		const director = await hiveOf({ calls, hurt, slow: true });
		const hive = director.collective('Hive')!;
		director.tick(1);
		await waitFor(() => hive.character('Mira')?.busy === true);
		hurt.delete('Mira');
		director.tick(1);
		await waitFor(() => hive.character('Mira')?.busy === false);
		director.dispose();
	});

	it('a hive with no commander uses dummy me and skips carrying', async () => {
		let hiveCarry = 0;
		const director = await new ArcDirector<string>()
			.withWorld({
				...OPEN_WORLD,
				find: (id) => (id === 'Hive' ? undefined : id),
				getInventory: (id) => {
					if (id === 'Hive') {
						hiveCarry += 1;
					}
					return { pockets: [] };
				},
			})
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.addCollective('Hive', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				identity: { role: 'Sees.' },
				characters: {
					Mira: { tags: ['Guard'] },
					Tomas: { tags: ['Guard'] },
				},
			})
			.connect();
		director.tick(1);
		assert.equal(hiveCarry, 0);
		director.dispose();
	});

	it('a formation after other steps runs when they are done', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc(
			'command(who=units.filter("Mira"), arc=go_to(Keep) && hold_line(at=WestGate, facing=Player))',
			hive.verbs,
		));
		await waitFor(() => calls.some((c) => c.verb === 'hold_line'));
		const line = calls.find((c) => c.verb === 'hold_line')!;
		assert.equal(line.runner.id, 'Mira');
		assert.deepEqual(line.runner.squad, ['Mira']);
		assert.ok(calls.findIndex((c) => c.verb === 'go_to') < calls.indexOf(line));
		director.dispose();
	});
});

describe('commander pointer and sticky command', () => {
	it('thinkThread and identity follow the living commander', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb(() => ({ status: 'ok', verb: 'go_to' }))
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('DawnParty', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Dawn',
				identity: { role: 'Leads.' },
				characters: { Dawn: {}, Wisp: {} },
			})
			.connect();
		const party = director.collective('DawnParty')!;
		assert.equal(party.mind.thinkThread(), 'Dawn');
		assert.equal(party.mind.id, 'DawnParty');
		director.removeCharacter('Dawn');
		assert.equal(party.mind.thinkThread(), 'DawnParty');
		party.commander = party.character('Wisp')!;
		assert.equal(party.mind.thinkThread(), 'Wisp');
		director.dispose();
	});

	it('speaks as its commander, who it is and its own pins, and as itself with none', async () => {
		let prompt = '';
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: (req) => {
				prompt = req.messages.map((m) => chatContentText(m.content)).join('\n');
				return { content: 'wait()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('DawnParty', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Dawn',
				identity: { role: 'Party' },
				memories: [{ text: 'We hold the ford.', pinned: true, tags: ['backstory', 'ford'] }],
				characters: {
					Dawn: { identity: { role: 'Captain', traits: ['booming'] }, memories: [{ text: 'I bellow every order.', pinned: true, tags: ['backstory', 'voice'] }] },
					Wisp: { identity: { role: 'Archer', traits: ['quiet'] } },
				},
			})
			.connect();
		const party = director.collective('DawnParty')!;
		await party.mind.thinkNow({ enact: false });
		assert.match(prompt, /You are Dawn\. Role: Captain\.\nTraits: booming\./);
		assert.match(prompt, /We hold the ford\.[\s\S]*You bellow every order\./);
		party.commander = party.character('Wisp')!;
		await party.mind.thinkNow({ enact: false });
		assert.match(prompt, /You are Wisp\. Role: Archer\.\nTraits: quiet\./);
		assert.match(prompt, /We hold the ford\./);
		assert.doesNotMatch(prompt, /bellow/, 'the fallen captain\'s voice goes with it');
		await party.mind.perform({ verb: 'set_identity', args: { traits: ['steady'] } }, party.voice);
		assert.deepEqual(party.character('Wisp')!.persona.identity.traits, ['steady'], 'who speaks changes');
		assert.equal(party.persona.identity.traits, undefined);
		party.commander = undefined;
		await party.mind.thinkNow({ enact: false });
		assert.match(prompt, /You are DawnParty\. Role: Party\./);
		director.dispose();
	});

	it('does not think again when only the commander\'s own step changed while it thought', async () => {
		const gates:Array<()=>void> = [];
		let hangThought:((content:string)=>void) | undefined;
		let chats = 0;
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: async () => {
				chats += 1;
				const content = chats === 1 ? 'go_to(Keep) ; wander()' : await new Promise<string>((resolve) => {
					hangThought = resolve;
				});
				return { content, toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb(async (call) => {
				if (call.verb !== 'say') {
					await new Promise<void>((resolve) => {
						gates.push(resolve);
					});
				}
				return { status: 'ok', verb: call.verb };
			})
			.onAbortArc(() => {
				gates.forEach((release) => release());
			})
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('DawnParty', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Dawn',
				identity: { role: 'Leads.' },
				characters: { Dawn: {}, Wisp: {} },
			})
			.connect();
		const party = director.collective('DawnParty')!;
		party.mind.settings.thinkUnchanged = true;
		void party.mind.tick(1);
		await waitFor(() => gates.length === 1);
		const second = party.mind.tick(2);
		await waitFor(() => hangThought !== undefined);
		gates[0]();
		await waitFor(() => gates.length === 2);
		hangThought!('say("Onward!")');
		assert.equal((await second)?.[0].verb, 'say');
		assert.equal(chats, 2);
		director.dispose();
	});

	for (const [name, abort] of [
		['abortThought', (h:Hang) => h.party.mind.abortThought()],
		['director.abortThought', (h:Hang) => h.director.queue.abortThought('DawnParty')],
		['vacating the commander', (h:Hang) => h.director.removeCharacter('Dawn')],
		['removeCollective', (h:Hang) => h.director.removeCollective('DawnParty')],
		['setAiOn(false)', (h:Hang) => h.director.queue?.setAiOn('DawnParty', false)],
	] as const) {
		it(`${name} aborts the in-flight thought`, async () => {
			const h = await hangingDawn();
			abort(h);
			assert.equal(await h.pending, undefined);
			assert.equal(h.calls.length, 0);
			h.release();
			h.director.dispose();
		});
	}

	it('command(me) fails, as does a command that picks no unit; allUnits skips the commander', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Guards', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Captain',
				identity: { role: 'Leads.' },
				characters: {
					Captain: { tags: ['Lead'] },
					Mira: { tags: ['Guard'] },
				},
			})
			.connect();
		const guards = director.collective('Guards')!;
		assert.equal(guards.commander?.id, 'Captain');
		const captain = guards.voice;
		const me = await captain.enact(parseArc('command(who=me, arc=go_to(Keep))', captain.verbs));
		assert.equal(me.status === 'ok', false);
		assert.equal(calls.some((c) => c.runner.id === 'Captain' && c.verb === 'go_to'), false);
		const nobody = await captain.enact(parseArc('command(who=units.filter("Archer"), arc=go_to(Keep))', captain.verbs));
		assert.equal(nobody.status === 'ok', false);
		assert.match(showNamingText(nobody.reason ?? ''), /picks no unit/);
		await captain.enact(parseArc('command(who=allUnits, arc=go_to(Home))', captain.verbs));
		await waitFor(() => calls.some((c) => c.runner.id === 'Mira' && String(c.args.target) === 'Home'));
		assert.equal(calls.some((c) => c.runner.id === 'Captain' && String(c.args.target) === 'Home'), false);
		director.dispose();
	});

	it('refuses a command that names more units than maxUnitsPerCommand', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Hive', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				maxUnitsPerCommand: 1,
				identity: { role: 'Leads.' },
				characters: {
					Mira: { tags: ['Shopper'] },
					Tomas: { tags: ['Shopper'] },
				},
			})
			.connect();
		const hive = director.collective('Hive')!;
		const all = await hive.enact(parseArc('command(who=units.filter("Shopper"), arc=go_to(Baker))', hive.verbs));
		assert.equal(all.status === 'ok', false);
		assert.match(showNamingText(all.reason ?? ''), /that is 2 units; a command names one/);
		assert.equal(calls.length, 0);
		const one = await hive.enact(parseArc('command(who=units.filter("Mira"), arc=go_to(Baker))', hive.verbs));
		assert.equal(one.status === 'ok', true);
		await waitFor(() => calls.some((c) => c.runner.id === 'Mira'));
		assert.equal(calls.some((c) => c.runner.id === 'Tomas'), false);
		assert.match(hive.promptSection(hive.mind), /a command names one unit/);
		director.dispose();
	});

	it('groups identical unit programs in the prompt section', async () => {
		const director = await hiveOf({ slow: true });
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc(
			'command(who=units.filter("Guard"), arc=go_to(Keep))',
			hive.verbs,
		));
		await waitFor(() => hive.character('Mira')?.busy === true && hive.character('Tomas')?.busy === true);
		const text = hive.promptSection(hive.mind);
		assert.match(text, /^programs\/Alpha\.arc \(units\.filter\("Alpha"\) = Mira 5\/5 hp, Tomas 5\/5 hp; running 0s\)\n\{"steps":\[\{"verb":"go_to","target":"Keep"\}\]\} \/\/ ← now, 0s$/m);
		director.dispose();
	});

	it('shows how each unit program is going, failures with why and choose picks', async () => {
		const director = await hiveOf({ slow: true });
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc('command(who=units.filter("Guard"), arc=go_to(Keep))', hive.verbs));
		await waitFor(() => hive.character('Mira')?.busy === true);
		const mira = hive.character('Mira')!;
		mira.record.note({ status: 'ok', verb: 'shoot' });
		for (let i = 0; i < 3; i++) {
			mira.record.note({ status: 'failed', verb: 'shoot', reason: 'no line of sight' });
		}
		mira.record.picked('nearest');
		mira.record.picked('finish');
		mira.record.picked('nearest');
		assert.match(hive.promptSection(hive.mind), /- Mira: shoot 1 ok, 3 failed \(no line of sight ×3\), picked nearest ×2, finish/);
		await mira.enact(parseArc('go_to(Home)', mira.verbs));
		assert.equal(String(mira.record), 'go_to 1 ok', 'a new program starts a new record');
		director.dispose();
	});

	it('lists idle roster tags in the prompt section, its header picking its first unit by name', async () => {
		const director = await hiveOf();
		const hive = director.collective('Hive')!;
		const text = hive.promptSection(hive.mind);
		assert.match(text, /Units \(command who=units\.filter\("Mira"\) is this roster;/);
		assert.match(text, /^\| Mira \| Guard \|/m);
		assert.match(text, /^\| Tomas \| Guard \|/m);
		director.dispose();
	});

	it('does not start a law on a unit with no body', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 100 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ ...health(new Set(['Mira', 'Tomas'])), find: (id) => (id === 'Mira' ? undefined : { id }) })
			.addCollective('Hive', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				identity: { role: 'Keeps the square moving.' },
				characters: {
					Mira: { tags: ['Guard'] },
					Tomas: { tags: ['Guard'] },
				},
				laws: [{
					name: 'flee',
					who: 'units',
					watch: 'isHurt(me)',
					arc: 'go_to(Keep)',
					pinned: true,
				}],
			})
			.connect();
		director.tick(1);
		await waitFor(() => calls.some((c) => c.runner.id === 'Tomas' && c.verb === 'go_to'));
		assert.equal(calls.some((c) => c.runner.id === 'Mira'), false);
		director.dispose();
	});

	it('vacates the commander on commander = undefined', async () => {
		const vacant:{ collective:string; character:string }[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb(() => ({ status: 'ok', verb: 'go_to' }))
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.onCommanderVacant((collective, character) => vacant.push({ collective: collective.id, character: character.id }))
			.addCollective('Guards', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Captain',
				identity: { role: 'Leads.' },
				characters: { Captain: {}, Mira: {} },
			})
			.connect();
		const guards = director.collective('Guards')!;
		guards.commander = undefined;
		assert.deepEqual(vacant, [{ collective: 'Guards', character: 'Captain' }]);
		assert.equal(guards.commander, undefined);
		director.dispose();
	});
});

describe('laws with an exit', () => {
	it('times=1 runs once for each unit it reaches, then the law is gone, pinned or not', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const hive = director.collective('Hive')!;
		hive.addLaw({ name: 'cheer', watch: '1 > 0', arc: 'go_to(Home)', times: 1 }, true);
		director.tick(1);
		assert.ok(!hive.laws.some((law) => law.name === 'cheer'));
		await waitFor(() => calls.length === 2);
		await sleep(20);
		director.tick(1);
		await sleep(20);
		assert.deepEqual(calls.map((c) => c.runner.id).sort(), ['Mira', 'Tomas']);
		director.dispose();
	});

	it('counts and reads until per unit, and keeps its progress in a save', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const hive = director.collective('Hive')!;
		hive.addLaw({ name: 'mira', watch: 'me.id == "Mira"', arc: 'go_to(Home)', times: 1 });
		hive.addLaw({ name: 'tomas', watch: '1 > 2', arc: 'go_to(Home)', until: 'me.id == "Tomas"' });
		director.tick(1);
		await waitFor(() => calls.length === 1);
		assert.equal(calls[0].runner.id, 'Mira');
		const named = (name:string):Law | undefined => hive.laws.find((law) => law.name === name);
		assert.deepEqual(named('mira')?.progress, { Mira: { runs: 1 }, Tomas: { runs: 0 } }, 'Tomas has not run it, so it stays');
		assert.deepEqual(named('tomas')?.progress, { Mira: { runs: 0 }, Tomas: { runs: 0, ended: true } }, 'over for Tomas alone');
		const saved = JSON.parse(JSON.stringify(hive.toJSON())) as CollectiveJSON;
		assert.deepEqual(saved.laws?.find((law) => law.name === 'mira')?.progress, named('mira')?.progress);
		director.dispose();
	});

	it('a solo law with times=1 goes by itself, and comes back from a save with its count', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const build = ():ArcDirector<Body> => new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCharacter('Guard', {
				mind: { rethinkingThreshold: 0, skipStart: true },
				kit: { verbs: [...STOCK_VERBS] },
				identity: { role: 'Watches.' },
				laws: [{ name: 'speech', watch: '1 > 0', arc: 'go_to(Keep)', times: 2 }],
			});
		const first = await build().connect();
		first.tick(1);
		await waitFor(() => calls.length === 1);
		const law = first.character('Guard')!.laws.find((l) => l.name === 'speech');
		assert.deepEqual(law?.progress, { Guard: { runs: 1 } });
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();
		const second = build();
		second.load(saved);
		await second.connect();
		const guard = second.character('Guard')!;
		assert.deepEqual(guard.laws.find((l) => l.name === 'speech')?.progress, { Guard: { runs: 1 } });
		second.tick(1);
		await waitFor(() => calls.length === 2);
		assert.ok(!guard.laws.some((l) => l.name === 'speech'));
		await sleep(20);
		second.tick(1);
		await sleep(20);
		assert.equal(calls.length, 2);
		second.dispose();
	});

	it("a unit's program saved while its collective's law runs over it loads back", async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const hold = (call:RunnerCall<Body, Character<Body>>):boolean => ['Mill', 'Keep'].includes(call.args.target as string);
		const first = await hiveOf({ calls, hold });
		const mira = first.character('Mira')!;
		void mira.enact(parseArc('go_to(Mill) ; say("done")', mira.verbs));
		await waitFor(() => calls.some((call) => call.args.target === 'Mill'));
		first.collective('Hive')!.addLaw({ name: 'alarm', who: 'units.filter(u => u.id == "Mira")', watch: '1 > 0', arc: 'go_to(Keep)' });
		first.tick(1);
		await waitFor(() => calls.some((call) => call.args.target === 'Keep'));
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();
		const again:RunnerCall<Body, Character<Body>>[] = [];
		const second = await hiveOf({ calls: again, hold });
		second.load(saved);
		second.tick(1);
		await waitFor(() => again.some((call) => call.args.target === 'Keep'));
		assert.ok(second.character('Mira')!.programState()?.running, 'its program is under way again');
		second.dispose();
	});

	it('a law written by a mind\'s Arc takes times and until', async () => {
		const director = await hiveOf();
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc('law(who=units, watch=1 > 2, arc=wait(), name=x, times=1, until=1 > 2)', hive.verbs));
		const law = hive.laws.find((l) => l.name === 'x');
		assert.equal(law?.times, 1);
		assert.equal(law?.until, '1 > 2');
		assert.match(hive.mind.lawsSection(), /times=1, until 1 > 2/);
		director.dispose();
	});

	it('a parked program whose when has finished is no longer busy, and goes on', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const mira = director.character('Mira')!;
		void mira.enact(parseArc('when(watch=1 > 0, arc=go_to(Home), times=1)', mira.verbs));
		director.tick(1);
		await waitFor(() => calls.length === 1);
		await waitFor(() => !mira.busy);
		assert.ok(mira.arc, 'its program is still there');
		await sleep(20);
		director.tick(1);
		await sleep(20);
		assert.equal(calls.length, 1);
		director.dispose();
	});
});

describe('solo law', () => {
	it('survives think and omits who from the kit', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.onVerb(() => ({ status: 'ok', verb: 'go_to' }))
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCharacter('Guard', {
				mind: { rethinkingThreshold: 0 },
				kit: { verbs: [...STOCK_VERBS] },
				identity: { role: 'Watches.' },
				laws: [{
					name: 'flee',
					watch: 'isHurt(me)',
					arc: 'go_to(Keep)',
				}],
			})
			.connect();
		const guard = director.character('Guard');
		assert.ok(guard);
		assert.ok(guard.laws.some((l) => l.name === 'flee'));
		assert.equal(guard.activeVerbs().get('law')?.args.who, undefined);
		await guard.enact(parseArc('go_to(EastGate)', guard.verbs));
		assert.ok(guard.laws.some((l) => l.name === 'flee'));
		assert.throws(
			() => parseArcText('law(who=me, watch=isHurt(me), arc=go_to(Keep))', guard.activeVerbs()),
			/has no arg 'who'/,
		);
		director.dispose();
	});
});

describe('transfers', () => {
	/** Tom on his own with a `flee` law, and two parties. A held go_to keeps an arc running until `release`. */
	async function stage(opts:{ hurt?:Set<string>; vacant?:string[] } = {}) {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		let release:()=>void = () => undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }) })
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb(async (call) => {
				calls.push(call);
				if (call.verb === 'go_to') {
					await held;
				}
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ ...health(opts.hurt), find: (id) => ({ id }), geometry: HIVE_GEOMETRY })
			.onCommanderVacant((party, character) => opts.vacant?.push(`${party.id}:${character.id}`))
			.addCharacter('Tom', {
				mind: { rethinkingThreshold: 0, rank: 2 },
				kit: COLLECTIVE_KIT,
				identity: { role: 'Scouts.' },
				laws: [
					{ name: 'flee', watch: 'isHurt(me)', arc: 'go_to(Keep)' },
				],
			})
			.addCollective('DawnParty', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Dawn',
				identity: { role: 'Leads.' },
				characters: { Dawn: {}, Wisp: {} },
			})
			.addCollective('DuskParty', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Dusk',
				identity: { role: 'Leads.' },
				characters: { Dusk: {} },
			})
			.connect();
		const tom = director.character('Tom')!;
		const dawn = director.collective('DawnParty')!;
		const dusk = director.collective('DuskParty')!;
		return { director, calls, release, tom, dawn, dusk };
	}

	it('join, move and leave keep the running arc and the law that started it', async () => {
		const { director, calls, release, tom, dawn, dusk } = await stage({ hurt: new Set(['Tom']) });
		const flee = tom.laws[0];
		director.tick(1);
		await waitFor(() => calls.some((c) => c.runner.id === 'Tom' && c.verb === 'go_to'));
		const ownMind = tom.mind;
		tom.collective = dawn;
		assert.equal(tom.mind, dawn.mind);
		assert.equal(ownMind?.attached, false);
		assert.deepEqual(tom.laws, []);
		assert.equal(dawn.laws.find((law) => law.name === 'Tom.flee'), flee);
		assert.equal(tom.liveArc, true);
		director.tick(1);
		await sleep(20);
		assert.equal(calls.filter((c) => c.runner.id === 'Tom' && c.verb === 'go_to').length, 1);
		tom.collective = dusk;
		assert.equal(dawn.character('Tom'), undefined);
		assert.equal(dusk.laws.find((law) => law.name === 'Tom.flee'), flee);
		assert.equal(tom.liveArc, true);
		tom.collective = undefined;
		assert.equal(tom.laws[0], flee);
		assert.equal(flee.name, 'flee');
		assert.equal(tom.mind?.owner, tom);
		assert.equal(tom.mind?.setting('rank'), 2);
		assert.equal(tom.liveArc, true);
		director.tick(1);
		await sleep(20);
		assert.equal(calls.filter((c) => c.runner.id === 'Tom' && c.verb === 'go_to').length, 1);
		release();
		director.dispose();
	});

	it('tells the collectives and the character what changed', async () => {
		const { director, release, tom, dawn } = await stage();
		const events = (mind:Mind<Body>):string[] => mind.events().map((e) => e.text);
		tom.collective = dawn;
		assert.deepEqual(events(dawn.mind), ['Tom joined']);
		void tom.enact(parseArc('go_to(Keep)', tom.verbs));
		tom.collective = undefined;
		assert.ok(events(dawn.mind).includes('Tom left'));
		assert.match(events(tom.mind!).join('\n'), /You left DawnParty\. You are still doing what DawnParty gave you: go_to\(Keep\)\./);
		release();
		director.dispose();
	});

	it('caps laws per group and keeps the collective\'s own ahead of its characters\'', async () => {
		const { director, release, tom, dawn } = await stage();
		dawn.maxLaws = 2;
		tom.collective = dawn;
		assert.ok(dawn.addLaw({ name: 'a', watch: '1 > 0', arc: 'wait()' }));
		assert.ok(dawn.addLaw({ name: 'Wisp.x', watch: '1 > 0', arc: 'wait()' }));
		assert.ok(dawn.addLaw({ name: 'Wisp.y', watch: '1 > 0', arc: 'wait()' }));
		assert.equal(dawn.addLaw({ name: 'Wisp.z', watch: '1 > 0', arc: 'wait()' }), undefined);
		assert.ok(dawn.addLaw({ name: 'b', watch: '1 > 0', arc: 'wait()' }));
		assert.equal(dawn.addLaw({ name: 'c', watch: '1 > 0', arc: 'wait()' }), undefined);
		assert.equal(dawn.addLaw({ name: 'Nobody.x', watch: '1 > 0', arc: 'wait()' }), undefined);
		assert.deepEqual(dawn.laws.map((law) => law.name), ['a', 'b', 'Tom.flee', 'Wisp.x', 'Wisp.y']);
		release();
		director.dispose();
	});

	it('drops laws that need a collective on leave, and keeps them on a move', async () => {
		const { director, release, tom, dawn, dusk } = await stage();
		tom.collective = dawn;
		assert.ok(dawn.addLaw({ name: 'Tom.rally', watch: 'some(units.filter(u => u.busy))', arc: 'wait()' }));
		tom.collective = dusk;
		assert.deepEqual(dusk.laws.map((law) => law.name), ['Tom.flee', 'Tom.rally']);
		tom.collective = undefined;
		assert.deepEqual(tom.laws.map((law) => law.name), ['flee']);
		assert.match(tom.mind!.events().map((e) => e.text).join('\n'), /laws that only work in a group are gone: rally/);
		release();
		director.dispose();
	});

	it('a member\'s own law step writes its own law; the voice writes the collective\'s', async () => {
		const { director, release, dawn } = await stage();
		const wisp = dawn.character('Wisp')!;
		assert.equal((await wisp.enact(parseArc('law(watch=1 > 0, arc=wait(), name=hold)', wisp.verbs))).status === 'ok', true);
		assert.equal((await wisp.enact(parseArc('law(who=units, watch=1 > 0, arc=wait(), name=x)', wisp.verbs))).status === 'ok', false);
		const voice = dawn.voice;
		assert.equal((await voice.enact(parseArc('law(who=units, watch=1 > 0, arc=wait(), name=rally)', voice.verbs))).status === 'ok', true);
		assert.deepEqual(dawn.laws.map((law) => [law.name, law.who]), [['rally', 'units'], ['Wisp.hold', 'me']]);
		release();
		director.dispose();
	});

	it('tells onThought every event of a thought in the name it began for, though its commander changes mid-thought', async () => {
		const events:ThoughtEvent[] = [];
		const director:ArcDirector<Body> = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: () => {
				const hive = director.collective('Hive')!;
				hive.commander = hive.character('Tomas');
				return { content: 'wait(seconds=1)', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.onThought((event) => events.push(event))
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: COLLECTIVE_KIT, commander: 'Mira', characters: { Mira: {}, Tomas: {} } })
			.connect();
		void director.collective('Hive')!.mind.tick(1);
		await waitFor(() => events.some((event) => event.kind === 'end'));
		assert.deepEqual(uniq(events.map((event) => event.who)), ['Mira']);
		director.dispose();
	});

	it('runs an arc that needs no body beside the program under way, and keeps a program it runs already', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, hold: (call) => call.verb === 'go_to' });
		const mira = director.collective('Hive')!.character('Mira')!;
		void mira.enact(parseArc('go_to(Keep)', mira.verbs));
		await waitFor(() => calls.length === 1);
		assert.equal((await mira.enact(parseArc('wait()', mira.verbs))).status === 'ok', true);
		assert.equal(mira.verb, 'go_to', 'it needs no body: the walk goes on');
		assert.equal((await mira.enact(parseArc('go_to(Keep)', mira.verbs))).status === 'ok', true);
		assert.equal(calls.length, 1, 'the same program is not begun again');
		void mira.enact(parseArc('go_to(Gate)', mira.verbs));
		await waitFor(() => calls.length === 2);
		assert.equal(calls[1]!.args.target, 'Gate', 'one that needs the body takes over');
		director.dispose();
	});

	it('a commander\'s pass keeps every unit\'s program running and changes no law', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, hold: (call) => call.verb === 'go_to' });
		const hive = director.collective('Hive')!;
		void hive.enact(parseArc('command(who=units, arc=go_to(Keep)) ; law(who=units, watch=1 > 2, arc=wait(), name=x)', hive.verbs));
		await waitFor(() => calls.length === 2 && hive.laws.some((law) => law.name === 'x'));
		const programs = hive.characters.map((c) => c.arc);
		const laws = [...hive.laws];
		assert.equal((await hive.enact(parseArc('pass()', hive.verbs))).status === 'ok', true);
		await sleep(5);
		assert.deepEqual(hive.characters.map((c) => c.arc), programs, 'every program is the one it was');
		assert.equal(calls.length, 2, 'none is begun again');
		assert.deepEqual(hive.laws, laws);
		director.dispose();
	});

	it('a command that is what remains of each unit\'s program, from the step each is on, changes nothing', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, hold: (call) => call.args.target === 'Gate' });
		const hive = director.collective('Hive')!;
		void hive.enact(parseArc('command(who=units, arc=go_to(Keep) && go_to(Gate))', hive.verbs));
		await waitFor(() => calls.filter((call) => call.args.target === 'Gate').length === hive.characters.length);
		const programs = hive.characters.map((c) => c.arc);
		const orders = hive.characters.map((c) => c.orders);
		await hive.enact(parseArc('command(who=units, arc=go_to(Gate))', hive.verbs));
		await sleep(5);
		assert.deepEqual(hive.characters.map((c) => c.arc), programs, 'every program is the one it was');
		assert.ok(hive.characters.every((c, i) => c.orders && c.orders === orders[i]), 'under the same orders');
		assert.equal(calls.length, 2 * hive.characters.length, 'none is begun again');
		director.dispose();
	});

	it('takes a commander\'s same command as last time, which its units still run, as changing nothing, never as a repeat', async () => {
		const asked:string[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				return { content: 'command(who=units, arc=go_to(Keep))', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => (call.verb === 'go_to' ? call.wait(Number.MAX_SAFE_INTEGER) : { status: 'ok', verb: call.verb }))
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('DawnParty', { mind: { rethinkingThreshold: 0 }, kit: COLLECTIVE_KIT, commander: 'Dawn', characters: { Dawn: {}, Wisp: {}, Mira: {} } })
			.connect();
		const party = director.collective('DawnParty')!;
		party.mind.settings.thinkUnchanged = true;
		await party.mind.tick(1);
		await waitFor(() => party.characters.every((c) => c === party.commander || c.verb === 'go_to'));
		await party.mind.tick(2);
		assert.equal(asked.length, 2, asked.join('\n---\n'));
		assert.ok(asked.every((text) => !text.includes('Same output again')));
		director.dispose();
	});

	it('a pass a commander wrote into a unit\'s program does nothing there, and the program goes on', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls });
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc('command(who=units.filter("Mira"), arc=pass() && go_to(Keep))', hive.verbs));
		await waitFor(() => calls.length === 1);
		assert.deepEqual([calls[0].runner.id, calls[0].verb], ['Mira', 'go_to']);
		director.dispose();
	});

	it('shows its units\' programs as files: one a program, every step a unit is on marked with who, and who finished how', async () => {
		const held = (call:RunnerCall<Body, Character<Body>>):boolean => (call.runner.id === 'Mira' && call.args.target === 'Keep') || (call.runner.id === 'Tomas' && call.args.target === 'Gate');
		const director = await new ArcDirector<Body>()
			.withIntervals({ watch: 0, think: 0 })
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb(async (call) => {
				if (held(call)) {
					await new Promise(() => {});
				}
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: COLLECTIVE_KIT, characters: { Mira: {}, Tomas: {}, Ash: {} } })
			.connect();
		const hive = director.collective('Hive')!;
		void hive.enact(parseArc('command(who=units, arc=go_to(Keep) ; go_to(Gate))', hive.verbs));
		await waitFor(() => hive.character('Mira')!.verb === 'go_to' && hive.character('Tomas')!.lastStep?.args.target === 'Gate' && !hive.character('Ash')!.busy);
		assert.match(hive.promptSection(hive.mind), new RegExp([
			'Programs your units run now:',
			'',
			'programs/Alpha\\.arc \\(units\\.filter\\("Alpha"\\) = Mira 5/5 hp, Tomas 5/5 hp, Ash 5/5 hp; running 0s\\)',
			'go_to\\(Keep\\) // ← Mira, 0s',
			'go_to\\(Gate\\) // ← Tomas, 0s',
			'// done: Ash, ok',
			'',
			'These files run now\\. A program can be right for some of its units and wrong for others: command only the units it is wrong for, by name or by a filter that leaves the rest out; reply pass\\(\\) if all still fit\\.$',
		].join('\n')));
		assert.match(hive.promptSection(hive.mind), /\| Alpha \| 3 unit \| 15\/15 \| 1 going to Keep; 1 going to Gate; 1 idle \|/, 'one that finished is idle: its file says it is done');
		director.dispose();
	});

	it('names a program file as its units are addressed: its group, which reaches exactly them', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.withIntervals({ watch: 0, think: 0 })
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => {
				calls.push(call);
				return new Promise((done) => {
					call.signal.addEventListener('abort', () => done({ status: 'stopped', verb: call.verb }), { once: true });
				});
			})
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: COLLECTIVE_KIT, characters: { Mira: {}, Tomas: {}, Ash: {} } })
			.connect();
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc('command(who=units.filter(u => u.id != "Ash"), arc=go_to(Keep), group=Vanguard) ; command(who=units.filter("Ash"), arc=go_to(Keep))', hive.verbs));
		await waitFor(() => calls.length === 3);
		const text = hive.promptSection(hive.mind);
		assert.match(text, /^programs\/Vanguard\.arc \(units\.filter\("Vanguard"\) = Mira 5\/5 hp, Tomas 5\/5 hp; running 0s\)\ngo_to\(Keep\) \/\/ ← now, 0s$/m);
		assert.match(text, /^programs\/Ash\.arc \(units\.filter\("Ash"\) = Ash 5\/5 hp; running 0s\)\ngo_to\(Keep\) \/\/ ← now, 0s$/m, 'the same program, another file: it is addressed apart');
		await hive.enact(parseArc('command(who=units.filter("Vanguard"), arc=go_to(Gate))', hive.verbs));
		await waitFor(() => calls.length === 5);
		assert.deepEqual(calls.slice(3).map((call) => call.runner.id).sort(), ['Mira', 'Tomas'], 'the file\'s name re-targets exactly its units');
		await hive.enact(parseArc('command(who=units.filter("Tomas"), arc=go_to(Well))', hive.verbs));
		await waitFor(() => calls.length === 6);
		assert.equal(calls[5].runner.id, 'Tomas', 'and the name beside each unit picks it alone');
		director.dispose();
	});

	it('marks a program step a law holds apart from the step the law runs', async () => {
		const director = await new ArcDirector<Body>()
			.withIntervals({ watch: 0, think: 0 })
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			// A walk goes on until it is stopped, as a host's does.
			.onVerb((call) => new Promise((done) => {
				call.signal.addEventListener('abort', () => done({ status: 'stopped', verb: call.verb }), { once: true });
			}))
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: COLLECTIVE_KIT, characters: { Mira: {}, Tomas: {} } })
			.connect();
		const hive = director.collective('Hive')!;
		const mira = hive.character('Mira')!;
		hive.command([mira], parseArc('go_to(Keep)', mira.verbs));
		await waitFor(() => mira.verb === 'go_to');
		await hive.enact(parseArc('law(who=units.filter("Mira"), watch=1 > 0, arc=go_to(Gate), name=bolt)', hive.verbs));
		for (let i = 0; i < 20 && mira.lastStep?.args.target !== 'Gate'; i++) {
			director.tick(0.5);
			await sleep(5);
		}
		const text = hive.promptSection(hive.mind);
		assert.match(text, /^go_to\(Keep\) \/\/ ⏸ Mira, while law bolt runs$/m);
		assert.match(text, /- bolt \(for units\.filter\("Mira"\)\): when 1 > 0, it runs go_to\(Gate\); running for Mira: go_to\(Gate\)$/m);
		director.dispose();
	});

	it('stops thinking through a commander the world says has fallen, whatever put it there', async () => {
		let down = false;
		const vacated:string[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 100 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit({ verbs: ['command', 'wait'], tools: [] })
			.withWorld({ ...health(), find: (id) => ({ id }), hasFallen: (id) => down && id === 'Mira' })
			.onCommanderVacant((collective, character) => vacated.push(character.id))
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['command', 'wait'], tools: [] }, commander: 'Mira', characters: { Mira: {}, Tomas: {} } })
			.connect();
		const hive = director.collective('Hive')!;
		director.tick(0.1);
		assert.equal(hive.commander?.id, 'Mira');
		down = true;
		director.tick(0.1);
		assert.equal(hive.commander, undefined);
		assert.deepEqual(vacated, ['Mira']);
		director.dispose();
	});

	it('sends back a trade that names no item or no real count, an empty arc, and a verb it does not have', async () => {
		const replies = ['offer(give={"filter":1}, get={"gold":5})', 'offer(give={"gold":-1})', '{"steps":[{"verb":"command","who":"units","arc":[]}]}', 'wait()'];
		const asked:string[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 3 })
			.addFake({ chat: (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				return { content: replies.shift() ?? 'wait()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['offer', 'wait'], tools: [] })
			.withWorld({ ...health(), find: (id:string) => (id === 'Mira' ? { id } : undefined), geometry: { axes: Axes.Plane, getPose: () => undefined }, transfers: { transfer: () => undefined, canOffer: () => true }, routes: { getNeighbors: () => [], steerToward: () => true, stop: () => undefined }, isItem: (name:string) => name === 'gold' } as never)
			.addCharacter('Mira', { mind: { rethinkingThreshold: 0 } })
			.connect();
		await director.character('Mira')!.mind!.thinkNow({ enact: false });
		assert.match(asked[1]!, /'filter' is not an item/);
		assert.match(asked[2]!, /-1 of 'gold'; each count is a whole number above 0/);
		assert.match(asked[3]!, /unknown verb 'command'.*You can use only: /s);
		director.dispose();
	});

	it('takes the currency in a trade however its letters are cased', async () => {
		const asked:string[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 3, currency: 'gold' })
			.addFake({ chat: (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				return { content: 'offer(give={"Gold":1})', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['offer', 'wait'], tools: [] })
			.withWorld({ ...health(), find: (id:string) => (id === 'Mira' ? { id } : undefined), geometry: { axes: Axes.Plane, getPose: () => undefined }, transfers: { transfer: () => undefined, canOffer: () => true }, routes: { getNeighbors: () => [], steerToward: () => true, stop: () => undefined }, isItem: () => false } as never)
			.addCharacter('Mira', { mind: { rethinkingThreshold: 0 } })
			.connect();
		await director.character('Mira')!.mind!.thinkNow({ enact: false });
		assert.equal(asked.length, 1, 'no repair turn');
		director.dispose();
	});

	it('a program of only reactions is still orders while it waits, and not once replaced', async () => {
		const director = await hiveOf({ calls: [], hold: () => false });
		const hive = director.collective('Hive')!;
		const mira = hive.character('Mira')!;
		hive.command([mira], parseArc('when(watch=hasHeard, arc=wait())', mira.verbs));
		await waitFor(() => !!mira.arcSession?.parked);
		await sleep(5);
		assert.ok(mira.orders, 'parked on its when');
		mira.replaceProgram();
		assert.equal(mira.orders, undefined);
		director.dispose();
	});

	it('an order it runs beside its program leaves it under the orders it had', async () => {
		const director = await hiveOf({ calls: [], hold: () => true });
		const hive = director.collective('Hive')!;
		const mira = hive.character('Mira')!;
		hive.command([mira], parseArc('go_to(Keep)', mira.verbs));
		await waitFor(() => mira.liveArc);
		const orders = mira.orders;
		assert.ok(orders);
		hive.command([mira], parseArc('say(text=hold)', mira.verbs));
		await sleep(5);
		assert.equal(mira.orders, orders);
		director.dispose();
	});

	it('a reply judged step by step runs in the order it was written', async () => {
		const kit = { verbs: ['go_to', 'say', 'think', 'wait'], tools: [] };
		const replies = ['say(text=hello) ; go_to(Keep) ; say(text=bye)'];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 1, repairPerStep: true })
			.addFake({ chat: () => ({ content: replies.shift() ?? 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(kit)
			.withWorld({ ...health(), find: (id:string) => (id === 'Mira' || id === 'Keep' ? { id } : undefined), geometry: { axes: Axes.Plane, getPose: () => undefined }, transfers: { transfer: () => undefined }, routes: { getNeighbors: () => [], steerToward: () => true, stop: () => undefined } } as never)
			.addCharacter('Mira', { mind: { rethinkingThreshold: 0 } })
			.connect();
		const arc = await director.character('Mira')!.mind!.thinkNow({ enact: false });
		assert.deepEqual(arc!.map((step) => step.verb), ['say', 'go_to', 'say']);
		director.dispose();
	});

	it('does not send back what the watch language really says', async () => {
		const asked:string[] = [];
		const reply = 'law(watch=some(others.filter((u) => u.hp > 0)) or me.foo == undefined, arc=wait(seconds=1), name=fine)';
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 1 })
			.addFake({ chat: (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				return { content: asked.length === 1 ? reply : 'wait()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['law', 'wait'], tools: [] })
			.withWorld({ ...health(), find: (id:string) => (id === 'Mira' ? { id } : undefined), geometry: { axes: Axes.Plane, getPose: () => undefined }, transfers: { transfer: () => undefined }, routes: { getNeighbors: () => [], steerToward: () => true, stop: () => undefined } } as never)
			.addCharacter('Mira', { mind: { rethinkingThreshold: 0 } })
			.connect();
		const arc = await director.character('Mira')!.mind!.thinkNow({ enact: false });
		assert.equal(asked.length, 1, asked[1]);
		assert.equal(arc![0].args.name, 'fine');
		director.dispose();
	});

	it('reads a watch\'s name as its value, so an arc may wait on it', async () => {
		const asked:string[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 1 })
			.addFake({ chat: (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				return { content: asked.length === 1 ? 'wait(until=fallen || !calm)' : 'wait()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['wait'], tools: [] })
			.withWorld({ ...health(), find: (id:string) => (id === 'Mira' ? { id } : undefined), geometry: { axes: Axes.Plane, getPose: () => undefined }, transfers: { transfer: () => undefined }, routes: { getNeighbors: () => [], steerToward: () => true, stop: () => undefined } } as never)
			.addCharacter('Mira', { mind: { rethinkingThreshold: 0 }, pinnedWatches: { fallen: 'isHurt(me)', calm: 'count(others) == 0' } })
			.connect();
		const arc = await director.character('Mira')!.mind!.thinkNow({ enact: false });
		assert.equal(asked.length, 1, asked[1]);
		assert.equal(arc![0].args.until, 'fallen || !calm');
		assert.equal(director.evaluate('Mira', 'fallen || !calm').error, undefined);
		director.dispose();
	});

	it('thinks again instead of repairing a reply aimed at a thing gone since its mind looked', async () => {
		const asked:string[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 3 })
			.addFake({ chat: (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				return { content: 'go_to(Cobweb)', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['go_to', 'wait'], tools: [] })
			.withWorld({ ...health(), find: (id:string) => (id === 'Mira' ? { id } : undefined), geometry: { axes: Axes.Plane, getPose: () => undefined }, transfers: { transfer: () => undefined }, routes: { getNeighbors: () => [], steerToward: () => true, stop: () => undefined } } as never)
			.addCharacter('Mira', { mind: { rethinkingThreshold: 0 }, memories: [{ text: 'I last saw Cobweb: 5m in front of me', tags: ['seen:Cobweb', 'Cobweb', 'seen'], category: 'semantic' }] })
			.connect();
		await assert.rejects(director.character('Mira')!.mind!.thinkNow({ enact: false }), (err:Error) => err instanceof BlockedArcError && /Cobweb is gone since you looked/.test(err.message));
		assert.equal(asked.length, 1, 'no repair turn on the old sight');
		director.dispose();
	});

	it('sends back what could never work: misused watches, unknown names, orders to no one, too many or twin laws', async () => {
		const asked:string[] = [];
		const replies = [
			"law(watch=some(others.nearby.filter('item').length) > 0, arc=wait())",
			'law(watch=count(others) > 0, arc=wait(), until=some(3))',
			'law(watch=some_condition, arc=wait())',
			'command(who=units.filter("Nobody"), arc=wait())',
			'go_to(Nowhere)',
			'say("Hi", to=Nobody)',
			'law(watch=count(others) > 5, arc=wait(), name=two)',
			'law(watch=count(others) > 6, arc=wait(), name=three)',
			'wait()',
		];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 10 })
			.addFake({ chat: (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				return { content: replies.shift() ?? 'wait()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit({ verbs: ['command', 'law', 'wait', 'go_to', 'say'], tools: [] })
			.withWorld({ ...health(), find: (id:string) => (['Hive', 'Mira', 'Tomas', 'Keep'].includes(id) ? { id } : undefined), geometry: { axes: Axes.Plane, getPose: () => undefined, nearRadius: 8 }, routes: { getNeighbors: () => [], steerToward: () => true, stop: () => undefined } } as never)
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['command', 'law', 'wait', 'go_to', 'say'], tools: [] }, commander: 'Mira', maxLaws: 1, characters: { Mira: {}, Tomas: {} } })
			.connect();
		const hive = director.collective('Hive')!;
		// The first law goes in by hand, to be the twin and to fill the cap.
		hive.addLaw({ name: 'one', watch: 'count(others) > 5', arc: 'wait()' });
		await hive.mind.thinkNow({ enact: false });
		const said = asked.join('\n');
		assert.match(said, /'nearby' needs a call/);
		assert.match(said, /some needs a list/);
		assert.match(said, /there is no some_condition/);
		assert.match(said, /picks no unit/);
		assert.match(said, /there is no Nowhere/);
		assert.match(said, /there is no Nobody/);
		assert.match(said, /that is your law one already/);
		assert.match(said, /unlaw one first/);
		director.dispose();
	});

	it('ends a reply as soon as it breaks down, and sends it back as a repair', async () => {
		const asked:string[] = [];
		let wrote = 0;
		const director = await new ArcDirector<Body>()
			.withMind({ repairRetries: 1 })
			.addFake({ chat: async (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				if (asked.length > 1) {
					return { content: '{"steps":[{"verb":"wait"}]}', toolCalls: [] };
				}
				for (const piece of ['{"steps":[{"verb":"say","text":"Hi","to":"others.filter(u => u.hp)', '}]}}]}]}]}', '```out of reach; more junk', ' and more', ' and more']) {
					wrote += 1;
					req.onDelta?.({ content: piece });
					if (req.signal?.aborted) {
						break;
					}
				}
				return { content: 'junk', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['say', 'wait'], tools: [] })
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCharacter('Mira', { mind: { rethinkingThreshold: 0 } })
			.connect();
		await director.character('Mira')!.mind!.thinkNow({ enact: false });
		assert.equal(wrote, 2, 'it stops at the first piece that cannot be right');
		assert.match(asked[1]!, /"to" never closed its quote/);
		director.dispose();
	});

	it('keeps the good steps of a reply and sends back only the bad, shown only what stands', async () => {
		const stage = async (replies:string[], retries:number):Promise<{ arc:Arc | undefined; asked:{ last:string; before:string }[]; hive:Collective<Body>; director:ArcDirector<Body> }> => {
			const asked:{ last:string; before:string }[] = [];
			const kit = { verbs: ['command', 'law', 'wait'], tools: [] };
			const director = await new ArcDirector<Body>()
				.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: retries, repairPerStep: true })
				.addFake({ chat: (req) => {
					asked.push({ last: String(req.messages.at(-1)?.content), before: String(req.messages.at(-2)?.content) });
					return { content: replies.shift() ?? 'wait()', toolCalls: [] };
				} })
				.withVerbs((v) => v.addStock()
					.addStockCollective())
				.withDefaultKit(kit)
				// Near enough to count as near is something to measure: `nearby` is a function.
				.withWorld({ ...health(), find: (id) => ({ id }), geometry: { axes: Axes.Plane, getPose: () => ({ point: [0, 0] }), nearRadius: 8 } })
				.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit, commander: 'Mira', characters: { Mira: {}, Tomas: {} } })
				.connect();
			const hive = director.collective('Hive')!;
			return { arc: await hive.mind.thinkNow({ enact: false }), asked, hive, director };
		};
		const good = 'command(who=units, arc=wait(seconds=1))';
		const bad = 'law(watch=some(others.nearby.filter("x")), arc=wait(seconds=2), name=dead)';

		const fixed = await stage([`${good} ; ${bad}`, 'law(watch=count(others) > 3, arc=wait(seconds=2), name=alive)'], 2);
		assert.deepEqual(fixed.arc!.map((step) => step.verb), ['command', 'law']);
		assert.equal(fixed.arc![1].args.name, 'alive');
		assert.match(fixed.asked[1].last, /Those steps stand.*law named dead: .*'nearby' needs a call/s);
		assert.match(fixed.asked[1].before, /command/);
		assert.doesNotMatch(fixed.asked[1].before, /law|dead/, 'the bad step is not there to copy');
		fixed.director.dispose();

		const left = await stage([`${good} ; ${bad}`, 'wait()'], 2);
		assert.deepEqual(left.arc!.map((step) => step.verb), ['command'], 'wait leaves it out');
		left.director.dispose();

		const again = await stage([`${good} ; ${bad}`, `${good} ; law(watch=count(others) > 3, arc=wait(seconds=2), name=alive)`], 2);
		assert.deepEqual(again.arc!.map((step) => step.verb), ['command', 'law'], 'what stands written again runs once');
		again.director.dispose();

		const out = await stage([`${good} ; ${bad}`, bad], 1);
		assert.deepEqual(out.arc!.map((step) => step.verb), ['command'], 'out of tries, what is good runs');
		assert.match(out.hive.mind.events().map((event) => event.text).join('\n'), /did not run: its law\(watch\) could not be read\.$/m, 'by verb and arg, never by what is written');
		out.director.dispose();

		const none = await stage([bad, 'wait()'], 1);
		assert.match(none.asked[1].last, /not a valid Arc/, 'nothing good: the usual repair');
		none.director.dispose();
	});

	it('gives a law that only speaks to its commander unless it says otherwise', async () => {
		const kit = { verbs: ['law', 'wait', 'say'], tools: [] };
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit(kit)
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit, commander: 'Mira', characters: { Mira: {}, Tomas: {} } })
			.connect();
		const hive = director.collective('Hive')!;
		const mira = hive.character('Mira')!;
		const lawOf = async (text:string):Promise<string | undefined> => {
			await mira.enact(parseArc(text, mira.verbs));
			return hive.laws.at(-1)?.who;
		};
		assert.equal(await lawOf('law(watch=count(others) > 9, arc=say("Curtain!"), name=one)'), 'me');
		assert.equal(await lawOf('law(watch=count(others) > 9, arc=wait(seconds=1), name=two)'), 'units');
		assert.equal(await lawOf('law(who=units, watch=count(others) > 9, arc=say("All!"), name=three)'), 'units');
		director.dispose();
	});

	it('sends back a field no one has only when told to', async () => {
		const reply = 'law(watch=some(others.filter(u => u.foo > 3)), arc=wait(seconds=1))';
		const stage = async (unknownFields:boolean):Promise<string[]> => {
			const asked:string[] = [];
			const kit = { verbs: ['law', 'wait'], tools: [] };
			const director = await new ArcDirector<Body>()
				.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 1, repairUnknownFields: unknownFields })
				.addFake({ chat: (req) => {
					asked.push(String(req.messages.at(-1)?.content));
					return { content: asked.length === 1 ? reply : 'wait()', toolCalls: [] };
				} })
				.withVerbs((v) => v.addStock())
				.withDefaultKit(kit)
				.withWorld({ ...health(), find: (id) => ({ id }) })
				.addCharacter('Mira', { mind: { rethinkingThreshold: 0 } })
				.connect();
			await director.character('Mira')!.mind!.thinkNow({ enact: false });
			director.dispose();
			return asked;
		};
		assert.equal((await stage(false)).length, 1);
		const asked = await stage(true);
		assert.match(asked[1]!, /no one has a field 'foo'/);
	});

	it('keeps the root steps finished before a reply broke down', async () => {
		const asked:{ last:string; before:string }[] = [];
		const kit = { verbs: ['command', 'law', 'wait'], tools: [] };
		const pieces = ['{"steps":[{"verb":"command","who":"units","arc":[{"verb":"wait","seconds":1}]},', '{"verb":"law","watch":"count(others', '}]}}]}]}]}', ' more junk'];
		let wrote = 0;
		const director = await new ArcDirector<Body>()
			.withMind({ repairRetries: 1, repairPerStep: true })
			.addFake({ chat: async (req) => {
				asked.push({ last: String(req.messages.at(-1)?.content), before: String(req.messages.at(-2)?.content) });
				if (asked.length > 1) {
					return { content: '{"steps":[{"verb":"law","watch":"count(others) > 3","arc":[{"verb":"wait","seconds":2}],"name":"alive"}]}', toolCalls: [] };
				}
				for (const piece of pieces) {
					wrote += 1;
					req.onDelta?.({ content: piece });
					if (req.signal?.aborted) {
						break;
					}
				}
				return { content: 'junk', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(kit)
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit, commander: 'Mira', characters: { Mira: {}, Tomas: {} } })
			.connect();
		const arc = await director.collective('Hive')!.mind.thinkNow({ enact: false });
		assert.equal(wrote, 3, 'cut off as it broke down');
		assert.match(asked[1]!.before, /"command"/);
		assert.doesNotMatch(asked[1]!.before, /"law"/);
		assert.match(asked[1]!.last, /the rest of your reply: "watch" never closed its quote/);
		assert.deepEqual(arc!.map((step) => step.verb), ['command', 'law']);
		director.dispose();
	});

	it('lets only its commander command, whatever brings a command to a unit', async () => {
		const { director, release, dawn } = await stage();
		const wisp = dawn.character('Wisp')!;
		const result = await wisp.enact(parseArc('command(who=units, arc=wait())', wisp.verbs));
		assert.equal(result.status === 'ok', false);
		assert.match(showNamingText(result.reason ?? ''), /only your commander/);
		assert.equal((await dawn.voice.enact(parseArc('command(who=units, arc=wait(seconds=1))', dawn.voice.verbs))).status === 'ok', true);
		release();
		director.dispose();
	});

	it('a law whose whole arc is an alias takes its watch, who and name', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective()
				.addAlias('strike', { help: 'law-ready: every unit hits a seen enemy', arc: 'wait()', watch: 'isHurt(me)', who: 'units.filter("Guard")' }))
			.withDefaultKit({ verbs: [...COLLECTIVE_KIT.verbs, 'strike'] })
			.onVerb(() => ({ status: 'ok', verb: 'wait' }))
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: { verbs: [...COLLECTIVE_KIT.verbs, 'strike'] }, characters: { Mira: { tags: ['Guard'] } } })
			.connect();
		const voice = hive(director).voice;
		assert.equal((await voice.enact(parseArc('law(arc=strike())', voice.verbs))).status === 'ok', true);
		assert.deepEqual(hive(director).laws.map((law) => [law.name, law.who, law.watch]), [['strike', 'units.filter("Guard")', 'isHurt(me)']]);
		assert.equal((await voice.enact(parseArc('unlaw(name=strike)', voice.verbs))).status === 'ok', true);
		assert.deepEqual(hive(director).laws, []);
		director.dispose();
	});

	it('a character in a collective adds and drops its own laws there', async () => {
		const { director, release, dawn } = await stage();
		const wisp = dawn.character('Wisp')!;
		const law = wisp.addLaw({ name: 'duck', watch: 'isHurt(me)', arc: 'wait()' });
		assert.equal(law, dawn.laws.find((l) => l.name === 'Wisp.duck'));
		assert.equal(law?.who, 'me');
		assert.deepEqual(wisp.laws, []);
		wisp.removeLaw('duck');
		assert.equal(dawn.laws.some((l) => l.name === 'Wisp.duck'), false);
		release();
		director.dispose();
	});

	it('the mind setter joins, swaps, refuses another\'s mind, and hands over to the host', async () => {
		const { director, release, tom, dawn } = await stage();
		const wisp = dawn.character('Wisp')!;
		assert.throws(() => {
			wisp.mind = tom.mind;
		}, /thinks for 'Tom'/);
		tom.mind = dawn.mind;
		assert.equal(tom.collective, dawn);
		const fresh = new Mind<Body>({ rank: 5 });
		tom.mind = fresh;
		assert.equal(tom.collective, undefined);
		assert.equal(tom.mind, fresh);
		assert.equal(fresh.owner, tom);
		assert.ok(director.minds().includes(fresh));
		tom.mind = undefined;
		assert.equal(tom.mind, undefined);
		assert.equal(fresh.attached, false);
		tom.collective = dawn;
		tom.collective = undefined;
		assert.equal(tom.mind, undefined);
		assert.deepEqual(director.minds().map((m) => m.id), ['DawnParty', 'DuskParty']);
		release();
		director.dispose();
	});

	it('keeps one namespace for characters and collectives', async () => {
		const { director, release } = await stage();
		assert.throws(() => director.addCharacter('DawnParty'), /already a runner/);
		assert.throws(() => director.addCollective('Tom', {}), /already a runner/);
		assert.throws(() => director.addCollective('Rivals', { characters: { Wisp: {} } }), /already a runner/);
		release();
		director.dispose();
	});

	it('vacates the commander post when the commander leaves, and drops its party tags', async () => {
		const vacant:string[] = [];
		const { director, release, dawn } = await stage({ vacant });
		const commander = dawn.commander!;
		dawn.tagCharacters([commander], 'Point');
		commander.collective = undefined;
		assert.equal(dawn.commander, undefined);
		assert.deepEqual(vacant, ['DawnParty:Dawn']);
		assert.deepEqual(commander.tags, []);
		release();
		director.dispose();
	});

	it('removing a collective leaves its characters on their own', async () => {
		const { director, release, tom, dawn } = await stage();
		tom.collective = dawn;
		director.removeCollective('DawnParty');
		assert.equal(director.collective('DawnParty'), undefined);
		assert.equal(tom.collective, undefined);
		assert.equal(tom.mind?.owner, tom);
		assert.equal(director.character('Wisp')?.mind, undefined);
		release();
		director.dispose();
	});
});

describe('hearing', () => {
	/** Bodies on a line; talk carries 2 paces. A hive with no commander, and a party whose commander is Dawn. */
	async function stage(at:{ [id:string]:number }) {
		const talk = new TalkFeature<Body>({
			inRange: (a, b) => Math.abs((at[a] ?? 1e9) - (at[b] ?? -1e9)) <= 2,
			others: (speaker) => Object.keys(at).filter((id) => id !== speaker),
			lasts: () => 0,
		});
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.withWorld({ find: (id) => ({ id }) })
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.addFeature(talk)
			.addCharacter('Player')
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: COLLECTIVE_KIT, characters: { Mira: {}, Tomas: {} } })
			.addCollective('DawnParty', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Dawn',
				characters: { Dawn: {}, Wisp: {} },
			})
			.connect();
		const speech = (id:string) => director.collective(id)!.mind.events().filter((e) => e.kind === 'HeardSpeech');
		const heard = (id:string):string[] => speech(id).map((e) => e.text);
		return { director, talk, heard, speech };
	}

	it('a collective hears through every character it has, each line once', async () => {
		const { director, talk, heard } = await stage({ Player: 10, Mira: 11, Tomas: 9, Dawn: 50, Wisp: 12 });
		talk.say('Player', 'hello there', undefined, 1);
		assert.equal(heard('Hive').length, 1);
		assert.match(heard('Hive')[0], /hello there/);
		assert.equal(heard('DawnParty').length, 1, 'through Wisp, though its commander is far away');
		director.dispose();
	});

	it('a collective hears its characters talk to each other, but not its own voice', async () => {
		const { director, talk, heard } = await stage({ Player: 10, Mira: 11, Tomas: 12, Dawn: 13, Wisp: 14 });
		talk.say('Mira', 'over here', undefined, 1);
		assert.equal(heard('Hive').length, 1, 'through Tomas');
		assert.match(heard('Hive')[0], /Mira.*over here/);
		talk.say('Wisp', 'behind you', undefined, 2);
		talk.say('Dawn', 'hold', undefined, 3);
		const party = heard('DawnParty');
		assert.ok(party.some((line) => /Wisp.*behind you/.test(line)), 'through Dawn');
		assert.equal(party.some((line) => /hold/.test(line)), false, 'its commander is its voice');
		director.dispose();
	});

	it('two collectives hear their characters talk to each other, and know whom it was for', async () => {
		const { director, talk, speech } = await stage({ Player: 0, Tomas: 10, Mira: 11, Dawn: 12, Wisp: 13 });
		talk.say('Mira', 'need a hand?', 'Wisp', 1);
		const [party] = speech('DawnParty');
		assert.match(party?.text ?? '', /Mira says to Wisp: "need a hand\?"/, 'Wisp is not its voice, so not "you"');
		assert.equal(party?.major, true, 'meant for one of its characters, whoever heard it best');
		const [hive] = speech('Hive');
		assert.match(hive?.text ?? '', /Mira says to Wisp/, 'its own character, heard through Tomas');
		assert.equal(hive?.major, false);
		talk.say('Wisp', 'yes', 'Mira', 2);
		assert.match(speech('DawnParty')[1]?.text ?? '', /Wisp says to Mira: "yes"/, 'its own character, heard through Dawn');
		assert.equal(speech('DawnParty')[1]?.major, false);
		assert.match(speech('Hive')[1]?.text ?? '', /Wisp says to Mira: "yes"/);
		assert.equal(speech('Hive')[1]?.major, true);
		director.dispose();
	});

	it('a collective with no commander speaks through one of its units', async () => {
		const { director } = await stage({ Player: 10, Mira: 11 });
		const hive = director.collective('Hive')!;
		const result = await hive.enact(parseArc('say(text=hi)', hive.verbs));
		assert.equal(result.status, 'ok', showNamingText(result.reason ?? ''));
		assert.equal(hive.character('Mira')!.lastResult?.verb, 'say');
		director.dispose();
	});
});

/** What each character knows, in and out of a collective. */
describe('what each character knows', () => {
	/**
	 * Hive `Street` (Ann, Bob), Dee with a mind of her own, and Joe, whom the game's naming rule calls HoodedPerson for
	 * everyone. Talk carries between the pairs `near` lists, muffled from speaker to hearer for the pairs `muffled` lists.
	 */
	async function stage(near:string[], muffled:string[] = []) {
		const threads:string[] = [];
		const quiet = { rethinkingThreshold: 0, skipMajor: true };
		const talk = new TalkFeature<Body>({
			inRange: (a, b) => near.includes(`${a}|${b}`) || near.includes(`${b}|${a}`),
			others: (speaker) => ['Joe', 'Ann', 'Bob', 'Dee'].filter((id) => id !== speaker),
			heardAs: (speaker, hearer) => (muffled.includes(`${speaker}|${hearer}`) ? 'muffled' : 'words'),
			lasts: () => 0,
		});
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				threads.push(req.thread ?? '');
				return { content: req.thread === 'Street' || req.thread === 'Ann' || req.thread === 'Bob' || req.thread === 'Dee' ? 'wait()' : '{}', toolCalls: [] };
			} })
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.withWorld({ find: (id) => ({ id }) })
			.withNames((viewer, target) => (target.id === 'Joe' ? 'HoodedPerson' : target.id))
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.addFeature(talk)
			.addCharacter('Joe')
			.addCharacter('Dee', { mind: quiet, identity: { role: 'Fishmonger' } })
			.addCollective('Street', {
				mind: quiet,
				kit: COLLECTIVE_KIT,
				identity: { role: 'The people of Mill Street.' },
				characters: { Ann: { mind: quiet, identity: { role: 'Baker' } }, Bob: { mind: quiet, identity: { role: 'Cobbler' } } },
			})
			.connect();
		/** The lines of what `id`'s prompt would show of `about` (recent lines, the conversation, what it recalls) that hold `word`. */
		const knows = (id:string, about:string, word:string):string[] => {
			const { recalled, recent, conversation } = director.character(id)!.mind!.memory.lines('', about);
			return [...recent, ...conversation, ...recalled.map((r) => r.text)].filter((line) => line.includes(word));
		};
		return { director, talk, threads, knows };
	}

	it('keeps who perceived each memory: the hearer, the character told, every character of the mind told', async () => {
		const { director, talk } = await stage(['Joe|Bob', 'Joe|Dee']);
		const street = director.collective('Street')!;
		talk.say('Joe', 'The vault key is under the third stone.', 'Bob', 1);
		director.character('Ann')!.tell({ kind: 'Bell', text: 'The bell rang twice.', remember: true });
		street.mind.pushEvent({ kind: 'Rain', text: 'It rains on Mill Street.', remember: true });
		await street.mind.thinkNow({ now: 2, enact: false });
		const knownBy = (text:string):string[] | undefined => street.persona.memory.all().find((r) => r.text.includes(text))?.knownBy;
		assert.deepEqual(knownBy('vault key'), ['Bob'], 'only Bob was in earshot');
		assert.deepEqual(knownBy('bell'), ['Ann']);
		assert.deepEqual(knownBy('rains'), ['Ann', 'Bob']);
		assert.deepEqual(street.mind.toJSON().conversation?.map((turn) => turn.knownBy), [['Bob']]);
		const dee = director.character('Dee')!;
		await dee.mind!.thinkNow({ now: 2, enact: false });
		assert.deepEqual(dee.persona.memory.all().find((r) => r.text.includes('vault key'))?.knownBy, ['Bob', 'Dee'], 'one record of the line, overheard by a mind of her own too');
		director.dispose();
	});

	it('keeps one last sighting per seer: Ann\'s moves on, Bob\'s stays', async () => {
		const { director } = await stage([]);
		const street = director.collective('Street')!;
		const sight = (text:string, knownBy:string[]):void => {
			internalsOf(street.mind).sighted([{ text, claimedIDs: ['Joe'], knownBy }]);
			street.mind.memory.noteSeen();
		};
		sight('Joe by the well', ['Ann', 'Bob']);
		sight('Joe by the mill', ['Ann']);
		const seen = street.persona.memory.all().filter((r) => r.tags.includes('seen:Joe')).map((r) => [r.text, r.knownBy]);
		assert.deepEqual(seen, [['Ann last saw Joe: Joe by the mill', ['Ann']], ['Bob last saw Joe: Joe by the well', ['Bob']]]);
		director.dispose();
	});

	it('lets a character think for itself in its collective: the line waiting for it moves with it, and back', async () => {
		const { director, talk } = await stage(['Joe|Bob']);
		const street = director.collective('Street')!;
		const bob = director.character('Bob')!;
		const runners = internalsOf(director).runners;
		talk.say('Joe', 'The vault key is under the third stone.', 'Bob', 1);
		const own = runners.giveOwnMind(bob)!;
		assert.equal(bob.collective, street, 'still one of its characters');
		assert.equal(bob.mind, own);
		assert.equal(bob.thinksForItself, true);
		assert.match(own.events().map((e) => e.text).join('\n'), /vault key/);
		assert.doesNotMatch(street.mind.events().map((e) => e.text).join('\n'), /vault key/, 'only Bob heard it');
		talk.say('Joe', 'Tell no one.', 'Bob', 2);
		assert.match(own.events().map((e) => e.text).join('\n'), /Tell no one/, 'it hears for itself now');
		assert.equal(street.mind.events().some((e) => /Tell no one/.test(e.text)), false);
		street.command([bob, director.character('Ann')!], [{ verb: 'wait', args: { seconds: 5 } }]);
		assert.equal(bob.arc, undefined, 'its collective orders it no more');
		assert.match(street.promptSection?.(street.mind) ?? '', /Bob \(on its own\)/);
		await own.thinkNow({ now: 3, enact: false });
		runners.takeOwnMind(bob);
		assert.equal(bob.mind, street.mind);
		assert.deepEqual(street.mind.toJSON().conversation?.map((turn) => turn.knownBy), [['Bob'], ['Bob']], 'what it heard comes back');
		director.dispose();
	});

	it('keeps a muffled line known by those who caught it, never by its speaker, who knows what it said', async () => {
		const { director, talk } = await stage(['Ann|Bob'], ['Ann|Bob']);
		const street = director.collective('Street')!;
		talk.say('Ann', 'Meet me at the mill.', undefined, 1);
		assert.deepEqual(street.mind.events().map((e) => e.knownBy), [['Bob']]);
		director.dispose();
	});

	it('brings back once what went with a character that thought for itself, known by both', async () => {
		const { director, talk } = await stage(['Joe|Ann', 'Joe|Bob']);
		const street = director.collective('Street')!;
		const bob = director.character('Bob')!;
		const runners = internalsOf(director).runners;
		talk.say('Joe', 'The vault key is under the third stone.', undefined, 1);
		street.mind.pushEvent({ kind: 'Rain', text: 'It rains on Mill Street.', remember: true });
		await street.mind.thinkNow({ now: 2, enact: false });
		runners.giveOwnMind(bob);
		runners.takeOwnMind(bob);
		assert.deepEqual(street.mind.toJSON().conversation?.map((turn) => turn.knownBy), [['Ann', 'Bob']]);
		assert.deepEqual(street.mind.memory.lines().recent.filter((line) => line.includes('rains')).length, 1);
		director.dispose();
	});

	it('keeps once what both its collective and a character on its own were told, when that one comes back before it thinks', async () => {
		const { director } = await stage([]);
		const street = director.collective('Street')!;
		const bob = director.character('Bob')!;
		const runners = internalsOf(director).runners;
		runners.giveOwnMind(bob);
		director.pushEvent({ kind: 'Arrived', text: 'A cart arrived from the street.', knownBy: 'everyone' });
		await street.mind.thinkNow({ now: 2, enact: false });
		street.mind.pushEvent({ kind: 'Rain', text: 'It rains on Mill Street.' });
		runners.takeOwnMind(bob);
		await street.mind.thinkNow({ now: 3, enact: false });
		assert.deepEqual(street.mind.toJSON().recent?.filter((line) => JSON.stringify(line.text).includes('cart')).map((line) => line.knownBy), [['Ann', 'Bob']], 'not the last line, still the same one');
		director.dispose();
	});

	it('shares as the collective says: a character reads its own, or all of them, and a leaver keeps what the game picks', async () => {
		const pool = await stage([]);
		const street = pool.director.collective('Street')!;
		street.persona.memory.add({ text: 'Ann saw the thief at the mill', knownBy: ['Ann'], timestamp: 1 });
		const bob = pool.director.character('Bob')!;
		internalsOf(pool.director).runners.giveOwnMind(bob);
		assert.equal(bob.persona.memory.all().some((r) => r.text.includes('thief')), false, 'per character: its own only');
		pool.director.dispose();

		const kept:string[] = [];
		const borg = await new ArcDirector<Body>()
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.withWorld({ find: (id) => ({ id }) })
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.addCollective('Cube', {
				kit: COLLECTIVE_KIT,
				sharing: MemorySharing.Shared,
				leaverKeepsMemory: (record) => record.pinned === true,
				characters: { Seven: { mind: { rethinkingThreshold: 0 } }, Nine: {} },
			})
			.connect();
		const cube = borg.collective('Cube')!;
		cube.persona.memory.add({ text: 'Resistance is futile', knownBy: ['Cube'], pinned: true });
		cube.persona.memory.add({ text: 'Nine saw a shuttle', knownBy: ['Nine'], timestamp: 2 });
		const seven = borg.character('Seven')!;
		internalsOf(borg).runners.giveOwnMind(seven);
		assert.ok(seven.persona.memory.all().some((r) => r.text.includes('shuttle')), 'shared: what any of them knows');
		seven.collective = undefined;
		kept.push(...seven.persona.memory.all().map((r) => r.text));
		assert.deepEqual(kept, ['Resistance is futile'], 'leaving, the doctrine the game picked, and not the shuttle');
		borg.dispose();
	});

	it('tells an event to who perceives it: those it is about, those a feature says see them, all of an event about no one', async () => {
		const { director } = await stage([]);
		// Only Ann looks toward the square, where Joe is.
		director.addFeature(new class extends Feature<Body> {
			public override perceives(character:Character<Body>, event:MindEvent, who:readonly string[]):boolean | undefined {
				return character.id === 'Ann' && who.includes('Joe');
			}
		}());
		const heard = (id:string):string[] => (director.character(id)?.thinksForItself ? director.character(id)!.mind! : director.collective(id)!.mind).events().map((e) => `${e.text} ${JSON.stringify(e.knownBy ?? null)}`);
		director.pushEvent({ kind: 'Theft', text: (who) => `${who('Joe')} stole a loaf` });
		director.pushEvent({ kind: 'Bell', text: 'The bell rings.' });
		director.pushEvent({ kind: 'Rumor', text: (who) => `${who('Joe')} is a thief`, knownBy: ['Dee'] });
		assert.deepEqual(heard('Street'), ['HoodedPerson stole a loaf ["Ann"]', 'The bell rings. ["Ann","Bob"]']);
		assert.deepEqual(heard('Dee'), ['The bell rings. ["Dee"]', 'HoodedPerson is a thief ["Dee"]']);
		director.dispose();
	});

	it('keeps every name inside what was said, and never searches its own name', async () => {
		const { director, talk } = await stage(['Joe|Dee']);
		const dee = director.character('Dee')!;
		talk.say('Joe', 'Dee, the trout costs 5 gold today.', 'Dee', 1);
		await dee.mind!.thinkNow({ now: 2, enact: false });
		assert.ok(dee.mind!.memory.talkedOf().includes('HoodedPerson (to you): Dee, the trout costs 5 gold today.'), dee.mind!.memory.talkedOf().join('\n'));
		for (const note of ['I lent Odo my cart.', 'I like my tea strong.', 'I owe Ann my thanks.', 'I keep my boots dry.']) {
			await dee.mind!.memory.remember(note);
		}
		await dee.mind!.memory.remember('Bread is 2 gold at the Mill stall.');
		dee.mind!.settings.recallLetters = 1;
		assert.deepEqual(dee.mind!.memory.lines('', 'what does bread cost').recalled.map((r) => r.text), ['moments ago: Bread is 2 gold at the Mill stall.'], 'its own name finds none of its notes');
		director.dispose();
	});

	it('keeps a unit\'s note as that unit\'s', async () => {
		const { director } = await stage([]);
		const street = director.collective('Street')!;
		await street.mind.perform({ verb: 'remember', args: { content: 'I twisted my ankle at the mill.' } }, director.character('Bob')!);
		const note = street.persona.memory.all().find((r) => r.text.includes('ankle'))!;
		assert.deepEqual([note.text, note.knownBy], ['Bob twisted Bob\'s ankle at the mill.', ['Bob', 'Street']]);
		director.dispose();
	});

	it('gives a character of a collective a mind of its own while a verb the game picked names it, and takes it back once quiet', async () => {
		const { director } = await stage(['Joe|Bob']);
		director.withOwnMind({ on: { say: 'to' }, when: ({ by }) => by.id === 'Joe', quiet: 5 });
		const bob = director.character('Bob')!;
		const joe = director.character('Joe')!;
		await director.character('Ann')!.enact(parseArc('say(text="Hi", to=Bob)', director.verbs));
		assert.equal(bob.thinksForItself, false, 'only Joe, as when says');
		await joe.enact(parseArc('say(text="A word, Bob.", to=Bob)', director.verbs));
		assert.equal(bob.thinksForItself, true);
		assert.equal(bob.collective, director.collective('Street'));
		assert.match(bob.mind!.events().map((e) => e.text).join('\n'), /A word, Bob/, 'the line arrives at its own mind');
		director.tick(3);
		assert.equal(bob.thinksForItself, true, 'not quiet long enough');
		// Its thought about the line ends first: a mind thinking is never taken.
		await waitFor(() => !director.queue.isThinking('Bob'), 2000);
		director.tick(3);
		assert.equal(bob.thinksForItself, false, 'quiet: its mind goes');
		assert.equal(bob.mind, director.collective('Street')!.mind);
		director.dispose();
	});

	it('keeps a character on its own past quiet while a thought of it waits its turn', async () => {
		const { director } = await stage(['Joe|Bob']);
		director.withOwnMind({ on: { say: 'to' }, when: ({ by }) => by.id === 'Joe', quiet: 5 });
		const bob = director.character('Bob')!;
		await director.character('Joe')!.enact(parseArc('say(text="A word, Bob.", to=Bob)', director.verbs));
		await waitFor(() => !director.queue.isThinking('Bob'), 2000);
		// A queue that seldom starts a thought: its reply to Joe waits in line.
		director.withPriorityMindQueue({ processInterval: 1e6 });
		director.queue.enqueueMajor('Bob', true, 'HeardSpeech');
		director.tick(6);
		assert.equal(bob.thinksForItself, true, 'its thought is due: it stays');
		director.dispose();
	});

	it('a character that leaves its collective knows what it witnessed there, and only that', async () => {
		const { director, talk, knows } = await stage(['Joe|Bob']);
		talk.say('Joe', 'The vault key is under the third stone.', 'Bob', 1);
		await director.collective('Street')!.mind.thinkNow({ now: 2, enact: false });
		director.character('Bob')!.collective = undefined;
		director.character('Ann')!.collective = undefined;
		assert.notDeepEqual(knows('Bob', 'the vault key', 'vault'), [], 'Bob heard it');
		assert.deepEqual(knows('Ann', 'the vault key', 'vault'), [], 'Ann was out of earshot');
		director.dispose();
	});

	it('asks no model who knows what when characters leave', async () => {
		const { director, talk, threads } = await stage(['Joe|Bob']);
		talk.say('Joe', 'The vault key is under the third stone.', 'Bob', 1);
		await director.collective('Street')!.mind.thinkNow({ now: 2, enact: false });
		director.character('Bob')!.collective = undefined;
		director.character('Ann')!.collective = undefined;
		for (let i = 0; i < 8; i++) {
			director.tick(1);
			await sleep(10);
		}
		assert.deepEqual(threads.filter((thread) => !['Street', 'Ann', 'Bob', 'Dee'].includes(thread)), []);
		director.dispose();
	});

	it('recalls a line in the names the naming rule gives, never by a real id', async () => {
		const { director, talk, knows } = await stage(['Joe|Dee']);
		const dee = director.character('Dee')!;
		talk.say('Joe', 'Meet me at the mill at dusk.', 'Dee', 1);
		await dee.mind!.thinkNow({ now: 2, enact: false });
		// Scrolled out of the conversation, the line comes back from long-term memory.
		dee.mind!.settings.conversationCap = 1;
		const lines = knows('Dee', 'the mill at dusk', 'Meet me');
		assert.notDeepEqual(lines, []);
		assert.ok(lines.every((line) => line.includes('HoodedPerson') && !/\bJoe\b/.test(line)), lines.join('\n'));
		director.dispose();
	});

	it('recalls what a figure it saw only vaguely said without telling who it is', async () => {
		const { director, talk, knows } = await stage(['Joe|Dee']);
		const dee = director.character('Dee')!;
		dee.persona.names.vague('Joe', 'Figure', true);
		talk.say('Joe', 'Meet me at the mill at dusk.', 'Dee', 1);
		await dee.mind!.thinkNow({ now: 2, enact: false });
		dee.mind!.settings.conversationCap = 1;
		const lines = knows('Dee', 'the mill at dusk', 'Meet me');
		assert.notDeepEqual(lines, []);
		assert.ok(lines.every((line) => !/\bJoe\b/.test(line)), lines.join('\n'));
		director.dispose();
	});

	it('says "you" with the verb agreeing, where an event names its reader', async () => {
		const { director } = await stage([]);
		const dee = director.character('Dee')!;
		dee.mind!.pushEvent({ kind: 'Miss', text: (name) => `${name('Dee')} has no shot at ${name('Joe')}`, remember: true });
		await dee.mind!.thinkNow({ now: 1, enact: false });
		const line = dee.mind!.memory.talkedOf().find((text) => text.includes('no shot')) ?? '';
		assert.match(line, /^You have no shot at HoodedPerson/);
		director.dispose();
	});
});

/** A hive of Mira, Tomas and Ada on a line (Wolf at 10), whose `attack` holds while `held` says, else ends as `result`. */
async function attackers(opts:{ held?:(id:string)=>boolean; result?:ArcResult; pickUnit?:CollectiveSpec<string>['pickUnit']; fallen?:string; commander?:string } = {}) {
	const at:{ [id:string]:number } = { Mira: 0, Tomas: 8, Ada: 6, Wolf: 10 };
	const attacks:string[] = [];
	const director = await new ArcDirector<string>()
		.withWorld({ ...health(), ...OPEN_WORLD, hasFallen: (id) => id === opts.fallen, geometry: { axes: Axes.Plane, getPose: (id) => ({ point: [at[id] ?? 0, 0], facing: [0, 1] }) } })
		.addFake({ chat: () => ({ content: '', toolCalls: [] }) })
		.withVerbs((v) => v.addStock()
			.addStockCollective()
			.add('attack', { args: { target: 'id' } }))
		.withDefaultKit({ verbs: [...COLLECTIVE_KIT.verbs, 'attack'] })
		.onVerb((call) => {
			if (call.verb !== 'attack') {
				return { status: 'ok', verb: call.verb };
			}
			attacks.push(call.runner.id);
			return opts.held?.(call.runner.id) ? call.wait(Number.MAX_SAFE_INTEGER) : opts.result ?? { status: 'ok', verb: call.verb };
		})
		.addCollective('Hive', {
			mind: { rethinkingThreshold: 0 },
			pickUnit: opts.pickUnit,
			commander: opts.commander,
			characters: { Mira: {}, Tomas: {}, Ada: {} },
		})
		.connect();
	return { director, hive: director.collective('Hive')!, attacks };
}

describe('a collective with no commander', () => {
	it('looks things up from its characters, and waits on the director\'s clock', async () => {
		const toolResults:string[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ watch: 0, think: 0 })
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withLookupFacts(() => false)
			.addFake({ chat: (req) => {
				const results = req.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
				if (results.length > 0) {
					toolResults.push(...results);
					return { content: 'wait(seconds=1)', toolCalls: [] };
				}
				return {
					content: '',
					toolCalls: [
						{ id: 'a', name: 'recall', arguments: '{"query":"Keep"}' },
						{ id: 'b', name: 'observe', arguments: '{"expr":"units"}' },
					],
				};
			} })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.addFeature(new KnowledgeFeature({ pages: (body:Body) => [{ name: 'Keep', text: `A stone keep, as ${body.id} knows it.` }] }))
			.withWorld({ ...health(), find: (id) => (id === 'Hive' ? undefined : { id }) })
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: COLLECTIVE_KIT, characters: { Mira: {}, Tomas: {} } })
			.connect();
		const hive = director.collective('Hive')!;
		void hive.mind.tick(1);
		await waitFor(() => hive.verb === 'wait');
		assert.equal(toolResults.length, 2);
		assert.match(toolResults[0], /stone keep, as Mira knows it/);
		assert.match(toolResults[1], /Mira/);
		assert.match(toolResults[1], /Tomas/);
		director.tick(3);
		await waitFor(() => hive.lastResult?.verb === 'wait');
		assert.equal(hive.lastResult?.status === 'ok', true);
		director.dispose();
	});

	it('is offered its units\' verbs, but none that no unit of it has', async () => {
		const { director, hive } = await attackers();
		for (const character of hive.characters) {
			character.kit = { verbs: ['go_to', 'say'] };
		}
		const offered = hive.activeVerbs();
		assert.ok(offered.has('go_to') && offered.has('say') && offered.has('wait') && offered.has('command'));
		assert.equal(offered.has('attack'), false);
		director.dispose();
	});

	it('runs a verb only its units have as a command to the idle one nearest its target', async () => {
		const { director, hive, attacks } = await attackers({ held: (id) => id === 'Tomas' });
		hive.command([hive.character('Tomas')!], parseArc('attack(Wolf)', hive.verbs));
		await waitFor(() => attacks.length === 1);
		const result = await hive.enact(parseArc('attack(Wolf)', hive.activeVerbs()));
		assert.equal(result.status, 'ok', showNamingText(result.reason ?? ''));
		assert.deepEqual(attacks, ['Tomas', 'Ada'], 'Tomas is nearer, but busy');
		director.dispose();
	});

	it('takes the unit\'s result as its step\'s, so a chain goes on as it reads', async () => {
		const { director, hive, attacks } = await attackers({ result: { status: 'failed', verb: 'attack', reason: 'no blade' } });
		const result = await hive.enact(parseArc('attack(Wolf) && attack(Wolf)', hive.activeVerbs()));
		assert.equal(result.status, 'failed');
		assert.match(showNamingText(result.reason ?? ''), /no blade/);
		assert.deepEqual(attacks, ['Tomas'], 'the second never runs');
		director.dispose();
	});

	it('hands a step to the unit its pickUnit picks, or fails it when that picks none', async () => {
		let pick = 'Mira';
		const { director, hive, attacks } = await attackers({ pickUnit: (step, able) => able.find((c) => c.id === pick) });
		assert.equal((await hive.enact(parseArc('attack(Wolf)', hive.activeVerbs()))).status, 'ok');
		pick = 'Nobody';
		assert.equal((await hive.enact(parseArc('attack(Wolf)', hive.activeVerbs()))).status, 'failed');
		assert.deepEqual(attacks, ['Mira']);
		director.dispose();
	});

	it('fails a verb none of its units can run now, and says so', async () => {
		const { director, hive, attacks } = await attackers({ fallen: 'Ada' });
		hive.character('Mira')!.kit = { verbs: ['go_to'] };
		hive.character('Tomas')!.kit = { verbs: ['go_to'] };
		const result = await hive.enact(parseArc('attack(Wolf)', hive.activeVerbs()));
		assert.equal(result.status, 'failed');
		assert.equal(showNamingText(result.reason ?? ''), 'none of your units can attack now');
		assert.deepEqual(attacks, []);
		director.dispose();
	});

	it('is offered a host verb written for any runner, on a channel the game adds, and runs it itself', async () => {
		const researched:string[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake()
			.withVerbs((v) => v.addStock()
				.addStockCollective()
				.add('research', { args: { topic: 'string' }, help: 'studies a topic', channels: 'research', handler: (call) => {
					researched.push(`${call.runner.id}: ${call.args.topic}`);
					return { status: 'ok', verb: call.verb };
				} }))
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.addCollective('Guild', { kit: { verbs: [...COLLECTIVE_KIT.verbs, 'research'] }, characters: { Mira: {} } })
			.connect();
		const guild = director.collective('Guild')!;
		assert.ok(guild.activeVerbs().has('research'));
		const result = await guild.enact(parseArc('research(Ironworking)', guild.activeVerbs()));
		assert.equal(result.status, 'ok');
		assert.deepEqual(researched, ['Guild: Ironworking']);
		director.dispose();
	});

	it('picks one unit by health or distance as a who, and as a verb target', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await hiveOf({ calls, hurt: new Set(['Tomas']), hold: (call) => call.verb === 'go_to' });
		// A watch measures in the world's geometry: Tomas stands 4 east of everyone else.
		director.withWorld({ ...health(new Set(['Tomas'])), find: (id) => ({ id }), geometry: { axes: Axes.Plane, getPose: ({ id }) => ({ point: [id === 'Tomas' ? 4 : 0, 0] }) } });
		const hive = director.collective('Hive')!;
		const ran = async (arc:string):Promise<string[]> => {
			calls.length = 0;
			const result = await hive.enact(parseArc(arc, hive.verbs));
			assert.equal(result.status, 'ok', `${arc}: ${result.reason}`);
			await waitFor(() => calls.length > 0);
			return calls.map((call) => `${call.runner.id} ${call.verb} ${String(call.args.target)}`);
		};
		assert.deepEqual(await ran('command(units.minBy(u => u.hp)) { go_to(Keep) }'), ['Tomas go_to Keep']);
		assert.deepEqual(await ran('command(units.maxBy(u => u.hp)) { go_to(Well) }'), ['Mira go_to Well']);
		assert.deepEqual(await ran('command(who=units.minBy(u => distance(me, u))) { go_to(Gate) }'), ['Mira go_to Gate']);
		assert.deepEqual(await ran('command(units.filter("Mira")) { go_to(units.minBy(u => u.hp)) }'), ['Mira go_to Tomas']);
		director.dispose();
	});

	it('says why a who that cannot be read picks no unit', async () => {
		const director = await hiveOf();
		const hive = director.collective('Hive')!;
		const result = await hive.enact(parseArc('command(units.minBy(u => u.mana)) { go_to(Keep) }', hive.verbs));
		assert.equal(result.status, 'failed');
		assert.match(showNamingText(result.reason ?? ''), /cannot read units\.minBy\(u => u\.mana\): key is not a number/);
		director.dispose();
	});

	it('shows a unit that takes command as you, out of the group it was commanded in', async () => {
		const director = await hiveOf();
		const hive = director.collective('Hive')!;
		hive.addCharacter('Ada', { tags: ['Guard'] });
		await hive.enact(parseArc('command(who=units, group=Pack, arc=wait(5s))', hive.verbs));
		hive.commander = hive.character('Mira')!;
		const roster = hive.promptSection(hive.mind).split('\n');
		assert.ok(roster.some((line) => line.startsWith('| Mira (you) |')), roster.join('\n'));
		assert.ok(roster.some((line) => line.startsWith('| Pack |')));
		assert.equal(hive.character('Mira')!.tags.some((tag) => tag.endsWith('Pack')), false);
		director.dispose();
	});

	it('shows each roster tag once, though its own and a spec tag shorten alike', async () => {
		const director = await hiveOf();
		const hive = director.collective('Hive')!;
		await hive.enact(parseArc('tag(who=units.filter("Mira"), name=Guard)', hive.verbs));
		const mira = hive.promptSection(hive.mind).split('\n').find((line) => line.startsWith('| Mira '));
		assert.equal(mira?.match(/Guard/g)?.length, 1);
		director.dispose();
	});
});

describe('a collective\'s commander', () => {
	it('runs a verb its commander lacks and its units have as a command to one of them, and refuses one none has', async () => {
		const { director, hive, attacks } = await attackers({ commander: 'Mira' });
		const mira = hive.character('Mira')!;
		mira.kit = { verbs: ['go_to', 'say', 'wait', 'command'] };
		const result = await mira.enact(parseArc('attack(Wolf)', hive.verbs));
		assert.equal(result.status, 'ok', showNamingText(result.reason ?? ''));
		assert.deepEqual(attacks, ['Tomas'], 'the nearest to the Wolf, never the commander');
		for (const character of hive.characters) {
			character.kit = { verbs: ['go_to', 'say', 'wait', 'command'] };
		}
		assert.equal(showNamingText((await mira.enact(parseArc('attack(Wolf)', hive.verbs))).reason ?? ''), "verb 'attack' is not available");
		director.dispose();
	});
});

describe('a collective under arcFormat schema', () => {
	it('sends the same reply schema string as a character, and issues JSON', async () => {
		const sent:{ [id:string]:string } = {};
		const prompts:string[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.ArcJSON })
			.addFake({ chat: (req) => {
				sent[req.thread ?? '?'] = JSON.stringify(req.responseFormat);
				prompts.push(chatContentText(req.messages[0].content));
				return { content: JSON.stringify({ steps: [{ verb: 'wait' }] }), toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.withDefaultKit(COLLECTIVE_KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({ ...health(), find: (id) => ({ id }) })
			.addCollective('DawnParty', {
				mind: { rethinkingThreshold: 0 },
				kit: COLLECTIVE_KIT,
				commander: 'Dawn',
				identity: { role: 'Leads.' },
				characters: { Dawn: {}, Wisp: {} },
			})
			.addCharacter('Tom', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['wait', 'go_to'] }, identity: { role: 'Walks.' } })
			.connect();
		await Promise.all([director.collective('DawnParty')!.mind.thinkNow({ enact: false }), director.character('Tom')!.mind!.thinkNow({ enact: false })]);
		assert.deepEqual(Object.keys(sent).sort(), ['DawnParty', 'Tom']);
		assert.equal(sent.DawnParty, sent.Tom);
		assert.match(sent.DawnParty, /^\{"name":"reply","schema":/);
		const party = prompts.find((text) => text.includes('command(who, arc)'));
		assert.ok(party);
		assert.match(party, /Once you know enough, emit only the Arc JSON, \{"steps":\[…\]\}/);
		assert.match(party, /recall and observe are tools, not verbs: reply with the tool call, never in the steps\./);
		assert.match(party, /"then" joins the next step: "if_ok" \(the default\) only when/);
		director.dispose();
	});
});
