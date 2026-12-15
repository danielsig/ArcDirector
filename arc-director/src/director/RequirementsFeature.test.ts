import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { dummyEntity } from '../expr/natives.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { range } from '../utils/collections.js';
import type { HostWorld } from '../world/world-types.js';
import { ArcDirector } from './ArcDirector.js';
import type { Requirement } from './director-types.js';
import './shortcuts.js';

type Ctx = { id:string };

/** What each holder carries, by item and count. */
type Bags = { [holder:string]:{ [item:string]:number } };

/** Who is a knight. */
const TAGS:{ readonly [id:string]:readonly string[] } = { Bram: ['knight'] };

/** A hall: Mira and Bram, a knight, by a Stone that holds Excalibur, the game's `rules`, and a gamemaster that builds. */
async function hall(rules:readonly Requirement[] = []) {
	const bags:Bags = { Stone: { Excalibur: 1 } };
	const world:HostWorld<string> = {
		...OPEN_WORLD,
		find: (id) => (['Mira', 'Bram', 'Stone', 'Gamemaster', 'Excalibur'].includes(id) ? id : undefined),
		isItem: (name) => name === 'Excalibur',
		transfers: {
			validateTransfer: ({ thing, from }) => (from === undefined || bags[from]?.[thing] ? undefined : `${from} has no ${thing}`),
			transfer: ({ thing, from, to }) => {
				if (from !== undefined) {
					delete bags[from]![thing];
				}
				if (to !== undefined) {
					(bags[to] ??= {})[thing] = 1;
				}
				return () => undefined;
			},
		},
	};
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text' })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withRequirements(rules)
		.withWorldbuilding({})
		.withDefaultKit({ verbs: ['pick_up', 'give', 'wait'] })
		.withWorld(world)
		.withContext((id) => ({ id }))
		.withKernels((ctx) => ({
			me: dummyEntity(ctx.id, { tags: ['character', ...TAGS[ctx.id] ?? []] }),
			others: [],
			items: [dummyEntity('Stone', { tags: ['Stone'] })],
		}))
		.addCharacter('Mira', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.addGamemaster('Gamemaster')
		.connect();
	/** `text` run as `who`'s steps. */
	const run = (who:string, text:string):Promise<ArcResult> => {
		const runner = director.character(who) ?? director.gamemaster(who)!;
		return runner.enact(parseArcText(text, runner.activeVerbs()));
	};
	return { director, bags, run };
}

const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');
/** A requirements step whose table is `lines`, a line a rule, as an Arc writes it. */
const table = (...lines:string[]):string => `requirements(table="${lines.join('\n').replace(/"/g, '\\"')}")`;
const KNIGHTS_ONLY = 'pick_up(item=Excalibur) need=me is "knight" why="only a knight draws it"';

describe('RequirementsFeature', () => {
	it('keeps a rule on an item however it would pass: picked up, or given to one who does not meet it', async () => {
		const { run, bags } = await hall([{ item: 'Excalibur', condition: 'me is "knight"', reason: 'only a knight holds it' }]);
		assert.equal(reason(await run('Mira', 'pick_up(Excalibur, from=Stone)')), 'only a knight holds it');
		assert.equal((await run('Bram', 'pick_up(Excalibur, from=Stone)')).status, 'ok');
		assert.equal(reason(await run('Bram', 'give(Excalibur, to=Mira)')), 'only a knight holds it');
		assert.deepEqual(bags.Bram, { Excalibur: 1 });
	});
});

describe('the gamemaster\'s requirements', () => {
	it('refuses a step to whoever its table says may not, and shows the table, in force, in its prompt', async () => {
		const { director, run } = await hall();
		const section = ():string => director.getRequirements()!.promptPart(director.gamemaster('Gamemaster')!.mind!)?.section ?? '';
		assert.match(section(), /^Requirements: who may do what\. .*\nIn force: none$/s);
		assert.equal((await run('Gamemaster', table(KNIGHTS_ONLY))).status, 'ok');
		assert.equal(reason(await run('Mira', 'pick_up(Excalibur, from=Stone)')), 'only a knight draws it');
		assert.equal((await run('Bram', 'pick_up(Excalibur, from=Stone)')).status, 'ok');
		assert.match(section(), /\nIn force: \npick_up\(item=Excalibur\) need=me is "knight" why="only a knight draws it"$/);
		assert.equal(director.getRequirements()!.promptPart(director.character('Mira')!.mind!), undefined, 'a kit with no requirements reads none');
	});

	it('replaces its whole table, reads an arg by its place, and refuses a table naming the line at fault', async () => {
		const { run } = await hall();
		assert.equal((await run('Gamemaster', table(KNIGHTS_ONLY))).status, 'ok');
		assert.equal((await run('Gamemaster', table('pick_up(Excalibur) need=me is "Mira"'))).status, 'ok');
		assert.equal((await run('Bram', 'pick_up(Excalibur, from=Stone)')).reason !== undefined, true, 'the knights\' rule is gone, Mira\'s in force');
		assert.equal(reason(await run('Gamemaster', table(KNIGHTS_ONLY, 'draw(Excalibur) need=true'))), 'line 2: no such verb');
		assert.equal(reason(await run('Gamemaster', table('pick_up(item=Excalibur, by=Mira) need=true'))), 'line 1: no arg by');
		assert.equal(reason(await run('Gamemaster', table('pick_up(item=Excalibur) need=Knightly('))), 'line 1: need= does not read as a watch');
		assert.equal(reason(await run('Gamemaster', table(KNIGHTS_ONLY, '', KNIGHTS_ONLY))), 'line 3: it says the same as a line before it');
		assert.equal(reason(await run('Gamemaster', table('the sword is the knights\''))), 'line 1: a line is a step, then need= and why=');
		assert.equal(reason(await run('Gamemaster', table(`${KNIGHTS_ONLY} give(to=Mira) need=true`))), 'line 1: need= does not read as a watch', 'two rules on one line are not read as one');
		const many = range(13).map((i) => `pick_up(item=Thing${i}) need=true`);
		assert.equal(reason(await run('Gamemaster', table(...many))), 'at most 12 requirements: keep those that matter most');
	});

	it('reads rules joined by ; outside quotes as lines of their own', async () => {
		const { run } = await hall();
		assert.equal((await run('Gamemaster', table('pick_up(item=Excalibur) need=me is "knight" why="his; no one else\'s"; give(to=Mira) need=false why="she wants gold"'))).status, 'ok');
		assert.equal(reason(await run('Mira', 'pick_up(Excalibur, from=Stone)')), 'his; no one else\'s');
		assert.equal((await run('Bram', 'pick_up(Excalibur, from=Stone)')).status, 'ok');
		assert.equal(reason(await run('Bram', 'give(Excalibur, to=Mira)')), 'she wants gold');
		assert.equal(reason(await run('Gamemaster', table('pick_up(item=Excalibur) need=true; draw(Excalibur) need=true'))), 'line 2: no such verb');
	});

	it('lets the doer through any of its lines on the same step, and tells one none lets through every way', async () => {
		const { run } = await hall();
		assert.equal((await run('Gamemaster', table('pick_up(Excalibur) need=me is "Mira" why="Mira draws it"', KNIGHTS_ONLY))).status, 'ok');
		assert.equal((await run('Mira', 'pick_up(Excalibur, from=Stone)')).status, 'ok');
		const other = await hall();
		assert.equal((await other.run('Gamemaster', table('pick_up(Excalibur) need=me is "Bram" why="Bram draws it"', 'pick_up(Excalibur) need=me is "Gamemaster"'))).status, 'ok');
		assert.equal(reason(await other.run('Mira', 'pick_up(Excalibur, from=Stone)')), 'Bram draws it; needs me is "Gamemaster"');
		assert.equal((await other.run('Bram', 'pick_up(Excalibur, from=Stone)')).status, 'ok');
	});

	it('puts its table back when a step chained to it fails, and is journaled and set again on load', async () => {
		const first = await hall();
		const failed = await first.run('Gamemaster', `${table(KNIGHTS_ONLY)} && ${table('draw(Excalibur) need=true')}`);
		assert.equal(failed.status, 'failed');
		assert.equal((await first.run('Mira', 'pick_up(Excalibur, from=Stone)')).status, 'ok', 'nothing in force');
		const second = await hall();
		assert.equal((await second.run('Gamemaster', table(KNIGHTS_ONLY))).status, 'ok');
		const third = await hall();
		third.director.load(JSON.parse(JSON.stringify(second.director.toJSON())));
		assert.equal(reason(await third.run('Mira', 'pick_up(Excalibur, from=Stone)')), 'only a knight draws it');
	});
});
