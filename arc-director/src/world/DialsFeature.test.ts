import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import type { Dial } from './DialsFeature.js';

type Body = { id:string };

/** Each one alone, seeing no one. */

/** A stance each mind keeps its own of, careful until it says otherwise. */
function stanceDial():{ dial:Dial<string>; stances:Map<string, string> } {
	const stances = new Map<string, string>();
	return { stances, dial: { options: ['careful', 'reckless'], get: (by) => stances.get(by) ?? 'careful', set: (value, by) => (stances.set(by, value), { ok: true }) } };
}

/** Bram and Tom, each with `if` and the dials `dials` names in its kit, which bring `tune`, `stance` among the dials. */
function pair(dials:readonly string[], stance = stanceDial().dial):ArcDirector<Body> {
	const kit = { verbs: ['if'], dials };
	return new ArcDirector<Body>()
		.addFake()
		.withVerbs((v) => v.addStock())
		.withDials((d) => d.add('stance', stance).add('wolf_hp', { min: 10, max: 80, get: () => 40, set: () => ({ ok: true }) }))
		.withWorld({ find: (id) => ({ id }) })
		.addCharacter('Bram', { mind: {}, kit })
		.addCharacter('Tom', { mind: {}, kit });
}

const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');
const HEADER = 'Dials you can tune (now, and what each takes; watches read them by name):';

