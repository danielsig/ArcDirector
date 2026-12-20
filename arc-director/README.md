# ArcDirector

**NPCs that think, plan, and act in your browser game, powered by local LLMs.**

You bring the world: a Three.js scene, a Babylon level, an ECS, or a grid of tiles. ArcDirector brings the characters. They look around, remember what happened, talk to each other and to the player, form goals, and then *do things*: walk across the map, pick things up, hand them over, haggle at a stall, fight as a squad. You write no behavior trees and no dialogue scripts.

## How it works

### The NPC loop

1. **Perception:** ArcDirector describes your game scene in words for the local LLM.
2. **Planning:** The LLM replies with an `Arc`, a program for one or more NPCs to follow.
3. **Action:** ArcDirector runs the `Arc` to control the NPCs in your game.

### Features

- **Arcs:** LLMs script NPCs on the fly with complex programs.
- **Conditions:** `Arc`s support conditional behavior and loops.
- **Expressions:** LLMs can write powerful expressions to detect specific situations.
- **Personality:** NPCs behave according to their backstory, role, traits, goals and memories.
- **Perception:** Stringifiers compress your game world into a single paragraph for the LLM.
- **Map:** LLMs can look at a map of the game world (if the model has vision).
- **Inventory:** LLMs can see what the character is carrying.
- **Knowledge:** LLMs can recall what the game tells them about the world, alongside their own memories.
- **Memory:** Long-term memories form on the fly and can be recalled later.
- **Regions:** Places in the world that put a memory on the mind of whoever is in them, and tell the game who comes and goes.
- **Recovery:** The LLM recovers from failures by correcting its `Arc`s.
- **Feedback:** Relevant knowledge and memories are injected automatically, based on context.
- **Watches:** NPCs can use expressions as conditions that trigger thinking.
- **Laws:** NPCs can use `Laws` to react instantly to specific conditions.
- **Verbs:** `Arc`s are made of `Verb`s that run in sequence.
- **Kit:** Each NPC can be given a "Kit": the senses, verbs and tools it may use.
- **Stock verbs:** Each game has its own verbs, but ArcDirector has these built in:
  - Movement: `go_to`, `follow`, `flee`, `wander` (using built-in A* pathfinding).
  - Items: `use`, `pick_up`, `drop`, `give`, `examine`.
  - Mind: `say`, `wait`, `pass`, `remember`, `think`, `set_goal`, `drop_goal`, `finish_goal`, `set_identity`, `watch`, `unwatch`, `focus`, `unfocus`.
  - Arc: `if`, `law`, `unlaw`, `when`, `loop`.
  - System One: `choose` (see below).
  - Trade: `offer` (used for both buying and selling).
  - Holders: `enter`, `leave` (getting into and out of a seat, a bed, a cart or a cage).
  - Collective: `command`, `tag`, `untag`, `spread`, `circle`, `hold_line`.
  - RTS (`withRTS`): `gather`, `build`, `wall`, `bridge`, `repair`, `train`, `research`, `cancel`, `rally` for the economy; `attack`, `attack_move`, `hold`, `patrol`, `garrison`, `unload` for units; `tribute` between sides; `staff`, `haul` for cities, and their policies as dials a commander `tune`s; and standing reactions `keep_training`, `supply_ahead`, `share_workers`, `keep_distance`, `pull_back`, `spread_out`.
  - Stealing (`withStealing`): `steal`.
  - Emotes (`withEmotes`): `emote`, for every pose and gesture the game can show.
  - RPG (`withRPG`): `equip`, `unequip`, `sit`, `sleep`, `attack`, `block`, `heal`, `protect`, and the game's own attacks and spells.
  - MOBA (`withMOBA`): `attack`, `block`, `heal`, `protect`, and the heroes' own abilities.
- **Genres:** `withRTS`, `withRPG` and `withMOBA` start a game of that kind with its verbs (`build`, `equip`, `heal`, …).
- **System One:**
  - Works with the `choose` verb to make quick decisions.
  - Jev, or any local System One model, can make a decision in about 50 ms.
  - Skaldic Laya, ArcDirector's own decision model (0.45 GB), decides in well under a tenth of a second, even in the browser beside the main model: `addWllama({ models: { local: Skaldic.Laya } })`.
  - LLMs can stand in as System One at about 100–200 ms per decision.
  - LLMs can program NPCs to be controlled by System One models.

## Example `Arc`

An NPC is asked to fetch water from the "Well" with a "Bucket" and bring it to "Mira":

```arc
go_to("Bucket") &&
pick_up("Bucket") &&
go_to("Well") &&
use("Bucket", "Well") &&
go_to("House") &&
go_to("Mira") &&
say("Here's your water, Mira.", to="Mira")
```

The NPC then carries this out in your game. If something goes wrong, an error comes up, or the NPC gets stuck, it finds another way to get the job done.

## Why ArcDirector

**It runs on the player's GPU** through LM Studio, Ollama or any OpenAI-compatible endpoint. It is designed for small local models: the model works with names instead of coordinates, the `Arc` parser is forgiving, the LLM repairs its own syntax errors, and prompts are laid out so the KV cache survives between calls. There are no per-token bills and no cloud dependency, unless you want one.

**It fits any engine.** It has no renderer, no physics and no UI. A position is just an array of numbers (`[x]`, `[x, z]` or `[x, y, z]`), and it never reaches the LLM. A handful of optional callbacks make ArcDirector fully aware of your game world: what is in it, how to get around it, and how to interact with it.

**Your game keeps the rules.** Every verb ends in your code. Refuse one with a reason ("Mira will not take less than 5 gold for bread") and the NPC takes that into account in its next `Arc`. Each NPC's kit limits what it can do, and the LLM cannot overwrite the memories, watches (conditions that trigger thinking) or laws (conditions that trigger `Arc`s) that you have pinned.

**It's cheap to run.** The LLM is only called when an NPC has something to decide. Watches and laws are checked locally every tick, and System One makes split-second choices. When several NPCs need the LLM at once, a priority queue serves the most urgent first and batches the rest to keep a single GPU busy. A single LLM can also control many NPCs at once (see Collectives below).

It also gives you:

- **Talk:** hearing range, muffled speech, line of sight, and waiting for an answer. NPCs overhear each other without being woken by it.
- **Names per observer:** An NPC with the ID "Bob" can appear to another NPC as `MerchantWithBlueHat` until Bob introduces himself. Game code only ever sees real IDs, but NPCs wouldn't be very realistic if they magically knew everyone's name.
- **Collectives:** One LLM commands a squad or a whole marketplace crowd, gives orders by tag, and moves NPCs in formation. NPCs can join, leave and change sides, and their memories are updated to match.
- **Save / load:** `director.toJSON()` and `director.load(json)` save and restore every NPC's memories, goals, names and laws, the conversation a mind's next thought goes on with, the director's `time`, and each feature's own state (open offers, feelings shown).
- **Full visibility:** `onLog` shows every prompt, tool call, reply and System One pick, so you can see why your blacksmith thought it could make a wooden spoon out of steel.

## Who it's for

**Vibe-coding a Three.js game and want AI NPCs in it?** Chain a few `with…` calls, point it at LM Studio, call `director.tick(dt)` in your render loop, and your scene has living characters. The stock verbs work as soon as you connect the world.

**Building a real game that ships in the browser?** ArcDirector is strict TypeScript with no rendering dependencies, and every piece can be replaced: the queue, inference, verbs, senses, tools and prompt lines. You get typed verb handlers, saves that round-trip the whole director, and checks that fail closed as the runners are wired. Much of the hard design work is already done for you: keeping the prompt prefix stable, parallelism per model, clean aborts, and reasoning about targets that cannot be reached.

The example host in [`game/`](../game/) is a complete integration to borrow from.

## Getting started

Five words to know:

| | |
| --- | --- |
| `Verb` | An action characters can perform, e.g. `go_to`, `say`, `pick_up`. |
| `Arc` | A short program of `Verb`s that a `Mind` gives to characters. |
| `Mind` | The part that writes `Arc`s. |
| `Character` | A single NPC, controlled by a single `Mind`. |
| `Collective` | Several NPCs controlled by a single `Mind`. |

1. `new ArcDirector()` starts out empty.
2. Chain `with…` calls (each configures what the director has one of: `withVerbs((v) => …)`, `withMind({ … })`, `withSight({ … })`) and `add…` calls (each adds one of many: characters, a provider, a feature of your own), in any order.
3. Call `tick(dt)` from your game loop, with the game seconds since the last frame; if you have no loop, `new Ticker(director)`. The director adds them up in `time`; a `dt` of 0 or less (a paused game) does nothing. With an absolute clock, tick by the difference: `director.tick(now - director.time)`. To pause the AI alone, stop ticking it: time you do not pass never counts. The first tick wires up characters and their minds, checks the names in each kit, and connects to the models. Laws, programs and moves run from then on; only thoughts wait for the model.
4. `await connect()` is optional: it does what the first tick does, and resolves once the models answer, or rejects with what went wrong.

```ts
// GameObject is the game's own type for things in its world.
const director = new ArcDirector<GameObject>()
	.addLMStudio()
	.withVerbs((v) => v.addStock())
	.withDefaultKit({ verbs: STOCK_VERBS })
	// Callbacks that unlock the stock verbs, sight, hearing, and regions
	.withWorld({
		// Entity lookup by ID
		find: (id) => scene.byID(id),
		// Where things are, and what stands between them
		geometry: {
			// Which way is which: Axes.Unity, Axes.Unreal, Axes.Godot, Axes.ThreeJS, Axes.Plane, Axes.Screen, or your own
			axes: Axes.Unity,
			// Gets entity's position and facing
			getPose: (go) => go.pose(),
			// How clearly light or sound passes (line of sight, muffled sounds)
			getClarity: (what, a, b) => scene.clarity(what, a, b),
		},
		// Tells what characters see when they `examine` something
		getDescription: (char, target) => scene.describe(char, target),
		// What watches read of the world: who and what is there, what each is, how hurt, what it carries
		getThings: () => scene.ids,
		getTags: (go) => go.tags,
		getHealth: (go) => go.health,
		getInventory: (go) => go.pack,
		routes: {
			// Navigation mesh traversal for pathfinding
			getNeighbors: (point) => scene.cellsAround(point),
			// How much a step costs, or what blocks it
			getPassage: (go, a, b) => scene.passage(go, a, b),
			// Rotate entity towards position
			steerToward: (go, point) => go.headToward(point),
			// Stand still
			stop: (go) => go.halt(),
		},
		// Move things between characters/containers
		transfers: { transfer: (move) => scene.move(move) },
		// Defines how the `use` verb works
		useItem: (go, item, target) => scene.use(go, item, target),
	})
	// What a character sees, from its body: what `find` returns for its ID
	.withSight({ look: (go) => host.look(go), limit: 16 })
	.addCharacter('Fern', {
		mind: {},
		identity: { role: 'Watcher', traits: ['alert'] },
		memories: [{
			text: 'I keep watch over the gate.',
			tags: ['backstory'], pinned: true,
		}],
	})
	.addCharacter('Player');

director.tick(dt); // every frame, game seconds since the last
```

With no loop of your own, a `Ticker` ticks the director by the wall clock. It starts when made, never keeps a Node process alive, and `using` stops it at the end of the scope (`using` needs `Symbol.dispose` at runtime: Node 24, current Chrome and Firefox):

```ts
using ticker = new Ticker(director, { interval: 0.05 });
ticker.timeScale = 0; // pause
ticker.timeScale = 0.3; // slow motion
ticker.stop(); // `running` says whether it ticks
```

If you call `tick` yourself, scale your own `dt`: a `Ticker`'s `timeScale` is for that ticker only. A save keeps the director's `time` (`toJSON`), and `load` sets it back, so every time in a save (memories, events, a mind's last thought, law progress) means the same moment after a load. A running program is saved as it ran and goes on after a load.

Every chain method returns `this` and works before or after the first tick: a `with*` called later reaches every character and mind at once (a running arc goes on, and a thought under way sees it on its next thought). `connect()` returns `Promise<this>`. It wires the runners, connects every server and model, and resolves once they are loaded and warm; it rejects with the first problem (no model, or an unknown name in a kit), which `onLog` hears too, and called again it tries again. Without it, `tick` does the same on its own, every 3 game seconds until it works, and never throws for it. Nothing runs until the runners are wired; until the models answer (`connected`), thoughts wait in the queue while laws, programs and moves run. Reading the runners (`character`, `characters`, `collective`, `collectives`, `minds`, `toJSON`, `pushEvent`) wires it too, and throws what wiring throws.

A `Persona` is who someone is and what they know: their identity, goals, memories, the names they use for others, their watches and their sight focus. Each character and each collective has one. Its mind only reads and writes the persona, so dropping or swapping the mind loses nothing. `Character` and `Collective` both extend `ArcRunner`, the base class that runs arcs.

A character with `mind` settings thinks for itself. A character without them (the player, for example) is driven by the host: it runs laws and kit verbs through the same handlers, but never calls the model and never gets the mind-only verbs (`MIND_ONLY_VERBS`: think, remember, goals, identity, watches, focus). Drive it with `director.character(id).enact(parseArc(text, character.activeVerbs()))`.

---

## Subsystems

Each `with*` call configures what the director has one of: a part of the core, or a built-in feature (`withSight`, `withHearing`, …). Each `add*` call adds one of many: characters, collectives, providers, regions (`addRegions`), or a game's own feature (`addFeature(new MyFeature())`, found again with `getFeature(MyFeature)`; a built-in one with its `get*`, typed with the director's `TEntity`: `getSight()`). A feature with state to keep over a save sets `saveKey` (a word of its own, `'feelings'`; not its class name, which a minifier renames) and overrides `toJSON()` (anything `JSON.stringify` keeps, so it returns its data as it is) and `load(json)` (the JSON it kept, to be read field by field, as saved JSON is not trusted): the director's `toJSON` keeps each one's `toJSON()` under `features[saveKey]`, and `restoreCast` hands it back to `load` once the old cast is cleared, before the new one is wired (`undefined` when the save holds none for it). State saved by a feature this director lacks is ignored, and two features may not share a `saveKey`. A feature's `with*` takes its data first, then an options object, and called again it configures the same feature, keeping what the new options leave out. Every `on*`, on the director or in a feature's options, adds a listener: each one is called, and one that throws is logged without stopping the rest. Leave out the ones you do not need. You rarely need a queue, because priority is the default. Stock verbs are opt-in through `withVerbs((v) => v.addStock())`.

`.if(condition, then, otherwise?)` keeps a condition inside the chain: `then(director)` runs when it is true, else `otherwise(director)` (`director.withWorld(world).if(hearing, (d) => d.withHearing({ noise }))`).

### Inference

This is how ArcDirector chats with models. A director talks to any number of **providers**, each a server or engine by name, and each holds models by **role** (`main`, `quick`, …). A role is held by one provider at a time; adding a role another provider holds moves it there, and `onLog` says so. A mind thinks with the role it is assigned (`mind: { model: 'quick' }`), or else with the default: the first model that can chat, unless `models.withDefault(role)` names another. `connect()` rejects if a mind names a role no provider holds (`onLog` can print why). `director.models.infer` times every request, and `resetInferStats()` starts it again.

```ts
director
	.addLMStudio({ baseURL, load, models: {
		main,
		quick: { ...main, reasoning: false },
	} })
	.addWllama({ models: { local: Skaldic.Laya } }) // a string is short for { id }
	.addJev();

director.getLMStudio()?.removeModel('quick').addModel('quick', newID); // an id
director.getLMStudio()?.addModel('quick', { id: newID, reasoning: false }); // or a spec with one
```

| | |
| --- | --- |
| `addLMStudio({ name?, baseURL?, load?, …, models? })` | LM Studio, provider `lmstudio` unless `name` says otherwise. Defaults to `http://127.0.0.1:1234/v1`. Models load with their settings saved in LM Studio, but for what `load` or a model's spec sets (`load: { flashAttention?, offloadKvCacheToGpu?, evalBatchSize?, physicalBatchSize?, contextCheckpoints?, numExperts?, contextLength?, parallel? }`). Pass `baseURL: '/inference/v1'` when a page proxies LM Studio. |
| `addOllama({ name?, baseURL?, …, models? })` | Ollama, provider `ollama`. Defaults to `http://127.0.0.1:11434/v1`. |
| `addHttp({ name?, baseURL, …, models? })` | Any OpenAI-compatible server, provider `http`. |
| `addWllama({ name?, loadingBar?, models? })` | Models that run in the page on WebGPU through wllama (`@wllama/wllama`, an optional peer dependency: llama.cpp's server compiled to WebAssembly), provider `wllama`. A model's id is one of ArcDirector's own, `Skaldic.Gemma4E4B` or `Skaldic.Laya`, or a GGUF's URL (see below); without one, Skaldic Gemma 4 E4B. Each starts downloading as it is added. `loadingBar` shows a plain bar in the page for each download: the model's name, a `<progress>` and what it is doing ("Downloading 1.2 of 4.6 GB", "Loading on the GPU"), gone once it is loaded, or the reason it failed; in a small panel in the bottom-left corner, or in `loadingBar.parent`. For your own bar, subscribe to the download (`BrowserProvider.shared.download(model)`). |
| `BrowserProvider.shared` | The page's browser models, which the host sets once with where it serves `wllama.wasm` ([see below](#browser-models-and-wllama)). It is kept across directors, so a loaded model outlives them. `download(model)`, `isCached(model)`, `delete(model)` and `keepOnly(models)` (deletes every other download, so models a game stopped offering free their storage) work without a director, for example on a settings screen, and `BrowserProvider.unsupported()` says why this browser can't run them and how the player can fix it (a short first line, then the fix), or nothing. |
| `addFake({ name?, chat?, embed?, pick?, vision?, models? })` | Canned replies for tests, provider `fake`. Its model ID is `fake`. `chat` is a `FakeChatFn` (from `arc-director/testing`); by default it replies with a canned `go_to` to a PascalCase name. With `pick` it is a System One instead (see below). |
| `addProvider(provider)` / `getProvider(name)` | Any provider, any time, in place of one with its name. Your own transport (`chat` / `embed`, an `InferenceProvider`; `loadModel` too, for `provider.load`) is wrapped, `new ModelProvider('mine', transport).configure({ models })`, and another director's provider is shared as it is, `addProvider(other.getLMStudio()!)`, so its models are not looked up again (a bench's many short-lived directors on one setup). A provider holds its transport, its models and their slots, and nothing of a director's: each director logs and times its own requests. |
| `get*(name?)` | The provider by that name (each kind's own by default), typed: `getLMStudio()`, `getWllama()`, `getFake()`, …, or undefined. |
| `models: { role: id \| spec }` | Each `add*` takes its models by role. Calling an `add*` again with the same name sets them anew, in place: a model whose id did not change stays loaded, and roles it leaves out are dropped (a provider whose server settings changed is replaced). `provider.addModel(role, id \| spec)` and `removeModel(role)` change one at runtime. A spec is `{ id?, embedding?, contextLength?, reasoning?, reasoningBudget?, reasoningWrapUpAt?, reasoningFloor?, sampling?, reasoningEffort?, maxParallel?, load?, batchWait?, prompt? }`. `sampling` is how it picks each token, `{ temperature?, topP?, topK? }`, set by set over what the model's makers recommend: `recommendedSampling(id, reasoning)` knows the main families (Gemma: `{ temperature: 1, topK: 64, topP: 0.95 }`; Qwen3 reasoning: `{ temperature: 0.6, topP: 0.95, topK: 20 }`, …), so a menu may set only the temperature. What neither sets is `DEFAULT_SAMPLING`'s, `{ temperature: 1, topP: 0.95 }`, which every OpenAI-style server takes, and `topK` is only sent when set. `sampling(name?)` says what a model runs with, every setting filled in; `warmUp(name?)` loads it now with a request a token long. Greedy decoding is not the default, since it makes a reasoning model repeat itself until its budget runs out. System One always decodes greedily, as a request may (`ChatRequest.sampling`). `reasoningBudget` caps reasoning in tokens, for the whole thought (its tool rounds and repairs share it): the first request may spend all of it, and each after it (after a tool call, say) is capped at what is left, but the cap drops by at most half each time (at 256: 256, then at least 128, at least 64). `reasoningFloor` (default 64, clamped to the budget) is the lowest that cap may go, so each request after the first may reason at least that much. `reasoningWrapUpAt`, under the budget, is where a thought is told to wrap up: its reasoning is stopped there and it is asked once more, with what it thought so far and its mind's `reasoningWrapUpLine`, to reason on to the budget at most. Past its cap the server stops, and the mind answers from its reasoning so far without reasoning again, for models (Gemma 4) that only switch reasoning on or off; a later turn, after a tool answers, reasons again. A turn asked not to reason is cut the same way past 32 tokens, and every turn names its effort (`none` when off). A reply stuck saying one short run over (`loops`: 8 times, 64 letters or more) is stopped; stuck in its reasoning, it is asked once more without reasoning. `maxParallel` (default: the slots LM Studio has it loaded with, else 4) caps how many thoughts, and other requests, run on this model at once. `load` is how LM Studio loads it besides, over the server's. With `batchWait` (default 20 wall-clock seconds), once a slot frees while others still generate, new thoughts wait until the model is idle or that long has passed, and start together, because a new prompt's prefill stalls decoding for the rest; `0` fills a free slot at once. `prompt: 'compact'` (default `'full'`) is for a model trained on ArcDirector's prompts: its minds are not told the rules and hints that are the same in every game (the watch language, how to look things up and join steps, the stock verbs' help), only what this game and character make their own (its verbs' signatures and its own verbs' help, tools, notes, persona, laws, sight), so each prompt runs about a third as long. `id` defaults to the provider's pick (for LM Studio, the loaded chat model that `modelGrade` ranks highest). If no provider holds a chat model, connecting adds the first one's pick, named after it. `embedding: true` makes it the one model that every memory and recall query is embedded with, so memories stay comparable whichever model a mind thinks with; two is an error, and without one recall matches text. |
| `getModel(role?)` | That role's model (or the default's) once its provider answered: its `id`, `slots.maxParallel`, `sampling` (every setting filled in), `contextLength`, `slotContext` (what one request may fill: the context it is loaded with, else its `contextLength`, shared among its parallel slots), …; undefined until then. `models.warmUp(role?)` loads it now with a request a token long, and `provider.load(role)` without one, where the transport can (LM Studio, the browser). |
| `withMind({ arcFormat })` | How minds write an Arc: `'text'` (`go_to(Keep) && wait()`, read forgivingly), `'json'` (`{"steps":[…]}`) or `'schema'` (the default). `'schema'` is the same JSON, but the server must follow a fixed reply schema: a thought goes to `/v1/chat/completions`, and tool calls are replies such as `{"tool":"recall","query":"Bread"}` rather than native calls. Collectives follow the format too. A mind's own `arcFormat` setting wins over it; a change reaches every mind on its next thought, and `mind.arcFormat` says which one it writes. |

#### Browser models and wllama

A browser model is the URL of a GGUF, pinned by putting a commit in it (`https://huggingface.co/org/repo/resolve/<commit>/model.gguf`). A browser holds no file over 2 GB, so a bigger model is split (`llama-gguf-split --split-max-size 1G model.gguf model`) and named by its first part, `…-00001-of-00004.gguf`; the rest load with it. ArcDirector's own models, trained on its prompts, take one line: `addWllama({ models: { main: Skaldic.Gemma4E4B } })` (Skaldic Gemma 4 E4B, the default browser model) or `addWllama({ models: { local: Skaldic.Laya } })` (Skaldic Laya, a decision model: a System One on its own engine, `BrowserProvider.decisions`, so the chat model stays loaded beside it). Each is pinned to its release (`SKALDIC_BROWSER_MODELS`; `browserModelURL` gives the URL). The model is llama.cpp's own server in the page, and requests reach it through `HttpProvider`, as any OpenAI-style server's do (`inPageFetch` is the `fetch` between them), so the schema, sampling, reasoning and its budget work as with LM Studio. It answers `maxParallel` thoughts at once, batched as `llama-server --parallel` does, sharing its `contextLength` as LM Studio's slots do, the whole held under what one GPU dispatch can re-rope (16 128 tokens for Skaldic Gemma 4 E4B). A `reasoningBudget` is the engine's own: each request is sent what its thought has left (`thinking_budget_tokens`, `HttpProviderConfig.budgetField`), and the engine ends the reasoning there and answers in the same request. Each thought reuses what earlier ones read: every mind's system prompt is the same rules first and who it is last, so a free slot already holds most of any prompt, and sliding-window layers (Gemma's) keep their whole cache (`swa_full`), at more memory, so a cached prompt stays usable after a reply. Prompts are read 1024 tokens a pass. Serve the page cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: credentialless`), or llama.cpp runs on one CPU thread beside the GPU, which slows every token. The host serves `wllama.wasm` from the installed package, so engine and code match, and says where once: `BrowserProvider.shared = new BrowserProvider({ wasm })` (with Vite, `import wasm from '@wllama/wllama/esm/wasm/wllama.wasm?url'`). A `ModelDownload` sends `{ progress, text }` to each subscriber (RxJS's `from()` accepts it), and `done` is a promise. Models with the same id share one download. To suggest a model a player's device can run, `gpuMemory()` estimates its GPU memory from the GPU's name and the system RAM (nothing when the browser hides them), and `fittingModel(models, memory, spareGB = 1)` picks the biggest of `{ memoryGB }` models that leaves that much over for rendering. Minds write their Arcs in any format with a browser model.

```ts
// A loading bar on screen while it downloads…
const director = new ArcDirector()
  .addWllama({ loadingBar: {}, models: { main: Skaldic.Gemma4E4B } });
// …or your own, on the download itself (an Observable with a `done` promise), which models with one id share.
BrowserProvider.shared.download(DEFAULT_BROWSER_MODEL).subscribe({ next: ({ progress }) => bar.style.width = `${progress * 100}%`, complete: () => ready() });
```

**System One** models are fast models that pick one of a `choose` step's arcs by name; they never write arcs. The director keeps them by role. A spec's `systemOne` assigns one, and a runner without an assignment uses the default. A runner left with none never sees `choose`.

| | |
| --- | --- |
| `addJev({ name?, baseURL?, model?, headers?, fetch? })` | TypeSafe's Jev, a provider and System One named `jev` unless `name` says otherwise. It posts `{ state, model, questions: { pick: { type: 'choice', … } } }` to `baseURL`, which defaults to `/systemone`: a page proxy that adds the API key, so the library never reads the key. `model` defaults to `jev-latest`; pass `headers` when there is no proxy. Any System One endpoint works, including LM Studio's `/v1/systemone`. A `baseURL` ending in `/decisions` is asked in OpenAI's Decisions format. |
| Any role | Any model role is a System One by its name (`systemOne: 'quick'`). A decision model (LM Studio's `decision` type, e.g. `ggml-org/Laya-GGUF`, or Skaldic Laya in the browser) is told by the catalog, answers through its System One endpoint, and is never the minds' default. Any other model is a chat model that scores the choices: they are sent as lettered options, the answer is a single token with reasoning off, and the listed letter it scores highest wins (by its log probabilities, or by the letter it answered when the server returns none). A role on the chat model's own id (`local: { ...main, reasoning: false }`) shares its slots and never causes a reload. |
| `benchSystemOne(systemOne, cases?, { repeats? })` | The ArcSelector Bench: how well a System One decides. By default it runs `DECISION_BENCH` (tactics, survival, social, puzzle). Every choice of a case is rated from 0 to 1 (`ratings`): 1 for the best, something between for one that still helps, 0 for one that fails or does harm. Each case is asked with its choices in both orders and scores the worse of the two picks' ratings, so a model that always favors one slot earns only its worst choice's rating. A case is a success when both picks are the best, harmful when either is rated 0, and neutral between. It reports the mean rating per skill and level, the mean time per pick in milliseconds, and failures. |
| `models.withDefaultSystemOne(role)` | The System One for runners that have none of their own; `ModelRole.None` for none. |
| `runner.choose(goal, choices)` | Has a character's (or collective's) System One pick one of `choices` now, asked as `choose` in an Arc asks it, and answers the name picked. Each choice is an Arc, Arc text, or the game's own code under a line that says what it is (`{ help, run }`), mixed freely. A picked Arc becomes the runner's program, as `enact` gives it one; picked code is called. A lone choice is taken unasked; with no System One, or no answer from it, one is taken at random. A pick gone stale runs nothing and answers `undefined`: the runner was stopped (`replaceProgram`), removed or loaded over while it was asked, or an Arc was picked after it began another program. |
| `choiceQuestion(id, choices, { doing?, last? }?)` | What `id`'s System One would be asked now to pick among `choices` (arcs or arc text), worded as `choose` words it: `{ state, criteria }`, or undefined when no choice can run. `doing` and `last` stand in for the verb it runs and its last choice. For previews and training data. |

Every `add*` works before or after the first tick, and adding the same name again sets that provider anew.

**Benches** (imported from `arc-director/bench`; the scene simulator they play, `SceneWorld`, `playScenario` and the rest, comes from `arc-director/testing`) score models on scenes with known right answers, from easy to hard. Each trial is a `BenchOutcome`: a `success`, `neutral` (no success, but no worse off than doing nothing), or `harmful` (worse off than doing nothing; a failed trial too). A trial that gives partial credit returns a `BenchRated` instead, its outcome with a `score` from 0 to 1; otherwise a success scores 1 and anything else 0. A `BenchScore` holds, per skill, per level and in `total`, the trials right and harmful and the mean score (`mean`): doing nothing scores 0. Each bench has a version (`DECISION_BENCH_VERSION`, now 2, and `ARC_BENCH_VERSION`, now 2), raised whenever its cases or how they are asked or played change, so compare only scores of the same version. With `repeats` above one, each case runs that many times and `se` is the standard error of that share, from how much each case's own outcome varied: how far another run of the same model would likely land. The score also keeps the mean time to think, the run's wall time, and the sampling the model ran with. `runBench(trials, { repeats, parallel, warmUp })` runs any trials this way.

`benchArcs(models, cases, { repeats?, parallel?, onTrial? })`, the ArcDirector Bench, scores chat models on writing arcs that reach a goal; `ARC_BENCH` holds its cases (chain, trade, social, lookup, questing, reactions, fight, tactics, economy, planning). Each case plays in a fresh director, which `models(director)` sets up just as the host would for play (`addLMStudio`, `withMind`, …), so the model reads the same prompt it would in play. Its arc then plays out in a `SceneWorld`, a small world the stock verbs walk, trade and hand items around in, while the case's `act` moves the others. As in play, the mind thinks again on how that went while the goal is not reached: two thoughts in a minute of play unless the case says otherwise, timed by the thoughts alone. The case's `done(world)` decides: any arcs that reach the goal are a success, whatever their steps. Short of it, the scene is weighed against the same case played with the character doing nothing, at the same moment: more of its side down, or something it held gone with nothing got for it, is harmful, and so is anything the case's own `harm(world)` flags; anything else is neutral. Every case carries its `solution` and the `naive` move a weak model makes first, and with a squad what its commander would do `alone`; the bench's tests prove each case winnable and lost to every `BASELINES` trick (`baselineArc(case, baseline)`: doing nothing, everyone attacking the nearest foe, the commander alone, the naive move), so no case gives points for free.

In a lookup case, what the goal needs is out of sight, so only `see_map` or `recall` finds its name. In a questing case, the job is in the NPC's memory, sometimes one among dozens of everyday ones, or out of date, or half done already. A reactions case needs a `when` or `law` set up before what it answers happens. Fights play out in a small combat simulation: each fighter is a kind (`FIGHTERS`: Archer, Knight, Cleric, Rogue, …) with health, speed and abilities (`ABILITIES`), and each ability is a verb with its range, damage or healing, cooldown, cast time, splash, and effects such as stuns, roots, shields, taunts and burns. Fighters nobody commands fight by a `tactic` (charge, hold, heal, or blow up among their foes). In a `tactics` case the character commands a `squad`, a collective whose units it gives orders and laws, while idle units hold their ground and strike back at foes in reach, and the battle plays on by their orders after the commander's last thought. A scene with `rts` is an RTS (`SceneRTS` on `withRTS`): its units fight with the stock RTS verbs and tactics, and an `economy` case's workers gather, build, train and research by its kinds' costs, prerequisites and supply. A `planning` case adds its own verbs (`verbs`: run on its world, or alias arcs) and a look-ahead tool (`sceneSearch`, on `searchTool`). The world stands still while a mind thinks. The model is looked up and warmed up once (`warmUp`), untimed, and every case thinks over that one connection; cases run as many at once as the model thinks at once (its `slots.maxParallel`), or as `parallel` says, each in its own director. Simulated time costs no real time: each tick yields one turn of the event loop that is never clamped or throttled (`setImmediate` in Node, a `MessageChannel` message in a browser). With `quick`, either bench climbs each skill instead, for a quick check that is not its score: a medium case, then an easy one after a miss or a hard one after a success, so a skill scores 0, ⅓, ⅔ or 1. `playArcCase(case, models)` plays one case on its own, and `pnpm --filter arc-director bench --model <id>` plays the cases with a model on LM Studio from the command line (`--skill`, `--only`, `--show`, `--parallel`, `--context`, `--url`). To write your own cases, `acceptOffer` has someone take the first fair offer made to them, `answerSpeech` has someone answer what is said to them, and `everydayMemories(count)` gives a long-running NPC an ordinary past to bury a job in.

When a runner's own System One fails or names no choice, every decision model (Jev, Laya, …) is asked, in the order they were added, and then the runner's chat model. A System One that failed is skipped for 30 s. Every pick goes to `onLog` under the character's ID: the goal, the state, the choices, the answer and who gave it, the time taken, and every miss. A director with no minds (characters the game drives, or that keep to their routines; no collectives, no gamemasters) needs no chat model, and a routine with a `choose` in it needs only a System One such as `addJev()`; anything else needs chat inference too.

Every request goes through its model's slots (`ModelSlots`): a thought holds one for all its requests, and a System One's pick, `warmUp` and `thinkNow` go first (`URGENT`), after any of a higher `precedence`. A lease of higher precedence that finds every slot busy cuts off a running one of lower precedence through its `cancel` (`run(priority, work, signal, { precedence, cancel })`); one without `cancel` runs to its end. A game's own request takes one too: `getModel(role)!.chat(req)`, or `run(priority, (chat) => ...)` for several; a tool's handler gets its thought's own `chat`. `onLog` already wraps chat once (with timings and content), so the host does not need to wrap `chat` itself.

`infer` gives live timings. To change a model's settings, add it again under the same role; a mind never changes them.

**Server options** are `baseURL`, `apiKey`, `enableReasoning`, `reasoningEffort` and `load`. The last three are defaults that a model's own settings override. Without `apiKey`, `ARC_DIRECTOR_API_KEY` or `OPENAI_API_KEY` is used.

**Reasoning.** Reasoning (chain of thought) is off unless `enableReasoning` is true. When it is off, the last message is an assistant prefill that skips the reasoning channel: an empty `<redacted_thinking>` block, or the model's Harmony `to=user` header when `applyPromptTemplate` is set (the same method as LM Studio's imageVision plugin). A schema request skips that prefill, because llama.cpp feeds the assistant message to the JSON grammar, and `<` empties its stack.

