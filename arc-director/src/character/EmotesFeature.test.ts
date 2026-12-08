import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Arc, ArcResult } from '../arc/arc-types.js';
import { parseArc } from '../arc/wire.js';
import { ArcDirector, type DirectorJSON } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { PAGE_AXES } from '../testing/open-world.js';
import type { Pose, Vec } from '../world/world-types.js';
import type { SystemOne } from '../inference/system-one.js';
import { EmoteKind, type EmoteArgs, type EmoteCall, type EmoteDef, type EmotesOptions } from './emote-types.js';
import { showNamingText } from './text-with-ids.js';

type Ctx = { id:string };

type Play = (call:EmoteCall<Ctx>, args:EmoteArgs)=>number;

/** A move of 3 seconds, a pose without end and a wait for a partner, `told` as they are shown. */
function plays(told:string[]):{ move:Play; pose:Play; invite:(call:EmoteCall<Ctx>)=>void } {
	const tell = ({ character, action, isResumed }:EmoteCall<Ctx>, args:EmoteArgs):void => {
		told.push([character.id, action, ...Object.values(args), ...isResumed ? ['resumed'] : []].join(' '));
	};
	return {
		move: (call, args) => {
			tell(call, args);
			return 3;
		},
		pose: (call, args) => {
			tell(call, args);
			return Infinity;
		},
		invite: ({ character, action }) => {
			told.push(`${character.id} ${action} waiting`);
		},
	};
}

function emotesOf(told:string[], getSpot?:()=>Pose | undefined):{ [emote:string]:EmoteDef<Ctx> } {
	const { move, pose, invite } = plays(told);
	return {
		nod: { seen: 'nodding', part: 'head', play: move },
		wave: { kind: EmoteKind.Toward, seen: 'waving', seenTo: 'waving at {target}', play: move },
		point: { kind: EmoteKind.Toward, seenTo: 'pointing at {target}', play: move },
		cross_arms: { seen: 'arms crossed', play: pose },
		bow: { kind: EmoteKind.Toward, seen: 'bowing', seenTo: 'bowing to {target}', part: 'body', play: move },
		lean: { kind: EmoteKind.At, seen: 'leaning', seenTo: 'leaning against {target}', part: 'body', play: pose, ...getSpot ? { getSpot } : {} },
		handshake: { kind: EmoteKind.With, seenTo: 'shaking hands with {target}', invites: 'holding out a hand to {target}', reach: 1, play: move, invite },
	};
}

interface Staging extends Partial<Omit<EmotesOptions<Ctx>, 'emotes'>> {
	emotes?:(told:string[])=>{ [emote:string]:EmoteDef<Ctx> };
	getSpot?:()=>Pose | undefined;
	/** Ann's System One. */
	pick?:SystemOne['pick'];
}