describe('DialsFeature', () => {
	it('lets a character tune a dial of its own that its kit lists, shows it its own value, and refuses one its kit leaves out', async () => {
		const { dial, stances } = stanceDial();
		const director = await pair(['stance'], dial).connect();
		const run = (who:string, text:string):Promise<ArcResult> => director.character(who)!.enact(parseArcText(text, director.verbs));
		const section = (who:string):string | undefined => director.getDials()!.promptPart(director.character(who)!.mind!)?.section;
		assert.equal((await run('Bram', 'tune(stance, to=reckless)')).status, 'ok');
		assert.deepEqual([...stances], [['Bram', 'reckless']]);
		assert.equal(section('Bram'), `${HEADER}\n- stance: reckless, takes careful or reckless`);
		assert.equal(section('Tom'), `${HEADER}\n- stance: careful, takes careful or reckless`);
		assert.equal(reason(await run('Bram', 'tune(wolf_hp, to=20)')), 'no dial wolf_hp: stance');
		assert.match(reason(await run('Tom', 'tune(stance, to=bold)')), /stance takes careful or reckless/);
	});

	it('tells a tune of a dial on a thing to leave on= out', async () => {
		const director = await pair(['stance']).connect();
		const tuned = await director.character('Bram')!.enact(parseArcText('tune(stance, to=reckless, on=Bram)', director.verbs));
		assert.equal(reason(tuned), 'stance is a dial of the world, no thing\'s: leave on= out');
	});

	it('reads the dials its kit lists by name in its Arcs and watches, each as its own', async () => {
		const { dial, stances } = stanceDial();
		const director = await pair(['stance', 'wolf_hp'], dial).connect();
		const run = (who:string, text:string):Promise<ArcResult> => director.character(who)!.enact(parseArcText(text, director.verbs));
		assert.equal((await run('Bram', 'if (stance == "careful" && wolf_hp > 30) {\n\ttune(stance, to=reckless)\n}')).status, 'ok');
		assert.deepEqual([...stances], [['Bram', 'reckless']]);
		assert.equal(director.isMet('Bram', 'stance == "reckless"'), true);
		assert.equal(director.isMet('Tom', 'stance == "careful"'), true);
	});

	it('gives a collective one value of a dial: its commander tunes it, and its units read it', async () => {
		const { dial, stances } = stanceDial();
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockCollective())
			.withDials((d) => d.add('stance', dial))
			.withWorld({ find: (id) => ({ id }) })
			.addCollective('Band', { mind: {}, commander: 'Bram', kit: { verbs: ['wait'], dials: ['stance'] }, characters: { Bram: {}, Tom: { kit: { verbs: ['wait'] } } } })
			.connect();
		const bram = director.character('Bram')!;
		const tuned = await bram.enact(parseArcText('tune(stance, to=reckless)', director.collective('Band')!.activeVerbs()));
		assert.equal(tuned.status, 'ok', reason(tuned));
		assert.deepEqual([...stances], [['Band', 'reckless']]);
		assert.equal(director.isMet('Tom', 'stance == "reckless"'), true);
		assert.equal(director.getDials()!.promptPart(director.collective('Band')!.mind)?.section?.split('\n')[1], '- stance: reckless, takes careful or reckless');
	});

	it('shows a gauge, a dial with no set, as read only, and refuses to tune it', async () => {
		let tension = 3;
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withDials((d) => d.add('tension', { get: () => tension, help: 'how close the town is to riot' }))
			.withWorld({ find: (id) => ({ id }) })
			.addCharacter('Mira', { mind: {}, kit: { verbs: ['wait'] } })
			.addGamemaster('Gamemaster')
			.connect();
		const gamemaster = director.gamemaster('Gamemaster')!;
		const rows = ():string[] => director.getDials()!.promptPart(gamemaster.mind)?.section?.split('\n') ?? [];
		assert.equal(rows()[2], '- tension: 3, read only; how close the town is to riot');
		tension = 7;
		assert.equal(rows()[2], '- tension: 7, read only; how close the town is to riot');
		assert.ok(director.catalogOf(gamemaster)!.names.has('tension'));
		assert.equal(director.isMet('Mira', 'tension > 2'), false, 'no kit but the gamemaster\'s lists it');
		assert.equal(reason(await gamemaster.enact(parseArcText('tune(tension, to=1)', gamemaster.activeVerbs()))), 'tension is read only');
	});

	it('gives tune, last, to a kit that lists a dial, and none to one that lists none', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDials((d) => d.add('stance', stanceDial().dial))
			.withWorld({ find: (id) => ({ id }) })
			.addCharacter('Bram', { mind: {}, kit: { verbs: ['tune', 'if', 'wait'], dials: ['stance'] } })
			.addCharacter('Tom', { mind: {}, kit: { verbs: ['wait'] } })
			.addCharacter('Ann', { mind: {}, kit: { verbs: [], dials: ['stance'] } })
			.connect();
		const verbs = (who:string):string[] => director.character(who)!.activeVerbs().list().map((spec) => spec.name);
		assert.deepEqual([verbs('Bram').at(-1), verbs('Tom').includes('tune'), verbs('Ann')], ['tune', false, ['tune']]);
		assert.equal(director.getDials()!.promptPart(director.character('Tom')!.mind!), undefined);
	});

	it('refuses to wire a dial named like another feature\'s watch binding, or like a mind\'s own watch', async () => {
		/** Binds `stock` in every watch, as an RTS side's numbers. */
		class Stock extends Feature<Body> {
			public override watchKernels() {
				return { bindings: { stock: { kind: 'number', value: 5 } as const } };
			}
		}
		const gauge = { get: () => 1 };
		const clash = (dial:string, watches = {}) => new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.addFeature(new Stock())
			.withDials((d) => d.add(dial, gauge))
			.withWorld({ find: (id) => ({ id }) })
			.addCharacter('Bram', { mind: {}, kit: { verbs: ['wait'], dials: [dial] }, pinnedWatches: watches })
			.connect();
		await assert.rejects(clash('stock'), /Bram's watches read two things called 'stock', Stock's and DialsFeature's/);
		await assert.rejects(clash('alarm', { alarm: 'stock > 3' }), /Bram's watches read two things called 'alarm', a watch and DialsFeature's/);
		await clash('alarm');
	});

	it('refuses a save whose watch is named like a dial, loaded after wiring, and leaves no runners half built', async () => {
		const build = (dials:readonly string[]) => new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDials((d) => d.add('alarm', { get: () => 1 }))
			.withWorld({ find: (id) => ({ id }) })
			.addCharacter('Bram', { mind: {}, kit: { verbs: ['wait'], dials } })
			.connect();
		const before = await build([]);
		before.character('Bram')!.persona.addWatch('alarm', 'true');
		const director = await build(['alarm']);
		assert.throws(() => director.load(before.toJSON()), /Bram's watches read two things called 'alarm', a watch and DialsFeature's/);
		assert.throws(() => director.character('Bram'), /two things called 'alarm'/, 'it wires again from the save, as at first');
	});

	it('reads the first of two bindings when a clash comes after wiring, without throwing', async () => {
		let late = false;
		/** Binds `stance` once `late`, as a type picked up mid-game. */
		class Late extends Feature<Body> {
			public override watchKernels() {
				return late ? { bindings: { stance: { kind: 'number', value: 5 } as const } } : undefined;
			}
		}
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.addFeature(new Late())
			.withDials((d) => d.add('stance', { get: () => 1 }))
			.withWorld({ find: (id) => ({ id }) })
			.addCharacter('Bram', { mind: {}, kit: { verbs: ['wait'], dials: ['stance'] } })
			.connect();
		late = true;
		assert.equal(director.isMet('Bram', 'stance > 3'), true);
	});

	it('refuses a dial named as something every watch reads', () => {
		assert.throws(() => new ArcDirector<Body>().withDials((d) => d.add('units', { get: () => 1 })), /no dial may be called 'units'/);
	});

	it('refuses to connect a kit that lists a dial nothing registers', async () => {
		await assert.rejects(pair(['stance', 'mood']).connect(), /dial 'mood' is not registered \(Bram\)/);
	});
});
