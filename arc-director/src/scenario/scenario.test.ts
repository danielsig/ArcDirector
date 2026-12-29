import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { FakeProvider } from '../inference/fake.js';
import type { ChatRequest } from '../inference/provider.js';
import { ABILITIES, abilityHelp } from './combat.js';
import { loudnessFor } from '../perception/hearing.js';
import { SAY_TONES } from '../mind/talk.js';
import { parseArcText } from '../arc/arc-parse.js';
import { replySchema } from '../arc/schema.js';
import { validateArc } from '../arc/validate.js';
import { idleScenario, playScenario, type Scenario } from './play.js';
import type { SceneSpot } from './scene-world.js';
import { ArcFormat } from '../mind/mind-types.js';

/** A model on its own server, writing Arc text; it can see, so `see_map` is offered. `chat` answers each request. */
function model(chat:(req:ChatRequest)=>string):(director:ArcDirector<string>)=>unknown {
	return (director) => director
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.addFake({ chat: (req) => ({ content: chat(req), toolCalls: [] }), vision: true, models: { main: { id: 'fake' } } });
}

/** A model that writes `arcs` in turn, one a thought, the last again after; a request that is no thought gets `OK`. */
function scripted(arcs:string | string[]):(director:ArcDirector<string>)=>unknown {
	const list = [arcs].flat();
	let thoughts = 0;
	return model((req) => (req.thread ? list[Math.min(thoughts++, list.length - 1)] : 'OK'));
}

/** Whether `s` reached its goal when its arcs are `arcs`, one a thought. */
async function reached(s:Scenario, arcs:string | string[]):Promise<boolean> {
	return (await playScenario(s, scripted(arcs))).done;
}