/** A page where bodies are where they are steered at once: Bram at the origin, Ann 5 north, Wall 10 east; what the host showed and stopped, in order. */
async function staged({ emotes, pick, getSpot, ...options }:Staging = {}, saved?:DirectorJSON):Promise<{
	director:ArcDirector<Ctx, string>;
	told:string[];
	at:Map<string, Vec>;
	run:(id:string, arc:string)=>{ result?:ArcResult };
	tick:(seconds:number)=>Promise<void>;
}> {
	const told:string[] = [];
	const at = new Map<string, Vec>([['Bram', [0, 0]], ['Ann', [0, 5]], ['Wall', [10, 0]]]);
	const director = new ArcDirector<Ctx, string>()
		.addFake()
		.withIntervals({ watch: 0, think: 0 })
		.withDefaultKit({ verbs: ['go_to', 'wait', 'emote', 'say'] })
		.withContext((id) => ({ id }))
		.withKernels(({ id }) => ({ me: dummyEntity(id), others: ['Bram', 'Ann'].filter((o) => o !== id).map((o) => dummyEntity(o)), items: [] }))
		.withVerbs((v) => v.addStock())
		.withWorld({
			find: (id) => (at.has(id) ? id : undefined),
			getDescription: (character, target) => target,
			useItem: () => ({ ok: true }),
			geometry: { axes: PAGE_AXES, getPose: (id) => ({ point: at.get(id)! }) },
			routes: {
				getNeighbors: ([x, y]) => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => [Math.round(x!) + dx!, Math.round(y!) + dy!]),
				steerToward: (id, point) => {
					at.set(id, point);
					return true;
				},
				stop: () => undefined,
			},
			transfers: { transfer: () => () => undefined },
		})
		.withSight({ look: ({ id }) => ({ self: { id, point: at.get(id)! }, objects: ['Bram', 'Ann'].filter((o) => o !== id).map((o) => ({ id: o, point: at.get(o)!, tags: ['character'] })) }) })
		.withEmotes({
			emotes: { ...emotesOf(told, getSpot), ...emotes?.(told) },
			stop: (character, part) => told.push(`${character.id} no ${part}`),
			...options,
		})
		.addCharacter('Bram');
	if (pick) {
		director.addFake({ name: 'fast', pick });
	}
	director.addCharacter('Ann', pick ? { systemOne: 'fast' } : {});
	await director.connect();
	if (saved) {
		director.load(saved);
	}
	const tick = async (seconds:number):Promise<void> => {
		for (let t = 0; t < seconds; t += 0.25) {
			director.tick(0.25);
			await new Promise((resolve) => setImmediate(resolve));
		}
	};
	const run = (id:string, arc:string):{ result?:ArcResult } => {
		const out:{ result?:ArcResult } = {};
		const character = director.character(id)!;
		const steps:Arc = parseArc(arc, character.activeVerbs());
		void character.enact(steps).then((result) => {
			out.result = result;
		});
		return out;
	};
	return { director, told, at, run, tick };
}

/** What `id` is seen doing, in the names `name` gives. */
function doing(director:ArcDirector<Ctx, string>, id:string, name:(id:string)=>string = (of) => of):readonly string[] {
	return director.getEmotes()!.doing(id, name);
}

const reason = (result:ArcResult | undefined):string => showNamingText(result?.reason ?? '');

