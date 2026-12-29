import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArc } from '../arc/wire.js';
import { STOCK_VERBS } from '../arc/stock-verbs.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { STOCK_COLLECTIVE_VERBS } from './collective-verbs.js';
import type { OwnMindOptions } from './OwnMindFeature.js';
import { sleep } from '../turn.js';
import { ArcFormat } from '../mind/mind-types.js';
import { Meet } from '../character/arc-runner.js';

type Body = { id:string };

const KIT = { verbs: [...STOCK_VERBS, ...STOCK_COLLECTIVE_VERBS, 'think_for_yourself'] };

/** Ticks the director half a second at a time until `met`, for at most `ms`. */
async function ticksUntil(director:ArcDirector<Body>, met:()=>boolean, ms = 4000):Promise<void> {
	const t0 = Date.now();
	while (!met()) {
		assert.ok(Date.now() - t0 < ms, 'it never came to pass');
		director.tick(0.5);
		await sleep(10);
	}
}

/**
 * Hive `Street` (Ann, Bob, Cy), no commander. Each own mind replies as `replies` says by its id (`say("hm")` if not
 * named); `log` has each step the host ran, `who verb target`.
 */
async function stage(options:OwnMindOptions<Body> = {}) {
	const log:string[] = [];
	const replies:{ [id:string]:string } = {};
	const quiet = { rethinkingThreshold: 0, skipMajor: true };
	const director = await new ArcDirector<Body>()
		.addFake({ chat: (req) => ({ content: req.thread === 'Street' ? 'wait()' : replies[req.thread ?? ''] ?? 'say("hm")', toolCalls: [] }) })
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.withVerbs((v) => v.addStock()
			.addStockCollective())
		.withOwnMind({ quiet: 5, ...options })
		.withDefaultKit(KIT)
		.withWorld({ find: (id) => ({ id }) })
		.onVerb(async ({ verb, runner, args, signal }) => {
			log.push([runner.id, verb, args.target].filter(Boolean).join(' '));
			// A walk to the well takes until it is stopped.
			if (args.target === 'Well') {
				await new Promise((done) => signal.addEventListener('abort', done, { once: true }));
				return { status: 'stopped', verb };
			}
			return { status: 'ok', verb };
		})
		.addCollective('Street', {
			mind: quiet,
			kit: KIT,
			identity: { role: 'The people of Mill Street.' },
			characters: { Ann: { mind: quiet }, Bob: { mind: quiet }, Cy: { mind: quiet } },
		})
		.connect();
	const street = director.collective('Street')!;
	const order = (id:string, text:string):Promise<unknown> => director.character(id)!.obey(parseArc(text, director.verbs), Meet.Merge, street);
	return { director, log, replies, street, order };
}