The reasoning effort is sent as `reasoning_effort` on chat completions (`off` becomes `"none"`, the only value that turns Gemma's reasoning off there) and as `reasoning: { effort }` on the responses API. It is only sent when `/api/v1/models` lists that option for the model: `low` when reasoning is on and allowed, `on` / `off` for models that can only switch reasoning on or off, and nothing when the catalog has no reasoning settings for the model. If the context overflows, the request is retried with the effort at `"none"` and a 512-token answer.

**Schemas.** A `schema` request (see the `arcFormat` setting) is specific to LM Studio and llama.cpp: its grammar uses a root `anyOf`, `$ref` recursion and optional properties, none of which OpenAI's strict mode allows. The schema is not counted as part of the prompt when the answer is capped to fit the slot, and the logs show it by name.

**Loading.** A model's first request loads it (on LM Studio). Only what is set is sent: the rest is as saved for the model in LM Studio (GPU offload, which its API cannot set, always is), and never a reason to reload a copy loaded already, by hand or by another game. A loaded copy that differs from what is set is reloaded, unless it is as LM Studio answered that same load. LM Studio gives a context in blocks of 256 tokens, so a `contextLength` is rounded up to them. What a model does not support is not sent: context past its most, experts of one not known to be a mixture of experts, llama.cpp's settings for another engine's model, a reasoning level it does not list. Loading through LM Studio's native API reuses a matching instance and unloads any extra copies of it. Parallel thinkers are a cap per model, not loaded copies, and share its context: a reply may fill what its own prompt leaves of it, LM Studio fails every request running once they overfill it together (with its Unified KV Cache off, each has the whole context to itself), and a request whose prompt leaves it no room to answer (512 tokens, plus its reasoning allowance on a `reasoningBudget`) is not sent: its thought fails at once, saying to raise `contextLength`. Models configured on one server stay loaded together. Anything else that is loaded is unloaded to make room in VRAM, and if a load fails, the models still loaded are unloaded and the load is retried.

`onLog` receives the outgoing JSON **before** each model call (with the message bodies in fenced blocks below it, and images shown as images rather than base64), and then the reply.

### Mind queue

The mind queue decides who thinks next. By default it goes by priority: watch scores, Arc ends and major events, plus how long ago each mind last thought.

| | |
| --- | --- |
| `withPriorityMindQueue(opts?)` | Highest score first: the default |
| `withSimpleMindQueue(opts?)` | First in, first out |
| `withQueue(instance)` | Your own `MindQueue`. A director has one queue: each of these replaces it. Every mind moves to it, and starts there as a new mind does. `director.queue` is the one in use. |

`tick(dt)` is **synchronous**. It samples catalogs, ticks the queue, and buffers the minds that are ready. Each ready thought then waits for a slot of its model (`maxParallel`, `batchWait`). HTTP requests and `enact` carry on across frames. `dt` is **game time**: the director never reads a clock of its own.

What moves between ticks: a program's next step starts the moment the step before it ends, which is when its handler's promise settles, not at the next tick; a thought's arc starts when its reply has been read; and `onLog` / `onThought` fire as things happen. Everything that waits on time waits for a tick: a race's `until` and `within`, a loop's next round after one that took no time, a `choose` asking again, a law or `when` coming due.

`mayThink` (in the queue options) decides whether a mind may think, based on whether it is idle, its live arc, major events and the watch score (see [Mind queue](#mind-queue-details)). If a live arc exists and a thought is allowed, the director stops that character (`abortArc(id)`: its moves and waits stop, then `onAbortArc` is called) and skips that mind for this frame.

A chat request in flight occupies a slot for that mind's ID. `mind.abortThought()` and `director.queue.abortThought(id)` trip that slot's `AbortSignal`. Removing a character or collective, dropping a mind (on a join, or with `character.mind = …`), `drop`, and vacating a commander's post all abort it as a side effect. A finished reply is thrown away if its slot was aborted before it was enacted.

### Verbs

`withVerbs((v) => …)` configures `director.verbs`, the one registry every character and collective parses and runs with:

| | |
| --- | --- |
| `v.addStock(...verbs)` | Registers stock verbs, which the library runs itself (the world verbs through `withWorld`). With no arguments, it registers all of them; pass names to opt in to a subset (see the groups below). A name that is already registered is skipped. |
| `v.addStockCollective(...verbs)` | Registers the schemas of `command`, `tag`, `untag`, `spread`, `circle` and `hold_line`. Registering them does not grant them; the collective's kit does. |
| `withRPG(host)` | An RPG to start from. Registers each of `equip(item, slot?)`, `unequip(slot)`, `sit(target?)`, `sleep(target?, seconds?)`, `attack(target?)`, `block(target?)`, `heal(target?)` and `protect(target?)` that `host` gives a handler for, and each of its `abilities` (the game's own attacks and spells) as a verb used on a `target`. A handler may come as `{ help, handler }` when the game's own rules need saying (`guard up 2s`). Registers the stock verbs too; without `withDefaultKit`, characters get them, `offer`, and these. Stealing is its own: `withRPG(host).withStealing()`. |
| `withEmotes({ emotes, stop, canJoinUnasked? })` | Registers `emote(action, target?)`; a kit grants it. Each of `emotes` is a definition: what onlookers see of one done with no target (`seen`; without it, it needs one) and to a `{target}` (`seenTo`: `hugging {target}`; without it, it takes none), the `part` of the body it takes (a character shows one on each part at once, so `emote(lean_back, Hut) ; emote(cross_arms)` combine), and its `kind`, an `EmoteKind`: `Alone` (the default: a jump); `Toward` a target from where it stands (a bow), or from `reach` (a pat on the head), which fails out of sight and whose target may show one of its `reactions` back; `At` a place its `getSpot` picks (a wall to lean on); or `With` a partner (a handshake: both must do it, or the other its `answer`, within its `patience`, unless `canJoinUnasked` has them join). `args` are what a model may choose about it (`{ duration: ['short', 'long'] }`, one `emote` arg each); `play(call, args)` shows it and answers how many seconds it lasts, `Infinity` until something ends it. One aimed at a character wakes its mind when it sees it or is touched. What cannot be done is refused as any verb is: `withRequirements([{ verb: 'emote', action: 'handshake', target: 'bee', condition: 'false', reason: 'a bee has no hand to shake' }])`, or the gate. The host ends a pose by its own rules (`getEmotes()?.end(id, part)`: the body walks off). One on the whole body or that walks takes the body; any other runs beside a program. Onlookers read `Bram (leaning against Hut, arms crossed)`; a save keeps what is held; `emote(none)` ends all. A row's name is a shorthand, `bow(King)`. Keep the list short: the more names, the likelier a small model is to write a bare one (`bow`), which does nothing. |
| `withStealing({ lasts? })` | Registers the stock `steal(item, from)`, and grants it in the default kit set before it (`withRPG`, `withDefaultKit`). It runs as `pick_up` does, from a character: it takes `item` only if it may (`canPickUp`; by default, what it sees on them: a character whose kit has `steal` sees what others carry within `getReach(me, 'steal')`, `Bram (carrying: Purse, Bread)`, and a pack's contents only so) and the game allows the move (`validateTransfer` sees `verb: 'steal'`), walks to them, makes the move, and every mind hears of it as a `Theft` event (`events.filter("theft")`), about the thief first and where the thief is; `lasts` says how long it goes on (`Infinity` till the game ends it with `endEvents`). A host handler for `steal` wins. |
| `withItemBehaviors({ Type: { effects, state?, name?, help? } })` | What item types do (`ItemBehaviorsFeature`): each effect an Arc run as the holder's own steps (`me` the holder, `target` the step's `target`, else what it found: whom a bare `attack()` went for, as its `ArcResult.value`), whatever its kit, and it may change the world as a gamemaster does (`RunnerCall.isGranted`), `times` times or always. Its key is the trigger: `use.item` runs in place of `useItem`; any other `verb.arg` after a step naming the item in that arg; a bare verb (`hex`) after a step done with it in hand (`Inventory.held`, main hand first; a pack never fires, two of one type fire once); `receive` once it reaches a new holder, by any verb. Steps of an effect fire nothing: an effect's own `use` of its item is the game's `useItem`, so `{ arc: 'use(HealingDraught)', consumes: 0.5 }` drinks it as the game does and takes half. `state` gives each copy values of its own (`ItemValue`: `start`, a range, `step`, `options`, `show`; a bare scalar is one minds never read): an effect reads and sets them as `item.<name>` (`let item.charges = item.charges - 1`), its holder reads them in words (`Lantern (oil 0.4)`, where `show` gives some), and its watches read them by the copy's name (`Lantern.oil < 0.2`). A number with a `rate` changes by it each game second, `while` a watch over the copy's values holds (`item.lit`), worked out when read (`stateNow`): nothing ticks. An effect that `consumes` takes from `remaining` (1 to start, shown as `half left`), and the copy is gone at 0. The game stores each copy's values (`ItemRow.state`) and splits a changed copy off its stack under an id of its own (`HostWorld.setItemState`), and changes them itself through `set(holder, row, values)`. `name(state)` calls a copy in that state its own name (`HalfHealthPotion`); a copy its holder cannot tell from another by name and words is numbered in its book (`Sword2`). Every item with a behavior shows a short line on how to use it in its holder's carrying list, `help` or one made from its effects (`FireballScroll (use on a target: casts Fireball)`). Checked against the registered verbs as it is called, so register those first. A save keeps how often each effect ran; the copies' values are the game's to save. Given `kinds` (`withItemBehaviors({}, craft)`, an `ItemKinds` with `makeItemKind(name, like)`, as a rule the world-building host), a mind whose kit lists `item` gives them in play: `item(CursedStaff, like=ShamanStaff, help="hexes, at a price") { effect(hex) { hurt(me, 3) } }` makes a type as `like` is and gives it each `effect(on, times?, consumes?)` of its block (without `like`, it gives a type there is effects; a value its effects `let item.<name>` starts at 0); a builder's is journaled with its other changes (`withWorldbuilding`), made again on load, and taken back with a failed chain. `hurt(target, amount)` is the game's verb, in no character's kit; a gamemaster's default kit has it where the game registers it. |
| `withRecipes({ Item: { from?, at?, makes?, seconds? } })` | How items are made (`RecipesFeature`), and the verb `make(item, quantity?)`, which a kit grants: its maker walks to the nearest thing `at` names (by id or tag, as its watches know them), waits `seconds` there, then spends `from` and gets `makes` (default 1) in one deal, each a `make` transfer, what it spends a `TransferKind.Destroy` and what it makes a `TransferKind.Make`, which `validateTransfer` and `transfer` rule on and make as any other. Stopped on the way, it changes nothing. Refused before it sets off when it is short (`needs 2 Iron, has 1`, counted from `getInventory`), the game refuses the deal, or nothing `at` names is known (`no Anvil near`). Tools and skills are requirements: `withRequirements([{ verb: 'make', item: 'IronSword', condition: 'isCarrying(me, "Hammer")', reason: 'needs a Hammer' }])`. A mind whose kit has `make` reads `You can make: IronSword (2 Iron, 1 Wood, at an Anvil); …`: those it or a character it thinks for carries an input of, and those that need none, 12 at most. A mind whose kit lists `recipe` sets one in play with `recipe(IronSword, from={"Iron":2, "Wood":1}, at=Anvil)`, refused for an item the world does not have (`isItem`); a builder's is journaled with its other changes (`withWorldbuilding`), made again on load and taken back with a failed chain; a gamemaster's default kit has it. |
| `withControls({ kinds })` | Controls on things (`ControlsFeature`): the game puts rows on a thing (`getControls()!.addControls('Forge', [{ kind: 'slider', name: 'heat', min: 0, max: 10 }])`: a `slider`, a `button` with the steps it runs, a `label`, or a kind of its own, by what it `holds` (`ControlValue`: a number, named options, a switch, a line of text) or a block when it holds nothing: `kinds: { dial: { holds: ControlValue.Number, help: 'a round dial' }, toggle: { holds: ControlValue.Switch, help: '…' }, stick: { holds: ControlValue.Number, values: ['x', 'y'], returns: true, help: '…' } }`, a row verb each, its look the game's; values are read and refused as a dial's are (`ValueSpec`: a range and step, options, on or off); one of more numbers reads as `Turret.aim_x` and is worked by hand, and one that `returns` goes back once the game lets it go, `release(thing, name, who)`), or a mind whose kit lists `add_control` writes them, journaled as a builder's changes are (`add_control(Forge) { slider(heat, min=0, max=10) ; button(Stoke) { … } }`, `remove_control(Forge)`); a mind whose kit has it is shown how, with an example. `operate(Forge, heat, to=7)` sets a slider and `operate(Forge, Stoke)` presses a button, walking to the thing first unless it is held by it (a gamemaster from anywhere); `tune(heat, on=Forge, to=7)` sets one from anywhere. A slider's value is the library's, one per thing, kept in a save (`saveKey` `controls`), and watches read it on its thing (`Forge.heat > 5`) through `Feature.getValues`. A button's steps run as the presser's own, granted as an item's effect is: requirements apply, its kit does not. Sight adds `controls: heat 3 (0 to 10), Stoke` to the thing's note, and `onOperated` hears each use. |
| `withVerbConstraints({ verb: (made, call) => reason })` | Rules in code on what a verb makes (`VerbConstraintsFeature`), as `ArgCheck` is on one arg: each rules on what a step of its verb would make, whoever runs it, a gamemaster too, at the gate every host verb passes, and a reason it gives refuses the step before anything is made. A verb says what a step of it makes with `makes` beside its handler (`v.add('forge', { args, makes: (call) => swordFrom(call), handler })`); a verb with none hands its constraint the args. `withVerbConstraints({ forge: (sword:Sword) => (sword.level > 99 ? 'Sword max level cannot exceed 99' : undefined) })`. A second call adds to them, each verb keeping its latest. |
| `withReachability({ walker? })` | With `withWorldbuilding` (`ReachabilityFeature`): once what a builder built is at rest and the game rebuilt for it (`Feature.buildEnded`), whether there is still a way into every place with a size: the host's places with a `width` and `depth`, and the rooms its `getGroundPlaces` lists. The way starts at whom the builder looks from (a gamemaster's `vantage`), else the builder, or whom `walker` names. A place it cut off, the builder is told in a line that wakes it (`Player has no way to HutBedroom`), once while it stays so; nothing is taken back. A way a lock bars is a way. Each open quest's first holder must also have a way to what the quest's watches name (`QuestsFeature.getTargets`). |
| `addGuard({ id?, on?, purpose?, constraints?, memories?, instructions?, model?, tools?, ownTools?, toolRounds?, always?, arcFormat?, reasoningBudget?, reasoningWrapUpAt?, reasoningWrapUpLine?, for? })` | A Guard (`GuardFeature`, one of the judges: `JudgeFeature`). A judge is no runner and no mind: each question is a short conversation on a model lease, through the judged runner's own mind as its lens, so it names everyone as that mind does and no id reaches the model; the runner's prompt, memory and conversation are never shown. Its system prompt is a few lines: its `purpose`, `constraints` (under `Rules:`), `instructions`, and how to answer. It answers with verdict verbs of its own (`approve`, `reject`, `fix`, `revert`, `criteria`), which no runner has: a director verb of one of its names throws. Its `id` names one judge of its kind, made or reconfigured; without one, another is added, named after its kind and numbered from the second on (`Guard`, `Guard2`). Its case shows what the judged runner senses, as that runner's own prompt does. Its `tools` are the director's by name (none by default), its `ownTools` get the case too, and `always` calls some before every case, their answers under `Looked up for you`; a tool is called as a step of its reply, beside the verdicts. It reasons up to `reasoningBudget` tokens a case (default 256; 0 for none), since a judge that reasons keeps to its one job, is told to wrap up at `reasoningWrapUpAt` (default 200) with `reasoningWrapUpLine` (default: to finish its thought in a few words and give its verdict), and answers from that reasoning where the budget cuts it off. Its case also shows what the judged runner remembers of what it was asked and the criteria it is held to, under `Remembered:` (`memories`: the best `k`, 3 by default, by meaning where there is an embedding model, of those `which` keeps), so a rule the runner was told and kept with `remember` holds its judges to it too. A Guard holds a reply that writes a verb of `on` (default `GUARDED_VERBS`: `quest`, `give`, `item`, `hurt`, `spawn`) from that step on while it is written; once the writer's thought lets go of its model it reads the parts as files not started (`part1.arc`, the steps in Arc text), what the writer was asked, and what the reviews before it found (`Tried first`); not the criteria and open fixes, since whether the work does what was asked is the Verifier's to judge once it has run, and the game turns down what cannot work. It writes `approve()`, or `reject(part, why)` for each part that breaks a rule or does harm that cannot be taken back. A part turned down never starts, nor one that names what it would have made; the writer is told why on the conversation it had and thinks again, `reviewRounds` times in a row (default 2), then only told. No verdict: every part runs. Every director has one, `Guard`, for its gamemasters (`for`); `addGuard({ id: 'Guard', … })` reconfigures it. |
| `addVerifier({ id?, on?, rounds?, urgency?, …judge })` | A Verifier (`VerifierFeature`) holds a runner to the task it was asked last, round after round, and judges nothing done for an earlier one (the whole is a Reviewer's): a reply to a new request waits, before its first step of an `on` verb (default `VERIFIED_VERBS`: world-building's and the Guard's), until it has written the criteria, what the world must be like once it is done; a reply with none of them (a rule kept, a question answered) gets none. Once the runner is at rest (running nothing, neither thinking nor due to think but for a rethink) it checks the world against them: `approve()` and they are met (`Feature.criteriaVerified`); else each `fix(what, where?)` is told to the runner on the conversation it had, waking it, and the next round waits for rest again; a check with no verdict spends its round and comes again. A check under way is dropped when the runner starts a thought. `urgency(left, total)` adds a line to its system prompt (by default from half the rounds on, and on the last). Past its last `rounds` (default 5) the criteria are let go and the runner told without waking. The criteria of a new request are written with the requests before it in view, never their criteria: one that corrects what was asked (a change, a complaint, "it") is read with it; one for something new has only its own. Where the host's `commit` gives what changed and it has `apply`, the library keeps the map's history (`MapHistory`, `historyKept` commits, 16 by default, in the save), and those commits made since its criteria were written are shown to it, one row each; it may `revert(commit, why)` one of them, taking back that commit and every one after it (the earliest, where it names several), never one from before: the keys that differ are set back, the journal is cut to the commit before, and the characters spawned since go. Its criteria are in the save. |
| `addReviewer({ id?, reviewInterval?, watches?, afterCriteria?, …judge })` | A Reviewer (`ReviewerFeature`), as a broad code review of the whole of a runner's work in the world, across every task it was asked, by its `constraints` (a Verifier judges the task at hand alone): due by the clock (`reviewInterval` game seconds), a watch of `watches` turning true, or criteria a Verifier ruled on (`afterCriteria`, default once they are met); asked only once the runner is at rest, and never twice on the same case. Each `fix(what, where?)` is told to the runner on the conversation it had, waking it. |
| `withSimulation({ world, on, passes })` | Trials before a step runs (`SimulationFeature`), on the same hold as a Guard and before it. The game's `WorldSim` names its templates (what each stages, how long a run plays, and its measures: watches read as a runner of the stage) and builds a fresh stage for each run, a director of its own on the game's models. `on` gives by verb the trial a step must pass from what it would make (`makes`, else its args): a template, how many runs, and what the stage is handed. Measures are summed over the runs, and the template's `passes` decides: a part that fails never starts, the report its reason; a pass leaves its report for the Guard. Only the steps of replies are tried. `getSimulation().judgeTool()` is a tool a judge may be given (`ownTools`) to play a part of its case itself. |
| `withDials((d) => d.add(name, dial))` | The dials (`DialsFeature`): values the game is balanced by, each a `Dial` (`get(by)`, `set?(value, by)`, `setFor?(target, value, by)`, a range, `options` or a type of the game's own with `parse`), registered in `director.dials`; one with no `set` is a gauge, read only. A mind whose kit lists a dial (`Kit.dials`; omitted, none, as a dial changes the game) gets the verb `tune(dial, to, for?)`, last of its verbs, and sets those with it; a gamemaster's default kit lists every dial. It reads a section of its own, a row per dial with its value now, then each listed dial's `hint` line, and its watches and laws read each dial its kit lists by name (`wolf_hp > 50`). `by` is the id of the runner whose mind tunes or reads it, a collective's for its units: a dial of the whole game ignores it, a mind's own keeps a value per `by`. The library's `rethink` is one unless the game gives one of that name. Throws for a name every watch reads (`me`, `units`, `events`), and, as it wires, for one that another feature binds or a watch is called in the same mind's watches; a mind's `watch` of such a name is refused. A builder's `tune` is journaled with its world-building; an RTS's policies are dials (`RTSHost.policies`). |
| `withMOBA(host)` | A MOBA to start from: its heroes' `attack`, `block`, `heal`, `protect` and `abilities`, registered as `withRPG` registers them. Its default kit has no `offer`. |
| `v.add(name, { args?, help?, seen?, handler? })` | Registers a verb's schema and, optionally, the function that carries it out in the world. `seen` is how others see one running it, with `{arg}` holes (`going to {target}`); without it, the verb with `-ing` (`firing`). Sight shows it after a seen character's health (`Kell (20/20 hp, firing)`), and a sound its maker makes while seen is not told again. The handler's `args` are typed from `args` (`{ item: 'id', offer: 'number?' }` gives `{ item: string; offer?: number }`); a stock verb's args are typed from its stock args. `help` is one line shown after the verb in the prompt's verb list (`shoot(target) — needs a clear line of sight`); stock verbs have theirs too. Adding the same name again binds or replaces the handler, and changes its `seen` and `impact` when given ([Impact](#impact)); a host handler replaces a stock one. `v.addAlias(name, { args?, help?, arc, watch?, who?, rearm? })` is a verb that runs an arc (see Laws). |
| `v.cooldown(name, seconds)` | Each character waits `seconds` after it ran the verb before it may again (`VerbDef.cooldown`). A kit's `cooldowns` (`{ say: 5 }`) wins over it. A step on a verb still cooling down fails with how long is left (`say: ready again in 12s`), rather than wait, so a program goes on to what it can do; `isReady(me, verb)` reads it, and `choose` leaves out a choice that begins with it. |
| `v.remove(...names)` | Removes the named verbs' schemas and handlers. Missing names are skipped, and calling it with no names does nothing. |
| `withDefaultKit(kit)` | An object or a `(body) => kit` function, used when a character or collective spec has no `kit` (a collective's characters included). Like any kit, it is fetched every tick. |
| `v.withGate(fn)` | Runs before every host verb, with the full call of the character running it. Return a result to refuse the step (during a cutscene, or after a fight is won); return `undefined` to let it run. |
| `onVerb(fn)` | On the director: a catch-all for verbs that have no handler of their own. The one `on*` that sets rather than adds, since it answers how the step went. |

Pass these groups to `addStock` spread out, as in `v.addStock(...STOCK_MOVE_VERBS)`:

- `STOCK_MOVE_VERBS`: `go_to`, `follow`, `flee`, `wander`. `go_to(target)` walks into reach. `follow(target, distance?)` never ends on its own: it keeps within `distance` of them (default: arm's reach), closing in again whenever they get farther. `flee(from, distance?)` takes the cheapest route out of range that keeps well away from them, and ends once it has stayed `distance` away for 3 s. `distance` defaults to the geometry's `nearRadius` (what `nearby()` counts); if there is none, `flee` fails and asks how far.
- `STOCK_ITEM_VERBS`: `use`, `pick_up`, `drop`, `give`, `examine`.
- `STOCK_MIND_VERBS`: `say`, `wait`, `pass`, `remember`, `think`, `set_goal`, `drop_goal`, `finish_goal`, `set_identity`, `watch`, `unwatch`, `focus`, `unfocus`.
- `STOCK_ARC_VERBS`: `if`, `law`, `unlaw`, `when`, `loop`.
- `choose` (`CHOOSE_VERB`) comes last in `STOCK_VERBS`. It is withheld from any character or collective without a System One.
- `STOCK_TRADE_VERBS`: `offer`. It is registered with the rest but left out of `STOCK_VERBS`, so a kit only grants it where there is trade.
- `STOCK_HOLDER_VERBS`: `enter`, `leave`. Registered with the rest but left out of `STOCK_VERBS`, so a kit grants them only where something holds characters (`transfers.getHolder`).

The verb catalog is shared (`director.verbs`). What a character or collective may use is its **kit**, which is fetched every tick: either a plain object (mutate it, or use getters) or a `(body) => kit` function. Registering a verb does not grant it. `withDefaultKit` is the usual grant, and a spec's `kit` overrides it. Fetching the kit every tick is cheap, but **changing** what it grants is not, because the verb list is part of the prompt prefix (see [Prompt prefix](#prompt-prefix)).

```ts
interface Kit { verbs: readonly string[]; senses?: readonly string[]; tools?: readonly string[]; dials?: readonly string[]; cooldowns?: { readonly [verb: string]: number } }

director.withDefaultKit({ verbs: STOCK_VERBS });
director.addCharacter('Holt', { mind: {} }); // default kit
director.addCharacter('Baker', { mind: {}, kit: vendorKit }); // same object; mutate later
director.addCharacter('Cook', { mind: {}, kit: (body) => kitFor(body) }); // callback
```

Every character and collective needs a kit, either its own or the default one, and a fixed kit must name some `verbs`; otherwise the runners cannot be wired (`connect()` rejects). A collective's kit is what its mind may write. Each of its characters runs steps with its own kit, and the roster tells the mind what each one cannot do. Leaving out `senses` or `tools` means all registered senses or tools, and `[]` means none. Wiring also fails if a kit grants a stock world verb whose `withWorld` part is missing (and no host handler or `onVerb` covers it), or names a verb, sense or tool that is not registered. `recall`, `observe` and `roll` are always registered, `earshot` is registered with talk, and `see_map` with a map.

**Senses** are always in the user message, written in English (the `scene`, what is carried, events). **Tools** are called on demand (`recall`, `observe`, `see_map`). `roll` rolls dice in a thought and answers each die and the total (`2d6+1: 4, 5 + 1 = 10`), drawn from the director's seed so the same mind rolling the same at the same game time draws the same; it is offered to gamemasters (their default kit has it), and `withDice({ canRoll: (mind) => … })` says whose minds instead (`() => false` for none). `find` names what a mind's last look left out (`withSight`'s `limit`, or a gamemaster's `notice`), offered while it left something out; a gamemaster's default kit has it too. A kit's `senses` and `tools` lists only allow some of what you registered; they do not add anything new.

The prompt, the JSON schema and parsing all use the kit of the mind's owner. A step whose verb is not available fails closed. `character.verbs` is the catalog; `character.activeVerbs()` is what the character may use this tick. Assign `character.kit` when the grant actually changes, not every frame.

Handlers receive a `RunnerCall`: `{ verb, args, runner, body, signal, isGranted, stopped, score, isMet, grader, wait }`. `runner` is who runs the step, of the class the verb was added for, and `body` is its body (`director.bodyOf`, see [Bodies and the world's things](#bodies-and-the-worlds-things)). What a step does with its runner is a function over the call: `goTo(call, target)` and `goToPoint(call, at)` move a character, and a game writes its own for its own runners the same way, ending with `call.stopped()` where that gives a result. `isGranted` is set for a step run though the kit lacks its verb, by what grants it (an item's effect, an alias): a handler's own check of who may run it lets it through, as the kit does. A step whose character has no body fails with `not in this scene` before any handler runs.

A collective without a commander has no body. Its mind is offered only its own verbs and `wait` (which runs on the director's clock), and any other host verb fails with `you are not a character in this scene; command one of your characters to <verb>`. Its tools and articles look out from its first character in the scene, and it gets no earshot, since it never speaks.

A formation lines up `character.squad`: the characters that were last issued a program together, this one included. The arc running now is `character.arc`, at step `character.verbIndex`; the mind's last arc is `mind.lastArc`.

The library does the mind's half of every verb, so handlers only need to change the world:

- **`id` args are real IDs.** The model may write its own name for a character (see [Names](#names)) or an expression that picks one (`cleave(others.filter("enemy").minBy(u => u.hp))`). The mind turns names into IDs as it reads the reply, and an expression becomes the ID it picks. An expression that picks no one fails with that reason before the handler runs. Plain names the library does not know are passed through for the host to judge (`no such place Cottag`).
- **`until=` and `within=` are the runtime's, on every verb.** `until` is a watch that stops the step once it is met (the step is then done); `within` is game seconds after which it stops (the step then failed, `until not met after 20s` or `not done after 20s`). Neither is listed in a verb's help, and `replySchema` offers both on every verb. A verb that is stopped so sees `call.signal` abort (its reason `'until'` or `'within'`), its moves and waits end at once, and a verb that can still say how it went returns that, as `wander` does with what it saw. A verb declares `until` itself only to read it, as `wander` steers by it and `wait` fails when its time runs out first.
- **Steps run in order; `A while B` runs B during A.** Each step starts once the one before has ended (`;`, a new line, `&&` and `||` alike). `go_to(Well) while say("Follow me")` speaks while walking: B is a step or a `{ … }` block, and is A's `while` arc (`WHILE_ARG`, a runtime arc arg every verb takes, JSON `"while":[…]`). Either side may be a verb with a body (`loop { … } while say("Off I go")`, `follow(Bram) while { … }`), and it repeats from the right (`A while B while C`). `while` binds tighter than `&&`, `||` and `;`: `go_to(Well) while say("Follow me") && examine(Well)` examines only once the walk worked. A statement that starts with `while` is refused ("while joins two steps: A while B"). Both parts start at once; the step ends once both have, ok only if both are, else as the first to fail, and a stopped A stops B. A part's step waits while the other holds a channel it needs (`VerbDef.channel`): `go_to(Well) while examine(Well)` examines on arrival. A's `until=` and `within=` end both, a reaction over it holds both (a step of B under way stops and runs again after it), and an endless part makes the whole endless for what follows it. The host runs B's steps through the same `StepExecutor`, and a prompt marks each running part with its channel (`← now, 3s, body`). A save keeps a running B as a save of its own inside its step's. A text reply streams a root statement once the token after its `)` or `}` is no `while` or `else`. A root step that never ends (`follow`, a `loop` with no end, or a step whose `while` never ends) is never streamed: valid only last, it starts once the reply is whole.
- **`watch` args are checked, then asked.** Bad syntax or leftover English (`filter("trees")`) fails before the host runs. `call.isMet('until')` tells you whether the watch is met now, and `call.score('until', point)` asks how well it would be met if this character stood at `point`. `call.grader('until')` gives that for a graded watch only (a number, such as a `count`), none for a yes/no one, which tells no spot from another: `wander` scores its leg ends with it.
- **Moving and waiting are the library's job.** `goTo(call, target, { within?, check?, crowd? })` moves this character into reach of `target` (or `within` that far), following it as it moves, and stops sooner once `check` returns a reason. `goToPoint(call, at, { within? })` moves it to a point, and `call.wait(seconds)` lets game time pass. All three end, `stopped`, when the step is aborted. A host verb that needs to be somewhere first (`heal`, `sit`) awaits one of them, and keeps only its own rules.
- **Verbs internal to the mind never reach the host:** `remember`, `think`, `set_goal`, `drop_goal`, `finish_goal`, `set_identity`, `watch`, `unwatch`, `focus`, `unfocus`, `say` when a `TalkFeature` is added, and `wait`. `wait` lets game time pass until `seconds` is up (default 1, or 20 with `until`, which then fails it; with a `within` and no `seconds`, as long as that allows), the runtime ending it once its `until` is met, and an aborted arc ends the wait. Only bind your own `wait` handler if waiting must do something in your world.

The argument kinds are `id`, `string`, `text`, `watch`, `expr`, `law`, `number`, `count`, `string[]`, `bundle` and `arc` (add `?` to make one optional), each given as the kind or as an `ArgSpec` (`{ kind }`). A `bundle` is `{ [item: string]: number }`, and a `count` a whole number or `true` for no limit. An `expr` is any other expression (`command(who=units.filter("Archer"))`), and a `law` is a law's name. A mind stores every `id`, `watch`, `expr`, `law` and `arc` argument in IDs. `text` is prose: unquoted, it runs to the closing `)` or to that verb's next `, key=`, so commas and apostrophes need no quotes (`say(Hello there, BridgeKeeper's friend, to=Player)`). Use it for any argument a model fills with a sentence.

An `ArgSpec` may also narrow what its argument holds: `names` (the only values), `min` / `max` / `integer` for a number, and for an arc `subverbs` (the only verbs inside it, at any depth) or `not` (every verb but these), `maxSteps`, and `depth` (how many arcs deep its steps may nest more; 0, none). Whatever its verbs say, an Arc nests at most `MAX_ARC_DEPTH` (4) arcs deep, where groups, an `if`'s arcs and a `while` do not count; a JSON reply that nests deeper is stopped as it opens the arc too deep (the reply schema cannot say it). `syntax: 'expr'` makes a watch or expression parse, and `custom` adds rules of your own (`{ check(value), help?, schema? }`). `VerbDef.whenInside` narrows a verb's args where it is written inside another verb's arc, the nearest one (`whenInside: { 'law.arc': { seconds: { max: 10 } } }`; `*.arc` is any), and `verbs.constrain('wait', 'seconds', { max: 10 }, 'law.arc')` does the same to a verb already registered. Constraints only narrow: where several apply, an argument holds what all of them allow, whatever the order. The validator enforces each one, sending a broken reply back for repair (`wait inside a law: seconds is at most 10`); each verb's help line says them in a few words (`seconds at most 10 inside a law`); and `replySchema` writes what JSON Schema can say (`enum`, `minimum`, `maximum`, `integer`, `maxItems`, and the verbs a narrowed arc may hold, in `$defs` of its own such as `arc_in_law`).

### Perception

Senses go into the user message on every thought, and tools are called on demand. `withSenses((s) => s.add(name, sense))` and `withTools((t) => t.add(name, spec))` replace any sense or tool with the same name, and both reach every mind at once, after the first tick too.

| | |
| --- | --- |
| `withSight({ look, limit, relevance, near, fade, kindShare })` | The stock sense `sight` (`SightFeature`). `withStringifiers({ bearing })` says how where things are is told, by the world's axes, as the closed enum `BearingMode`: `BearingMode.Relative` (default, `Woman 12m to your right`), `BearingMode.Absolute` (`Woman 12m south`, eight compass points, north along `axes.forward`, east along `axes.right`) or `BearingMode.Both` (`Woman 12m to your right (south)`). In 3D, a thing more up or down than away (steeper than 45°) is `above you` / `below you` in every mode, `above you (north)` in `BearingMode.Both`; a 2D game never says either. Heard sounds are told the same way. The values are the closed enum `Bearing` (`Bearing.AheadRight`, saved as `ahead_right`). `look(body, only?, viewer?)` returns a `Sight` made of `SeenObject[]` (with `point` vectors); a gamemaster, which has no body, looks from its `vantage`'s, and is handed as `viewer` so the game can tell (it notices everyone with a body), its look read as its own; asked whether one sees another, it is handed that one's id as `only`, and may answer with that row alone (or none), which spares a big world a whole look per pair. `limit` is the default maximum number of sight clauses (phrases that `formatSight` cannot merge any further), the ambient line aside; a spec's `sightLimit` overrides it. Under a limit a mind sees what it has most reason to look at: each thing ranks by its heaviest `SightReason`, `seen` (its kind was shown the look before) 1, `in_arc` (named by an Arc it wrote lately, whether its steps ran, failed or wait) 3, `looked_at` (straight ahead) 4, `mentioned` (in its goals or the last line it heard, by name, kind or tag) 4, `asked` (`find`, `observe`, or its `sightFocus`, times how well a thing fits) 5, `near` (the nearest `near.most` within `near.within` paces, default 8 within 6) 6, `prominent` (a character, or `always`) 7. A collective's own characters are never left out. `relevance` sets the weights (0 turns one off), and each reason is worth `fade` (default 0.8) times as much each look after it arose. No kind takes more than `kindShare` (default 0.5) of the limit, so a forest never fills the view; of one kind it keeps those nearest the one looking, then those nearest what its last Arc named. A thing's kind is its `SeenObject.kind`, else a character's role (`Figure` with none), else its id without its number (`Oak3` is `Oak`). `getSight().drawAttention(mind, words, reason, near?)` gives a mind a reason of the game's own (weighed as `relevance` says, else as `asked`) to look at what `words` name, by id, kind or tag; a state that lasts is a pinned `sightFocus` instead. A mind's reasons are not saved: they fade within a few thoughts. `withStringifiers({ unit })` is the unit distances are given in (`m`, `pace`, `foot`), and defaults to `pace`. Called again it configures the same feature: a scene may set only the cap. Without `limit` there is no cap, and sight shows all it sees in `sightFocus` order. `notice` says who notices what has a tag (`tree: 'isCarrying(me, "Axe")'`, or a list of `NoticeRule`s `{ when, note? }`, the first that holds adding its note to the row): a thing with a listed tag is seen only while one of its rules holds for the one looking, a gamemaster too. A gamemaster is shown what it does not notice only while it has a reason of its own to look at it (`mentioned`, `in_arc`, `looked_at`, `asked`): "remove the tree" shows it the trees. A gamemaster whose last look left things out is told after its sight how many of each kind: what it does not notice as `Hidden from you: 14 Tree, 2 Boulder.`, whose names it cannot know, and what the limit left out as `Left out of your sight to keep it short: 30 Barrel.`, which it may act on by any name it knows. The tool `find(kind, near?)` names them: offered to a gamemaster while its last look left something out and where its kit has it, it asks after that kind (`asked`) and names up to `findLimit` (default 20) nearest first, to `near` (a thing it sees) or else to where it looks from, each told from the nearest thing it sees (`Oak3 5 paces north of Well`), and how many more there are. Its answers stay in the thought word for word (`ToolSpec.isKeptWhole`), never summed up by `withLookupFacts`. A game that lets some viewers notice more gives the rule a test of its own: `tree: [{ when: hasAxe }, { when: 'me is "Ranger"' }]` lets rangers see trees too. A gamemaster, which has no body, is asked its rules in its own view, where a watch rule holds or not and a callback never does. `fieldOfView`, in degrees across centered on where the looker faces, narrows a look: a cone (`fieldOfView: 180`, nothing past its edges), or tiers as distance has them (`{ clear: 120, dim: 180, vague: 220 }`: dim, then vague toward the edges). A spec's `fieldOfView` wins; without one a look is all around, and `observe` always is. Three tags in a `SeenObject`'s `tags` mean something to sight (`RESERVED_TAGS`): `character` (someone who acts: listed first), `landmark` (fixed: what other things are placed relative to) and `item`; none of them is folded into a crowd phrase. |
| `withWorld({ getInventory })` | The stock sense `carrying` (`InventoryFeature`), there once the world has `getInventory`, and told after `sight` whatever the order of the calls. `getInventory` returns an `Inventory` bag of `ItemRow`s, or nothing for what holds nothing: the game's `id` for each stack or copy, kept from the ground into a pack, its `type`, `count`, `state` and a `note`; its `held` lists the ids of the rows in hand, main hand first, for item behaviors. Rows a mind cannot tell apart read as one (`Bread x12`); a copy that needs a name of its own is named in that mind's book (`Sword2`), and each step that names it means that copy. A feature adds its own words on a row with `itemWords` (a name, words on its state, a line on how to use it). The list ends by saying that nothing else is carried, so a role that often carries something does not suggest it carries it now. Each row as its holder reads it, its count too (`BridgePass x3`), and its purse are news to it when they change (see Memory); the world's `getItemNews(row, shown)` says otherwise for a row: `row.type` keeps a count that changes with every shot unnoticed, an arrow's, and `undefined` makes the row never news. |
| `withKnowledge({ pages, mentions? })` | What minds know about the world (`KnowledgeFeature`). `recall` searches these articles alongside memory (see [Knowledge](#knowledge) below). |
| `withSenses((s) => s.add(name, (body, mind) => text))` | A sense of the host's own; returning `undefined` leaves it out of that think. Each of its sentences or lines (an object's, each field) is news when it changes, numbers aside, so `Gate 3 paces ahead` and `Gate 2 paces ahead` are the same. A `SenseReading` says what is news instead: `new SenseReading(`Arrows: ${n}. Wind: ${wind}.`, [`Arrows: ${n}`])`, compared as written; with `[]`, nothing it shows is ever news. |
| `withTools((t) => t.add(name, spec))` | A tool of the host's own. `spec` is `{ description, parameters, offered?(mind), isLookup?, isKeptWhole?, handler(body, args, mind) }`, the first two also as functions of the mind; `offered` says whether it can work for a mind (`see_map` for a model that sees); `isLookup: false` marks one that looks nothing up (`roll`), and a mind offered no lookup is not told how to look things up; `isKeptWhole` keeps a thought's lookup turns word for word once it has answered (`find`'s names), never summed up by `withLookupFacts`. `director.tools` holds the built-ins first (`recall`, `observe`, `earshot`), then features' (`see_map`; knowledge replaces `recall`) and the host's in the order added. A mind's prompt and reply schema list only the tools it is offered, less what its kit's `tools` leaves out. |
| `t.add(name, searchTool(spec))` | A tool that looks ahead in a game for the mind that calls it (`chess_move`, `plan_build`): the best moves from where it stands, each with its chance to win and the line expected after it. `spec` (a `SearchSpec`) gives the state as its caller knows it, the moves out of any state, and how good a state is; the game computes, the model decides. |
| `s.remove(...names)`, `t.remove(...names)` | Missing names are skipped, and calling it with no names does nothing. |

`Sight.self.id` is the character's name. What light does not reach from where it stands (`getClarity('light', …)`) is dropped from what `look()` returns, but for objects everyone sees (`always`); without `getClarity`, all of it is seen. Who a character notices at all (a player hidden from NPCs) is `look()`'s own call. With sight, the `observe` tool sees by sight's clear, dim and vague tiers at `observeRangeFactor` (default 2) times its `range`: a dim one answers with "too far to make out clearly; get closer to see", and no name resolves to one vague or farther. Without `withTools`, the host adds no tools, but the built-in `recall`, `observe` and `see_map` still appear when their features are on.

**Leftover English** is the plain words sight uses for unnamed things in a group, like `trees` or `house`. They are not names, so watches and verbs refuse them and point to the right name instead.

#### Knowledge

`withKnowledge({ pages, mentions? })` gives minds articles about the world. `pages` is `{ name, aliases?, text }[]` or `(body) => pages`. `recall` searches the articles alongside memory and answers in rows, memories first (`- text`), then at most 2 articles (`- Name: text`), so a mind knows the world the same way it remembers it.

Articles also come to a mind unasked. When a name or alias was said or heard recently, its article appears under short-term memory: at most `mentions` per thought (default 2, or 0 for none), and the same article not again for 5 thoughts. Mark the things a character can carry with `item: true`. Their mention then always says whether this mind carries one ("FireMushroom (you carry none)"), so a claim made in talk sits next to the truth for both speaker and listener. A name in a failed verb's reason also brings its article in, under that result.

`crowdKnowledge({ name, tag, inside })` builds an article for a crowd of leftover things from `formatSight` (a bunch of them around you). Query leftover English (`trees`, `house`) or a place someone mentioned (`forest`) to find the Capitalized type. An empty query lists the known topics. Articles stay out of the standing prompt prefix.

### Bodies and the world's things

The library knows characters and collectives by **ID**, and a mind goes by its owner's ID. The library does not know your `World`.

- **A character's body** is what the world's `find` returns for its ID (`withWorld`). Its type is `TEntity`, the game's own, and the library never looks inside it. Verb handlers, senses, kits and sight are all handed it. A character the world finds nothing for, or one that has fallen (`hasFallen`), has no body, and without a world no character has one; its host verbs then fail with `not in this scene`. `director.bodyOf(id)` returns it. A mind senses through its voice's body. Generic parameters follow one rule: they start with `T` (`TEntity`, `TRunner`, `TArgs`), so a slot the host fills never reads like a library type.
- **What watches see** comes from the world's queries (`withWorld`): `getThings` lists the characters and things watches read (`others` for those tagged `character`, `items` for the rest; default: the director's characters that have not fallen), `getTags` and `getFields` say what each is and holds (`others.filter("Undead")`, `me.gold`), and `getHealth`, `getInventory`, `isOpen`, `isReady` and `getNamed` (a word of the game's own: a list, a flag) unlock their functions. A bare name no listed thing answers to is what `find` finds. Everything else the director fills: geometry (`distance`, `nearby`, `isFacing`, `isLeft`, `pathDistance`, `manhattan`, …) from the `withWorld` poses and routes, and `nearRadius` for `nearby()` and `isNear()` without a radius; `canSee` from light passing (`castRay`, `getClarity`, else sight); its cache, `hasHeard` and `prev`. A verb that asks what would be true were the character elsewhere (`call.score(arg, point)`) moves `me` there itself, so the world never answers for a place it is not.
- **`withFunctions({ name: (args, { catalog }) => value })`** adds the game's own watch functions (`isLit(Torch)`), over the built-in and features' ones; `catalog.point(who)` measures where someone is, as if `me` stood where a verb asks. **`withStringifiers({ groupers, groups, relations, details, decimals, unit, bearing })`** words the game's things wherever a mind only reads them; a name, which a mind reads back, is `withNames`'s alone. `groupers` are rows over `GROUPERS` (`attached`, `crowds`, `pairs`): each a `Grouper`, `{ tier, group(things, look) }`, that folds some of what a character sees into one phrase and leaves the rest to the others, the strongest claim first (a higher `tier`, a nearer and tighter group). It returns a `SeenGroup`, `{ text, things, at?, kind?, becomes? }`, whose `text` holds holes sight fills: `{count}` how many it took, `{distance}` and `{where}` the way to `at`, and `{name}` a throwaway name that leads to `at`; with `becomes`, the group stays in the look as that one thing, worded `text`, for others to fold further (`Bread and Key in Chest`). A game adds its own (a `rings` row whose group's text is `'a ring of {count} stones {distance} {where}'`, its things the 9 stones and `at` the nearest, reads "a ring of 9 stones 30m ahead") or puts its own in place of a stock one, and `groups` lists which run (default: every row; `groups: [Grouping.Attached]` folds nothing but what stands on or in another). The stock `crowds` row is `crowdsOf()`: three or more things sharing a tag, farther off than sight's `near` distance, as one phrase by tag, with `{plural}` and `{tag}` too, its distance and direction to the crowd's middle and its name to its member nearest the one looking: "20 trees 20m in front of you, TreesA", and `{ crowds: crowdsOf({ trash: 'Trash ({count} things) {distance} {where}' }) }` reads "Trash (7 things) 30m ahead". `{name}` is lettered as a figure not made out is (`FigureA`) in that mind's book, never one the book already holds: a step that names it means that member, so `go_to(TreesA)` walks to that tree, and the name stays while anything the mind holds uses it (a program, its last prompt, a memory), however clearly the tree is made out. `relations` are rows over `RELATIONS`, how two things read as one phrase by `SeenObject.attachMode`, `{figure}` the thing and `{ground}` what it is on, in or by: in `look`, `{ id: 'Cat1', attachedTo: 'DinnerTable2', attachMode: 'on' }` reads `Cat1 on DinnerTable2`, `near` words two things close together that nothing else relates (`Rosa next to a crate`), and a relation of the game's own is a row of its own (`riding: '{figure} riding {ground}'`). `details` are rows over `DETAILS` (`owner`, `hp`, `note`, `looks`, `doing`, `carrying`, in that order, a game's own before `carrying`), each `{ words: (thing, where) => text, fields?, dim? }`: its words, or nothing to leave it out, `where` a `Wording` (`Sight`, `Roster`, `Choice`); the fields of a seen row it tells; and whether it is told of what is only dimly made out (a dim row is shown without the fields of the rest). Health is worded by its `hp` row wherever sight, a roster, a unit file or a System One's choice tells it. `decimals` (default 1) are those of a number that is not whole in `observe`'s answers, `{holes}` and text args; a whole number is written bare. `unit` and `bearing` are how distances and directions are told in sight, heard sounds and noisy verbs' help. **`withFunctions`** takes one set per director: a second call replaces the first; a second `withStringifiers` keeps what it leaves out.

Verbs need objects and watches need measurements; the same body serves both.

### World

`withWorld(world)` describes the game's world the way the stock verbs need it. `TEntity`, the director's type argument (`new ArcDirector<GameObject>()`), is the game's own type for things in its world (a GameObject, an ECS entity, a record); the library never looks inside one, and `director.world` keeps it. `find(id)` **is the only place an ID becomes an entity**. Every other part receives entities, so the game never looks anything up twice. When `find` returns `undefined`, the verb fails with "no such …" or "… is gone" before any other part is called. Things that change hands stay IDs (a `Transfer`'s `thing`, the item type, with `itemID` where a step meant one row of the holder's, `useItem`'s item, and `examine`'s target), because which Bread is meant depends on whose pack it is in, and that is the game's call.

**Queries** (`find`, `get…`, `hasFallen`, `castRay`, `getClarity`, `getPassage`, `canOffer`, `canPickUp`, `validateTransfer`) only read the world, and may be called at any time, often. **Commands** (`steerToward`, `transfer`, `useItem`) change it. A part that unlocks verbs is given whole or not at all: `geometry`, `routes` and `transfers` are objects of their own. Each part unlocks some verbs:

| Part | Kind | Unlocks |
| --- | --- | --- |
| `geometry`: `axes`, `getPose(entity)`, and optionally `getReach(character, using?)`, `castRay`, `getClarity` and `tiling` | query | `tiling` tells gamemasters and judges how a world that is not free-form is laid out, so they take its shapes for right: `Tiling.Land` (the land is square tiles), `Tiling.Structures` (walls and buildings too), `Tiling.All` (things too), or the game's own words. Watch geometry: `distance`, `nearby`, `isFacing`, `isLeft` / `isRight`, `manhattan`, …; sight's bearings, hearing, regions. `routes` and `transfers` need it. A talk-only game leaves it out. |
| `routes`: `getNeighbors(point)`, `steerToward(character, point)`, `stop(character)`, and optionally `getPassage(character, from, to)` and `createAt(pos)` | query, command | `go_to`, `follow`, `flee`, `wander`, the collective formations (`spread`, `circle`, `hold_line`), `pathDistance` / `isReachable`, `call.goTo` |
| `getDescription(character, target)` | query | `examine`. Returns `NamingText`: `(name) => `${name(target)} is asleep`` names whoever it names as the examining mind does (a plain string names no one). |
| `hasFallen(id)` | query | Tells the fallen from the gone. A collective's `units` and roster leave out a character that has fallen (dead, knocked out, destroyed, but not gone: `find` still has it) and its prompt lists it under `Fallen:`; a verb aimed at it fails with "… has fallen", not "… is gone". Without it, a member stays on the roster until the game calls `removeCharacter`. |
| `geometry.castRay(medium, a, b)`, `geometry.getClarity(medium, a, b, hit?)` | query | What sight sees and how clearly, the watch functions `hasSightline` / `hasJustSeen` / `hasLostSight`, and how sound gets round things and which sounds are muffled (`withHearing`). Without it, nothing blocks sight or sound. |
| `transfers`: `transfer({ verb, kind?, thing, from?, to?, quantity? })`, and optionally `validateTransfer(move, deal)`, `canOffer`, `canPickUp`, `getOwner` and `getHolder` | command, query | `pick_up`, `drop`, `give`, `offer`, `steal` (`withStealing`); with `getOwner`, ownership in sight and the watch functions `owner` / `owns`; with `getHolder`, `enter` and `leave` |
| `useItem(character, item, target?)` | command | `use` |

- **Positions and directions are arrays of numbers**, in world space, with however many dimensions the game uses: `[x]`, `[x, z]` or `[x, y, z]`. A position is always called `point`. A direction is named for where it points (`facing`, `up`) and is a unit vector. **`geometry.axes` says which way is which**, and has no default: `{ forward, right?, up?, handed? }`, where `forward` is north and where a thing faces at rest, `right` east, `up` up. A 3D game gives `forward`, `up`, and `right` or `handed` (`'left'` for Unity and Unreal); a 2D game `forward` and `right`; a 1D game `forward`. Presets: `Axes.Unity` (+Z forward, Y up, left-handed), `Axes.Unreal` (+X forward, Z up, left-handed), `Axes.Godot` and `Axes.ThreeJS` (−Z forward, Y up, right-handed), `Axes.Plane` (`[x, z]`, −Z ahead, +X right) and `Axes.Screen` (`[x, y]`, y down). `withWorld` checks them: lengths are made 1, and axes not at right angles throw. `getPose` returns `{ point, facing?, up?, size? }`: a pose's right hand comes from `facing` and `up` in the axes' handedness, so left and right mean what the game means by them; `up` is only for one whose up is not the world's (flight, space, planets); `size` is its radius: distance, nearness and reach (`distance`, `nearby`, `getReach`) measure edge to edge, between middles less both sizes, the same both ways. A house gives its half-width, a vendor behind a counter the counter's depth, so arriving at its edge counts. A route to a thing no step leads onto (a pond, a fountain) ends beside any point its `size` covers. Formations lie on the ground the axes span. A seen thing's facing is told to the naming policy (`withNames`) relative to the one looking (`NameTarget.sighting`: its distance, clarity, facing in the looker's own frame, and bearing), so the game decides side and face from it.
- **Earshot is not reach.** Someone can be within talking range and still out of reach (across a river, or on the phone). The earshot sense marks them with the same blockers a failed move names: `Angler (unreachable, blocked on the way: Bridge is raised)`. A failed move remembers whom it could not reach (`ArcResult.unreachable`). An arc that opens with the same verb toward them is refused in the same thought while the way is still blocked, and goes through once it opens. A thought whose reply never became a valid arc, even after repairs, runs nothing whose end would wake the mind again, so the mind thinks again, with `think failed — your reply was not a valid Arc: …` as its last result, or `… your plan cannot run: …` when the arc was well formed but the world rules it out.
- **Routes are the library's job; what stops what is the game's.** Three parts split it: points at coordinates, the graph, and what a step costs. `createAt(pos)` makes a new point of the game's own at a position, at exactly its coordinates, never moved: on a grid one that knows the tile it is on, on a navmesh one at that spot. It never looks up the nearest point the graph has: a route starts on the point made where the character stands, and ends on the one made on the destination. Without it, a position is its own point. `getNeighbors(point)` is the shape of the world: the points one step from a point (grid cells, a navmesh polygon's points, a weighted network of waypoints, a line), the same whoever asks and whatever is open, and only points someone can step to. It answers for any point, one `createAt` just made too: on a navmesh it finds the polygon the point lies in, and a waypoint network gives the waypoints in sight of it. `getPassage(character, from, to)` is the passage the character has from a node to its neighbor (a `Passage`), so its size and what it carries count: a child fits a gap a knight does not, and a locked door names the key it carries. It returns `{ weight }` for an open step, `{ blocked, by? }` for one something stops for now, or `undefined` for none; without it, every step is open. The library runs A* over the steps: a route leaves through the steps out of where the character stands, and ends through the steps into the destination. A step is asked the way it is walked, so a ledge you may drop off but not climb, or a destination inside a wall, gives no way in. A step costs its length times its `weight`, which defaults to 1 and counts as 1 when less; raise it to route around crowds or rough roads. A character's way is searched for over several ticks where it is long (8000 points a game second among all who search, never fewer than 128 a tick), the character standing by meanwhile, so no tick waits on it; a way to a target that stays where it is is kept while no step ahead closes or grows dearer, and searched again when one does. Points may be the game's own type (`HostWorld<TEntity, TPoint>`), coordinates with its own fields on them, such as the tile a cell is: the search hands back exactly the points `createAt` and `getNeighbors` made, never copies. A `blocked` step ("EastDoor is locked — you carry IronKey") is avoided. When there is no open way, the move fails, naming every blocker on the way there, cheapest first, so a mind facing two locked doors learns about both and can pick the one it has the key for. In the reason, say what this character could do about it. Nothing standing at `from` stops it.
- **Sight and sound are the game's too.** `getClarity(medium, a, b)` says how clearly a medium goes straight from `a` to `b` across a room, for any two points: 1 clear, 0 blocked, between for fog or a half-shut door (anything above 0 passes). The library asks `Medium.Light` (sight) and `Medium.Sound` (hearing). `Medium` is open: a game asks its own for its own verbs (`'smell'`), and its `getClarity` answers them too. Nothing standing at `a` or `b` stops it, so no one hides themselves or the one looking; a line that starts or ends inside something that stops the medium (a wall cell) is stopped. With `castRay(medium, a, b)`, the first thing in the way (`{ distance }` and whatever else the game hands back), the library casts once and asks `getClarity` only on a hit, with that hit: light through glass is the game casting on from it. Each character sees and hears by a medium of its own, from its body (`withSight({ medium })`, `withHearing({ medium })`; default `light` and `sound`): x-ray, thermal sight, a ghost that hears through walls. The world's physics stays the same for everyone. Sight rows may carry `clarity` (0 to 1, from the game's `look`, which knows the lighting and the weather); see `SeenObject.clarity` for what lowers it. The library multiplies it by its own part, distance (`withSight({ range })`, by default clear to 20 paces, dim to 35, vague to 50, then out of sight) and what light lets through (`getClarity`), and words each row by its tier: clear, whole (`Mira (4/12 hp, buying bread) 3 paces in front of you`); from 0.2, dim, without health or doing (`Mira 3 paces in front of you`; the game's `note` says why); from 0.05, vague, by its kind and the mind's letters for it (`FigureA 3 paces in front of you`, `BookA` with `SeenObject.kind`, else `SomethingA`); under that, left out. Text changes only as a tier is crossed.
- **The library moves characters; the game animates them.** While a character moves, `steerToward(character, point)` is called every tick with the position of the next waypoint (never a direction), and `stop(character)` when it is to stand still. It returns whether the character has reached `point`, by the motor's own measure. Speed, collisions, animation and how close counts as arrived all stay in the game, so the library needs no notion of units. A character that makes no progress gets a new route, and then fails with `stuck`. Without `routes`, characters do not move, and `call.goTo` only succeeds when the character is already in reach.
- **`getReach(character, using?)`** is how far a character reaches, edge to edge, to act on something and to count as being there (default 1). It is only about the reacher: a big target says so by its own `size`. `using` says reach for what: an item (`'Sword'`) or a verb (`'steal'`). A verb's move reaches with its `with` (`strike(Wolf, with=Sword)`), else the verb (`call.goTo(target, { using })` overrides); left out, it is bare-handed, or as the game sees it, with what it holds now. The library measures in reach itself: a collective's roster marks who is `(in reach)` or `(out of reach)` of `getReach(me)`, and `(in reach, no clear shot)` where light does not pass between them (asked only of those in reach, through `castRay` / `getClarity`; clear without either), and a thief sees what others carry within `getReach(me, 'steal')`.
- **Crowds share a character instead of piling onto it.** When several characters are bound for the same character, each move takes a `Crowd`. With `line`, the first stands at the target's serving spot, its spec's `servingSpot: { ahead, aside? }` in the frame it faced when the line formed (`getPose`'s `facing`): `ahead` paces in front of its middle, `aside` to its right (negative, its left); default one pace in front. It walks in along the line, going round to its back when it comes from the side, so it ends facing the target, and where its route stops short of the spot (the host's motor), steps on straight to it, or until in reach. The spot wins over reach: it never steps past the spot, so it never presses into whom it came to. The rest queue one behind another, `spacing` apart, out past the spot. Each moves up when the one ahead is done, and waits its turn even in reach. Use it for whoever serves one at a time, such as a vendor. With `ring`, each takes the nearest free place round the target, just inside reach, and anyone past a full ring waits in the next one out. A place stays taken while its taker stands in it. Use it for many at once: a foe, or a speaker. With `none`, each goes straight in. A crowd place it has no way to reach sends that character straight in. Three levels set it, and each overrides the ones after it: a move's own `call.goTo(target, { crowd })`, then the target character's spec `crowd` (`'line'` on a vendor), then the director's `withWorldVerbs({ crowd: { crowd?, verbs?, spacing? } })` by the verb that moves them (`{ crowd: 'ring', verbs: { offer: 'line' } }`). `withRPG` sets `ring`, with `line` for `offer` and `give`. Otherwise, as with `withRTS` and `withMOBA`, the default is `none`. A move to a thing or a point takes no crowd unless it names one.
- **Trades are offers, and nothing changes hands until one is taken.** `offer(to?, give?, get?)` names what this character hands over and what it wants back, each as a bundle (`{"gold":5}` or `{"Egg":12, "Milk":3}`). If `to` already offers that or better (in an offer made to this character, or else a standing one), the character walks until both are within each other's reach (`getReach`, default 1) and it may make an offer to them (`canOffer`), and then both sides change hands on the maker's terms, as one deal (see below). Otherwise the offer waits, and a major event wakes `to`'s mind with the reverse offer that would accept it; other terms make a counter-offer. A new offer to the same character replaces the last one, and an offer with both sides empty withdraws it. Without `to`, it is a standing offer to anyone, which can be taken in any whole multiple while stock lasts (a `Loaf` for `5 gold` sells three for 15). A new standing offer of the same goods changes the price. Seed standing offers with a character spec's `offers`, or with `director.offers.post(...)`. `director.offers` (an `OfferBook`) is saved with `exportCast`.
- **`canOffer(character, other)`** decides who may make an offer to whom. Without it, a deal is spoken: with `withTalk` or `withHearing`, `other` must make out `character`'s words (in talk's `inRange`, then by hearing's measure); else `other` must be in `character`'s sight (`withSight`), or else light must pass between them (`getClarity`). An offer to someone only stands while this is true. Every mind whose kit grants `offer` sees, in every prompt under "Open offers", every offer made by or to a character it thinks for, and the standing offers of those one of them could make an offer to now. What is sold farther off, it learns as it learns of the world (`withKnowledge`, memories).
- **`canPickUp(character, item, from)`** decides what a character may go and pick up, or steal. `from` is where the item is: the item itself where it lies, what holds it (a chest), or whom it is stolen from. Without it, the character must see `item` there (`withSight`; a sight row `attachedTo` a holder is held by it, and a thief sees what others carry within its steal reach, so a pack's contents are stolen only from up close), or else light must pass between it and `from` (`getClarity`). Return `true` to let characters fetch what they cannot see. `pick_up(item, from?)` takes from `from` when the model names it, else from where the character sees the item (loose before held), else from `find(item)`. Only a character takes a gift or a trade (`give`, `offer`), and `pick_up` never takes from one, nor `drop` put into one.
- **Everything that changes hands is a `Transfer`:** `pick_up` (`from`: the item where it lies, or what holds it), `drop` (`to`: what it is put in, such as a chest; left out, it is put down), `give`, `steal` (`from`: the one robbed), and each side of a trade, one move per thing. A thing is whatever the game lets move: an item, gold, a house, a promise of work. What a name means is the game's call. Its `kind` (a `TransferKind`) says what happens to it: `Move` (left out) from `from` to `to`, the ground at an end left out (put down where `from` is), `Make` made for `to` from nothing (a quest's escrowed reward paid out, what a recipe makes), `Destroy` taken from `from` into nothing (what a recipe spends, a copy used up). In an offer's dry run, a `Move` with no `to` goes to a taker not known yet. A deal throws on a move whose `from` and `to` do not fit its kind.
- **The game's rules live in `validateTransfer(move, deal)`,** which returns why a move cannot happen ("Chest is locked", "Realtor does not own Bridge", "Mira's pack is full"), or nothing. `transfer(move)` then only makes it: it throws on a real error, never for a rule, and returns how to take the move back. A deal moves whole or not at all: each move is checked and then made in turn, so each is checked against the world the moves before it left, and a refusal or an error takes back every move made, last first. `deal` (a `Deal`) is the rest of it as seen from this move: `pending` (the moves the world does not hold yet), `done`, and `leaving(holder)` / `receiving(holder)`. The world, this move and `pending` add up to the deal done, so a rule on what someone ends up with, such as a pack that may hold one shield, counts them without counting a move twice. Most rules look only at `move`.
- **Owning is not carrying.** `getOwner(thing)` says who owns a thing nobody carries (a house, a plot, a cart), by id. A `give` or `offer` of one the giver does not carry (`getInventory`) goes straight to the deal: no walk, no hand-over, only an offer to them being allowed (`canOffer`) for a trade. Only its owner may give it ("Hut is Bo's, not yours"), `validateTransfer` still decides ("only at the town hall"), and `transfer` makes `to` its owner. Sight marks what a mind owns and names other owners in its own names (`Cottage (yours)`, `Cart (Bram's)`), and watches and laws read `owner(Cart)` and `Bram owns Cart` (`owns(Bram, Cart)`). A game that wants paper deeds keeps them as items whose transfer also changes the owner.
- **A character in a holder is a transfer of that character.** `getHolder(id)` says what holds the character `id` (a seat, a bed, a cart, a cage), by id, or nothing. `enter(target)` refuses before it walks where the game says no, walks into reach, takes its time (`Verbs.duration`), then moves the character (`thing` is its id) from where it is (`from`: itself, or what held it) `to` the holder; `leave()` moves it from the holder to nothing, the ground where it is. Every walk starts with a `leave` once the character sets off, so one served where it sits stays in, and one its holder will not let go ("Cage is locked") does not walk. A gamemaster puts someone in with `move(Mira, in=Cage)`, a `move` transfer, as `in=` a thing that is no place with a size, and takes them out by moving them anywhere else; its `validateTransfer` sees `verb: 'move'`, so a lock that holds a character need not hold the gamemaster. A game's own verbs for getting in (`sit`, `sleep`) are thin handlers that run the stock `enter` as their own step (`director.getWorldVerbs().getHandler('enter')`, called with their call and `args.target`), so the transfer sees their verb and the game picks the posture from it.
- **Some checks are dry runs** (`deal.dryRun`): a directed offer is checked when it is made, and `pick_up`, `give` and `drop` with a `to` before the character walks over, so terms the game rules out are refused before anyone hears them or anyone walks. Nothing moves in a dry run, so every other move of the deal is `pending`. A standing offer, with no one to receive it yet, is checked when it is taken.
- **World rules stay in the game.** `useItem` changes the world and returns `{ ok, reason? }`, and `validateTransfer` returns its reason. A refused `give` reaches the mind with which way it moves (`cannot give 30 silver to Dave: you only have 4`), so the reason only says why. Refuse in words the mind can act on, and announce what happened with `pushEvent`, as the game does when the player acts. The library moves the character into reach first, and checks nothing that the game knows better.
- **Stopping a character:** `director.abortArc(id)` ends its moves and waits right away and calls `onAbortArc`.
- **Crowds and group walks:** `withWorldVerbs({ crowd, groupWalk })` (`WorldVerbsFeature`, which every director has) sets how characters bound for the same one share it, and whether a character walks near a group before a verb acts on it.

### Regions

`addRegions({ [name]: spec })` marks a place in the world that does something to the characters in it (`RegionsFeature`). The library checks every character against it each `tick`, using `getPose`, so it needs `withWorld`.

```ts
director.addRegions({
	// Two opposite corners, in any order: a segment in 1D, a rectangle in 2D, a box in 3D.
	Crypt: { from: [0, 40], to: [16, 56], memory: 'This room smells putrid.' },
	// A center and a radius: an interval, a circle or a sphere.
	Pool: {
		center: [8, 12],
		radius: 3,
		memory: 'Cold water laps at your boots.',
		onEnter: (body) => splash(body),
		onStay: (body, stayed, dt) => chill(body, stayed, dt),
		onExit: (body, stayed) => drip(body, stayed),
	},
	// Only for some: a watch, as each character sees the world, or a test of its body.
	Lair: { from: [30, 10], to: [40, 20], memory: 'This is our lair.', who: 'me is "Undead"' },
	// On a thing: whoever is in it (a cart, a house, a zone of the land), as the watch isInside says.
	Wagon: { on: 'Wagon', memory: 'The wagon creaks under you.' },
	// A ball round a thing goes where it goes (an item in a pocket, with whoever carries it).
	LanternGlow: { on: 'Lantern', radius: 4, memory: 'Warm lantern light falls around you.' },
	// Gone once its condition is met.
	Throne: { from: [46, 9], to: [63, 32], memory: 'The king watches from his throne.', until: () => kingDead },
});
```

| Field | Meaning |
| --- | --- |
| `from`, `to` | Opposite corners of a box, in the game's `Vec`s. An infinite number leaves that axis open: `from: [0, -Infinity, 40], to: [16, Infinity, 56]` is a room at any height. |
| `center`, `radius` | A ball round a point. |
| `on`, `radius` | On a thing or a place of the ground, by its ID (anything `find` knows, or a feature's `namedGround`: a zone, a room of a house): whoever is in it, as the watch `isInside` says (held by it, else within its `getShapes`); with `radius`, a ball round it, placed where `getPose` puts it each tick. Either holds no one while it has no pose (everyone inside leaves; the region stays until removed). A character a ball is on is inside it too; leave it out with `who`. |
| `memory` | What it is like to be here, or what is going on: pinned in the character's mind (the "Pinned memories" of its prompt) while it is inside, and forgotten when it leaves. Write it as the character would put it. In a collective, the line says who is there: `Tom: This room smells putrid.` It can also be a function, given the character's body as the callbacks are (`(body) => …`). It is read once per tick for each character inside, so a function or a getter can change the line while they stay, or return nothing to unpin it. Don't spread such a spec into a new object: the spread reads the getter once and keeps that value. |
| `who` | Who the region is for: a watch evaluated as each character sees the world (`'me is "Undead"'`, `'isHurt(me)'`), or `(body) => boolean`, given the character's body. Anyone else is never in the region, and a character the filter stops holding for leaves it. Default: everyone. |
| `until` | `() => boolean`, checked every tick. Once it is true, the region is removed and everyone in it leaves, as with `remove`. |
| `onEnter(body)`, `onStay(body, stayed, dt)`, `onExit(body, stayed)` | Run for each character in the region, with or without a mind, the player too. They get the character's body (`director.bodyOf`), as verb handlers do; a character without one is in no region. `onStay` runs on every tick after the one it entered on, with that tick's `dt` (for per-second effects: `hp -= 5 * dt`). `stayed` is how long it has been inside, in game seconds. `onExit` gets the last body it was seen with, since it may have none by then. |

- **A memory is the only thing a region adds to a prompt.** It stays in the prompt until the character leaves, so it works for something lasting about the place, like a smell, the cold or a holy hush. A region adds no event and does not wake the mind, so the character notices the place on its next thought. For a moment instead of a lasting state, have `onEnter` call `pushEvent` or `remember`.
- **Saves:** the memory is saved with the director like any pinned memory. On the first tick after `load`, every character inside enters again (`onEnter` runs) and its saved memory is replaced, so nothing is doubled. A character that now stands outside loses the memory, and no `onExit` runs, because it never entered since the load.
- **Later changes:** `addRegions` again adds more, a name in use replacing that region, and `director.getRegions()?.remove(...names)` removes regions. Either way, everyone who was inside leaves (`onExit` runs and the memory goes). Regions can be added any time. A character with no pose is in no region.
- **A mind's own regions:** a mind whose kit has `region` and `unregion` (a gamemaster's default kit does) writes them in play: `region(Altar, "Cold, and it smells of old bone.", radius=2, who=units.filter("Villager"), until=…, name=…)`, on a thing or place by name, `who` picking whom it is for as a law's `who` does, and `unregion(Altar)` ends it by its name or place. Its text is read into ids as it is kept, so each mind reads it in its own names. They are kept apart from the game's own, which a mind never replaces or ends, and journaled as a builder's changes are (`withWorldbuilding`): made again on load and taken back with a failed chain.

### Names

By default, every mind calls a character by its ID. `withNames(seen)` lets the host decide what each mind calls each character:

```ts
director.withNames((observer, target) => (
	target.tags?.includes('enemy') ? 'EnemyKnight' : target.id
));
```

`observer` is `{ id, body }`: the mind's owner, and its voice's body (none for a collective with no commander). `target` is what the mind knows about the character: `{ id, tags?, hp?, maxHP? }`, from sight or from the world's queries. `id` is the only identifier the host provides; return it to call the character by its ID. `seen` returns a **base** name and should be a pure function of its arguments. A name is always one observer's label for an ID, and only the library writes it (`ExprEntity.name`).

Each persona keeps its own name book. The book keeps names stable, numbers duplicates (`EnemyKnight`, `EnemyKnight2`), remembers old names as aliases, records whether each one named is a character, and is saved with the persona. Every `forgetEvery` thoughts (50 by default, with the rest of `Mind.forgetFaded`) and before `toJSON`, a mind prunes it (`Mind.pruneNames`): a name goes once nothing it still holds names that ID (memories, conversation, what it heard, goals, watches, laws, sight focus, the program it runs, its last prompt's sight, earshot and roster). A learned name (one the policy gives as the real ID) stays, and so does `Bram` while `Bram2` does, so the two never swap. The library applies it everywhere a name reaches the model: sight, earshot, heard speech, the `see_map` legend, entities and bindings in the watch language, a collective's roster, laws, watches, sight focus, and an event's `who`.

**Arcs, laws, watches, sight focus and long-term memories are stored in IDs.** A mind turns its model's names into IDs as it reads a reply (in `id` args, and the characters named in `watch`, `expr`, `law` and nested `arc` args; prose is never touched), and turns IDs back into its own names in every prompt line that shows them. So handlers and the world's queries only ever deal in real IDs, and a law keeps working after its character moves to a collective whose mind names everyone differently. Prose that names anyone (memories, heard lines and the transcript, results, events, "last saw" lines) is kept with IDs in it, its reader's too: plain text between the IDs it names. A mind shows it by joining it with its own names, and its own ID as "you" (see [Memory](#memory)). What a model wrote (`remember`, a line it says) is read once, as it is kept: each name its book gave becomes an ID entry, and any other word, an ID or not, stays a word. Recall and embeddings search the text with the IDs written in, the same for every mind and stable while names change. A host writes an event that names anyone as a function of `name` (below); a plain string names no one. A screen gets a line as display text and `segments()`, `{ text, id? }` pieces. A thing seen only vaguely goes by a label of the mind's (`FigureA`, `NameBook.vague`) that tells no one's name: arcs act on it (`go_to(FigureA)`), but it leaves no memory, `observe` says it is too far to make out, and it is dropped once the thing is made out; earshot names only whom the mind makes out by sight or whose voice it knows, and `say(to)` anyone else fails with "get closer first".

#### Who knows whom

By default everyone knows everyone's look and name, and a voice once they see its speaker speak, or whose their spec's `knows` says, rules or not (`knows: { Bram: true }`: old friends know his voice from the start). `withAcquaintance()` makes characters strangers instead, except those of one collective (and the characters a mind thinks for), and whom the rules name:

```ts
director
	.withAcquaintance({ circles: [['Mira', 'Bram', 'OldTom'], ['villager']] }) // each circle knows each other: ids, collectives or tags
	.addCharacter('Ada', { mind: {}, knows: { Bram: true, Hooded: [Knows.Look] } }) // one way: Bram does not know Ada
	.addCharacter('Bram', { mind: {} });

director.getAcquaintance()!.introduce('Bram', 'Cy'); // the host's own introduction (a handshake verb, a cutscene)
director.getAcquaintance()!.of('Cy', 'Bram'); // [Knows.Look, Knows.Voice, Knows.Name]
```

A mind knows three things of a character apart (`Knows`): their look, their voice and their name. One it makes out but cannot tell by name it sees under a label of its own (`StrangerA`), kept until it learns whose look that is; a voice it cannot tie to a look or a name goes by `VoiceA`. A spec's `knows` keys are character ids, collective ids or tags, `true` for all three; `withAcquaintance({ knows: (observer, target) => … })` adds a rule of the host's own, and `onLearned(learnerID, ofID, learned)` hears what one now knows of another as one, each time that grows. Rules are asked, never stored, so a circle of 200 minds costs nothing; what is learned in play is saved in each name book (`NameBookJSON.knows`). In play a character learns:

- **A look** by seeing a stranger's face. From behind, a look teaches nothing.
- **A voice**, tied to a look, by seeing its speaker's face as they speak, or seeing them speak at all where it can tell who they are on sight (a friend known from behind); once tied, it knows them from behind too.
- **A name** by hearing someone say it of themselves: their name right after `I am`, `I'm`, `my name is`, `name's`, `call me`, `I go by` or `it's me`, outside quotes and with nothing between, so "the guard captain wants you" and "I am the guard" name no one `Guard`; a name of several words may be written apart (`I'm Joe the baker` for `JoeTheBaker`). Heard face on, it ties to the look; out of sight or from behind, to the voice only. Where it puts a name to a label it had, its mind remembers it: `You learned that StrangerA is Bram.`
- **A name, pointed out by another** who knows it: `That is my friend Joe`, `That over there is Joe`, `This is Joe`, `He's Joe`, `Meet Joe`, or a line said to Joe that names him (`Joe, come here`). Each listener who made out the words and sees Joe's face learns his name, tied to that face. A name in passing (`Joe is coming later`) points at no one.

A label is a mind's own (`StrangerA`, `VoiceA`, `FigureA`), a name no one else knows, so it is said aloud as what it is: to whom it stands for, `stranger` (`you there` for a voice or a figure), and of anyone else, `that stranger` (`that voice`, `that figure`). `StrangerA, meet Joe.` said to StrangerA is heard as `Stranger, meet Joe.` A game words it its own way with `withTalk({ labelAloud: ({ kind, addressed, speakerID, id }) => … })` (`the woman in red`, or another language).

What it meets together is tied (a face and a voice, seeing them speak), and ties to what it knew where the two share something (the voice it hears is one it knows, the name it is told one it knew). What it meets apart stays apart, so it never ties a look, a voice and a name by mistake: a name heard from behind belongs to the voice, while the face it saw stays a stranger's until it sees that face speak. A name a speaker says, of one the listener cannot tell on sight, reaches it as the word said (`Bram stole it`), never as whom the listener sees. A real name its mind writes of someone it could not tell by it is kept as that name (`$Bram` inside; the model reads `Bram`): in a watch, a law, a `when` or an `until`, it matches no one until the mind can tell them, and then matches them, so `wait(until=some(others.filter("Bram")))` waits until Bram has introduced himself. A step aimed by it runs only once the mind can tell them; until then it fails as it starts: `you do not know which one is Bram yet: ask who people are`. That failure rests on what the mind does not know yet (`ArcResult.restsOn`, `{ unknown: 'Bram' }`), and the moment it learns the name, it forgets it: the memory, its recent line, its last result, and the event if it has yet to think it over (`mind.forgetRestingOn`). A host's event may rest on the same (`MindEvent.restsOn`).

The naming policy still describes: a non-ID answer wins (`EnemyKnight`), and one that returns the ID gets the stranger's label until the mind knows them. Without `withAcquaintance`, a policy can keep strangers itself: return `MerchantWithBlueHat` until the mind has been told the name, and once it returns the real ID for one the mind makes out, the old label stays on as an alias and the name is learned (`NameBook.learned`): pruning keeps it, even if the policy later calls them otherwise.

An event that mentions characters is a function handed `name`, called with each real ID it names. Each mind reads them in its own names and gets them as tags (or the IDs in `who`, when given). A mind's own owner or voice reads as "you" (or "You" at the start of a sentence), except in a line of speech, so write event texts that work in both persons: past tense, as in ``(name) => `${name(giver)} gave Bread to ${name(taker)}` ``.

```ts
director.pushEvent({ kind: 'Hurt', text: (name) => `${name('Brune')} cleaved ${name('Helms')}`, tags: ['hurt'] });
// one party reads "Brune cleaved EnemyKnight", the other "EnemyKnight cleaved Helms"; Helms's party reads "EnemyKnight cleaved you"
```

An event is in watches' `events` till the mind's next thought reads it. One that goes on says how long, in game seconds (`lasts`): it stays in `events` past that thought, which still tells it once, and `Infinity` keeps it till `director.endEvents((event) => …)` ends it in every mind, as each mind reads it. An event is where its first `who` is, wherever that one goes, or `at` a point or the id of what it happens at; `range` says how far round there it spreads, so `events.filter("fire").nearby(8)` measures to its edge.

```ts
director.pushEvent({ kind: 'Fire', text: 'The mill is burning', tags: ['fire'], at: 'Mill', range: 6, lasts: Infinity, major: true });
director.endEvents((event) => event.kind === 'Fire');   // put out
```

`director.seen(observerID, target)` gives the same name for text the host writes itself, such as a sight `note`. A sight object's `doing` says what it is doing (`reviving Bo`); left out, a character shows the verb it runs, in its `seen` words. `observerID` can be a character or a collective.

### Talk and map

`withTalk({ inRange, others, heardAs?, hears?, names?, face?, approach?, onSpoke?, onHeard?, rehear?, repeats?, echoes?, lasts?, replyWindow?, untargetedWakeCooldown?, faceToFaceRange?, instructions?, tones? })` sets the talking range and routing, per character, and the library routes `say()`; `face` and `approach` turn and move speakers and listeners toward each other (nobody turns or moves without them); `onSpoke(utterance)` hears every line as it is said. `utterance.text` is the line for a screen, in the names its speaker gave, characters in title case and anything else in sentence case (`Old Bram, pass the silver trout.`); `utterance.segments()` gives it in pieces, each that names someone or something with its `id`.

`onHeard(listenerID, line)` is called once per character in earshot of a line, minded or not (the player's character too, when the director knows it): for the player's own log of what they heard, a scripted listener with no model, or a recording. `line` is the utterance as that listener made it out, with `clarity` (`'clear'` or `'muffled'`): `line.text` is what its mind would be told, display-ready, in that listener's names (`Grey Wolf shouts to you: "Run!"`), the words muffled when it was too far (`Wolf shouts nearby. You catch: "R——!". Get closer to Wolf to hear clearly.`), the speaker `Someone` when it cannot tell who spoke, the tone and feeling as heard. `line.segments()` gives it in pieces, as `utterance.segments()` does. Without `onHeard`, none of it is worked out.

Each listener hears the line in its own names:

- A mind hears through every character it thinks for. A collective hears through each of its characters, once per line, from whichever character heard it best. That includes its characters talking to each other; only its own voice's lines are not heard back.
- A `say` without `to` is said to whoever last spoke near the speaker within `replyWindow` seconds (20) while still in earshot, else to the only one in earshot; else it stays to no one in particular. Small models rarely write `to`, so a reply still reaches whom it answers.
- Whom a line wakes: a line to them, naming them, or said in a tone that `wakes` (`shout`, `scream`, `sob`; a host tone sets `wakes: true`) wakes them at once. A line to no one in particular, heard clearly, wakes a listener at most once per `untargetedWakeCooldown` (20 s). A line to someone else never wakes them, but they still hear it. Two characters facing each other within `faceToFaceRange` (4 m, read from the world's poses) are talking to each other: each one's lines wake the other at once. An `offer` is heard the same way: one to them wakes them at once, an open one counts as a line to no one.
- A line or offer that wakes a mind while it thinks, before its reply has begun the Arc, stops the reply, joins the conversation, and the thought goes on, as after a tool call: at most `maxInterruptionsPerThought` (1) times a thought. After that, or once the Arc has begun, it waits for the next thought.
- A line said to, or naming, any of a collective's characters is meant for its mind and wakes it, whichever character heard it. Only a line said to its voice reads as `says to you`.
- A collective never speaks for itself. Its commander speaks, or it issues `say` to one of its characters.
- When an arc's reply verb names another character (`say` with `to`, `give`, `offer`), the actor waits up to 20 s at the end of the arc if that character is still nearby. The wait ends when they finish a verb that is not a movement. Since the wait comes at the end, the rest of the arc still runs first. A step that names no one, such as `say` without `to`, does not wait, nor does a line to a group.
- `say`'s `to` can be a group: an expression that picks a list (`say("Hold!", to=units)`, `to=units.filter("Archer")`, `to=others.nearby()`), minus the speaker and anyone fallen. The speaker walks to the nearest place within one standard deviation of the group's median center (never less than `getReach`), unless it is there already or everyone makes out its words, then says the line once. Whoever of them is in earshot is addressed, and the result names the rest (`out of earshot: Tom`). A group with no one left fails with `no one left in units`, and an expression that does not evaluate fails saying so. `withWorldVerbs({ groupWalk: (character, verb, targets) => boolean })` decides each time whether it walks at all: a character that does not speaks from where it stands, and its line runs beside its program. A verb of your own takes groups the same way with `group: '<id arg>'` in its definition: it walks first, and its handler receives that arg as `string[]`.
- A `say` step lasts as long as its line takes to say, so `say("Take it", as=sob) && give(Pass, to=Dave)` hands the pass over once the line is spoken. Everyone in earshot hears the line as it starts. `lasts(utterance)` in `withTalk` gives the seconds, or a promise of them for a voice that knows only once it is made (speech synthesis); the step waits them in game time from then, and a stopped arc cuts it short. The default, `secondsToSay(text)`, counts its syllables (each run of vowels in a word, or each letter of a word with none) at four a second. `lasts: () => 0` ends the step as the line is said.
- The `say` result names whom the line was for but who could not make out the words (`heard by Baker; too far for Guard to make out the words: get closer`), and earshot marks them as `too far to make out your words`.
- A `say` whose content words (after stemming) mostly repeat a line that everyone it is meant for has already heard clearly is not said, and its result tells the mind "not said again: they already heard you say that". `echoes` in `withTalk` decides the rest:
  - `EchoHandling.Repair` (default): the step fails, so the reply goes back for repair while repairs are left (`withFailedStepRepair`).
  - `EchoHandling.Skip`: the step succeeds, so what it is chained to with `&&` stands (a routine's street cry in a loop).
  - `(speakerID, text) => EchoHandling`, asked for each echo.
- No parroting. `say` is refused when the line is the same as:
  - the speaker's own last line. The LLM receives this error message: "you already said this, and it was heard … you are not a parrot";
  - the last line the speaker heard from someone else: "Ann just said this, and it was heard … you are not a parrot".

  Case, spacing and punctuation are ignored. `repeats` in `withTalk` decides:
  - `false` (default): refuse every repeat.
  - `true`: allow every repeat (a chant, a password).
  - `(speakerID, text) => …`, asked for each line flagged as a repeat, with the speaker's ID: `true` allows it, `false` refuses it, and a string refuses it with that string as the error.
- `hasHeard` is only true for speech meant for this mind.
- How clearly each one in range hears a line is `heardAs(speakerID, listenerID, as?)`: its `words`, only `muffled`, or nothing. By default hearing measures it (`withHearing`, below): the line's level at the listener against the noise there. Without hearing, everyone in range makes out every word.
- `say(text, to?, as?)`: `as` is the line's `SayTone`, declared by the speaker and never read off the text; left out, it is said plainly. The stock tones (`SAY_TONES`) are `whisper`, `sing`, `laugh`, `sob`, `sigh`, `scream` and `shout`. Each says what verb the line is told with (`Ann shouts to you: "Run!"`, muffled `Ann screams nearby. You catch: …`), how loud its `words` are (a shout's carry to about 15 paces, a whisper's to about 3), and maybe a `sound` heard past the words (`You hear a scream 30 paces behind you!`). `onSpoke` hears the tone too (`utterance.as`), for a bubble or a voice.
- A game adds tones of its own: `withTalk({ tones: { growl: { says: 'growls', words: 0.6, sound: { name: 'growling', loudness: 0.5 } } } })`. `say`'s `as` then lists every tone registered, in its help, its check and its reply schema, and hearing carries each as it says.
- How a character talks unasked is a standing instruction, shown under who is in its earshot. `TalkInstructions` holds the stock ones, each value the text itself: `Quiet` (only when spoken to or when something important happens), `Reactive` (only when something just happened or someone spoke to it) and `Banter` (now and then, teasing, a dry joke or a nervous word, as the moment allows). A game writes its own text where none fits. Set it per character, `addCharacter(id, { talk: { instructions: TalkInstructions.Banter, avoid: ['the crown', 'the quest'] } })`, or for everyone, `withTalk({ instructions })`; a character's own replaces the director's, and `''` gives it none. `avoid` adds `Never mention the crown or the quest.` to whichever it talks by. With no instruction the prompt says nothing of it. Keep example lines out of an instruction: a small model says them word for word.
- A tone written as a verb is `say` in that tone: `sob("Why me?")` reads as `say("Why me?", as=sob)`. `say` declares `shorthandArg: 'as'`, and any verb may name one arg that takes only certain `names` so (`VerbDef.shorthandArg`): a game's `create(at, kind)` with `shorthandArg: 'kind'` and `kind` naming `Rock` and `Tree` reads `Rock(Well)` as `create(at=Well, kind=Rock)`. A name two verbs' shorthand args take reads as neither.
- A string after a verb's call, ending the statement, is its text arg when that was not given: `say(to=Bram, as=whisper) "Quiet"` reads as `say(to=Bram, as=whisper, text="Quiet")`, as `say("Hi") to Bram` reads as `say(text="Hi", to=Bram)`.
- Current Conversation shows how each line was said: `Wolf (growls, to you): Leave my den.`, `Ann (angrily): Run!` with a feeling (below), `Wolf (growls angrily, to you): …` with both. A feature words its part with `Feature.manner(turn)`.

`withFeelings({ feelings?, seconds?, onFeeling?, on?, when? })` lets characters show a `Feeling` on their face and body: the verb `express(feeling)`, a closed list, which takes neither body nor voice; a verb that stirs one, as a character starts it (`on: { read: Feeling.Happy }`, any verb, stock or the host's); or the host's own word, `getFeelings()?.express(id, Feeling.Afraid)` (on a hit, say). `when(started, feeling)` decides each verb's case: the feeling `on` names, another, or `undefined` for none, so tastes are the game's (`when: ({ character }, feeling) => (character.id === 'BridgeKeeper' ? feeling : undefined)`: only the bridge keeper loves books). A feeling shows for `seconds` (default 120 game seconds), or until another grows stronger; `onFeeling(id, feeling)` tells the host each one, and `undefined` when it fades, for animation, face and sound. A save keeps each feeling with how strongly it is felt, and a load tells `onFeeling` again. Tones and feelings are separate: `say(as=shout)` shows no feeling.

**Several at once.** A character feels each feeling by a level, 0 to 1 (`levelsOf(id)`, `levelOf(id, feeling)`), so a surprise gift is happy and surprised, a roller coaster happy and stressed, paranoia afraid and stressed. `express` sets one to 1; `getFeelings()?.stir(id, { sad: 0.3 })` adds to them. Each fades lazily, worked out when read, so a full one stops showing in `seconds`. What shows (`of(id)`: face, onlookers, `feeling(u)`, the prompt line, the voice) is the strongest of at least 0.25, the latest of two as strong. Feelings are each character's own, a collective's characters too, never its mind's. `PersonaSpec.disposition` (`{ afraid: 0.3, stressed: 0.3 }` for a paranoid one) is what a character feels whatever happens: its levels never fade below it, it tints what comes to mind, and it shows only once something stirs it higher. `PersonaSpec.temperament` is how strongly it is stirred, by memories, sightings, `on` verbs and `stir`: per feeling (`{ angry: 2, loving: 0.3 }`, quick to anger and cold) or all at once (`0.3` stoic, `2` emotional), 1 by default; what it chooses to show (`express`) it shows in full. `withFeelings({ hasFeelings: (id) => … })` says which characters have feelings at all: one with none (a golem, a crowd extra) shows none, nothing stirs it, and it keeps none with its memories.

**Memories stir feelings.** A memory is kept with what each who takes it in is stirred to then (`MemoryRecord.felt`, the feelings of 0.2 and up, above the standing ones), or with what a draft says it is steeped in (`feelings: { sad: 0.8 }`). When it comes to mind unbidden, it stirs those again, half as strongly, times its weight: eggs dropped in tears bring the tears back when the eggs are seen, with no model call. A memory kept with no feelings (a host's backstory without `feelings`) stirs each feeling by the square of how far its meaning leans toward it (with an embedding model), so a faint lean stirs next to nothing: measured on three embedding models over 296 memories, a memory of a feeling stirred it 0.07 to 0.10 on average (at most 0.5), and a plain memory 0.04 to 0.07 spread over all the feelings (at most 0.26), never enough to show.

**Feelings toward others.** What a character feels toward someone or something is what it felt in its memories of them (`memory.feelingsToward(now)`, by id: whom a memory's text names): per feeling, averaged over the memories it felt anything in, each counting its weight times its chance of coming back, over at least one memory's worth. So it is one way (Ann may love Bram, and Bram feel nothing), two ways when both hold such memories, and it fades as those memories are forgotten, unless meeting again keeps them alive. A host seeds it with a memory: ``{ text: (name) => `I love ${name('Bram')}.`, feelings: { loving: 1 }, weight: 2 }``; hate is `{ angry: 0.8, disgusted: 0.5 }`. It does two things. Who and what a character sees as a mind looks through its eyes (sight's salience, 0 to 1: close and ahead most) stirs those feelings in it as they come into view, up to as strongly as it feels them toward them, times how much they stand before it and its temperament, and the square of how long they were out of its sight, fully after a feeling's `seconds` (`Feature.looked`). A companion in every look is no news, so the feeling fades; one back after a moment (walking behind a leader) stirs next to nothing, after a minute a quarter. A note of where it saw someone keeps no feeling of the moment. And memories naming them come to mind 1 plus those feelings, summed, more readily, in recall and unbidden: a loved one's, and a hated one's.

A mind reads how its character feels first of all, while it shows a feeling: `You feel sad: say what you would say in that mood, and do as you would anyway.` (`feelLine`). `withFeelings({ feel: (id, feeling) => … })` words it, or spares a mind it with `undefined`.

Feelings are also a mood: memories steeped in them come to mind unbidden more readily (mood-congruent recall). A memory leans toward each feeling as it was felt (`felt`), or, kept with none and where the director has an embedding model, as its meaning lies toward that feeling's `memories` (`FeelingDef.memories`, six for each stock one, `I cried for weeks after she died.`) against the other feelings'. Its pull is multiplied by 1 plus the sum over feelings of its lean times the mood's level, so in a happy surprise a surprise gift comes before a memory that is only happy. A mood or a lean stronger than 1 together (the length of its feelings) counts as 1, so a memory felt with many strong feelings at once is no wildcard that every mood brings back: in a mild anger a memory of anger comes before one of terror, shame and anger together. It is a nudge, not a filter: a memory must be relevant first, and only what comes unbidden is moved, not the recalled five. A collective with no commander has no one mood: up to three of its characters bring a memory of their own to mind unbidden, each tinted by its own feelings and interests and stirring its own feelings: the one that feels most strongly now (the length of its feelings), then one picked by how strongly it feels with a little chance, then any one at all, so the strongest feelings come first without being the only ones. The chance is seeded by the game time, so a run can be made again. A game's own feeling with no `memories` leans nothing by meaning.

- The stock feelings (`FEELINGS`) are `happy`, `sad`, `angry`, `afraid`, `surprised`, `disgusted`, `stressed` and `loving`, each with its words: `{ looking: 'angry', adverb: 'angrily' }` (`loving`: looking fond, said warmly). Stressed (arousal under pressure, thrilling as well as grim, and a sentry's watchfulness: a roller coaster, a speech, a sword fight, too much to do, a night watch, listening for footsteps) and loving (warmth and care toward someone: kin, friends, sweethearts, and strangers too, in compassion and sympathy) are feelings of their own. A game's `feelings` **replace** them, so it names exactly the feelings it can show; `express` then lists those, in its help, its check and its reply schema. To add to them, spread the stock ones: `withFeelings({ feelings: { ...FEELINGS, vain: { looking: 'vain', adverb: 'smugly', memories: [/* six, first person, unlike the others' */] } } })`. Good feelings to add, in this order: vain (narcissistic: tells pride from joy), eager (tells euphoria from excitement), weary and calm.
- Onlookers see it (`Angler (3/12 hp, looking angry, going to Cottage)`; a host's `SeenObject.looks` says it its own way), and its voice carries it: `Ann says angrily to you: "Run!"`, the transcript, and `onSpoke`'s `utterance.feeling` beside `utterance.as`. Watches read it: `feeling(u) == "angry"`, `""` for none.
- A mind whose kit has `express` is taught: `When something moves you, show it: express(feeling).`

`withHearing({ noise, limit, range, onSound, masking, intelligible, reflections, reflection, diffraction, rays, medium })` lets minds hear sounds, not only speech (it needs `withWorld`). A `Sound` is `{ name, loudness, seconds?, fade? }`: its name in plain words, how loud it is at its source (0–1), and for one that goes on, how many seconds it lasts and how it fades over them (0 steady, 1 dying away evenly, more sooner).

- `noise` gives the sound each verb makes while it runs, stock verbs too: `{ go_to: { name: 'footsteps', loudness: 0.14 }, reload: { name: 'reloading', loudness: 0.09 } }`. The verb's help says how far it carries (`heard as footsteps up to 15 paces`), so a mind knows which of its own deeds can be heard, and from how far. It stops when the verb ends or is cut short, unless the sound gives its own `seconds`. Called again, `withHearing`'s `noise` joins what it had.
- `director.getHearing()?.emit(from, sound)` is any other sound, from a character or thing the world places (it moves with it) or from a point: gunfire, a door, a fireplace. Call it where the game plays its own sound. The same sound made again by the same thing, or at the same spot, replaces it, so a game keeps a sound going by making it again. It returns what ends it early.
- `range` says how clearly a sound carries to a listener, 0–1, which its loudness is multiplied by. The default is `{ max: 40, falloff: 2 }`: a sound of loudness 1 carries to `max`, and nothing farther; a quieter one less far, by the inverse square of sound spreading out (`falloff` 2: a quarter as loud carries half as far; 1 drops slower, 0 not at all). Close up a sound is louder than its loudness. What walls leave of it is the world's `getClarity('sound', …)` (a stone wall 0.1, a wooden one 0.5: heard `muffled`). Give a function `(listenerID, { id?, point }) => 0–1` for the game's own (then no way round is searched). A sound is heard from 0.05 up; `loudnessFor(paces)` gives the loudness heard that far by the default curve.
- Sound finds its way round things. The clearest way wins: the straight line dimmed by what it passes, or one bent round corners and off walls (a door and a bend beat two walls), at most `reflections` bends (default 2; 0 is the straight line only). Each bend keeps less of it the more it turns: `reflection` (0.5) turning right back off a surface, `diffraction` (0.2) round an edge. A sound that came round things is told from its last bend, as far off as it went: `You hear footsteps 10 paces off, round a corner to your right.` What each world hook buys:

  | The world gives | Hearing |
  | --- | --- |
  | nothing | distance only |
  | `getClarity` (or `castRay`) | the straight line, dimmed by what is in the way |
  | plus `routes` (`getNeighbors`) | a search from the source over the world's nodes, round corners and through doors, as far as the sound could still be heard |
  | plus `castRay` | that search seeded by `rays.count` (8) rays cast from the source, up to 45° either side of the listener, which find ways where nodes are sparse (a waypoint network) |

  A 2D world has no height to go over: sound leaves a walled yard through its gate, or through the wall by `getClarity`; a 3D game that wants sound over walls gives `getNeighbors` nodes only sound uses (above a wall's top), which walking refuses in `getPassage`. In 3D the rays fan over a cone, or across the ground with `rays: { spread: 'plane' }`; with no `up` in the axes (2D) they fan across the plane.
- Loud sounds drown quieter ones. A sound under `masking` (0.25, about 12 dB; 0 turns it off) times the noise at a listener, every other sound there summed as heard straight, is not told; one that goes on is told once the noise drops. Speech is drowned the same way, and its words are made out only from `intelligible` (1) times the noise, and from 0.2 in silence; under that, or through anything, it is muffled. A line drowns others while it is said, so a crowded room muffles itself: to make out words at a party, come closer.
- When it is heard: as a sound is made; each second, a sound going on wakes whoever it has grown loud for (a cart coming closer, a door opened on the music; each pair at its closest since the last second); and the rest of what a mind hears, it is told as it starts thinking (`Feature.thoughtStarts`), so hearing costs follow the thoughts, not the frames.
- Every mind that hears it is told, from whichever of its characters hears it loudest: `You hear footsteps LOUDLY 1 pace behind you!`, `You hear muffled bush-thrashing sounds 10 paces in front of you.` From 0.5 it ends in `!` and makes the mind think; from 0.85 it is `LOUDLY`. Distances and directions are worded as sight words them, in its unit. A sound that goes on is told again only when it is heard a step louder (`!`, then `LOUDLY`), as one line. A mind is told at most `limit` (5) sounds a thought, the loudest, and none whose maker it sees: sight says that already. Its maker's own mind does not hear it.
- `onSound(from, sound, heardBy)` hears every sound too, as it is made and each second while it goes on, for whatever has no mind: `heardBy(id)` is how loud it is at that character now, so a game's simple bots turn toward what they hear.
- A heard sound is an event: the mind reads it in its next thought, and until then watches and laws see it in `events` (`some(events.filter("sound"))`), each with `secondsAgo`.

`withMap({ draw?: (who, { from, to, zoom, at, floor }) => ({ colors, landmarks, kinds? }), form?, isInPrompt?, near?, far?, resolution?, cluster?, floorOf?, reach?, you?, serverCanvas? })`: `form` is how `who` is shown it, one `MapForm` or a function of `who`. `MapForm.SVG` (the default) is SVG text, for any model: `draw`'s colors traced into areas, each a `<path>` whose class is what `kinds` calls its color (`{ [0x3a6a8a]: 'water' }`, else its hex, `c3a6a8a`), and a `<circle>` named in the mind's own words for each landmark, each thing it knows by name and where it looks from, wherever `getPose` says each is, in paces on the ground (`x` east, `y` south, so north is up), introduced as exact. Without `draw`, it is those circles alone. A mind for which `isInPrompt(who)` is true (a gamemaster by default) has the whole map in its prompt at every thought besides, first in its user message, so it builds from it without asking. `MapForm.Picture` is a picture for a model that sees, as follows. `draw` says what `who`'s map shows from one corner of the land to the other. `colors` is a 2D array of numbers (`0x3d6e34`), row by row from `from` (ahead and to the left by the world's axes), as fine as the host likes; a cell with none is off the map. `landmarks` are characters, things and places by id, `{ id, symbol, label?, kind?, text? }`, each marked where `getPose` says it is, if anywhere; a mind need not know them. `label` is what it is called: `MapLabel.Name` (the default: the mind's own name, else what it would call it seen for the first time), `MapLabel.Kind` (`kind` and a letter, `GuardA`, whoever it is) or `MapLabel.ID`. `text` is what the mind is told of it, naming others by id (`` (name) => `${name('Forager')} cooks here` ``). A host may show by `zoom` (1 close, 0 far): cities far out, streets close up. It is asked on every look, so it reads what it already holds. The library centers the view on the mind, `near` paces each way at zoom 1 to `far` at zoom 0 (12 and 48), draws it `resolution` pixels on its side (512) with a legend beside it in the mind's own names (no coordinates), leaves out empty edges, swaps a symbol two landmarks share for one of its own, draws marks closer than `cluster` mark widths (1: those that overlap; 0 for never) as one lowercase letter whose names it tells, and shortens a very long name to its first and last words. On a server, which has no canvas, pass a canvas package's, `serverCanvas: createCanvas` (`@napi-rs/canvas`), and install an emoji font there for the symbols; without it a look is the names alone. A mind may center the map on a name (`at`) as far from itself as `reach(who)` says, in paces: `far` by default, 0 to leave `at` out of its tool, `Infinity` for anywhere. One call of `draw` makes a look, with `at` the id it is centered on, so a host that hides that returns nothing; a name with no pose is told to the mind as not on its map. A world of several floors (a building's stories, a ship's decks, a voxel world's levels) says which floor a point is on with `floorOf(point)`, in its own numbers (`floorOf: ([, y]) => Math.floor(y / 3)`): a map then shows one floor at a time, leaving off whatever is on another. It is the floor of where the map is centered (the mind, or `at`), or the one `see_map`'s `floor` asks for, offered only with `floorOf`; the view handed to `draw` carries it as `floor`, so the host draws that floor alone, and the answer says which floor it shows. A picture map is left out unless vision is on. A host's own `spawn` kinds that run along a line (`line`) take `svg` beside `through`: a line drawn as SVG path data in the same paces (`"M 4 13 A 7 7 0 0 1 18 13"`), its curves read into points along it, one `M` to a spawn. A drawn line is laid as drawn; through points, a kind runs as its `formation` finds its way: `Formation.Path` (the default) straight from each point to the next, `Formation.Walkway` (a path to walk on) by the library's pathfinding, round what is built and up to the front of what it runs to, as a land plan's `road` does. `line` also says what the line is to those who travel, `{ carries?, stops?, width? }` in `Travel` words and paces (a road `{ carries: [Travel.Walk] }`, a river `{ carries: [Travel.Boat], stops: [Travel.Walk] }`, a wall `{ stops: [Travel.All] }`): its row in the builder's prompt says it (`carries boat, stops walk`), as does the builder's sight of each one made that stops anyone (`Rampart (on meadow, stops all)`), and the walkway goes over a line that does not stop a walker; what stops a body stays the game's own (`getPassage`, physics). `width` (1 unless said) is how wide it lies across its line: a walkway is run at least that wide, and what is put `by` or `along` it stands clear of it. A count of any kind stands along a line too: `through` or a drawn line with `count`, or beside a line already made: `along=Road` along both its sides, split between them, `along=[Road, south]` or `by=[Road, south]` along one (`along` stands them in a row, `by` scatters them, unless `formation=` says). How a count stands is a formation, one row of a table: `line`, `circle`, `block` (`ranks=`) and `scatter` (`spread=`, paces either side of a line), and a game's own from `Worldbuilding.getFormations()`, laid over the library's by name. A `CountFormation` gives poses (`place(ask)`), a `LineFormation` the points a line runs through (`run(ask)`, a kind's `formation`); each may take args of `spawn` of its own (`args`, `meanings`, `help`), handed in as `ask.args`. The `FormationAsk` holds the spot, the line asked for, the area, the count, the paces written, how far apart they must stand, the ground's axes, `fits(point)` and `isClear(pose)`, and a seed; the library then settles, slides, refuses, journals and replays each pose. A refusal is the formation's own words, naming the arg to change. `alongPath(points, count, paces, least)` spaces a count along a line, as the stock `line` does, for a game's own formation. A mind is offered the formations that place a count by name, with their `help`.

`withKnowledge({ pages })` gives articles about the host's types, which minds `recall(query)` alongside memory, so that every type need not be stuffed into the standing prefix (see [Knowledge](#knowledge)).

### Characters

`addCharacter(id, spec: CharacterSpec)` works before or after the first tick. `removeCharacter(id)` removes a character for good, whether it is on its own or in a collective. Characters and collectives share one set of IDs, and a duplicate throws.

```ts
type CharacterSpec = {
	id: string;
	create?: (opts: CharacterOptions) => Character; // a game's own subclass: (opts) => new Robot(opts); collectives and gamemasters take one too
	mind?: MindSettings; // give it a mind of its own; omit for a character the host drives
	routine?: { arc: Arc | string; until?: string }; // what it does with no thought, round and round, while nothing else gives it a program
	systemOne?: string; // a System One by its director name instead of the default; ModelRole.None for none
	cooldown?: number; // game seconds its routine rests after a round that failed; omit = withCooldown (8)
	tags?: string[];
	kit?: Kit | ((body) => Kit); // fetched every tick; omit = withDefaultKit
	laws?: LawSpec[];
	maxLaws?: number;
	offers?: { give: Record<string, number>; get: Record<string, number> }[]; // standing offers to anyone from the start
	crowd?: Crowd; // how others coming to it share it ('line' for a vendor)
	servingSpot?: ServingSpot; // where a line's first stands: { ahead: 1.7 } before a stall's counter
	// persona
	identity?: { role?: string; traits?: string[] };
	goals?: Goal[];
	memories?: MemoryDraft[];
	watches?: Record<string, string>;
	pinnedWatches?: Record<string, string>;
	watchesWritable?: boolean;
	pinnedSightFocus?: string[];
	sightFocus?: string[];
	sightFocusWritable?: boolean;
	maxSightFocus?: number;
	sightLimit?: number;
};

type MindSettings = {
	rethinkingThreshold?: number; // 0–1, how readily the rethink timer wakes it (see Impact); 0 never
	rethinkInterval?: number; // game seconds between its rethink timer's asks; 0 never; default 3, a spawned character 0
	retrospectThreshold?: number; // 0–1, how readily an Arc that ended well brings a thought at once (see Impact)
	skipMajor?: boolean;
	skipStart?: boolean; // no thought when it joins; it waits for something to happen
	skipStrategic?: boolean; // no goal or identity revisions
	rank?: number; // tie-break after watch score
	precedence?: number; // higher takes its model's slots first, cutting off a lower running thought when all are busy (a gamemaster's 1)
	minThoughtInterval?: number; // fewest game seconds between tactical thoughts
	strategicInterval?: number;
	model?: string; // the configured model it thinks with, by its role; omit for the default
	conversationCap?: number; // letters of Current Conversation, whole messages only; omit for one quarter of the model's `slotContext` (4 letters per token); 0 shows none
	lawResults?: number; // how many of its laws' results since its last thought a prompt pins (default 5)
	// ...and the prompt and repair settings below (`arcFormat`, `reasoningInstructions`, `verbInstructions`, `arcExample`, `systemNote`, `currency`, `toolRounds`, `repairRetries`, …)
};
```

A spec's `systemOne` (on characters and collectives alike) names the System One that picks for it instead of the default. A collective's `systemOne` also picks for every character in it, so `command(who) { loop { choose(…) { … } } }` asks the party's own model. `ModelRole.None` (`'none'`) means none at all, and no model may be added under it. A name the director never added throws when the spec is wired up. The kit must still grant `choose`.

A character's `routine` is what it does with no thought, round and round (`loop(until) { arc }`), whenever nothing else gives it a program: on its own whenever it is idle, in a collective whenever its commander has issued it nothing, so units fight or work well without a single thought, and with no model at all unless its Arc asks one (`choose`). It is no program of its own. An order, its own mind's Arc or the game's `enact` replaces it at once, an appended order too, and once that is over it picks up where it left off, a `wait` counting the time it was away; an order's line of speech runs beside it, and a law cuts in and it goes on after. `until` is a watch: while it is true the routine stops at once, and it starts over from its start once it is not. A round that fails rests for the spec's `cooldown` (default `withCooldown`'s, 8 s), and the next starts from its start. No routine starts while a thought of the character's own mind is under way or due, whose Arc would only replace it. `character.isOnRoutine` says whether it keeps to it now; its `programState()` stays its last program, and a commander reads of a unit on its routine only what it is doing, in its roster row. A save keeps where it was. An Arc that does not read, or a bad watch, fails wiring the runners (`connect()` rejects).

```ts
director.addCharacter('Guard', {
	routine: {
		until: 'isHurt(me)',
		arc: `choose("hold the gate") {
	hold: go_to(EastGate) && wait()
	slash(Raider)
	stand: wait()
}`,
	},
});
```

A choice without a name is named after its verb and first argument (`slash_Raider`). A mind's Arc keeps choosing the same way with `loop(until=watch) { choose(…) { … } }`.

A game asks the same System One in code, any time, among Arcs, Arc text and its own code:

```ts
const picked = await director.character('Ann')!.choose('Bram pats your head', {
	thank: 'say("Thank you", to=Bram)',
	leave: 'go_to(Hut)',
	smile: { help: 'you smile at him', run: () => playSmile('Ann') },
});
```

The System One reads each choice in terms of whom it is about right now, using the runner's names for them: `shoot(others.filter("enemy").minBy(u => u.hp))` reads as `shoot(EnemyWitch)`, next to the runner's own hp and each target's hp, distance and side. Among the choices' targets, the one with the lowest hp and the nearest one are marked (`EnemyWitch 2/12 hp (lowest), 8 away, ahead`), so a small model that matches words instead of comparing numbers still picks right. Write goals with those words ("finish the lowest hp", "hit the nearest"). A choice whose first target expression picks no one is left out, and if only one choice is left, it is taken without asking. Write choices that only exist when they make sense (`finish=slash(others.filter(u => u is "enemy" && distance(me, u) < 3).minBy(u => u.hp))`) rather than asking a small model to judge reach.

Every mind reads its settings (`MindSettings`) in layers: its own (its spec's `mind`, saved with it, and `mind.settings` to change one live), else the director's, set with `withMind({ rethinkingThreshold: 0, currency: 'gold' })` (each call merges into what earlier ones set), else the library's. A change to either layer reaches a mind on its next thought; `mind.setting(key)` reads one as the mind does. Other director methods: `director.character(id)`, `characters()`, `collective(id)`, `collectives()`, `minds()`, `toJSON()` / `load(json)`, and `pushEvent` (which reaches each mind once, as its characters perceive it). Calling `load` before the runners are wired keeps the save, and they are built from it when it is wired.

A character's `id` is its name, and a mind introduces itself by its voice's ID (`You are Fern.`): its owner's, or its collective's commander's. `role` is an optional plain tag (`Herbalist`) that hosts can also accept as a way to address the character. Backstory goes in pinned `memories`. `set_identity(role?, traits?)` never renames anyone. A host changes them the same way, mid-game: `character.persona.setIdentity({ traits: ['gruff', 'proud'] }, director.time)` (what it leaves out stays, `traits: []` clears them, and a change restamps the identity memory). Identity is who someone is: do not rewrite the role or traits to sum up a mood, an order or the current thought. Those belong in goals and events (see [Prompt prefix](#prompt-prefix)).

A host can also build a mind itself and hand it over: `character.mind = new Mind({ rank: 2 })`. The director connects the model and the queue when the mind is attached.

### Collectives

A collective is a group of characters that share one mind. `addCollective(id, spec)` takes the collective's own kit, laws and persona fields, its mind's settings, its `characters` (a map by ID), and an optional `commander`. The mind's arcs run on the commander, who is the collective's voice: the mind speaks as it, by its identity (`You are Dawn.`, its role and traits, what `set_identity` changes) and its own pinned memories beside the collective's, so a captain's manner is the captain's own and a new commander lends the collective its own voice. Without a commander, the collective (a hive) is itself, by its own identity, and runs them itself, seeing through all of its characters at once (its `me` is a stand-in at their average pose, carrying nothing).

A hive has no body, yet its mind may write any verb of its kit that one of its characters can run, as if it were its own: `attack(Wolf)` in its Arc runs as `command(unit) { attack(Wolf) }` to one unit, replacing what that unit ran, and the step waits for it and takes its result, so `attack(Wolf) && say("Done")` reads as it runs. The unit is one of those that take its orders and can: an idle one first, then the nearest to the step's first `id` arg, then the first on the roster; `pickUnit(step, able)` in its spec picks instead, and none picked, or none able (`none of your units can attack now`), fails the step. Spreading a step over many units is still `command(units, …)`.

```ts
const director = await new ArcDirector<GameObject>()
	.addLMStudio()
	.withVerbs((v) => v.addStock().addStockCollective())
	.withDefaultKit({ verbs: STOCK_VERBS })
	.withWorld(host.world)
	.withSight({ look: (body) => host.look(body), limit: 16 })
	.addCollective('MarketplaceHive', {
		identity: { role: 'Hive' },
		pinnedSightFocus: ['isHurt(it)', 'isNear(it, Player)'],
		kit: { verbs: [...STOCK_VERBS, ...STOCK_COLLECTIVE_VERBS] },
		characters: { Mira: { tags: ['Guard'] } },
		laws: [{ name: 'flee', who: 'units.filter(u => !u.busy)', watch: 'isHurt(me)', arc: 'go_to(Keep)' }],
	})
	.connect();

const hive = director.collective('MarketplaceHive')!;
const tomas = hive.addCharacter('Tomas', { tags: ['Shopper'] }).character('Tomas'); // a new character, in the hive
hive.removeCharacter('Tomas'); // gone for good, as director.removeCharacter
```

**`command(who, arc)` is instant.** It assigns programs that stick, and returns `ok` without waiting for the characters to move, talk or finish. Join several `command` steps with `;` (`"then":"always"` in JSON) so that later ones still run. `&&`, `;` and `||` *inside* its body sequence that character's own steps. `&&` after a `command` means the orders were assigned, not that the characters finished them. To wait for them, the thinker uses `wait(until=...)` over the roster.

**Two or more ordered together are a group.** `command(who, arc, group=Raiders)` names them; the name is a tag, so `units.filter("Raiders")` reaches exactly them later, whoever else the first `who` would pick by then. A unit has one group, its latest order's: ordered away alone it leaves it, and the last one left keeps the tag. A unit that takes command leaves its group, and its roster row reads `Cade (you)`. Ordered without a name, a group gets one and the reply says so: the name of the group it takes most of, a split off from one it takes a part of (`Raiders2`), or else the first free letter (`Alpha`). The commander's roster is a table with a row per group and per unit on its own: kind, health, what it is doing, how its last step went, the nearest others it sees (with their health, and `in reach` or `out of reach` of the unit's own `getReach`, where the world has geometry), and the verbs it has beyond the collective's. A unit whose program ended is `done, ok` or `failed: why` there, not idle.

Under the roster, the programs its units run, or ran last, are files, as an agentic coder reads them: one a program and group, named as its units are addressed: the group, or the one unit. Its header says how to pick them all and each alone, with each one's health, since a program can be right for some of its units and wrong for one: `programs/Vanguard.arc (units.filter("Vanguard") = Knight1 30/30 hp, Knight2 4/30 hp, Knight3 30/30 hp; running 40s)`, where `units.filter("Knight2")` picks Knight2 alone. Each file is in the block layout the commander writes, each step a unit is on marked like a thread in a debugger (`// ← now, 3s` when all are on it, else `// ← Knight1, Knight2`, or `// ← Knight3, 4s` for one), a step a reaction holds marked apart (`// ⏸ Knight3, while law flee runs`), and a last line for those that ended (`// done: Knight4, ok`). The law's own step shows in the Laws list (`running for Knight3: flee(Wolf)`). Past a cap in letters, each file shrinks to its header and the line it is at. Then one line: a program can be right for some of its units and wrong for others, so command only the units it is wrong for (by name, or a filter that leaves the rest out), and reply `pass()` if all still fit. Shown what runs and how far it got, small models stop re-commanding squads that work. Markers are comments, so a copied one is read as space.

`who=` is an expression on `units` (the roster minus the commander; `allUnits` is everyone), not on `others`. One unit is a `who` too: `command(units.minBy(u => u.hp)) { … }`, since `units` carry their `hp` as `others` do. A `who` that cannot be read fails with why (`cannot read units.minBy(u => u.mana): key is not a number`). Give orders by tag. The tags in a character's spec travel with it. A tag the mind adds with `tag` is stored as ``${collective.id}:${short}`` and dropped when the character leaves; expressions and prompts use the short name.

Formations (`spread`, `circle`, `hold_line`) are steps like any other, and can go anywhere in a character's arc. Every character in the squad it was issued with works out the same slots and walks to its own, and the step ends when it gets there. Each character needs them in its kit. Inside a `command`'s body and a law's `watch`, `me` is that character. Each character runs what it is issued with its own kit, and the roster tells the mind which of the collective's verbs a character cannot run.

**Laws.** `law` and `unlaw` set up standing emergency responses (with no LLM involved) that take over when their `watch` is true. The prompt lists laws as sentences (`- flee (for units.filter("Shopper")): when isHurt(me), it runs go_to(Keep)`) rather than arcs, so small models do not copy them back. A collective's own laws reach its characters through `who`. A character's own laws live on its collective, named like `Tom.flee`: the prefix is the filter, so they take no `who` and only reach Tom. Each group holds at most `maxLaws`, and the collective's own laws outrank its characters'. Law names cannot contain `.`, but IDs can, since the prefix ends at the last one. A `law(...)` step run by a character who is not the commander writes a law of that character's own (`Tom.…`). Running laws and `when` steps are tracked by the law or step itself, so renaming one never restarts it. A `when` and a law are one kind of reaction. A `when` guards the rest of the arc it is written in, from where it is written: inside a group it ends with the group, and at an arc's root it outlives the program's body until the program is replaced. A law lasts until `unlaw`. A reaction starts when its watch becomes true, and then runs its arc to its end, whatever its watch does. The director asks watches on two intervals of game time, `withIntervals({ watch?, think? })`: every `watch` seconds (default 0.05) it asks each runner's laws, parked `when`s and steps' `until`s, so a reaction starts within one interval of its watch turning true, and every `think` seconds (default 0.25) it samples the minds' own watches for the mind queue and asks goals' `until`s. Each fires once it is due and never catches up; `0` asks every tick. Every runner is asked on the first tick; from then on the runners take turns within the `watch` interval, so ticks shorter than it share the asking and no frame asks them all. Each ask builds the world as each character sees it, so a frame cannot afford it many times over: a scene of many characters whose watches can wait sets a longer `watch`. A `within` is no watch: it ends on time. It starts again only once its watch has been false for its `rearm` (game seconds; default 1, or whatever `withRearm(seconds)` sets for the director), so a character at the edge of a watch does one thing and finishes it instead of switching back and forth. A reaction takes over only from one of strictly lower rank (a collective's laws, then a character's own, then `when`s, then the program), and one starts per character per moment. A program from a thought or a commander waits for a law running now to end. Every `loop` in a reaction's arc, at any depth, goes round only while the reaction's watch is true, asked before each round, the first included; steps that are not loops still run, so a law ends cleanly. A verb with no end of its own (`follow`, the RTS `hold`, `patrol` and `gather`; mark your own with `v.add(name, { endless: true })`) is a loop's equal there: it stops once the trigger is no longer true, and its `within` running out is how it ends, not a failure. `loop(unbreakable=true)` goes on to its own end regardless, `unbreakable=N` for its first N rounds, and `unbreakable=10s` for its first 10 game seconds; everything in an unbreakable round goes on with it, endless verbs too. An endless verb takes seconds only: `follow(Captain, unbreakable=10s)` follows for at least 10 s (a bare number or `true` is refused). Either can end sooner: `times=N` finishes it once it has started N times (`times=1` is one-time; a run counts when it starts, even if something cuts it short), and `until=expr` stops a run under way and finishes it once that watch has been met, even if it stops being true later. A finished `when` stops firing while its program goes on. A finished law removes itself, pinned or not. A collective's law counts and reads `until` for each character on its own, in that character's view, so `times=1` with `who=units` runs once per unit; it goes once it has finished for someone and for all its `who` picks at that moment. To have one unit do it, name one in `who`. Progress is saved with the law, and writing the same law again keeps its count unless its `times` or `until` changed. A verb alias can be law-ready: `v.addAlias('strike_on_sight', { help, arc: 'loop(attack())', watch, who })`. Then `law(arc=strike_on_sight())` is a whole law: it takes the alias's `watch`, `who` and `rearm` when it gives none (`keep_distance` re-arms at once, so a unit kites), and its name when it gives none, so `unlaw(name=strike_on_sight)` drops it. Once any alias has a watch, `law`'s own `watch` is optional.

**Moving characters.** Characters change collectives through two setters, and the arc a character is running keeps running throughout.

| | |
| --- | --- |
| `character.collective = c` | Moves it straight into `c` from any other collective. Its own mind goes (its settings are kept), its laws move in as `Tom.*`, and the old collective's tags and commander post are dropped. |
| `character.collective = undefined` | It leaves. It thinks with a fresh mind built from its kept settings (one that thought for itself goes on with that mind), or the host drives it if it never had any. Its laws lose their prefix; laws that need a collective (`units`, `allUnits`) are dropped, and its new mind is told which. |
| `character.mind = m` | Gives it its own mind from now on, outside any collective. A collective's mind means joining that collective. `undefined` hands it to the host and forgets its settings. Another character's mind throws. |

The collectives involved hear "Tom joined" or "Tom left", and a character that left is told what it is still doing for the collective it left; each remembers it. What a mind held for the moment of a character (the lines waiting for its next thought, its recent lines, its conversation) moves with it to the mind that now thinks for it. Its memories need no move: they are kept once for all runners, by who knows them (see [Memory](#memory)), so one that leaves knows what it witnessed in the collective and nothing a neighbor did.

**Thinking for itself in a collective.** `withOwnMind({ on, when, mind?, quiet? })` gives a character of a collective a mind of its own while a verb names it in the arg `on` says (`{ say: 'to', offer: 'to', give: 'to' }`) and `when({ by, character, verb, step })` agrees: the player talks to one of a street of a hundred. It stays one of the collective's characters (its tags, group and laws stay), but the collective's mind does not order it, pool its sight or hear through it, and its roster marks it `(on its own)`. Its mind goes once no such verb named it for `quiet` seconds (30) and it is not thinking, and what it held moves back. `character.thinksForItself` says whether a character thinks with a mind of its own. `removeCollective(id)` moves every character out first, so each one ends up on its own. `onCommanderVacant((collective, character) => …)` fires when a commander leaves or is removed; name a successor with `collective.commander = …`.

### Prompt prefix

Each thought is two messages. The **system** message holds the identity, the standing instructions and the kit's verb list (plus a `see_map` hint when the map is a picture). The **user** message holds everything that is expected to change: the scene, what is carried, events, goals, pinned memory, watches and the last verb. A mind that is no commander also sees the program its body still runs, as a file (`program.arc (running 14s)`) laid out as it would write it, the step it is on marked `// ← now, 3s`, with the reply that keeps it (`pass()`, which runs beside it). A commander sees its units' programs the same way, under its roster (see Collectives).

Local servers (LM Studio, llama.cpp, Ollama) keep a **KV cache**: the attention state for a run of tokens. If the next request starts with the same tokens as a recent one, the server reuses that state and skips the work. Reuse only lasts while the tokens match from the very start. From the first token that differs, everything is recomputed to the end, including the long user message you meant to be cheap. One early edit costs a full prompt reload.

You can replace the standing lines. Every row is a mind setting: for every mind through `withMind({ reasoningInstructions })`, or for one in its spec's `mind` (`{ reasoningInstructions }`).

| | |
| --- | --- |
| `reasoningInstructions: { on?, off? }` | The line about reasoning, depending on whether reasoning is on (the prompt follows the `reasoning` setting of the mind's model). `on` defaults to "Think in 5 sentences, then emit the arc."; `off` defaults to nothing, since the prompt already asks for the Arc alone. |
| `verbInstructions` | The line about chaining verbs. For a collective, the default also asks for looping programs; this replaces both. A host's standing doctrine goes here. |
| `currency` | The item ID the world pays with (`gold`). The prompt shows `give` and `offer` moving it, the purse is counted in it, and giving it is remembered as paying. Without a currency, the prompt says nothing about money. |
| `arcExample` | The example that closes the prompt, written as Arc text; the JSON formats show it as Arc JSON. Small models copy it, so make sure it is valid and its parentheses balance. |
| `repairRetries` | How many repair turns follow a bad arc (default 0). The bad reply is left out of the repair turn, which only says what was wrong, so the model writes it anew instead of copying it. Each samples as the model does. Repair turns reason only as `repairReasoningBudget` lets them. A failed thought goes into short-term memory only, never into facts. |
| `minChoices` | The fewest choices a `choose` in a reply may have (default 3). Under `schema` the server holds a reply to it; with repair turns, one with fewer goes back to the model. The prompt asks for that many to two more. Models left alone write one or two. Arcs the host writes may have any number. |
| `toolRounds` | How many tool rounds a thought may spend before it must emit the Arc (default 6, `DEFAULT_TOOL_ROUNDS`, since small models need several lookups in a row). `0` offers no tools. Calling the same tool with the same arguments twice in one thought is refused rather than run again. |

Tool hints (`see_map`, `recall` for knowledge, `observe`) only appear in thoughts where that tool is actually offered.

Keep the system message the same from one thought to the next:

- **Identity** is who someone lastingly is. A new role is a life change, not "I am angry" or "Player told me to wait". The model is already told not to rewrite its identity to sum up a moment, and the host should not either.
- **The kit** is a lasting grant. Returning the same kit every tick is fine. Flipping verbs, senses or tools every tick (gagging someone for one line, offering vendor verbs only while the player is looking, an empty kit while unconscious) breaks the cached prefix for that mind. A gag or a stall that lasts a whole scene is one change: make it, then leave it alone. An unconscious character should skip thinking (`mayThink`), not have its kit rewritten for a frame.
- **Vision, `see_map` and the you-mark:** leave them on or off for the whole session. The library already keeps tools listed (`tool_choice: none`) on arc turns, so follow-up requests *within* a thought share a prefix.

`v.add` and `v.remove` rewrite the shared verb catalog, and `t.add` / `t.remove` change the tool list sent with each request. Since those lists are in the prefix, changing them costs as much as changing the kit.

---

## Full example

```ts
const director = await new ArcDirector<Entity>()
	.withQueue(new MyMindQueue())
	.addProvider(new ModelProvider('mine', myProvider))
	.withWorld(host.world)
	.withVerbs((v) => v
		.addStock()
		.add('mend', {
			args: { target: 'id' },
			help: 'goes to it first',
			runner: Character,
			handler: async (call) => {
				const near = await goTo(call, call.args.target);
				return near.status === 'ok' ? host.mend(call.body, call.args.target) : near;
			},
		}))
	.withDefaultKit({ verbs: [...STOCK_VERBS, 'offer', 'mend'] })
	.withStealing()
	.withSight({ look: (body) => host.look(body) })
	.withTalk({ ...host.talkSense, onSpoke: (line) => hud.bubble(line) })
	.withMap({ draw: host.drawMap, far: 100 })
	.onAbortArc((id) => host.stopCasting(id))
	.onLog((entry) => hud.push(entry))
	.onThought((event) => hud.showThought(event))
	.addCharacter('Captain', {
		mind: { rank: 1 },
		identity,
		goals,
		pinnedWatches: { hurt: 'isHurt(me)' },
	})
	.connect();
```

A new Arc meets the program its character is running step by step. Its free steps run beside the program, wherever they stand: a verb is free when it holds no body (`channels` other than `body`: `say` within earshot, a bare `wait()`, `law`, `command`, `remember`, …; give your own one with `v.add(name, { channels: 'hands' })`), and `pass()` changes nothing. A channel is for what cannot happen at once; a verb that waits on nothing and makes nothing wait is on `Channel.None`. A verb that can run on either of two channels takes a test instead of one, `channels: (c) => c.body && (c.leftHand || c.rightHand)`: it starts once the test holds over the free channels and takes the fewest that pass, the first named where it has a choice, so a second `hold` while one is held takes the other hand. A runner's kit says what it may run, and a verb's `runner` the class its handler is written for: `runner: Character` for one that moves the body (`call.goTo`, `call.character`), a game's own subclass (`Robot`, built by `create` in its spec), or, left out, any runner, a gamemaster and a collective with no commander too. So an RTS faction's `research(Ironworking)`, written for any runner and on a `research` channel of the game's so that two never run at once, runs on the collective itself. An Arc that starts at the step running now, or restates the program from its first step through that one, keeps that step running and changes only what comes after it: the same steps again change nothing, so a mind restating its program loses no progress. Where what comes after differs, the System One (`choose`'s), if there is one, picks for that stretch whether to keep the old steps, take the new ones, or both in either order; without one the new steps win. A step's `while` part that needs no body (a `say`) is left out of that comparison: `follow(Tom) while say("B")` keeps the running `follow(Tom) while say("A")` going and says B beside it. Any other reply runs after the program (`runner.append(arc)`, which your code may call too): the step running now, if it never ends of its own, ends first, an endless verb such as `follow` at once and a loop once its round is over. `runner.enact(arc)` from your code, or a collective's `command`, replaces the program instead; pass `'replace'` as its `meet` to replace it whatever it says.

With `repairRetries`, a reply that could never work goes back to the model in a follow-up to that thought, before it runs: a watch that misuses the language (`items.nearby.filter(...)`, `some(3)`), a name nothing in the world goes by, an order that picks no unit, a `choose` with fewer than `minChoices` choices, a law past `maxLaws` or the twin of one it has, and a trade whose terms are no items or no real counts (`HostWorld.isItem`). What is merely not so right now is left for the verb to report as it runs. With `repairPerStep` too (`withMind({ repairRetries: 2, repairPerStep: true })`) the steps that need no body are judged one by one: a good `command` stands while a bad `law` goes back, the follow-up shows the model only what stands and says in words what failed and why, and once retries run out what is good still runs and the next thought is told what did not. A reply cut off for breaking down mid-stream keeps the root steps it had finished the same way, and steps a streamed reply already began run on whatever its rest comes to: only the rest goes back, the model told those steps already run. `repairUnknownFields` (the director's layer) also sends back a watch reading a field no one in sight has (`u.foo`), which would only ever be false.

A step the reply began that fails while its thought is still open goes back too, whatever its verb: one that failed at once (a `go_to` with no way there, a `pick_up` of what is not in sight, an `examine` out of view), or while the model still wrote the rest. Each verb says so itself as it runs, so your own verbs need nothing more. The thought waits for that: until what the reply began has ended, or its latest step has run through two whole ticks of the world. A reply still being written stops at that step. What stands of the reply runs on, the steps `&&` tied to the failure never run, and the next turn of the same thought shows the model its reply up to that step and what failed, and asks what it does now instead; that turn reasons as `failedStepReasoningBudget` lets it. The failure is remembered and is the next thought's Last verb result, but it wakes no thought of its own: the repair turn has answered it. A failure that an `||` takes over from, or that a condition (`if`, `choose`) tests, is no failure. Only while repair turns are left; one that fails later is the next thought's, as any arc's end is. `withFailedStepRepair` decides which go back. To let walkers find out on the way that the way is blocked, and remember it, send no `go_to` back:

```ts
director.withFailedStepRepair(({ step }) => step.verb !== 'go_to');
```

When a program ends, the next thought goes on with the conversation of the thought that wrote it: after its reply comes one turn that says how the program ended and shows every part of its prompt that changed since, whole, and nothing that did not. The model keeps what it already worked out instead of looking it all up again. It goes on only while its system prompt is unchanged and the conversation (the size the server counted after its last request), the new turn (counted by this conversation's own characters per token) and the reply to come (as much as a thought of it has added to its prompt so far, thoughts, tool rounds and repairs included) fit the model's context; otherwise the thought starts from a fresh prompt. When only the size is against it, the mind first asks its model, on the old conversation as it stands, to keep it as one memory (Goal, Did, Learned, Next) and starts the fresh thought with that as its own answer to "what have you been doing"; an ask that fails starts it fresh, and `withFollowUps({ sumUp: () => false })` never asks (`sumUp` is handed the mind). Each model's characters per token are learned live from the prompt token counts its replies report (`ModelSlots.tokens`, a `TokenRatio`), and start at 4. `withFollowUps`' `when` decides which program ends are followed up (its mind and the program's result); without it, every end is (`withFollowUps({ when: () => false })` starts every thought fresh). This one starts fresh after a stopped program:

```ts
director.withFollowUps({ when: ({ result }) => result.status !== 'stopped' });
```

A thought that made lookups (tool calls it was answered) keeps them as a line of facts: before its next request it asks its model, in the conversation as it stands, to sum up in a sentence or two what the lookups found that matters, and goes on from its prompt with `Your lookups this thought found: …` at the end instead of the lookup turns. The ask changes nothing before it, so the server's cache serves it, and it does no reasoning. Later lookups add their facts to the same line; lookup budgets and repeat refusals still count every lookup made. An ask that fails (no reply, unreadable, empty) leaves the turns as they were. A thought one of whose tools keeps its answers whole (`ToolSpec.isKeptWhole`, as `find`) has answered keeps every turn. `withLookupFacts` decides for each ask (its mind and how many lookups it has made); without it, every thought keeps its lookups, and `withLookupFacts(() => false)` keeps every turn.

A step a reaction cuts short is suspended: it goes on once the reaction is done, keeping its `within` deadline, unless it had already done what it does. A collective's law that only speaks reaches its commander unless it names a `who`.

A `loop` ends at the first failure, unless the result says going round again may help (`retry: true`, for a target that moved out of reach): it then waits a second and goes on, up to 5 failures in a row. `times=N` caps its rounds and `until=watch` ends it once that is met. `through=x in list` goes round once per item of a list expression, with `x` bound to that item in the body (`loop(through=foe in others.filter("enemy")) { shoot(foe) }`); the list is read once, when the loop starts, and may hold at most the catalog's list cap.

What models write for "is this a Witch" (`u.is("Witch")`, `u.kind == "Witch"`, `u.role == "Witch"`, `u == "Witch"` of a lambda's own `u`) is read as `u is "Witch"`, and shown back that way in its prompts. `u.kind` and the like stay fields where your entities really have them.

Watches stay true as long as what they read does, and a true watch keeps a mind thinking. `hasFallen(Pell)` is whether one has fallen (`HostWorld.hasFallen`). To wake once on a change, read it through `hasRisen("name", n)` or `hasFallen("name", n)`: `hasFallen("standing", count(allUnits))`. `u.ordered` says a unit still runs a program its commander issued, and `isBadlyHurt(u)` that it is under 35% health.

`onThought` shows what minds do as they think, for a game to put on screen; none of it reaches a prompt. Each `ThoughtEvent` names `who`, the character acting for the mind, and is one of: `start` (with `why` it started: what woke it from the queue, or `forced` for `thinkNow`), `reply` (its reasoning and its Arc so far as Arc text, live while the server streams, whatever the wire format), `tool` (a look-up it made), `retry` (why a reply would not do, and the model is being asked again), `end` (with the Arc it chose, or the `error` that ended it, or neither when a newer thought cut it short) and `command` (an order to the characters `to`).

---

## Mind (low-level)

`soloCharacter({...})` (from `arc-director/testing`, with `FakeProvider` and the scene simulator) builds a character with its own mind and no director, for unit tests and scripts. Normal use does not need it.

`Mind<TEntity>` writes arcs for its owner, which is a character or a collective. `tick(gameTime)` may revise goals (the strategic pass) and emit one `Arc` (the tactical pass), which its voice enacts when that voice has an executor and `autoEnact` is on. `thinkNow({ about?, enact? })` thinks once, right away.

A strategic pass revises goals first, in the format the mind writes in: Arc text (`set_goal`, `drop_goal`, `finish_goal`, `set_identity`, or nothing) under `text`, JSON `{"goals":[…],"identity"?:{…}}` under `json`, and the same JSON with a fixed `goals` schema under `schema`. The voice's `verbIndex` is the 0-based index of the step currently running inside `enact`.

### When the tactical pass runs

| Condition | Effect |
| --- | --- |
| First `tick` | Always thinks |
| `lastResult.status === 'stopped'` | Thinks |
| A pending event with `major: true` | Thinks |
| `minThoughtInterval <= 0` | Thinks (the queue already picked this mind) |
| Anything else | Thinks if `gameTime - lastTacticalTimestamp >= minThoughtInterval` |

Defaults: `minThoughtInterval` is 0 under a director (its queue paces the thoughts) and 30 in `soloCharacter`, and `strategicInterval` is 180. Setting `strategicInterval <= 0` turns the periodic strategic pass off.

A tactical pass gathers the senses, may let a memory intrude, offers tools for up to `toolRounds` rounds, and ends with an `Arc`. The tools are `recall`, `observe`, `earshot` and `see_map` (with a map: for any model when it is SVG, for one that sees when it is a picture), plus the host's own; `recall` also searches knowledge when `withKnowledge` is set. The Arc is `{"steps":[…]}` JSON, or `go_to() && wait()` text under `arcFormat: 'text'`; under `schema`, tools are called in the reply itself. How the prompt is split into the system and user messages is described under [Prompt prefix](#prompt-prefix).

### Options

| | Default | |
| --- | --- | --- |
| `model` | the director's default | The configured model it thinks with, by its role |
| `rethinkingThreshold` | 0.25 | How readily it rethinks what it is doing: the rethink timer wakes it only while what remains of its program has an impact below this (see [Impact](#impact)); 0 never, so only watches, events and Arc ends wake it |
| `rethinkInterval` | 3; a character a gamemaster spawns, 0 | Game seconds between its rethink timer's asks; 0 never. A spawned character's kind may set its own (`mind: { rethinkInterval: 10 }`). A mind whose kit lists the `rethink` dial (`withDials`; a gamemaster's default kit lists every dial) sets it: `tune(rethink, to=30s)` for every mind (clearing each one's own), `for=Bram` for one (a collective's by any of its characters), `to=never`, `to=default` |
| `retrospectThreshold` | 0.75 | How readily it looks back when its Arc ends well: it thinks at once only when what ran had an impact above 1 − this (see [Impact](#impact)) |
| `thinkUnchanged` | false | Rethinks even when the prompt has not changed since the last thought (elapsed times aside) |
| `skipMajor` | false | Major events do not wake it |
| `skipStart` | false | No think when it joins: it waits for something to happen |
| `skipStrategic` | false | No goal or identity revision, on the timer or after a major event |
| `rank` | 0 | Tie-break after the queue's watch score: higher goes first |
| `precedence` | 0 (a gamemaster's 1, `GAMEMASTER_PRECEDENCE`) | A thought of higher precedence takes its model's slots before every one of lower that waits, whatever their scores; when every slot is busy it cuts off the running thought of lowest precedence below its own, which is queued again as it was |
| `minThoughtInterval` | 0 | Fewest game seconds between tactical thoughts (30 in `soloCharacter`) |
| `strategicInterval` | 180 | Game seconds between goal revisions; 0 never revises |
| `conversationCap` | a quarter of the slot's context | Letters of Current Conversation shown, whole messages, newest kept; 0 shows none |
| `lawResults` | 5 | How many of its own laws' results since its last thought a prompt pins |
| `arcFormat` | `schema` | How it writes an Arc: `text`, `json` or `schema` |
| `reasoningInstructions` / `verbInstructions` / `arcExample` / `systemNote` / `currency` | stock | Standing lines of the prompt (see [Prompt prefix](#prompt-prefix)) |
| `toolRounds` | 6 | Tool rounds before the arc must appear; 0 offers no tools |
| `maxInterruptionsPerThought` | 1 | Heard lines and offers a thought takes in before its reply begins the Arc (see [Talk and map](#talk-and-map)); 0 takes none |
| `repairRetries` | 0 | Extra turns after a bad arc |
| `repairReasoningBudget` | 0 | Most tokens a repair turn, and each turn after it in that thought, may reason; 0 or less turns its reasoning off |
| `reasoningWrapUpLine` | `Time is up: finish your thought in a few words, then answer.` | What it is told as it is to wrap up its reasoning, at its model's `reasoningWrapUpAt` |
| `failedStepReasoningBudget` | 512 | Most tokens the turn answering a step that failed as it ran may reason, whatever the model reasons with otherwise; 0 or less turns its reasoning off |
| `minChoices` | 3 | Fewest choices a `choose` in a reply may have |
| `explicitThinkAllowedInside` | `['if.arc', 'if.else', 'choose.arc']` | The arcs an explicit `think()` may be written directly in |
| `repairPerStep` | false | Judges a reply's bodiless steps one by one: the good ones stand |
| `repairUnknownFields` | false | Sends back a watch reading a field no one in sight has |
| `embedBatch` | 64 | With an embedding model, the most memories one thought embeds that have no meaning yet; the rest wait for the next |
| `intrusionThreshold` / `intrusionCooldown` | 0.55 / 45 | When an unrequested memory may come into the prompt. One used lately (shown, recalled, come to mind) comes less readily, as readily again 5 minutes on, so what stays in view brings back one memory after another; what is before it already (a line still in the conversation) never comes unbidden. |
| `recallK` | 5 | How many hits `recall` returns by default |
| `hideObserve` | false | Leaves out the built-in `observe` tool |
| `offerAppendedCommands` | false | Offers and teaches `command(who, append=true)`, which queues orders after what units do; for models of about 12B and up |

`maxGoals` (default 5), watches, sight focus and their writable flags live on the `Persona`.

### Reaching a goal

A goal's `until` field says when it is done. There are three ways to use it:

```ts
goals: [
	{ text: 'Buy a Loaf.', until: 'isCarrying("Loaf")' }, // a watch, checked from the character's point of view
	{ text: 'Open the shop.', until: ({ world }) => world.shop.open }, // your own function, given the character's body
	{ text: 'Make peace with Hilde.' }, // no until: the model decides
]
```

The director checks watches and functions for you every 0.25 game seconds (`withIntervals` `think`). A typo in a watch fails wiring the runners (`connect()` rejects), so it cannot silently leave a goal open forever.

Leave out `until` for goals that code cannot easily test. The model already sees its goals in every thought, next to what the character can see and is carrying, so judging them costs no extra inference. When it decides a goal is done, it adds `finish_goal(goal?)` to its reply. If it names no goal, this finishes its first goal without an `until`.

A goal with an `until` can only end through that check. If the model calls `finish_goal` on one, the call fails, so it cannot claim something the game has not seen happen. A model that wants to abandon a goal uses `drop_goal` instead, which removes the goal without recording it as reached.

When a goal is reached, it leaves the goal list and becomes a pinned memory (`Goal reached: Buy a Loaf.`). The memory stays in the prompt for the next 5 thoughts (`GOAL_PINNED_THOUGHTS`) so the character knows the goal is done, and after that only `recall` can find it. To react in your game, with a cheer or a line on screen, use `withGoals({ onReached: (id, goal) => … })`. You can pin any memory for a limited time the same way: `memory.add({ text, pinned: true, pinnedForThoughts: 3 })`.

Saves remember which goals were reached. Functions cannot be saved, so on load each goal gets its `until` function back from your spec by matching the goal's text. If you reword a goal between a save and a load, the loaded goal loses its function.

Under `json` or `schema`, a strategic pass replies with the whole goal list, so any goal the model leaves out is dropped, not reached: it leaves no memory and does not call `onReached`.

`pushEvent` queues text for the next thought. A `major` event wakes the mind right away, unless it `skipMajor`. Speech is only major when it is said to the listener, names them, or is said to everyone and heard clearly, so talk between others is overheard without waking anyone. `remember` also files the event as an episodic memory, and `timestamp` defaults to now. `remember(text, tags)` writes a memory into the owner's persona. `toJSON` / `Mind.fromJSON` save and restore the mind's settings and thinking state; the persona is saved with its owner.

---

## Mind queue (details)

On each tick, the queue adds up time, samples watches on the director's `withIntervals` `think` interval (every 0.25 s by default), emits rows every `processInterval` (1 s) and buffers the minds that are ready. Each starts at once and waits for a slot of its model, highest `precedence` first (a gamemaster's, so the characters it brings into play never keep it waiting), then best score: a thought cut off for one of higher precedence goes back to the queue with its row as it was, and its mind's conversation and last prompt are as before it began. `maxParallel` and `batchWait` on its model say how many run together, and when they wait for a wave. Walking an arc does not count as being in flight. A mind thinks for one of these reasons: `start`, `watch`, `major`, `arc` (its Arc ended, scored by the impact of what ran, a failed one at least 0.5) or `rethink`. Each row also says `why` in a few words (`watch hurt`, by the watch's name, `until hasHeard`, `heard speech`, `verb think failed`, `arc failed at go_to: Door is locked`), which `onThought`'s `start` carries.

Every mind thinks once when it joins (reason `start`, with a score of 0.5, below a major event), whether or not it rethinks on the timer, so a character that only wakes on events still acts from the first second. `skipStart` turns that off for a character that should only react, like a guard who waits to be approached; `withMind({ skipStart: true })` turns it off for everyone. Laws do not wait for that first thought: until a mind has finished one, its voice's laws start as soon as they hold.

`mayThink` is optional. Without it, a live arc blocks a new thought. The callback receives `mindID`, `reason`, `score`, `rankedScore`, the live `arc` (if any) and the `verbs` on that arc.

Watch scores: `true` counts as `trueScore` (0.51), numbers from 0 to 1 are used as they are, and anything above 1 is clamped to 1 with a warning. A score must be above `epsilon` (0.05) for the mind to be queued.

Priority ranking multiplies that score by a recency factor. Right after a thought, the factor is `trueScore` (0.51), and it rises linearly to 1 by half its `rethinkInterval` setting (1.5 s at the default of 3). For minds that have never thought, it stays at 1.

Each mind has a rethink timer: a low-priority (0.001, times 1 − its impact) row every `rethinkInterval` (its setting, 3 s by default), which wakes it only while what remains of its program has little impact (see [Impact](#impact)).

---

## Watches

Watches are standing conditions, checked against a `Catalog` the director builds from `withWorld`, `withFunctions` and `withStringifiers`. They are a dictionary from a short **name** to an **expression**.

**Pinned** watches (`pinnedWatches`) are written by the host, and the LLM cannot replace, edit or remove them. Other watches live in `watches`. When `watchesWritable` is set and the kit grants them, the model edits those with `watch(name, expr)` (add or replace) and `unwatch(name)`. `focus(expr)` and `unfocus(expr)` do the same for `sightFocus` when `sightFocusWritable` is set. Using a pinned name fails with a reason. These are ordinary steps, so they run in arc order: in `go_to(Gate) && watch(...)`, the watch is only added if `go_to` succeeds.

A watch is an expression of the Arc language (see "Arc text") that only asks: no verb, no `;`, no body. It reads like JavaScript but is not a subset of it (`is`, list methods on names, `&&` on numbers as min). Its bindings are `me`, `others` and `items`, plus the world's own words (`getNamed`). `hasHeard` and `prev` come from the mind: `prev.me`, `prev.secondsAgo` and `prev.verbs` describe the last thought, or the moment the character spawned if it has never thought.

```text
hasRisen("approaching", count(others.nearby().approaching()))
isHurt(me)
isNear(me, Other, 16)
distance(me, Target)
i is "marked"
```

A watch's name stands for its current value in any expression of the mind's (`wait(until=fallen || idle)`). A name bound otherwise wins over it: a `let` (written in the arc itself), the stock bindings (`me`, `others`, …), the world's own words, and any entity's name or tag, which every expression and verb arg relies on to mean that thing. A bare name is a list of everyone so called. `distance` between lists is that of the nearest two, so `distance(me, Target)` and `distance(me, others.filter(o => o.foe))` (the nearest foe) both read as a number.

| | |
| --- | --- |
| Relations | `distance`, `isNear`, `isReachable`, `isApproaching`, `isDeparting`, `hasSightline`, `hasJustSeen`, `hasLostSight`, `facing`, `isFacing`, `isBehind` |
| List filters | `others.nearby()`, `.nearby(16)`, `others.reachable()`, `.approaching()`, `.departing()` |
| Lists | `filter` / `find` / `some` (the first match, nearest first in `nearby()`, or nothing; a thing found is true) / `all`, `map`, `sortBy`, `count`, `includes`, `first`, `max` / `min`, `sum`, `avg` (each also through a function: `others.min(u => u.hp / u.maxHP)`; none for an empty list), `maxBy` / `minBy` (the item, not the number; an item the function gives no number for, such as a door's hp, is passed over), `reduce` |
| Logic | `&&` / `\|\|`, `*`, ternary, `??` (only for absent values), `!` / `!!` |
| Host extras | `hp` / `maxHP`, `isHurt`, `isHPFalling` (only with `getHealth`); `isCarrying` / `wasCarrying` / `hasJustReceived` / `hasJustLost` (only with `getInventory`); `isOpen` / `hasJustOpened` (only with `isOpen`); `owner(Cart)` / `owns(Bram, Cart)` (`Bram owns Cart`; only with `transfers.getOwner`); `isInside(Bram, Wagon)` (`Bram is inside Wagon`: held by it, as `transfers.getHolder` says, else standing within its `getShapes`, a place of the ground's too; a place out of view is asked by name); `isReady(me, "verb")` (a `choose` leaves out a choice whose first verb is not ready); `feeling(u)` (with `withFeelings`) |

In identifiers, a leading acronym is lowercase (`id`, `hp`, `npc`); later in a name it stays in capitals (`maxHP`, `npcID`).

`observe({ expr })` evaluates an expression once and turns the result into text. Conditions that should keep being checked belong in watches.

---

## The world in watches

What watches read of the world are `withWorld`'s queries; the director builds the catalog from them, asked once a tick. Leave a query out and the functions it unlocks are not there.

```ts
interface HostWorld<TEntity> {
	find(id): TEntity | undefined;                          // also a bare name no listed thing answers to
	getThings?(): readonly string[];                        // others (tagged character) and items; default: the director's characters
	getTags?(entity, viewer?): readonly string[];           // viewer: for a tag that depends on who looks (enemy)
	getFields?(entity, viewer): { [name]: number | boolean | string } | undefined;   // me.gold, u.casting
	getHealth?(entity): { hp: number; maxHP: number } | undefined;
	getInventory?(holder): Inventory | undefined;           // also what a thief sees others carry, and a chest holds
	getItemNews?(row, shown): string | undefined;           // what of a carried row is news when it changes; default shown
	isOpen?(entity): boolean | undefined;
	isReady?(entity, verb): boolean | undefined;            // cooldown over; undefined = no cooldown
	getNamed?(name, viewer): ExprVal | undefined;           // a word of the game's own: a list (landmarks), a flag
	geometry?: { nearRadius?: number; … };                  // nearby() / isNear() without a radius
	…
}
```

Space only enters expressions through the director: `distance`, `facing`, `isLeft`, `pathDistance`, `manhattan` and the rest come from the world's geometry, and `canSee` from what stops light (`castRay`, `getClarity`), else from sight. A gamemaster, which has no body, watches from nowhere: it reads the same things, and measures from no place. The game's own functions come from `withFunctions`, and how values read as text from `withStringifiers`.

---

## Arcs

An `Arc` is a list of steps. A step names a verb, gives its args, and says how it joins the step after it:

```ts
type Step = { verb:string; args:Record<string, StepArg>; then?:'if_ok' | 'always' | 'if_failed'; let?:string };
type Arc = Step[];
```

`then` is decided by how this step went:

- `if_ok` (`&&`) runs the next step only if this one succeeded. A failure skips to the step after the next `||` or `;`.
- `always` (`;` or a new line) runs it whatever happened.
- `if_failed` (`||`) runs the next step only if this one failed. A success skips to the step after the next `;`.

So the joins short-circuit as they do in JavaScript: `&&` binds tighter than `||`, and `;` is lowest. In `a && b || c`, `c` runs when `a` or `b` failed; in `a || b ; c`, `c` runs either way. The chain's result is that of the last step it ran. `fail` is the most recent failure in the chain, kept until the chain ends, so in `a || b && say(fail.reason)` the speaker says why `a` failed. A missing `then` means `if_ok`, and the last step's `then` is ignored. Text and JSON differ in one default: a bare new line between steps in text means `always`, while a step with no `then` in JSON means `if_ok`. A group, `( … )`, is the step `{ verb: 'group', args: { arc } }`, and its result joins like any other step's. A query written as a step is `{ verb: 'test', args: { watch } }`, and works while its watch is true. `group` and `test` are not verbs you register, and no verb may have an argument called `verb`, `then` or `let`.

### Arc text

Watches and arcs are one language, read by one parser (`expr/expr-parse.ts`) with JavaScript's operators and precedence. Everything is an expression: a verb call acts, and is true if it worked and false if it failed; a query returns a value. A watch is an expression that does not act.

```text
let picked = pick_up(Bucket)
if (picked) {
	go_to(Well) && use(item=Bucket, target=Well)
} else {
	say("Where is the bucket?", to: Mira)
}
command(units.filter("Archers")) {
	go_to(Wall)
	attack(Wolf)
}
when(isHurt(me), times=1) {
	flee(Wolf)
}
choose("stay alive") {
	fight: attack(Wolf)
	run: flee(Wolf)
}
```

- **Joins.** `&&`, `||` and `;` (or a new line) as above. A query is a step too: `isHurt(Mira) && heal(Mira)`.
- **Bodies.** A verb with an `arc` argument takes it as a body after its call, in braces on the call's line or the next (both K&R and Allman parse), or as one statement with no braces, as an `if` branch takes one in JavaScript. `loop { … }` needs no parentheses. Writing `arc=…` inside the call still works.
- **`if` / `else`.** `if (cond) { … } else { … }` is the stock verb `if(cond, arc, else?)`. `cond` is steps: a watch (`isHurt(Mira)`) works while it is true, a verb (`pick_up(Bucket)`) when it worked. `else` continues the `if` before it, so `else if` needs no rule of its own; in it, `fail` is why `cond` failed. Without an `else`, a `cond` that failed ends the `if` as done. The arcs of an `if` (like a group's) are part of the program they are in: they take the thinker's own verbs, and a commander may `command` in them.
- **Choices.** `choose("goal") { name: step … }` labels each choice; a choice of several statements is a block, `name: { … }`. An unlabeled choice is named after its first verb and argument.
- **Named args** take `=` or `:` (`say("Hi", to=Mira)`, `say("Hi", to: Mira)`); a lone first argument needs no name.
- **Method syntax is call syntax:** `others.filter(p)` is `filter(others, p)`, and `Keep.go_to()` is `go_to(Keep)`.
- **Durations** are numbers of game seconds: `5s`, `1.5min`, `2h`. `5m` is an error that says distances are plain numbers: sight writes meters that way.
- **`let name = step`** names a step's result for later steps: true or false for a verb or a chain, the value for a query (`let foe = others.nearby().first()`). A step that makes or finds something gives it back (`ArcResult.value`, an ID or a list of them: `spawn`, `copy`, `dig`), and `let` keeps that instead of true or false: `let guards = spawn(Guard, count=3, from=Gate)`, then `command(who=guards, …)` is all three and `command(who=guards[1], …)` the second. Lists count from 0; a number past the end is refused, and so is a list where a verb takes one thing. A failed step keeps false. A name belongs to its whole program, as a JavaScript `var` does: it is visible from its `let` to the end of the program, after the block it was given in too, and a later `let` of the same name gives it a new value. Read before any `let` of it has run, it is refused (`a has no value yet`). A name a watch already reads (`me`, `fail`, …) is an error, and a `let` name wins over a tag or character of the same name. A `loop(through=g in guards)` keeps `g` as the last item after it. A law runs with names of its own. An arc handed on (`command`, `law`, `script`, `quest`, `spawn`, a `def`, any verb that takes an arc) takes the values of the names its giver has at that moment, in a whole arg, a word of a watch, a hole of text (`{name}`) or a `through`, so `loop(through=g in guards) { let post = … ; command(g) { go_to(post) } }` gives each guard its own post; the names its own steps `let` stay its own, and `fail` is read where the arc runs. A `let` of a field on any ID keeps a value for good instead (`let Oakham.unrest = Oakham.unrest + 1`, a number, text, yes or no, or a thing): its runner's own (`ArcRunner.kept`), read by its watches and by programs it gives (`command`) as `Oakham.unrest`, shown in its next thoughts and saved. A thing is kept by its id and reads back as that thing (`let Oakham.lord = Rolf`, then `Oakham.lord is Rolf`). Written as a statement without `let`, `Oakham.unrest = 3` is that `let`, not a test. In JSON it is the step's `let` key.
- **Comments** (`//` to the end of the line, `/* … */`) are read as space, in arcs, watches and Arc JSON alike; inside a string they are text.

In JSON, which the `json` and `schema` formats use, the same tree is written with the args beside `verb`, `let` first and `then` last. A nested arc is a bare list of steps, and `choose` lists its choices under `choices`, each as `{"name":"…","arc":[…]}`:

```json
{"steps":[
  {"verb":"go_to","target":"Keep"},
  {"verb":"use","item":"Lever","then":"if_failed"},
  {"verb":"say","text":"It's stuck.","to":"Forager"}
]}
```

`parseArc(reply, verbs)` reads either form. JSON can also be a bare list or a single step, in a code fence or after some reasoning, and a string where an arc should be is read as Arc text. `arcToJSON`, `arcFromJSON` and `arcJSONText` handle the JSON side. `replySchema(catalog, tools, explicitThinkAllowedInside?, minChoices?)` is the fixed schema of a reply: either a call to one tool, or `{"steps":[…]}`, with one branch per verb in the whole catalog. It never depends on one mind's kit, so every mind gets the same bytes; the kit is checked once the reply has been read. `formatArc` writes an arc back as text on one line, `formatArcBlocks` in the block layout prompts show: each body a tab deeper, one statement per line, and its `}` alone.

Chain steps as far ahead as the next verbs are known. A thought is expensive, so emit the whole chain in one thought: not one verb at a time, and not just the first step of an order like "do this, then that". `always` still runs the next step after a failed `pick_up` (when the item is already held, for example). `think()` goes only directly inside an if/else block or a `choose` choice, so a thought follows from how a step went: `if (pick_up(Key)) { go_to(Door) } else { think("where else the Key may be") }`. A reply with one anywhere else (at the root, in a chain, a group, a loop, a `when` or a law) is turned down. A game with a conditional verb of its own lists its arc in the mind setting `explicitThinkAllowedInside` (`withMind({ explicitThinkAllowedInside: [...DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, 'maybe.arc'] })`); the reply check, the reply schema and the prompt all follow it. `wait(seconds?, until?)` parks the character; `until` is a one-time watch. `pass()` does nothing and needs no body: replied alone, it leaves the program under way running, as a thought that finds nothing to change should.

Arc text is read forgivingly, because small models make slips: a stray `)`, `.` or `,` between statements is dropped, missing closing brackets and braces at the very end are added, two verb calls with nothing joining them are joined with `;`, a verb with one bare name (`go_to Keep`) or one string (`say "Hold the line"`) takes it as its first argument, a name in a name argument copied with the stars of a `*starred*` name (`go_to(*SealedDoor*)`) is the name, prose may go unquoted (`say(Hello there, friend, to=Player)`), and an argument that does not read as an expression is taken as written (`set_identity(role=Waterfall scout)`). A reply that wraps its arc in prose or reasoning tags (`</think>`, `</redacted_thinking>`) is read from its last piece between the tags that parses, without the prose lines before and after its steps. A reply that stopped at the token cap (`ChatResponse.truncated`) is never parsed; it goes to a repair turn. A `command` that swallowed the next `command` (because a closing bracket is missing mid-line) is rejected. Under `text`, a tool call written where the Arc goes (`recall("Bread")`, `earshot(to=Forager)`, or a chat template's own syntax that reached the reply unparsed, such as Gemma's `call:observe{…}` or Qwen's `<tool_call>…</tool_call>`) is the call the model meant: written alone, it is run as that tool; written beside an Arc, it is dropped from it.

`ArcResult` is `{ status, reason?, verb? }`, `status` being an `ArcStatus`: `ok` (done), `failed` (it did not happen) or `stopped` (its program was replaced or its reaction stopped; it ends every chain it is in). A verb handler returns one: `return { status: 'failed', verb: call.verb, reason }`.

### Impact

A verb's `impact` (0–1) says how much a step of it changes the world, so how unsafe it is to replace that step mid-run. What remains of a program has the impact 1 − ∏(1 − cᵢ) over its unfinished steps (each step it is on, at every depth and channel, and the rest after each), each counted once, and each verb in a loop's body only once, since its round comes again anyway (`loop { go_to(A) && go_to(B) }` is 1 − 0.7 × 0.9 = 0.37, below the 0.51 of the same steps in a line); a law running is 1, no program 0 (`runner.impact()`). A rethink may wake a mind only while the impact of what remains of its voice's program is below its `rethinkingThreshold` (default 0.25), and the least impact goes first: idle, following or waiting, yes; walking somewhere (0.3), or on the way to use something (`go_to(Well) && use(Bucket)`: 1 − 0.7 × 0.2 = 0.86), no. At 0 it never rethinks on the timer.

The steps that ran count the same way (`runner.ranImpact()`): each step of the program that ran, a control step too, and only the branch taken; a law's steps and those run beside it do not. An Arc that ends well brings a thought at once only when what ran had an impact above 1 − `retrospectThreshold` (default 0.75, so above 0.25), scored by that impact: after a walk, a line or a trade, yes, and a trade first; after a lone `wait`, no, and the mind idles until its next rethink. A failed Arc always brings one, scored at least 0.5.

| Verb | Impact |
| --- | --- |
| attacks, spells, `block`, `heal`, `protect` (`withRPG`, `withMOBA`), `flee` | 0.9 |
| `give` / `offer` / `use` / `pick_up` / `drop` / `steal` | 0.8 |
| `examine` and any other verb with a body | 0.5 |
| `go_to` / `say` | 0.3 |
| `wait` | 0.2 |
| `follow` / `wander` / `loop` and any other endless verb | 0.1 |
| `if` / `when` / `choose` / a group, and any verb that holds no channel (`channels: Channel.None`) | 0 |

A container's own steps count on their own. Give your own verb one with `v.add(name, { impact: 0.7 })`; adding a stock verb again with `impact` overrides its value. Every Arc that ends (not one stopped, nor one that gave orders) queues a thought, above a mind's opening thought and below a major event.

---

## Memory

Every memory of the runners is kept once, in a `MemoryPool`, and says who knows it (`knownBy`: the characters that heard or saw what it tells, set where the library knows who did, never by a model) and, for a note, who wrote it (`writer`). A persona's memory (`persona.memory`, a `MemoryStore`) is a view of the pool: a character's holds what it knows; a collective's, what it and its characters know between them, read as they are now. How a collective shares is `CollectiveSpec.sharing`: `MemorySharing.PerCharacter` (the default) lets a character that thinks for itself read only what it witnessed; `Shared` lets it read all the collective knows, and one that leaves for good keeps what `leaverKeepsMemory(record, character)` picks of the rest. A mind pins only its owner's own pinned memories; a collective finds its characters' by recall. The save holds the pool (`CastJSON.memories`).

Every memory reads in one person: kept with its reader as an ID, shown to it as "you" (`You went to the store` to Bill, `Bill went to the store` to Ann), its verb agreeing. A note (`remember`, a spec's memories, a goal reached, a region's line) keeps its writer's words for itself (`I`, `my`, `you`) as the writer's ID; anyone else reads the writer's name, in front where the note names no one (`Cy: Player owes 5 gold`). `remember`'s help asks for "I". Nothing inside quotes or backticks changes.

`MemoryStore` holds episodic, semantic and identity memories. Pinned rows are never evicted, and they go in the user message.

Each thought also brings in the top `recallK` (5) unpinned memories that are not already in the prompt (short-term lines are skipped before the top 5 are taken). They are scored by meaning (where the director has an embedding model, `embedding: true` on a model spec), word overlap and matching tags, so speech and `remember()` facts show up without a tool call. `intrusion` may bring in one extra memory unasked (`[unbidden: …]`): one that shares a tag or some words with what is news to the mind, or, with an embedding model, comes near it in meaning alone. News is what its senses show that its last thought that ended well did not (sight: each thing coming into view, by name; `carrying`: each row and its count; a host's sense: see `withSenses`), what it finds changed or gone since it last saw it, and what it heard and what happened to it (its events). What stood before it all along is not: a guard's own gate and the pass it carries never bring a memory back, a stranger walking up does. A mind's first thought finds nothing new, so the scene a game starts in surprises no one, and a load finds what the save's last thoughts did, so it surprises no one either; a game that wants a surprise says what was there before (`lastSeen`, below) or what just happened (an event). A tag counts less the more of the mind's memories carry it (fully on one, about half on fifteen), and a second tag shared adds a little, so a memory of whom and where outweighs one of the place alone. A memory's `weight` (default 1) is how readily it comes to mind: its score, in recall and unbidden, is multiplied by it, so `{ text: 'The fire took my brother.', weight: 3 }` comes to mind at the sight of flames, sharing no word with it. Each thought embeds what the mind perceives, what its prompt recalls by, and up to `embedBatch` (64) memories that have no meaning yet (a sighting's never, since it changes as it is seen), in one request. Meaning counts only as far as a memory comes closer to what is perceived than six plain memories of nothing in particular do, and only from 0.18 closer up, so the recalled five hold mostly memories that fit, and every embedding model is on one scale. A small dedicated embedding model, such as `nomic-embed-text-v1.5` (137M, 84 MB) or EmbeddingGemma (300M), is enough, and costs little beside a chat model. Embeddings are not saved: a load embeds again, with whatever model embeds then, so a game may change its embedding model at any time.

**Forgetting.** What is used stays; what is left alone fades, as people forget: fast at first, then ever more slowly, never all at once. A memory's chance of coming back is `(1 + 19/81 × days / stability) ^ -0.5` since its last use (`recallChance`, `memory.recallChanceOf(record, now)`): a power function, which fits human forgetting better than a linear or exponential one (Wixted and Ebbesen), as fitted by a spaced-repetition scheduler on millions of reviews. Time here is days of memory: a day of `director.time` (86,400 of its seconds, as the host ticks it) divided by its holder's `forgetfulness`, 24 minutes by default. Its `stability` is the days of memory until it is 90% likely: one for an episode, four for a fact (`semantic`: a note, a sighting), times its weight, or a draft's own (`stability: 3650` for a marriage). A backstory, from before the story began, takes `timestamp: -Infinity`: recall shows it with no age, not as "moments ago". Each use (shown among the recalled five, found by `recall`, or come to mind unbidden) multiplies it by 1 plus 15 times how far it had faded: by 2.5 when it was 90% likely, by next to nothing when used again at once, so a mind that thinks often does not out-remember one that thinks seldom, and a memory that keeps coming back days apart lasts years. An episode never used again is half as likely after ten days of memory and forgotten after about two months of it (at the default pace: four hours, and about a day of play); a vow brought to mind weekly for a year of memory is still over 75% likely after five more years of never thinking of it. Below 25% (`FORGOTTEN`) a memory is forgotten. `forgetfulness` (a mind setting: `withMind({ forgetfulness })` for all, a spec's `mind` for one; 0 forgets nothing) is how many times as fast time passes for its memories as for `director.time`. It is 60 by default (`FORGETFULNESS`), a day of memory per 24 minutes: the most common and median pace of games with days and nights (Zelda and Terraria 24 minutes a day, Minecraft and Subnautica 20, Valheim 30, GTA V 48). A game whose days last 20 minutes sets 72; one with no days, the pace it wants; an old man who forgets, twice the others'. A pinned memory never fades, and each prompt it is in counts as a use, so one pinned for a few thoughts (a goal reached) fades from when it was last shown. A character of a collective with no mind of its own reads its spec's `mind`, then the director's. Nothing ticks: the chance is worked out from `usedAt` when it is read. `mind.forgetFaded()` is what sleep does: each holder forgets what has faded below 25%, memories told the same way more than once (`Sold 2 Turnips to Aldous` twenty times) fold into the newest, as lasting as all of them, and the name book is pruned. Call it as a character falls asleep; every mind does it every `forgetEvery` thoughts too (a mind setting, 50 by default, 0 never). `director.forgetFaded()` does it for the whole cast at once, characters far off that think no more included.

**What it cares about.** Feelings toward others come from memories (see Feelings toward others, under [Talk and map](#talk-and-map)). `PersonaSpec.interests` (`['I love fishing.']`, its own words) brings memories like them to mind unbidden up to twice as readily, with an embedding model: everything with meaning leans an interest's way a little, so the lift starts at 0.45 on its scale and is full at 0.65. Tried on three embedding models with three interests, 62% of a mind's memories of an interest passed 0.45 and 7% of its other memories did.

Episodic memory is capped at `maxEpisodic` (a mind setting, 256 by default) for each character on its own: past it, those least likely to come back go first (the least lasting, then the oldest, of as likely), never the one just kept. A collective recalls over the newest that many its characters know. Heard speech is copied into a short-term buffer (the last 8 lines) and into episodic memory, tagged with names. What sight makes out is kept as one "last saw" row per thing and character that saw it, with the thing's `state` (`SeenObject.state`, the words of what lasts: `{ position: 'lowered' }`). When a mind finds a thing's state changed since it last saw it, it is told once, where a memory comes to mind: `[unbidden: Bridge was raised when you last saw it. Now it is lowered.]`. A thing that is no character is kept with where it was seen (`at`), and when a look makes that spot out clearly and shows nothing of it, the mind is told once: `[unbidden: Cart is gone from where you last saw it.]`, and its row reads `… Later it was gone from there.` until it sees it again (tagged `gone`). Nothing is watched for it: it is checked as the mind looks. A host that wants a mind to find something changed on its first look says what it last saw: `addCharacter('Keeper', { lastSeen: { Bridge: { position: 'raised' } } })` (`PersonaSpec.lastSeen`, on a fresh build only). A host's `SeenObject.state` covers the rest that can change (`{ owner: 'Mira' }`). Nothing wakes a thought by itself; `changed(Bridge)` in the watch language is true until the mind has seen it, for a watch or a law. `remember(content)` writes a semantic memory.

An event `pushEvent` tells the director reaches who perceives it: the characters it is about, and those a feature says perceive one of them (`Feature.perceives`; sight says whoever makes one out); an event about no one, or `knownBy: 'everyone'`, reaches all, and where no feature has a say, everyone hears it. `knownBy: [ids]` names who knows it.

---

## Talk

`TalkFeature` only deals in names. Implement `TalkSense`: `inRange` and `others`, and optionally `heardAs`, `hears`, `names`, `face` and `approach`.

On each thought, the prompt lists who is within talking range. `say(to)` first walks up to whoever it is said to, following them as they move, until they would make out every word (`inRange` and `heardAs`). When there is no way to them, the library does not speak, and tells the model why in the same thought. In a world where characters do not move, `say(to)` is only valid for names in range, and the hint tells the model to get closer first. It walks with `call.goTo` and a `check`, as host verbs can. Where the listener cannot make out the words (`heardAs`), they are muffled. If it can in the next `rehear` seconds (`TalkConfig`, default 8), the line arrives again in full ("…, now clear"). Who a line is to and whom it wakes: `replyWindow`, `untargetedWakeCooldown` and `faceToFaceRange` (see [Talk and map](#talk-and-map)). Heard lines are kept as episodic memories.

**Voices.** A mind knows a voice once it has seen its speaker speak, or where its spec's `knows` says so. A line from a speaker it does not make out by sight, whose voice it does not know, comes from a voice with a name of its own in that mind (`VoiceA says to you: "Help!"`), apart from any name it has for their face: hearing someone behind you tells you nothing of who they are. It can answer that voice and walk to it (`say(to=VoiceA)`, `go_to(VoiceA)`), and earshot lists it so. The moment it sees them speak, the voice is theirs for good, and every line it heard from it, kept or waiting, reads under their name. Text keeps a voice as an id of its own, so a host's segments give the person's id with `voice: true` (`TextSegment`).

---

## Map

`see_map` is a **tool**, not an Arc verb. It is offered with `withMap`: to any model when the mind's map is SVG, and only with `vision` when it is a picture. Its `zoom` argument runs from 0 to 1 (1 is close up, 0 is far), and `at` is a name to look at instead of around itself. As SVG, it answers with the map's text and the landmarks' texts. As a picture, the library draws the host's colors and landmarks with a legend beside them, and returns the names only, with no coordinates, and the landmarks' texts; the default you-mark is `❌`. Never write `see_map(...)` in an arc.

If `toolRounds` is 0, no tools are offered, `see_map` included.

## Screenshot

`withScreenshot({ shoot, args? })` adds the `screenshot` tool: a picture of the world as the host draws it, for a model that sees. It is opt-in (`ToolSpec.isOptIn`): a mind has it only when its kit names it in `tools`, and a judge when its own `tools` do (`addVerifier({ tools: ['screenshot'], always: ({ tools }) => tools.screenshot() })`). The library decides what it frames and hands `shoot` a `ScreenshotView`: its `center`, how far what it frames `reach`es from there, the way it looks `from`, and the host's own `args`. With `at`, a name in the mind's own words, it frames that thing; else all that worldbuilding built, moved or took away since the mind was last asked something (the journal since that thought); else whom it looks from (a gamemaster's `vantage`). `from` is a side (`west`, the host's own side words too), one told from whom it looks from (`behind`, `ahead_left`, read by which way they face), or a thing, read as a unit direction in the host's axes; left out, the host picks the side. `args` are the host's own, each a JSON schema whose `description` is told the model beside the tool's (the demo's `indoors`, which leaves roofs out); what the model wrote for them comes to `shoot` as `view.args`. `shoot` returns the picture as a data URL, or nothing where the world is not drawn.

`recall` also answers questions about **types** when `withKnowledge` is set. Host pages are `{ name, aliases?, text }`, or `crowdKnowledge({ name, tag, inside })`, which describes a bunch of things with that tag and works out the leftover English, plus a sense of the surroundings (being inside a place someone mentioned). Query leftover English (`trees`, `house`) or a place someone mentioned (`forest`); an empty query lists the known topics. Articles are not in the standing prefix.

---

## Perception helpers

- `formatSight(sight: Sight)` describes what a character sees.
- `crowdKnowledge({ name, tag, inside })` describes a bunch of `tag` things around you and writes the article for that crowd.
- `formatInventory(bag)` describes what a character carries.

> [!NOTE]
> Use `withSight` and the world's `getInventory` rather than calling these functions directly.

---

## Utilities

`arc-director/utils` holds the small helpers the library is written with, for a game to use the same way. They are plain
functions over any iterable, so each reads as what a loop computes and ports as it is.

| Helper | What it gives |
| --- | --- |
| `compact(list)` | `list` without `undefined` and `null` (keeps `0`, `''` and `false`) |
| `sum(numbers)`, `sumBy(list, value)`, `avg(numbers)` | the total, or the mean (`undefined` for none) |
| `minBy(list, value)`, `maxBy(list, value)` | the item with the lowest or highest value, the first on a tie |
| `sortBy(list, key, order?)` | a sorted copy by one key, `'asc'` or `'desc'`, equal keys in their order |
| `groupBy(list, key)`, `countBy(list, key)`, `partition(list, test)` | items per key in a `Map`, counts per key, the items that pass and those that do not |
| `uniq(list)`, `uniqBy(list, key)` | each value, or the first item per key, once |
| `range(end)`, `range(start, end)` | the whole numbers up to `end`, left out |
| `toMap(list, key, value?)`, `getOrAdd(map, key, create)` | a `Map` by key; a map's value, added first when missing |
| `mapValues(object, value)`, `pickBy(object, test)`, `defined(object)` | an object's values mapped, filtered, or without `undefined` |
| `isEqual(a, b)` | whether two values hold the same data, deeply, in any key order |
| `clamp(n, min, max)`, `round(n, digits?)` | a number kept within bounds, or rounded to places |
| `upperFirst(text)`, `lowerFirst(text)` | `text` with its first letter changed |

---

## Development

```sh
pnpm test
pnpm demo      # live model, or ARC_DIRECTOR_MOCK=1
```

---

## Layout

```text
src/
  index.ts           public API
  host.ts            the host contract
  internals.ts       what library constructors hand the director (closures over private state)
  director/          ArcDirector facade and its parts (Runners, Watches, Dispatcher), features, specs, regions
  character/         ArcRunner, Character, Persona, NameBook, watches, sight focus
  mind/              Mind, prompts, name/id translation, TalkFeature, map, knowledge
  collective/        Collective, its verbs, who, tags
  think/             MindQueue: PriorityMindQueue, SimpleMindQueue
  expr/              watch language, catalog, stringify
  arc/               verbs, parse, wire (JSON), validate, runArc, laws
  world/             HostWorld, routes, moving characters, stock world verbs, offers, stealing, watch geometry
  rts/               withRTS: the stock RTS verbs, run on the game's primitives
  genre/             withRPG and withMOBA: their verbs, run by the game's handlers
  memory/            MemoryStore
  search/            searchTool: look-ahead search tools
  perception/        optional scene English
  inference/         HTTP chat, fake, presets, model catalog
  scenario/          scene simulator: SceneWorld, combat, SceneRTS, playScenario
  bench/             System One and arc benches (`arc-director/bench`), bench CLI
  scripts/           demo + fixtures
  testing/           `arc-director/testing`: fake model, soloCharacter, scene simulator; test fixtures
  utils/             `arc-director/utils`: list, object, number and text helpers
```