describe('scene play', () => {
	it('fights as often commanded as on its own, the commander too, and gives way to a reaction', async () => {
		const others:Scenario['others'] = { Dummy: { away: 5, side: 'ahead', hp: [1000, 1000] } };
		const squad:Scenario = {
			me: { id: 'Cap', as: 'Rifleman' }, squad: { Kell: { away: 1, side: 'left', as: 'Rifleman' } }, others,
			goal: 'g', thoughts: 1, seconds: 10, done: () => false,
		};
		/** How much `arc` took off the Dummy. */
		const dealt = async (arc:string):Promise<number> => (await playScenario(squad, scripted(arc), { judge: (w) => 1000 - w.hp('Dummy')! })).judged;
		const idle = await dealt('remember(content=Ready)');
		assert.equal(idle, 40, 'the commander and its unit each strike back every second on their own');
		assert.equal(await dealt('command(who=units, arc=fire(target=Dummy)) ; fire(target=Dummy)'), idle, 'commanded, as often');
		const fled = await reached(
			{ me: { id: 'Ash', as: 'Archer' }, others, things: { Keep: { away: 10, side: 'behind' } }, goal: 'g', thoughts: 1, seconds: 20, done: (w) => w.near('Ash', 'Keep') },
			// A reaction runs to its end, and then the program goes on: this one stays at the Keep.
			'when(watch=isHurt(Dummy), arc=go_to(Keep) && wait(seconds=30)) ; shoot(target=Dummy)',
		);
		assert.ok(fled, 'the reaction stops the shooting');
	});

	it('spreads a squad apart when told to', async () => {
		const bunched:Scenario = {
			me: { id: 'Cap', as: 'Knight' }, goal: 'g', thoughts: 1, seconds: 8,
			squad: Object.fromEntries(['A', 'B', 'C'].map((id) => [id, { away: 3, side: 'ahead', as: 'Blade', tags: ['Sword'] }])),
			done: () => false,
		};
		const { judged: at } = await playScenario(bunched, scripted('command(who=units.filter("Sword"), arc=spread(paces=4))'), {
			judge: (w) => ['A', 'B', 'C'].map((id) => w.getPose(id)!.point),
		});
		const apart = Math.min(...at.flatMap((a, i) => at.slice(i + 1).map((b) => Math.hypot(a[0] - b[0], a[1] - b[1]))));
		assert.ok(apart >= 3, `closest two ${apart.toFixed(1)} paces apart: ${JSON.stringify(at)}`);
	});

	it('places anyone anywhere, and its foes march on a goal or guard a post', async () => {
		const field:Scenario = {
			me: { id: 'Cap', as: 'Knight' }, goal: 'g', thoughts: 1, thoughtEvery: 12, seconds: 12,
			things: { Keep: { away: 20, side: 'ahead', offset: [10, 0] } },
			others: {
				Raider: { away: 20, side: 'ahead', offset: [-10, 0], as: 'Raider', tactic: 'march', toward: 'Keep' },
				Warden: { away: 8, side: 'behind', as: 'Raider', tactic: 'guard', guard: 4 },
			},
			done: () => false,
		};
		const { judged: seen } = await playScenario(field, scripted('wait(seconds=1)'), {
			judge: (w) => Object.fromEntries(['Keep', 'Raider', 'Warden'].map((id) => [id, w.getPose(id)!.point])),
		});
		assert.deepEqual(seen.Keep, [10, -20], 'offset from its point ahead');
		assert.ok(Math.hypot(seen.Raider[0] - 10, seen.Raider[1] + 20) <= 2, `the Raider marched to the Keep: ${seen.Raider}`);
		assert.deepEqual(seen.Warden, [0, 8], 'no foe near its post: the Warden stays');
		const near:Scenario = { ...field, squad: { Bait: { away: 5, side: 'behind', as: 'Blade', tags: ['Sword'] } } };
		const { judged: hurt } = await playScenario(near, scripted('wait(seconds=1)'), { judge: (w) => 20 - (w.hp('Bait') ?? 0) });
		assert.ok(hurt > 0, 'one within its guard: the Warden goes for it');
	});

	it('with crowding, lets a column strike one at a time and a ring all at once', async () => {
		const column:Scenario = {
			me: { id: 'Cap', as: 'Knight' }, goal: 'g', thoughts: 1, seconds: 16,
			squad: Object.fromEntries(['A', 'B', 'C', 'D'].map((id, i) => [id, { away: 2 + i, side: 'ahead', as: 'Blade' }])),
			others: { Dummy: { away: 12, side: 'ahead', hp: [1000, 1000] } },
			done: () => false,
		};
		const dealt = async (s:Scenario, arc:string):Promise<number> => (await playScenario(s, scripted(arc), { judge: (w) => 1000 - w.hp('Dummy')! })).judged;
		const charge = 'command(who=units, arc=stab(target=Dummy))';
		const ring = 'command(who=units, arc=circle(around=Dummy, paces=1.5) && stab(target=Dummy))';
		const crowded = { ...column, crowding: 1.5 };
		const [line, round] = [await dealt(crowded, charge), await dealt(crowded, ring)];
		assert.ok(round >= 3 * line, `a ring dealt ${round}, a column ${line}`);
		assert.ok(await dealt(column, charge) >= 3 * line, 'no crowding, no waiting');
	});

	it('lands a combo\'s payoff harder on a foe the setup left under it', async () => {
		const s:Scenario = {
			me: { id: 'Cap', as: 'Knight' }, goal: 'g', thoughts: 1, seconds: 3,
			squad: { A: { away: 1, side: 'ahead', as: 'Harpooner' } },
			others: { Dummy: { away: 3, side: 'ahead', hp: [100, 100] } },
			done: () => false,
		};
		const dealt = async (spot:SceneSpot):Promise<number> => (await playScenario({ ...s, others: { Dummy: spot } }, scripted('command(who=units, arc=impale(target=Dummy))'), {
			judge: (w) => 100 - w.hp('Dummy')!,
		})).judged;
		assert.equal(await dealt({ away: 3, side: 'ahead', hp: [100, 100] }), 2);
		assert.equal(await dealt({ away: 3, side: 'ahead', hp: [100, 100], suffering: [{ status: 'root', seconds: 30 }] }), 16);
		assert.match(abilityHelp(ABILITIES.impale), /14 more on a rooted foe/);
	});

	it('wastes an aimed shot whose target has fallen before it lands', async () => {
		const s:Scenario = {
			me: { id: 'Cap', as: 'Knight' }, goal: 'g', thoughts: 1, seconds: 6,
			squad: Object.fromEntries(['A', 'B'].map((id, i) => [id, { away: 1, side: i ? 'left' : 'right', as: 'Marksman' }])),
			// Out of aim at first, so neither fires on its own before its order.
			others: Object.fromEntries(['X', 'Y'].map((id, i) => [id, { away: 16, side: 'ahead', offset: [i * 2, 0], hp: [10, 10] }])),
			done: () => false,
		};
		const fallen = async (arc:string):Promise<string[]> => (await playScenario(s, scripted(arc), { judge: (w) => [...w.fallen] })).judged;
		assert.deepEqual(await fallen('command(who=units, arc=snipe(target=X))'), ['X'], 'both shots on X: one wasted');
		assert.deepEqual((await fallen('command(who=A, arc=snipe(target=X)) ; command(who=B, arc=snipe(target=Y))')).sort(), ['X', 'Y']);
	});

	it('plays an RTS scene with no cap on units, and idles one to its end', async () => {
		const s:Scenario = {
			me: { id: 'Cap', as: 'Knight' }, goal: 'g', thoughts: 1, seconds: 4, rts: {},
			squad: { A: { away: 2, side: 'left', as: 'Blade', tags: ['Sword'] } },
			done: () => false,
		};
		assert.equal(await reached(s, 'wait(seconds=1)'), false);
		assert.equal((await idleScenario(s, (w) => w.time)).at(-1), 4);
	});

	it('lets its squad run the verbs it says they may', async () => {
		const marked:string[] = [];
		const s:Scenario = {
			me: { id: 'Cap', as: 'Knight' }, goal: 'g', thoughts: 1, seconds: 4,
			squad: { A: { away: 2, side: 'left', as: 'Blade', tags: ['Sword'] } },
			verbs: { mark: { units: true, help: 'marks where you stand', run: (w, { who }) => (marked.push(who), 'marked') } },
			done: () => false,
		};
		await playScenario(s, scripted('command(who=units.filter("Sword"), arc=mark())'));
		assert.deepEqual(marked, ['A']);
	});

	it('paces its thoughts as a game does when told to, and plays on to the end after the last', async () => {
		const quick:Scenario = { me: { id: 'Ash', as: 'Archer' }, goal: 'g', thoughts: 2, seconds: 30, done: (w) => w.time >= 15 };
		assert.equal(await reached(quick, 'wait(seconds=1)'), false, 'unpaced, two quick thinks and it is over');
		assert.equal(await reached({ ...quick, thoughtEvery: 10 }, 'wait(seconds=1)'), true, 'paced, the scene is still going at 15 s');
	});

	it('lets the verbs a scenario adds wait to end, and hurt by their own rules', async () => {
		let release:((text:string)=>void) | undefined;
		const s:Scenario = {
			me: { id: 'Ash' }, goal: 'g', thoughts: 1, seconds: 6,
			others: { Dummy: { away: 3, side: 'ahead', hp: [20, 20] } },
			verbs: {
				hex: {
					args: { target: 'id' },
					run: (w, { args }) => new Promise((done) => {
						release = (text) => {
							release = undefined;
							w.hurt(String(args.target), 15);
							w.suffer(String(args.target), { status: 'root', seconds: 30 });
							done(text);
						};
					}),
				},
			},
			act: (w) => (w.time >= 2 ? release?.('the hex lands') : undefined),
			done: () => false,
		};
		const end = await playScenario(s, scripted('hex(target=Dummy) && say(text=Done.)'), { judge: (w) => ({ hp: w.hp('Dummy'), said: w.said.map((l) => l.text), time: w.time }) });
		assert.equal(end.judged.hp, 5, 'hurt by its own rules');
		assert.deepEqual(end.judged.said, ['Done.'], 'the next step ran once the verb ended');
	});

	it('hears a sound made near it in its next thought, and knows how far its own verbs carry', async () => {
		const prompts:string[] = [];
		let made = false;
		const s:Scenario = {
			me: { id: 'Ash' }, goal: 'g', thoughts: 2, thoughtEvery: 3, seconds: 6,
			others: { Foe: { away: 3, side: 'behind', hp: [20, 20] } },
			verbs: { reload: { help: 'refills your gun', run: () => 'reloaded' } },
			noise: { reload: { name: 'reloading', loudness: loudnessFor(12) } },
			act: (w, director) => {
				if (w.time >= 1 && !made) {
					made = true;
					director.getHearing()!.emit(w.getPose('Foe')!.point, { name: 'footsteps', loudness: 0.8 });
				}
			},
			done: () => false,
		};
		await playScenario(s, model((req) => {
			if (req.thread) {
				prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' '));
			}
			return req.thread ? 'wait(seconds=1)' : 'OK';
		}));
		assert.match(prompts[0], /reload — refills your gun; heard as reloading up to 12 paces/);
		assert.doesNotMatch(prompts[0], /You hear/);
		assert.match(prompts[1], /You hear footsteps LOUDLY 3 paces behind you!/);
	});

	it('tells a sound that goes on again only as it grows louder, one line for it: a fire catching', async () => {
		const prompts:string[] = [];
		const s:Scenario = {
			me: { id: 'Ash' }, goal: 'g', thoughts: 2, thoughtEvery: 5, seconds: 6,
			noise: {},
			act: (w, director) => {
				// A fire 2 paces behind catches, louder each second; the game keeps the sound going by making it again.
				const at = w.getPose('Ash')!.point;
				director.getHearing()!.emit([at[0], at[1] + 2], { name: 'crackling', loudness: Math.min(1, 0.2 + w.time * 0.2), seconds: 1 });
			},
			done: () => false,
		};
		await playScenario(s, model((req) => {
			if (req.thread) {
				prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' '));
			}
			return req.thread ? 'wait(seconds=1)' : 'OK';
		}));
		const heard = prompts[1].match(/You hear crackling[^.!]*[.!]/g) ?? [];
		assert.deepEqual(heard.length, 1, `one line for it: ${heard.join(' | ')}`);
		assert.match(heard[0], /LOUDLY/, 'the latest, loudest');
	});

	it('tells a quiet sound going on as the mind starts thinking within earshot, though it was out of earshot when made', async () => {
		const prompts:string[] = [];
		const s:Scenario = {
			me: { id: 'Ash' }, goal: 'g', thoughts: 2, seconds: 30,
			things: { Rock: { away: 20, side: 'ahead' } },
			noise: {},
			act: (w, director) => {
				if (w.time >= 0.5 && w.time < 0.6) {
					director.getHearing()!.emit(w.getPose('Rock')!.point, { name: 'humming', loudness: 0.002, seconds: 60 });
				}
			},
			done: () => false,
		};
		let thoughts = 0;
		await playScenario(s, model((req) => {
			if (!req.thread) {
				return 'OK';
			}
			prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' '));
			return thoughts++ === 0 ? 'go_to(Rock)' : 'wait(seconds=1)';
		}));
		assert.doesNotMatch(prompts[0], /humming/);
		assert.match(prompts[1], /You hear humming [^!]*\./, 'heard, and not loud');
	});

	it('drowns a quiet sound under a loud one going on, and tells it in silence', async () => {
		const heardTwig = async (forge:boolean):Promise<boolean> => {
			const prompts:string[] = [];
			let lit = false;
			let snapped = false;
			const s:Scenario = {
				me: { id: 'Ash' }, goal: 'g', thoughts: 2, thoughtEvery: 3, seconds: 6,
				noise: {},
				act: (w, director) => {
					const at = w.getPose('Ash')!.point;
					if (forge && !lit) {
						lit = true;
						director.getHearing()!.emit([at[0] + 2, at[1]], { name: 'hammering', loudness: 1, seconds: 30 });
					}
					if (w.time >= 1 && !snapped) {
						snapped = true;
						director.getHearing()!.emit([at[0], at[1] + 6], { name: 'a twig snapping', loudness: 0.05 });
					}
				},
				done: () => false,
			};
			await playScenario(s, model((req) => {
				if (req.thread) {
					prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' '));
				}
				return req.thread ? 'wait(seconds=1)' : 'OK';
			}));
			return /a twig snapping/.test(prompts[1]);
		};
		assert.equal(await heardTwig(false), true, 'heard in silence');
		assert.equal(await heardTwig(true), false, 'drowned by the hammering');
	});

	it('measures a line by its voice: words near, muffled farther, a whisper short, a shout far', async () => {
		const heard:{ [name:string]:string | undefined } = {};
		const s:Scenario = {
			me: { id: 'Ash' }, goal: 'g', thoughts: 1, seconds: 1,
			others: { Near: { away: 3, side: 'ahead' }, Mid: { away: 12, side: 'left' }, Far: { away: 24, side: 'behind' } },
			noise: {},
			act: (w, director) => {
				const hearing = director.getHearing()!;
				for (const who of ['Near', 'Mid', 'Far']) {
					heard[who] = hearing.speech(who, 'Ash');
					heard[`${who} whispers`] = hearing.speech(who, 'Ash', SAY_TONES.whisper);
					heard[`${who} shouts`] = hearing.speech(who, 'Ash', SAY_TONES.shout);
				}
			},
			done: () => false,
		};
		await playScenario(s, scripted('wait(seconds=1)'));
		assert.deepEqual(heard, {
			'Near': 'words', 'Near whispers': 'muffled', 'Near shouts': 'words',
			'Mid': 'muffled', 'Mid whispers': undefined, 'Mid shouts': 'words',
			'Far': undefined, 'Far whispers': undefined, 'Far shouts': 'muffled',
		});
	});

	it('takes a tone the game added: say(as) allows it, and hearing carries its words and its sound', async () => {
		const prompts:string[] = [];
		const sounds:string[] = [];
		const seen:{ [name:string]:unknown } = {};
		const s:Scenario = {
			me: { id: 'Ash' }, goal: 'g', thoughts: 1, thoughtEvery: 2, seconds: 3,
			others: { Wolf: { away: 10, side: 'ahead' } },
			noise: {},
			onSound: (w, from, sound) => sounds.push(sound.name),
			act: (w, director) => {
				const talk = director.getTalk()!;
				if (w.time >= 1 && !('growl' in seen)) {
					seen.plain = talk.clear('Wolf', 'Ash');
					seen.growl = talk.clear('Wolf', 'Ash', 'growl');
					seen.valid = validateArc(parseArcText('say(text="Back off", as=growl)', director.verbs), director.verbs) === undefined;
					seen.schema = JSON.stringify(replySchema(director.verbs)).includes('"growl"');
					talk.say('Wolf', 'Leave my den.', 'Ash', w.time, 'growl');
				}
			},
			done: () => false,
		};
		await playScenario(s, (director) => {
			director.withTalk({ inRange: () => false, others: () => [], tones: { growl: { says: 'growls', words: 0.6, sound: { name: 'growling', loudness: 0.5 } } } });
			return model((req) => {
				if (req.thread) {
					prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' '));
				}
				return req.thread ? 'wait(seconds=1)' : 'OK';
			})(director);
		});
		assert.deepEqual(seen, { plain: false, growl: true, valid: true, schema: true });
		assert.match(prompts[0], /as one of whisper\/sing\/laugh\/sob\/sigh\/scream\/shout\/growl/);
		assert.ok(sounds.includes('growling'));
	});

	it('shows what each one in sight is doing: a squad mate the verb it runs, a foe fighting on its own what it uses', async () => {
		const prompts:string[] = [];
		const s:Scenario = {
			me: { id: 'Cap' }, goal: 'g', thoughts: 2, seconds: 25,
			squad: { Kell: { away: 1, side: 'left', as: 'Rifleman', hp: [100, 100] } },
			others: { Raider: { away: 6, side: 'ahead', as: 'Archer', hp: [100, 100], tactic: 'hold' } },
			done: () => false,
		};
		let thoughts = 0;
		await playScenario(s, model((req) => {
			if (!req.thread) {
				return 'OK';
			}
			prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' '));
			return thoughts++ === 0 ? 'command(who=units, arc=fire(target=Raider))' : 'wait(seconds=1)';
		}));
		assert.match(prompts[1], /Kell \([^)]*firing\)/);
		assert.match(prompts[1], /Raider \([^)]*shooting\)/);
	});

	it('shows whose each owned thing is, and gives one by its owner changing', async () => {
		const prompts:string[] = [];
		const s:Scenario = {
			me: { id: 'Ann' }, goal: 'g', thoughts: 1, seconds: 3,
			others: { Mira: { away: 8, side: 'ahead' } },
			things: { Cottage: { away: 6, side: 'left', owner: 'Ann' }, Cart: { away: 4, side: 'right', owner: 'Mira' } },
			done: (w) => w.getOwner('Cottage') === 'Mira',
		};
		const { done } = await playScenario(s, model((req) => {
			prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' '));
			return req.thread ? 'give(item=Cottage, to=Mira)' : 'OK';
		}));
		assert.match(prompts[0], /Cottage \([^)]*yours/);
		assert.match(prompts[0], /Cart \([^)]*Mira's/);
		assert.ok(done, 'Mira owns the Cottage');
	});

	it('tells no mind of a sound whose maker it sees: sight says it already', async () => {
		const prompts:string[] = [];
		const s:Scenario = {
			me: { id: 'Ash' }, goal: 'g', thoughts: 2, thoughtEvery: 3, seconds: 6,
			others: { Foe: { away: 3, side: 'behind', hp: [20, 20] } },
			noise: {},
			act: (w, director) => {
				if (w.time >= 1 && w.time < 1.5) {
					director.getHearing()!.emit('Foe', { name: 'footsteps', loudness: 0.8 });
					director.getHearing()!.emit(w.getPose('Foe')!.point.map((v) => v + 2), { name: 'a twig snapping', loudness: 0.8 });
				}
			},
			done: () => false,
		};
		await playScenario(s, model((req) => {
			if (req.thread) {
				prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' '));
			}
			return req.thread ? 'wait(seconds=1)' : 'OK';
		}));
		assert.doesNotMatch(prompts[1], /You hear footsteps/, 'Foe is in sight');
		assert.match(prompts[1], /You hear a twig snapping/, 'nothing seen made it');
	});

	it('lets a reaction set up ahead fire on a sound heard since the last thought', async () => {
		let made = false;
		const s:Scenario = {
			me: { id: 'Ash' }, goal: 'g', thoughts: 1, seconds: 5,
			others: { Foe: { away: 4, side: 'behind', hp: [20, 20] } },
			things: { Rock: { away: 3, side: 'left' } },
			noise: {},
			act: (w, director) => {
				if (w.time >= 1 && !made) {
					made = true;
					director.getHearing()!.emit(w.getPose('Foe')!.point, { name: 'footsteps', loudness: 0.8 });
				}
			},
			done: () => false,
		};
		// An event stays in `events` until the mind thinks again, so the reaction is one that may run more than once.
		const hid = (await playScenario(s, scripted('when(watch=some(events.filter("sound")), arc=go_to(Rock)) ; wait(seconds=4)'), { judge: (w) => w.near('Ash', 'Rock') })).judged;
		assert.equal(hid, true);
		const still = (await playScenario({ ...s, act: () => undefined }, scripted('when(watch=some(events.filter("sound")), arc=go_to(Rock)) ; wait(seconds=4)'), { judge: (w) => w.near('Ash', 'Rock') })).judged;
		assert.equal(still, false, 'no sound, no reaction');
	});

	it('lets its rules change what a blow deals', async () => {
		const s:Scenario = {
			me: { id: 'Ash', as: 'Archer' }, goal: 'g', thoughts: 1, seconds: 3,
			others: { Dummy: { away: 5, side: 'ahead', hp: [100, 100] } },
			damage: (w, by, target, d) => d * 2,
			done: () => false,
		};
		const left = (await playScenario(s, scripted('shoot(target=Dummy)'), { judge: (w2) => w2.hp('Dummy') })).judged;
		assert.equal(100 - left!, 20, 'two shots of 5, doubled');
	});

	it('lets a squad of two count four foes in a watch: its lists hold more than its own members', async () => {
		const s:Scenario = {
			me: { id: 'Cap' }, goal: 'g', thoughts: 1, seconds: 3,
			squad: { A: { away: 1, side: 'left', as: 'Blade' } },
			others: Object.fromEntries(['F1', 'F2', 'F3', 'F4'].map((id, i) => [id, { away: 12 + i, side: 'ahead' as const, hp: [20, 20] as [number, number] }])),
			things: { Rock: { away: 2, side: 'behind' } },
			done: () => false,
		};
		const hid = (await playScenario(s, scripted('when(watch=count(others.filter(u => u.foe)) >= 4, arc=go_to(Rock)) ; wait(seconds=3)'), { judge: (w) => w.near('Cap', 'Rock') })).judged;
		assert.equal(hid, true);
	});

	it('cuts a verb that ends later short for a reaction, aborting its work, and runs it again from the start after', async () => {
		let canceled = 0;
		let hit = false;
		const kneels:{ until:number; done:(text:string)=>void }[] = [];
		const s:Scenario = {
			me: { id: 'Ash', hp: [10, 10] }, goal: 'g', thoughts: 1, seconds: 12,
			things: { Flag: { away: 3, side: 'left' } },
			verbs: {
				kneel: {
					help: 'kneel for 3 seconds',
					run: (w, { signal }) => new Promise((done) => {
						const kneel = { until: w.time + 3, done };
						kneels.push(kneel);
						signal.addEventListener('abort', () => {
							canceled += 1;
							kneels.splice(kneels.indexOf(kneel), 1);
						});
					}),
				},
				patch: { help: 'heals you', run: (w, { who }) => (w.mend(who, 10), 'patched') },
			},
			act: (w) => {
				if (w.time >= 1 && !hit) {
					hit = true;
					w.hurt('Ash', 2);
				}
				for (const kneel of kneels.filter((k) => w.time >= k.until)) {
					kneels.splice(kneels.indexOf(kneel), 1);
					kneel.done('knelt');
				}
			},
			done: (w) => w.near('Ash', 'Flag'),
		};
		const end = await playScenario(s, scripted('when(watch=isHurt(me), arc=patch()) ; kneel() && go_to(Flag)'));
		assert.equal(canceled, 1, 'the hit cut the kneel short, and its work stopped');
		assert.equal(end.done, true, 'knelt again in full, then went on');
		assert.ok(end.at >= 4, `the second kneel took its whole 3 s (${end.at})`);
	});

	it('tells the fallen apart from the gone: off the roster and out of units, and a walk to one ends "has fallen"', async () => {
		const prompts:string[] = [];
		let struck = false;
		const s:Scenario = {
			me: { id: 'Cap' }, goal: 'g', thoughts: 2, seconds: 20,
			squad: { A: { away: 1, side: 'left', as: 'Blade' }, B: { away: 1, side: 'right', as: 'Blade' } },
			others: { Foe: { away: 12, side: 'ahead', hp: [20, 20] } },
			act: (w) => {
				if (w.time >= 1 && !struck) {
					struck = true;
					w.hurt('B', 100);
					w.hurt('Foe', 100);
				}
			},
			done: () => false,
		};
		let thoughts = 0;
		const { judged: listed } = await playScenario(s, model((req) => {
			if (!req.thread) {
				return 'OK';
			}
			// What it is told this thought: its whole prompt, or the newest turn of a follow-up.
			prompts.push(req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).slice(req.messages.length > 2 ? -1 : 0).join(' '));
			return thoughts++ === 0 ? 'go_to(Foe)' : 'command(who=units, arc=say(text=Here.))';
		}), { judge: (w) => w.hasFallen('B') });
		assert.equal(listed, true);
		assert.match(prompts[0], /^\| B \|/m, 'standing at first');
		assert.match(prompts[0], /^\| A \| Blade \| \d+\/\d+ \|/m, 'with its health');
		assert.match(prompts[0], /^\| A \|[^\n]*\| Foe 20\/20 hp \d+ paces \(out of reach\) \|/m, 'and who it sees, with theirs, out of its reach');
		assert.match(prompts[0], /a law reaches you too only with who=allUnits/, 'its commander is told how its own laws reach it');
		assert.doesNotMatch(prompts[1], /^\| B \|/m, 'off the roster once fallen');
		assert.match(prompts[1], /Fallen: B/);
		assert.match(prompts[1], /Foe has fallen/);
		assert.doesNotMatch(prompts[1], /is gone/);
	});
});