describe('EmotesFeature', () => {
	it('makes a move as long as the host says, then ends it', async () => {
		const { director, told, run, tick } = await staged();
		const nod = run('Bram', 'emote(nod)');
		await tick(1);
		assert.equal('result' in nod, false, 'not over yet');
		assert.deepEqual(doing(director, 'Bram'), ['nodding']);
		await tick(4);
		assert.equal(nod.result?.status, 'ok');
		assert.deepEqual(told, ['Bram nod', 'Bram no head']);
		director.dispose();
	});

	it('keeps a pose after its step, one on each part, until another takes its part or it ends them', async () => {
		const { director, told, at, run, tick } = await staged({ getSpot: () => ({ point: [9, 0], facing: [-1, 0] }) });
		const lean = run('Bram', 'emote(lean, Wall) ; emote(cross_arms)');
		await tick(2);
		assert.equal(lean.result?.status, 'ok');
		assert.deepEqual(at.get('Bram'), [9, 0], 'it went to the spot');
		assert.deepEqual(doing(director, 'Bram'), ['leaning against Wall', 'arms crossed']);
		run('Bram', 'emote(wave)');
		await tick(1);
		assert.deepEqual(doing(director, 'Bram'), ['leaning against Wall', 'waving'], 'the wave took the arms only');
		await tick(4);
		assert.deepEqual(doing(director, 'Bram'), ['leaning against Wall']);
		run('Bram', 'emote(none)');
		await tick(1);
		assert.deepEqual(doing(director, 'Bram'), []);
		assert.equal(told.at(-1), 'Bram no body');
		director.dispose();
	});

	it('runs a gesture beside a program, and takes the body for a pose of all of it or one it walks to', async () => {
		const { director } = await staged();
		const bram = director.character('Bram')!;
		const free = (arc:string):boolean => bram.takesNoBody(parseArc(arc, bram.activeVerbs()));
		assert.equal(free('emote(nod)'), true);
		assert.equal(free('emote(point, Ann)'), true);
		assert.equal(free('emote(none)'), true);
		assert.equal(free('emote(bow, Ann)'), false);
		assert.equal(free('emote(lean)'), false);
		assert.equal(free('emote(handshake, Ann)'), false);
		director.dispose();
	});

	it('reads an action written as a verb, and names every action in the help and the schema', async () => {
		const { director } = await staged();
		const verbs = director.character('Bram')!.activeVerbs();
		assert.deepEqual(parseArc('bow(Ann)', verbs), parseArc('emote(bow, Ann)', verbs));
		assert.deepEqual(verbs.get('emote')!.args.action!.names, [...Object.keys(emotesOf([])), 'none']);
		director.dispose();
	});

	it('refuses a name that is a tone of say: neither would be a shorthand', async () => {
		await assert.rejects(staged({ emotes: (told) => ({ laugh: { seen: 'laughing', play: plays(told).move } }) }), /'laugh' is a as of say|'laugh' is a/);
	});

	it('shakes hands once both do it, at the same moment', async () => {
		const { director, told, at, run, tick } = await staged();
		const bram = run('Bram', 'emote(handshake, Ann)');
		await tick(2);
		assert.equal(at.get('Bram')![1]! >= 4, true, 'he walked up to her');
		assert.deepEqual(doing(director, 'Bram'), ['holding out a hand to Ann']);
		const ann = run('Ann', 'emote(handshake, Bram)');
		await tick(1);
		assert.deepEqual(told.slice(-2).sort(), ['Ann handshake', 'Bram handshake']);
		assert.deepEqual(doing(director, 'Bram'), ['shaking hands with Ann']);
		await tick(5);
		assert.deepEqual([bram.result?.status, ann.result?.status], ['ok', 'ok']);
		assert.deepEqual(doing(director, 'Ann'), []);
		director.dispose();
	});

	it('does what takes no target alone, though a target is written for it', async () => {
		const { director, run, tick } = await staged();
		const nod = run('Bram', 'emote(nod, Wall)');
		await tick(1);
		assert.deepEqual(doing(director, 'Bram'), ['nodding']);
		await tick(4);
		assert.equal(nod.result?.status, 'ok');
		director.dispose();
	});

	it('has the partner answer with an emote of its own, each told what the other chose', async () => {
		const seen:string[] = [];
		const half = (seenTo:string, answer:string):EmoteDef<Ctx> => ({
			kind: EmoteKind.With, seenTo, invites: 'reaching for {target}', answer, args: { how: ['gently', 'high'] },
			play: ({ character, action, partnerArgs }, { how }) => {
				seen.push([character.id, action, how ?? '-', partnerArgs?.how ?? '-'].join(' '));
				return 2;
			},
		});
		const { director, run, tick } = await staged({ emotes: () => ({ lift: half('lifting {target}', 'be_lifted'), be_lifted: half('lifted by {target}', 'lift') }) });
		run('Bram', 'emote(lift, Ann, how=high)');
		await tick(2);
		assert.deepEqual([doing(director, 'Bram'), seen], [['reaching for Ann'], []]);
		run('Ann', 'emote(be_lifted, Bram, how=gently)');
		await tick(0.5);
		assert.deepEqual([doing(director, 'Bram'), doing(director, 'Ann')], [['lifting Ann'], ['lifted by Bram']]);
		assert.deepEqual(seen.sort(), ['Ann be_lifted gently high', 'Bram lift high gently']);
		director.dispose();
		await assert.rejects(staged({ emotes: () => ({ lift: half('lifting {target}', 'nod') }) }), /'lift' is answered by 'nod', which is no emote done with another/);
	});

	it('gives up on a hand nobody takes, and has one join who joins unasked', async () => {
		const left = await staged();
		const alone = left.run('Bram', 'emote(handshake, Ann)');
		await left.tick(12);
		assert.deepEqual([alone.result?.status, reason(alone.result)], ['failed', 'Ann did not join']);
		assert.deepEqual(doing(left.director, 'Bram'), []);
		left.director.dispose();

		const extra = await staged({ canJoinUnasked: () => true });
		const both = extra.run('Bram', 'emote(handshake, Ann)');
		await extra.tick(2);
		assert.deepEqual(extra.told, ['Bram handshake', 'Ann handshake']);
		await extra.tick(4);
		assert.equal(both.result?.status, 'ok');
		extra.director.dispose();
	});

	it('tells why not: no target, no such target, nowhere to do it, what the game\'s rules forbid', async () => {
		const { director, told, run, tick } = await staged({ getSpot: () => undefined });
		director.withRequirements([{ verb: 'emote', action: 'handshake', target: 'Ann', condition: 'false', reason: 'a bee has no hand to shake' }]);
		const reasons:string[] = [];
		for (const arc of ['emote(point)', 'emote(point, Nobody)', 'emote(lean)', 'emote(lean, Wall)', 'emote(handshake, Ann)']) {
			const out = run('Bram', arc);
			await tick(1);
			reasons.push(reason(out.result));
		}
		assert.deepEqual(reasons, ['point needs a target', 'no such thing Nobody', 'nowhere near to do that', 'nowhere to do that by Wall', 'a bee has no hand to shake']);
		const wave = run('Bram', 'emote(wave, Ann)');
		await tick(5);
		assert.equal(wave.result?.status, 'ok', 'it may wave at her still');
		assert.deepEqual(told, ['Bram wave', 'Bram no arms']);
		director.dispose();
	});

	it('fails toward one out of its sight, and shows nothing', async () => {
		const { director, told, run, tick } = await staged();
		const unseen = run('Bram', 'emote(wave, Wall)');
		const seen = run('Ann', 'emote(wave, Bram)');
		await tick(1);
		assert.deepEqual([unseen.result?.status, reason(unseen.result)], ['failed', 'Wall is out of sight']);
		assert.deepEqual(told, ['Ann wave']);
		assert.equal(seen.result, undefined, 'not over yet');
		director.dispose();
	});

	it('walks up to whom it pats when farther, and not when near; a lone reaction shows at once, aimed back, and sets off none in turn', async () => {
		const { director, told, at, run, tick } = await staged({ emotes: (log) => ({
			pat: { kind: EmoteKind.Toward, seenTo: 'patting {target}\'s head', reach: 1.5, reactions: ['look_up'], play: plays(log).move },
			look_up: { kind: EmoteKind.Toward, seen: 'looking up', seenTo: 'looking up at {target}', part: 'head', reactions: ['nod'], play: plays(log).move },
		}) });
		const pat = run('Bram', 'emote(pat, Ann)');
		await tick(3);
		assert.deepEqual(told.slice(0, 2), ['Bram pat', 'Ann look_up']);
		assert.ok(Math.hypot(at.get('Bram')![0]!, at.get('Bram')![1]! - 5) <= 1.5 + 1e-6, 'it walked up to her');
		assert.deepEqual([doing(director, 'Bram'), doing(director, 'Ann')], [['patting Ann\'s head'], ['looking up at Bram']]);
		await tick(6);
		assert.equal(pat.result?.status, 'ok');
		assert.ok(!told.includes('Bram nod'));
		const there = [...at.get('Bram')!];
		run('Bram', 'emote(pat, Ann)');
		await tick(1);
		assert.deepEqual([...at.get('Bram')!], there, 'near already');
		const none = run('Bram', 'emote(pat)');
		await tick(1);
		assert.equal(reason(none.result), 'pat needs a target');
		director.dispose();
	});

	it('has the target\'s System One pick of several reactions, told who does what; with none, one at random', async () => {
		const asked:{ goal:string; criteria:{ [criterion:string]:string } }[] = [];
		const greet = (log:string[]):{ [emote:string]:EmoteDef<Ctx> } => ({ wave: { kind: EmoteKind.Toward, seen: 'waving', seenTo: 'waving to {target}', reactions: ['nod', 'bow', 'none'], play: plays(log).move } });
		const decided = await staged({ emotes: greet, pick: async (state, goal, criteria) => {
			asked.push({ goal, criteria });
			return 'bow';
		} });
		decided.run('Bram', 'emote(wave, Ann)');
		await decided.tick(1);
		assert.deepEqual(decided.told.slice(0, 2), ['Bram wave', 'Ann bow']);
		assert.deepEqual(asked, [{ goal: 'Bram is waving to Ann. How do you react?', criteria: { nod: 'nodding', bow: 'bowing to Bram', none: 'you show nothing' } }]);
		decided.director.dispose();

		const random = await staged({ emotes: greet });
		random.run('Bram', 'emote(wave, Ann)');
		await random.tick(1);
		assert.ok(random.told.length === 1 || ['Ann nod', 'Ann bow'].includes(random.told[1]!), random.told.join());
		random.director.dispose();
	});

	it('hands play the args a model chose that are the emote\'s own, leaves out another\'s, and refuses a word it does not take', async () => {
		const { director, told, run, tick } = await staged({ emotes: (log) => ({
			clap: { seen: 'clapping', args: { duration: ['short', 'long'] }, play: (call, args) => {
				plays(log).move(call, args);
				return args.duration === 'long' ? 8 : 2;
			} },
			dance: { seen: 'dancing', part: 'body', args: { duration: ['long', 'endless'] }, play: plays(log).pose },
		}) });
		const clap = run('Bram', 'emote(clap, duration=long)');
		await tick(5);
		assert.equal('result' in clap, false, 'not over yet');
		await tick(5);
		assert.equal(clap.result?.status, 'ok');
		const nod = run('Bram', 'emote(nod, duration=long)');
		await tick(5);
		assert.equal(nod.result?.status, 'ok');
		const wrong = run('Bram', 'emote(clap, duration=endless)');
		await tick(1);
		assert.equal(reason(wrong.result), 'clap: duration is one of short, long; endless is not');
		assert.deepEqual(told.filter((line) => !line.includes(' no ')), ['Bram clap long', 'Bram nod']);
		assert.deepEqual(director.verbs.get('emote')!.args.duration, { kind: 'string?', names: ['short', 'long', 'endless'] });
		director.dispose();
	});

	it('wakes the one it is for, who sees it, and is small news to others who do', async () => {
		const { director, at, run, tick } = await staged();
		director.addCharacter('Cy', { mind: {} }).addCharacter('Dee', { mind: {} });
		at.set('Cy', [0, 2]).set('Dee', [0, 3]);
		director.getSight()!.sees = () => true;
		const majors = (id:string):boolean[] => director.character(id)!.mind!.events().filter((event) => event.kind === 'Emote').map((event) => !!event.major);
		run('Bram', 'emote(wave, Cy)');
		await tick(0.25);
		assert.deepEqual([majors('Cy'), majors('Dee')], [[true], [false]]);
		director.dispose();
	});

	it('refuses a reaction that is no emote, and an arg two emotes take as different kinds', async () => {
		await assert.rejects(staged({ emotes: (told) => ({ pat: { kind: EmoteKind.Toward, seenTo: 'patting {target}', reactions: ['purr'], play: plays(told).move } }) }), /'purr' for a reaction, which is no emote/);
		await assert.rejects(staged({ emotes: (told) => ({ a: { seen: 'a', args: { how: ['soft'] }, play: plays(told).move }, b: { seen: 'b', args: { how: 'number' }, play: plays(told).move } }) }), /b's arg 'how' is a string in another emote/);
		await assert.rejects(staged({ emotes: (told) => ({ a: { seen: 'a', args: { target: ['soft'] }, play: plays(told).move } }) }), /a's arg 'target' is an arg of emote/);
	});

	it('ends a move cut short, and a pose the host ends', async () => {
		const { director, told, run, tick } = await staged();
		const bow = run('Bram', 'emote(bow, Ann)');
		await tick(1);
		director.abortArc('Bram');
		await tick(1);
		assert.equal(bow.result?.status, 'stopped');
		assert.deepEqual(told, ['Bram bow', 'Bram no body']);
		run('Bram', 'emote(cross_arms)');
		await tick(1);
		director.getEmotes()!.end('Bram', 'arms');
		assert.deepEqual(doing(director, 'Bram'), []);
		director.dispose();
	});

	it('finishes a step as its move is ended or replaced, not when its time would have run out', async () => {
		const { director, told, run, tick } = await staged();
		const bow = run('Bram', 'emote(bow, Ann)');
		await tick(1);
		director.getEmotes()!.end('Bram', 'body');
		await tick(0.5);
		assert.deepEqual([bow.result?.status, reason(bow.result)], ['ok', '']);
		assert.deepEqual(told, ['Bram bow', 'Bram no body']);
		const wave = run('Ann', 'emote(wave)');
		await tick(1);
		director.getEmotes()!.play('Ann', 'cross_arms');
		await tick(0.5);
		assert.equal(wave.result?.status, 'ok');
		assert.deepEqual(doing(director, 'Ann'), ['arms crossed'], 'the pose that took its place stays');
		const hand = run('Bram', 'emote(handshake, Ann)');
		await tick(2);
		director.getEmotes()!.end('Bram', 'arms');
		await tick(0.5);
		assert.equal(reason(hand.result), 'Ann did not join');
		director.dispose();
	});

	it('does it where go_to of its target ends with no spot picked, else where it stands, shown in a mind\'s own names', async () => {
		const { director, at, run, tick } = await staged();
		const here = run('Bram', 'emote(lean)');
		await tick(1);
		assert.deepEqual([here.result?.status, at.get('Bram')], ['ok', [0, 0]]);
		const lean = run('Bram', 'emote(lean, Wall)');
		await tick(3);
		assert.equal(lean.result?.status, 'ok');
		assert.ok(at.get('Bram')![0]! >= 8, 'it went to the Wall');
		assert.deepEqual(doing(director, 'Bram', (id) => (id === 'Wall' ? 'OldWall' : id)), ['leaning against OldWall']);
		director.dispose();
	});

	it('is shown by the characters a collective commands', async () => {
		const { director, tick } = await staged();
		director.addCollective('Hive', { mind: {}, characters: { Cy: { kit: { verbs: ['emote'] } }, Dee: { kit: { verbs: ['emote'] } } } });
		const hive = director.collective('Hive')!;
		hive.command([...hive.characters], parseArc('emote(cross_arms)', hive.characters[0]!.activeVerbs()));
		await tick(1);
		assert.deepEqual(['Cy', 'Dee'].map((id) => doing(director, id)), [['arms crossed'], ['arms crossed']]);
		director.dispose();
	});

	it('saves what is held and puts it back', async () => {
		const first = await staged();
		first.run('Bram', 'emote(cross_arms)');
		await first.tick(1);
		const saved = JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON;
		first.director.dispose();
		const second = await staged({}, saved);
		await second.tick(1);
		assert.deepEqual(second.told, ['Bram cross_arms resumed']);
		assert.deepEqual(doing(second.director, 'Bram'), ['arms crossed']);
		second.director.dispose();
	});
});