describe('think_for_yourself', () => {
	it('has a unit think for itself about its goal, then go on with the program it set aside', async () => {
		const { director, log, replies, order } = await stage();
		replies.Bob = 'go_to(Mill) ; finish_goal()';
		const bob = director.character('Bob')!;
		const orders = order('Bob', 'think_for_yourself(about="Find the key") ; go_to(Gate)');
		await ticksUntil(director, () => bob.thinksForItself);
		assert.ok(bob.persona.goals.some((goal) => goal.text === 'Find the key'), 'about is its goal');
		await ticksUntil(director, () => log.includes('Bob go_to Gate'));
		assert.ok(log.indexOf('Bob go_to Mill') < log.indexOf('Bob go_to Gate'), 'its own program ran, then its orders went on');
		assert.equal(((await orders) as { status:string }).status, 'ok');
		assert.ok(!bob.persona.goals.some((goal) => goal.text === 'Find the key'));
		assert.equal(bob.thinksForItself, false, 'its mind went as the step ended');
		director.dispose();
	});

	it('leaves what its program did before the step done', async () => {
		const { director, log, replies, order } = await stage();
		replies.Bob = 'go_to(Mill)';
		void order('Bob', 'go_to(Barn) ; think_for_yourself(within=2) ; go_to(Gate)');
		await ticksUntil(director, () => log.includes('Bob go_to Gate'));
		assert.deepEqual(log.filter((step) => step === 'Bob go_to Barn'), ['Bob go_to Barn']);
		assert.ok(log.indexOf('Bob go_to Mill') < log.indexOf('Bob go_to Gate'));
		director.dispose();
	});

	it('keeps the round of a loop it is in', async () => {
		const { director, log, order } = await stage();
		const orders = order('Bob', 'loop(times=2, arc=think_for_yourself(within=1) ; go_to(Gate))');
		await ticksUntil(director, () => log.filter((step) => step === 'Bob go_to Gate').length === 2);
		assert.equal(((await orders) as { status:string }).status, 'ok');
		director.dispose();
	});

	it("runs under its collective's law, and the program the law cut goes on after", async () => {
		const { director, log, street, order } = await stage();
		const bob = director.character('Bob')!;
		void order('Bob', 'go_to(Well) ; go_to(Gate)');
		await ticksUntil(director, () => log.includes('Bob go_to Well'));
		street.addLaw({ name: 'wolf', who: 'units.filter(u => u.id == "Bob")', watch: '1 > 0', arc: 'think_for_yourself(within=2)', times: 1 });
		await ticksUntil(director, () => bob.thinksForItself);
		await ticksUntil(director, () => log.filter((step) => step === 'Bob go_to Well').length === 2);
		assert.equal(bob.thinksForItself, false);
		director.dispose();
	});

	it("runs the game's program while its own is set aside, and no order of its collective reaches it", async () => {
		const { director, log, replies, street, order } = await stage();
		replies.Bob = 'go_to(Well)';
		const bob = director.character('Bob')!;
		void order('Bob', 'think_for_yourself(within=60) ; go_to(Gate)');
		await ticksUntil(director, () => log.includes('Bob go_to Well'));
		assert.equal(bob.programState()?.arc[0].verb, 'go_to', 'its program state is its own');
		street.command([bob], parseArc('go_to(Keep)', director.verbs));
		void bob.enact(parseArc('go_to(Barn)', director.verbs));
		await ticksUntil(director, () => log.includes('Bob go_to Barn'));
		assert.ok(!log.includes('Bob go_to Keep'));
		assert.ok(!log.includes('Bob go_to Gate'), 'the step goes on');
		assert.ok(bob.thinksForItself);
		director.dispose();
	});

	it('ends with the program it set aside once its program is replaced', async () => {
		const { director, log, replies, order } = await stage();
		replies.Bob = 'go_to(Well)';
		const bob = director.character('Bob')!;
		const orders = order('Bob', 'think_for_yourself(within=60) ; go_to(Gate)');
		await ticksUntil(director, () => log.includes('Bob go_to Well'));
		bob.replaceProgram();
		await orders;
		await ticksUntil(director, () => !bob.thinksForItself);
		assert.ok(!log.includes('Bob go_to Gate'));
		assert.equal(bob.busy, false);
		director.dispose();
	});

	it('runs the step again from its start once loaded, and its program goes on after', async () => {
		const first = await stage();
		first.replies.Bob = 'go_to(Well)';
		void first.order('Bob', 'think_for_yourself(about="Find the key", within=60) ; go_to(Gate)');
		await ticksUntil(first.director, () => first.log.includes('Bob go_to Well'));
		const saved = JSON.parse(JSON.stringify(first.director.toJSON()));
		first.director.dispose();
		const second = await stage();
		second.replies.Bob = 'finish_goal()';
		second.director.load(saved);
		const bob = second.director.character('Bob')!;
		await ticksUntil(second.director, () => bob.thinksForItself);
		await ticksUntil(second.director, () => second.log.includes('Bob go_to Gate'));
		second.director.dispose();
	});

	it('is offered to units in their collective\'s verbs, and never to one whose own mind writes its programs', async () => {
		const { director, street, order } = await stage();
		const bob = director.character('Bob')!;
		assert.equal(street.activeVerbs().has('think_for_yourself'), false);
		assert.ok(street.promptVerbs().find('think_for_yourself'));
		assert.equal(bob.activeVerbs().has('think_for_yourself'), true);
		void order('Bob', 'think_for_yourself(within=60)');
		await ticksUntil(director, () => bob.thinksForItself);
		assert.equal(bob.activeVerbs().has('think_for_yourself'), false);
		director.dispose();
	});

	it('lets no more than most think for themselves, the first to ask', async () => {
		const { director, order } = await stage({ most: 1 });
		const [ann, bob] = ['Ann', 'Bob'].map((id) => director.character(id)!);
		void order('Ann', 'think_for_yourself(within=60)');
		const turned = order('Bob', 'think_for_yourself(within=60)');
		await ticksUntil(director, () => ann.thinksForItself);
		assert.deepEqual([(await turned as { status:string }).status, bob.lastResult?.reason], ['failed', 'too many think for themselves now']);
		director.dispose();
	});

	it('ends a line a unit was saying as the step ends, its mind gone', async () => {
		const { director, log, replies, order } = await stage();
		director.withTalk({ inRange: () => true, others: (id) => ['Ann', 'Bob', 'Cy'].filter((other) => other !== id) });
		replies.Bob = 'go_to(Well)';
		const bob = director.character('Bob')!;
		const orders = order('Bob', 'think_for_yourself(within=2)');
		await ticksUntil(director, () => log.includes('Bob go_to Well'));
		let ended:string | undefined;
		void director.getTalk()!.speak(bob, { verb: 'say', args: { text: 'The key is under the stone by the well, past the mill, over the bridge.' } })
			.then((result) => (ended = result.verb), (err:Error) => (ended = err.message));
		await ticksUntil(director, () => !bob.thinksForItself);
		await orders;
		await ticksUntil(director, () => ended !== undefined);
		assert.equal(ended, 'say');
		director.dispose();
	});
});
