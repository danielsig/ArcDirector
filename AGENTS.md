# Agent notes

This repo is an **LLM NPC library**: a runtime for the plans (Arcs) that NPC minds write, with a small 3D game attached so we can test it. The library is the product; the game is the host. No backwards compatibility below version 1.0.0: the library is still experimental, so a changed format or API replaces the old one and nothing reads the old one. From 1.0.0 on, backwards compatibility follows semantic versioning. Every design choice is weighed as **Design patterns** below says, following SOLID and POLA and keeping things DRY, future-proof without overengineering. Do not simplify anything with large surface area (referenced a lot) without user confirmation. For every problem being solved, whenever there's a more elegant solution that results in less overall code in the codebase, always propose it to the user with emphasis on the simplicity and extendability gains (if any). Push back on hacks and on solutions that look like afterthoughts. When asked to edit anything that reaches the context of any AI model (e.g. sight, verbs, prompt) then also check the AI log and report back those problems to the user after finishing the task with possible solutions.

**Code says what is.** The code, its comments, its test names and the READMEs are the product: an open source library thousands of game developers will read. They describe how this platform's code behaves now, and nothing else. The code is not a notebook for agents. Never write into it:

- what was: earlier behavior, names, formats or bugs, or why something changed (from 1.0.0 on, deprecations and backwards compatibility excepted);
- what will be: plans, TODOs, "for now", "until a trial shows", plan steps or sections, anything gitignored;
- test and trial results, scores, sample counts, dates, and wordings or names that were tried and dropped;
- what another engine or port does, unless it affects what that very code does (`Axes.Unity`, or the Unreal mannequin's bone names in the model build, do).

Say the present-tense reason instead, if one is needed ("so a small model does not copy it back"). Plans, port notes, trial files and trial results stay out of the repo. No markdown names a gitignored folder (installed packages aside); only code that reads or writes one does. **Any agent making code edits that meets a violation fixes it at once, without asking, even outside its task** (an agent that only reads or plans reports it).

**Never show an LLM a nested example unindented.** Tiny models need the indent to follow the nesting, so every example with nesting that reaches a model's context is indented, in any format (Arc JSON too: `arcJSONBlocks`, through `showArc` in `arc-director/src/mind/prompt.ts`), and models are expected to write nesting indented. A rare exception: a block may stay on one line when none of its verbs holds a block of its own and it is under 40 characters, braces included (`follow(Bram) while { say("Come") ; say("Hurry") }`). Keep examples from ending in long runs of closing brackets: a small model recites them from memory, even inside a string it has not closed.

**When a choice fights back, step back.** These are signs the design, not the task, is the problem:

- every option you are weighing has a code smell;
- a change costs far more than what it adds: many files touched, a flag threaded through layers, special cases, or a rework out of proportion to the feature;
- you spend long deciding where a few lines belong, which means the code has no clear home for them;
- you are about to add a workaround to make something fit.

Stop, and find the cause of the dilemma or smell before choosing. Then look for a different design that gets everything you want, outside the box if need be, not the lesser of the two evils. When much is at stake (public surface, a core structure, many files), either ask the user using AskQuestion/AskUserQuestion tool with code examples explaining the problem if the problem is easy to explain, or give that search to a subagent on the most capable model available, at reasoning effort medium, high when it is hard, and extra high only rarely. Brief it with what you want and why the options so far fall short, and have it brainstorm and research a design with minimal or no downsides. When asking the user you should include an option to delegate the decision/design to the subagent. Backwards compatibility is a cost to weigh, not a wall: below 1.0.0 and at a major version it may go. Where it must stay, the best design is often not the new grafted onto the old, but the new built whole, the old solution deleted, and the old surface kept as thin calls into the new. Bring the result to the user when it changes the design.

| Folder | Package | Job |
|--------|---------|-----|
| `arc-director/` | `arc-director` | Engine-agnostic characters, minds and collectives: arcs, memory, perception, talk, HTTP inference. No Vue, no Three, no physics. |
| `kindling/` | `@arc-director/kindling` | GameObject runtime: `Game`, `World`, `Component`, tick, physics, Three.js view. Hosts subclass; they do not own this. |
| `game/` | `@arc-director/game` | Example host used for testing: walkable world, items, streaming chunks, Vue HUD, adapter into ArcDirector. Subclasses Kindling. |

pnpm workspace at the repo root (`package.json`, `pnpm-workspace.yaml`).

## Stack

- **Language:** TypeScript (strict), pnpm workspaces, not a single root `src/`.
- **`arc-director`:** pure TS library. Local models over HTTP (LM Studio / Ollama).
- **`kindling`:** Unity-shaped runtime. Owns canvas, `Renderer`, frame loop, `GameObject` / `Transform` / physics. Three.js is the scene graph.
- **`game`:** Vue 3 (Composition API, one SFC per file) + Vite. Subclasses Kindling `Game` / `World` / `Component`, and registers its `DemoWorld` / `DemoChunk` in `KindlingTypes` (`game/src/engine/demo-world.ts`). Simulation is not Vue state; HUD is DOM over the canvas.

## Design patterns

How the code of `arc-director/`, `kindling/` and `game/` is written, and why. Rules marked **(lint)** are checked by `pnpm lint`; the rest are checked by reading. Each rule gives its reason, so a case the rule does not name can be decided the same way. "Never" is kept for rules with no exceptions. The `polish` skill (`.claude/skills/polish/SKILL.md`) is the method for checking code against them.

### What every decision weighs

Every choice of design, name or abstraction weighs all of these. None of them decides alone, and "less code" is only one of them.

- Less code in the whole codebase.
- Less code on the game developer's side.
- Readability for the game developer, who reads the library to learn it.
- Less public surface: every exported name is something to learn and to keep working.
- Room to extend and adapt, for the library and for game developers.
- The same shape in every language (C#, C++, TypeScript), so one design is learned once.

When two of them pull apart, the game developer's side outweighs the library's side.

### Dependencies

- `arc-director` imports nothing from Kindling or the game. Kindling imports nothing from `arc-director` or the game. Only the game imports both. So each package can be used, tested and ported without the others. **(lint)**
- The library reaches a game only through the host types in `host.ts`, never through a game class.
- Simulation is never Vue state, so it runs, saves and is tested without a UI. Outside the game's UI, Vue is imported only for `reactive`, and only by a store: a module holding what the menus show, with the functions that change it (`lmStudio` and `inferenceSetup` in `director/inference.ts`, `quickBench` in `director/quick-bench.ts`). Game code and the UI read and write a store as a plain object, and the UI follows every change. The HUD's model is made `reactive` by the UI (`App.vue`), and the engine writes to it as a plain object. **(lint)**
- Logic only the game needs stays in `game/`; general non-AI logic goes to Kindling.
- A small function both packages need exists in both (`clamp`). A few lines twice costs less than a dependency between the two.

### Names

- Acronyms of 2 to 3 letters in capitals: `ID`, `HP`, `NPC`, `URL`, `UTC` (`NPCDirector`, `npcID`, `maxHP`); never `Id`, `Hp`, `Npc`, `Url`, `Utc`. Units are not acronyms (`Mb` ≠ `MB`, `Ms` ≠ `MS`). **(lint)**
- Files are named as C# or C++ would name them. A file whose content is one class or one type, with at most what belongs to it, is PascalCase and named after it, exactly (`Persona.ts`, `SceneRTS.ts`, `NPCInput.ts`). Every other file is kebab-case: lowercase words joined by `-`, acronyms as plain lowercase words, no `_` (`sight.ts`, `game-verbs.ts`, `npc-input.ts`). A file that mixes functions, constants, types or classes is kebab-case, even when it centers on one class; it does too much (see Files). Folders are lowercase, kebab-case when more than one word (`prompt-snapshots/`). No two files share a name anywhere in the repo, ignoring case and `-`, except `index.ts` and `index.html`. When a name is taken, use the class it holds, or a folder or purpose word in front (`rts-types.ts`, `watch-score.ts`). A host class that would share a library class's name takes the `Demo` prefix; the library keeps the plain name. Config files are exempt from every naming rule: `package.json`, `tsconfig.json`, `.gitignore`, `vite.config.ts`, `eslint.config.ts` and the like. **(lint)**
- Two-word type names whose second word stands alone as a variable (`director`, `runner`, `pool`). Story words: `Character`, `Mind`, `Collective`, `Persona`, `ArcRunner`; never `Actor`, `company`, `Author`, `Muse` or `Chorus`.
- A boolean or a predicate reads as a question: `can`, `is` or `has` first, or a verb in the third person that cannot be read two ways (`thinksForItself`, `perceives`). A getter starts with `get`. Never a name that also reads as an action, a list or a getter (`commands(c)`, `follower(id)`, `setsOthersIdentities()`).
- Builders: `with*` when a director has one of the thing (a second call reconfigures), `add*` when it can have many, `get*` for getters. Every built-in feature has its shortcut, written in the feature's own file (`declare module` plus an exported function) and installed once in `director/shortcuts.ts` (`withOwnMind`, `getOwnMind: featureGetter(…)`).
- A rarely overridden setting gets a long, explicit name on purpose (`leaverKeepsMemory`, `explicitThinkAllowedInside`): it is read far more often than it is typed.
- Names say what a thing is or does in the game's world, not its mechanism (`thinksForItself`, `perceives`, `takeAlong`). American spelling. No version suffixes (`V2`).
- A word already in use keeps its meaning: "solo" is a character in no collective (`Cast.solo`, `soloCharacter`), so one of a collective thinking for itself for a while has its own mind (`withOwnMind`).
- The gamemaster API is plural (one per level or server), though a game usually has one.
- Module constants are UPPER_SNAKE (`MAX_CHANGES`, `WRITER_WORDS`); everything else camelCase or PascalCase.

### Classes and access

- Every member has its modifier (`public` too, not a public constructor). Private fields start with `_` and are named after the public member they back; private methods and accessors never do. Parameters never start with `_`. **(lint)**
- Friend access only through lambdas the owner hands over in its constructor: `hand(this, { … } satisfies XFields)`, read with `internalsOf(x)`, one overload per class in `internals.ts`. Never `@internal`, never a public member made public only for another class.
- `ArcDirector` is a facade: its parts (`Cast`, `Watches`, `Dispatcher`) are plain classes reached through `internalsOf(director)`; every public call stays on the director.
- Behavior a game can switch on is a `Feature` subclass with hooks (`install`, the tick hooks, `runnerAdded`, `characterMoved`, `stepStarts`, `hostVerbStarted`, `perceives`, `watchKernels`, `promptPart`, `seen`, `toJSON` / `load` with a `saveKey`, …), configured through `configureFeature(Class, create, configure)`. A new extension point is a hook on `Feature`, never a branch in the core that names a feature.
- A feature's settings are one `XOptions` type, kept as `_options` and merged by `configure(options)` (`SightOptions`, `OwnMindOptions`). An option handed over as `undefined` keeps its default, in every feature alike (`defined`). A built-in with tick hooks sets its `order`, so the library's sequence holds; a game's own run after.
- Collaborators get what they need as one deps object (`RunnerDeps`, `MindDeps`), never a long list of parameters.
- Every type a host writes or reads is exported from `index.ts` (`SightField`, `MemoryJSON`, `OwnMindOptions`).
- An abstraction earns its place by the weights above. An interface with one implementation is kept only where a host or a port plugs in.

### Types

- Types over duck typing: a shape the library knows gets its type (`MindOwner.characters`), not a cast, and a property is never reached by its name as a string.
- An exported object type is an `interface` (`extends` for what it adds to another), so Cursor and VS Code show each field's reference count above it; `type` only for unions, functions and mapped or derived types (`Omit<…>`). Every new object type is an interface.
- A type reads at a glance, and its keys say what they are:

  | Write | Not | Why |
  | --- | --- | --- |
  | `Record<Medium, number>` | | the key type says what the keys are |
  | `{ readonly [id:string]:string }` | `Readonly<Record<string, string>>` | the key gets a name |
  | `{ on:number; off:number }` | `Record<'on' \| 'off', number>` | two fields are plainer than a mapped union |
  | `{ [m in Medium]?:X }` | `Partial<Record<Medium, X>>` | a utility type never wraps a `Record` |
  | `Readonly<SomeInterface>`, `Partial<Pick<Spec, 'a' \| 'b'>>` | | a utility type over a named type reads as English |

  A `Record` keyed by named types (`Record<Compass | WingSide, Cell>`) is fine. **(lint)**

- Variants of a spec or an API are a union in TypeScript and subclasses in the ports.
- A set of words a game adds to is a const object with a type of the same name (`Medium`, `SayTone`, `Channel`): `type Channel = (typeof Channel)[keyof typeof Channel] | (string & {})`, never a raw string.
- Data that is a choice is a real `enum` (`MemorySharing`, `BearingMode`); tables of words or rows are readonly objects or arrays of rows (`AGREE`), data a port copies as it is.

### Nothing and errors

- `undefined` is the nothing of the library and of Kindling. `null` appears only where an outside API or JSON hands it over (the DOM, Three.js, a model's reply), and is turned into `undefined` right there; the one other `null` is the expression language's own value. One nothing is one check to write, and it is what C# and C++ have. Where nothing would mean two things, the second gets a name: a reserved word (`ModelRole.None`), a kind (`TransferKind`), or a method of its own (`stop` beside `steerToward`).
- An exception means the code or the setup is wrong: a missing dependency, a broken invariant, a misused API. Anything normal play can cause (a blocked path, a refused verb, a reply that does not read) is a returned value with structure. Exceptions are never control flow.
- The Arc, expression and JSON readers and the tool handlers throw for a reply that does not read, and the throw is caught where the reply is read, which returns it as a value. It never leaves a reader.
- Errors carry structure (`ArcError(message, at, arg)`), and readers build words from the structure, never parse a message or a label back.

### Functions

- Guard clauses first, so the main path is not nested.
- One level of work per function: it decides or it formats, it finds or it changes.
- A function answers or changes, not both, unless its name says both.
- No boolean or flag parameter that picks between two behaviors; that is two functions, or a callback (see Configuration).

### Helpers and loops

- The helpers in `arc-director/utils` are used wherever they fit, by the library and the game: `compact`, `sumBy`, `sum`, `avg`, `minBy`, `maxBy`, `sortBy`, `groupBy`, `partition`, `countBy`, `uniq`, `uniqBy`, `range`, `mapValues`, `pickBy`, `toMap`, `defined`, `getOrAdd`, `isEqual`, `clamp`, `round`, `upperFirst`, `lowerFirst`. They are plain functions, so they port as they are; there is no chaining wrapper, since arrays already chain.
- A helper joins the list when it replaces about ten hand-written sites or several local copies. A function the language already has (`.at(-1)`, `??`, `structuredClone`, `??=`) is not copied.
- A loop that computes one value is a helper call (`minBy(list, cost)`).
- A loop stays a loop when it has side effects, leaves early, awaits, or runs every frame (physics, tick hooks): closures and intermediate arrays there are garbage every frame.
- The game takes every helper from `arc-director/utils`, `clamp` included. Kindling uses native array methods and its own `clamp` in `core/math.ts`, since it imports nothing from the library.

### Configuration

- A behavior a game tunes per case is a `with*` feature taking a map of what triggers it (verb to arg name) and a callback that decides each case, with safe defaults (`withOwnMind({ on, when, mind, quiet })`), never one boolean.
- Grouped fluent builders, `withX((x) => x.withFoo().withBar())`, only for configuration that is complex and varies; anything simpler is an object of fields. No forwarders on the big class.
- A director's `.if(cond,` keeps its condition on the call line, each branch a bare `d => …` on its own line, and `);` alone.
- Settings layers merge (`withMind` is the director's layer under each mind's own).

### A new kind is a row

- Every kind of a thing is a row in one table, and adding a kind is adding a row, nothing else: emotes (`EMOTES`), what a map can place (`THINGS`), how a room is furnished (`FURNISHINGS`). Code that handles the kinds reads the table and never names a kind.
- Two switches over the same set of kinds are a table that has not been written yet.

### Text a model reads

- Text that names anyone is kept by id: `TextWithIDs` inside the library (even entries text, odd entries ids), `NamingText` from a host (a string, or a function handed `name`). Each mind shows it in its own names; no real id ever reaches a model. A model's words are read into ids once, as they are kept (`parseTextWithIDs`).
- One person: the reader is an id too and is shown "you" (`character/person.ts`); a note keeps its `writer`, whose words for itself become its id. Nothing inside quotes or backticks changes.
- Every change a model reads is trialed first (`scripts/trial.mjs`, judges re-checked by reading replies), guarded by the prompt snapshots (`UPDATE_SNAPSHOTS=1`, then every changed line read), and ends with an AI-log check.
- Nested examples follow **Never show an LLM a nested example unindented** at the top, with its one exception; examples go through `showArc` for the mind's format, or say less.
- A note that tells a mind what failed names the step and arg, never the text at fault (a quoted mistake is copied).

### Data and saves

- Records hold what is so, by id, with who knows it (`knownBy`) and who wrote it (`writer`) as fields, never as an order or a tag standing in for a field.
- Saves are `toJSON` / static `fromJSON` (or a feature's `toJSON` / `load`). Below 1.0.0 nothing reads an older shape (no `legacy` branch, alias or coercion); from 1.0.0 on, semantic versioning decides.
- One record per thing: shared data is held once and viewed (`MemoryPool.view`), never copied and merged back. A rewrite by some of those who know a record copies it for them first; the others keep it as it was.
- What holds only while a fact the library tracks holds says so (`restsOn: { unknown: 'Bram' }` on a result, an event, a memory), and the code that ends the fact drops it (`Mind.forgetRestingOn`): never a watch or a poll per record.
- Nothing ticks that can be worked out when read: a memory's strength fades from its `usedAt` (`strengthAt`), a feeling's level from when it was stirred, and a sighting finds its thing gone as the mind looks.
- A setting a holder needs where it may have no mind (a character of a collective) is still a mind setting, resolved through the cast: its own mind's, its spec's `mind`, the director's, the library's (`MemoryHolding`).
- A new stock word a model or the embeddings read (a feeling) is measured first: it must stand apart from the others in embedding space on several models, and tell apart words that were alike without it. A stock feeling is added only with the maintainer's yes.

### Code and comments

- Strict TypeScript, tabs, single quotes, braces always, `name:Type` with no space, explicit return types on methods, `satisfies` for handed objects, arrow callbacks with parentheses.
- Doc comments say what a thing is or does in plain words, with `{@link}`; line comments say why, never what.
- Both follow **Code says what is** at the top: a reason holds without its history ("so a small model does not copy it back", never "a 12B model copied it in 9 of 12 thinks").
- Code and comments name no model, no person and no other game. A finding says "a 12B model"; the README may name other games.
- No dead code in `game/`. No `@deprecated` before 1.0.0.
- Chance in what a model reads is seeded (`seeded` in `random.ts`, by the game time where nothing else fits), never `Math.random`, so a run can be made again.

### Files

- A file splits when its parts change for different reasons, not when it is long. A long file with one reason to change stays whole.
- Moving code into parts or features gets a net-zero line budget. File sizes are never noted in the code.

### Tests

- `node:test`, a test file beside its subject and named after it plus `.test` (`Persona.test.ts`) or its area (`talk.test.ts` holds `TalkFeature`'s), `describe` per subject and `it` named as the behavior in a sentence.
- A test is of behavior that is built, and its name says the behavior, never a plan step or what changed.
- Snapshots and the conformance corpus (`src/conformance/*.json`) are rewritten with `UPDATE_SNAPSHOTS=1`; every row that changes is read before it is kept.
- No visual unit tests; visuals are checked by screenshots.

## Kindling (rough)

Unity-shaped, not Unity. `@arc-director/kindling` owns the canvas, `Renderer`, RAF loop, and scene (`world.native`). Hosts **subclass** `Game` / `World` / `Component` and fill in `KindlingTypes` so `go.world` and chunks come back as their own types; they do not own this package. Identity on a GameObject is `id`. Deeper API: `kindling/README.md`. Playground: `pnpm --filter @arc-director/kindling dev` → `http://localhost:5174/`.

### Kindling types

| Type | Role |
|------|------|
| `Game` | Canvas, renderer, `start`/`stop`, `tick` → `world.step`. Generic over `World`. |
| `World` | Object list, Three.js `Scene`, `add` / `remove` / `destroy`, `terrain`, `blocker` (what a body would run into standing somewhere or on the straight way there, by physics' own tests), `linecast` (the first thing on a 3D line: what sight and hearing ask, eye to eye). |
| `GameObject` | `id`, `name`, `parent`/`children`, component list. |
| `Transform` | Always present. Wraps `Object3D`. `position` / `yaw` / `pitch` / `roll` are world. |
| `Component` | Host logic. `enabled`, `static order`. |
| Clock | Each `World`'s own: `world.time`, `deltaTime`, `fixedDeltaTime` (0.02), `fixedTime`, `resetTime(t)`. There is no global clock, so a second world (a trial's stage) runs on its own time. `Game.tick` clamps to `MAX_DT` = 0.05. |
| `Input` | Keyboard, mouse, fingers and pointer lock on `world.input`. `Game` attaches it and clears per-frame presses after each frame. A finger drag is the look deltas, a tap the key `TOUCH_TAP`, two fingers add `pinch` / `twist`; on-screen controls write `stickX` / `stickY` and `press(code)`. |
| `Rigidbody` | XZ `velocity`; optional `grounded` Y snap. |
| `BoxCollider` | XZ AABB, or an upright cylinder (`shape: 'cylinder'`, diameter `size.x`) for static round obstacles; `solid` / `isTrigger` / `pad` (shove). |
| `Terrain` / `Chunk` / `ChunkStreamer` | `world.terrain`: every chunk of the scene registered (tiles readable loaded or not), `sample` (what physics and routes stand on), covers, and loading. The streamer loads chunks near `StreamingAnchor`s and within a `Camera`'s `sight` (out to the fog), and parks far `ChunkBound` objects; with `loadsEveryChunk` it loads them all and parks none. A loaded chunk past every camera's sight is out of sight (`GameObject.isInSight`): its objects leave the scene graph, and their components that only show (`static restsUnseen`) get no per-frame hooks. |
| `Camera` / `Light` / `MeshRenderer` | View. Renderer finds the first enabled `Camera`. `MeshRenderer.recolor(rules)` dyes a model (`RecolorRule`: OKLab, shading kept), its maps baked once and shared by everyone with the same rules; `recolorVertices` does vertex colors as a mesh is built. |
| `CameraRig` / `ShoulderCamera` | What carries the view behind what it follows (`targetID`, `yaw` easing to `orbitYaw`, `pitch`, `distance`, `snap`); game code asks for the base. `ShoulderCamera` looks past its target's shoulder, tilts with the pointer and comes in short of what stands between; `follow(id, yaw)` glides it to another. The game's `FollowCamera` is the other rig. |
| `Renderer` | WebGL, fog/hemi/fill/sun look (`sun.from`, a `sky` dome), `backdrop` (far scenery that moves with the camera, shrunk to stay within its `far`), resize, `snapshot` (a picture from any camera). `undefined` when headless. |
| `exportPreview` / `ScenePreview` | A light copy of a scene as GLB models with toon recipes, its look, lamps and orbit, and the `Game` that circles it with no simulation: the main menu's preview behind a hovered card, exported by `game/scripts/shoot-backdrops.mjs` (from the game's `Showcase`) into `game/public/menu/preview/<id>/`, which then shoots the menu's stills and cards from that preview. |
| `Audio` | Procedural mixer on `world.audio`. Scores + HRTF stereo SFX, and recorded clips (`playClip`, a voiced line); `Microphone` records the player. Silent when headless. |
| `captureWorld` / `saveWorld` / `restoreWorld` | Saves: fields listed in `static saved`, diffed against the freshly built scene, each chunk against its own first load. Objects the scene lacks rebuild from `GameObject.recipe`. |

### Hierarchy

Assigning `GameObject.parent` reparents in both Kindling and Three.js and keeps the world pose. `children` is the readonly direct-child list. Adding a parent to a world registers the whole tree. `World.destroy` / `Game.destroy` queues end-of-frame destroy (children follow, `onDestroy`). `World.remove` unregisters an object and its children now (no `onDestroy`; they stay its children, so `add` brings the tree back).

### Component callbacks

Lifecycle (Unity-like): `awake` + `onEnable` when the object joins a world → `fixedUpdate` (if a fixed step is due) → `start` once → `update` → physics → `lateUpdate` → end-of-frame destroy (`onDisable` then `onDestroy`). Toggle `enabled` fires `onEnable` / `onDisable`. Disabled components skip `start` and the tick hooks.

Per type: `static order` (lower first). Optional `static update` / `fixedUpdate` / `lateUpdate(dt, list)` run once per type, then instance overrides.

### Frame

`World.step(dt)`: the clock moves on, then drain `fixedUpdate` → `start` → `update` → `stepPhysics` → `lateUpdate` → `flushDestroy`. A world no `Game` runs (a trial's stage) is stepped by calling it. Pause with `Game.paused`: frames still tick and draw, the world's clock stands still. Hosts that do extra frame work override `tick` and call `super.tick(dt)`. `world.time` is that world's game clock, read through the world a thing is in (`go.world.time`, `ctx.world.time`); `world.resetTime(t)` restarts it at a loaded save's time. Effects age by the `dt` of the frames that move them on.

## Axes (Y-up, right-handed, Three.js)

Ground is **XZ**. **Y** is height (tile height underfoot). Yaw is around Y, in radians.

| Axis | Direction |
|------|-----------|
| **+X** | east (Dungeon `EastGate` / vault chunk) |
| **−X** | west |
| **+Y** | up |
| **−Y** | down |
| **−Z** | north (top of a glyph map; yaw `0` faces this way) |
| **+Z** | south |

WASD is camera-relative on XZ. NPCs never see these numbers; verbs and prompts use names only. URL `player`/`ai` (and agent-only `view`) are **testing-only** (see below).

## Maps

Scene maps are glyph tiles, one picture per scene in its folder (`game/src/scenes/<id>/<id>-map.ts`, beside its legend, characters and knowledge). Every kind a map can place is a folder in `game/src/kit/` (`door/`, `houses/`, `land/`, `trees/`, …) holding its logic and its mesh, and a `Thing` in `THINGS` (`kit/thing-registry.ts`) that spawns it from its legend defs; a kind only one scene uses lives there too. **Thin walls** (`wood_wall`, `window`; `game/src/kit/walls/thin-wall.ts`) are a board down the middle of the cell that runs out to every walled or doorway neighbor (one glyph, all 16 shapes): the cell stays `blocked` for routes and sight, bodies collide only with the boards (`TerrainSample.solids`), and the floor either side continues the neighbors. **Houses** (`game/src/kit/houses/buildings.ts`) are any door set in thin walls: named after the door (`HutDoor` makes `Hut`), roofed to their wall line, each with a road to the nearest bridge. A side can be a stone wall the house stands against (leave that side's thin walls out). Its walls are the look their tiles' legend gives (`plank`, `stone`, `halfTimber`); its door's legend gives the rest: `roof`, `roofShape`, `pitch`, `chimneys` (over a hearth inside, one when unset; a house with no hearth has none), `dormers`, `arch` (a stone arched doorway), `role` (what its yard is furnished for) and `floors`. Only the ground floor is walked in: the floors over it are a facade (`kit/houses/facade.ts`), each stepping out over the one below, under a board ceiling. A roof and the floors over a house vanish while the player stands under them and the camera looks down into the room. **Paths** (`path` tiles) are drawn as the houses' cobbled road over grass, and a house's road runs to the nearest path where there are paths (`planRoads` in `kit/houses/roads.ts`): a run of path cells however wide is thinned to one center line of even width, a staircase of single steps straightened into one slanting run and every turn rounded; path three cells wide or more each way is a yard, paved whole; a path flares into the square, a yard or a trail it leads to, and runs flush to a wall beside it, so an alley is paved wall to wall; a path that leads nowhere is left as grass. The cells stay walkable lawn. No road runs over a tree or boulder. **Bridges** are terrain covers: a humped `arch_bridge` (`kit/bridge/arch-bridge.ts`) over water cells, with a ramp onto either bank, is ground that follows its deck, so bodies and routes cross it (they step by tile heights, so its slope costs nothing), and its railings are solid. A row of one named counter glyph is one shop counter, reaching any wall at its ends. **Furnishing** (`furnish` in `arc-director/src/layout/`, beside `planRooms` and `planBuilding`): a `Space` of plain cells (ground, openings, walls, windows) and a `Furnishing` (groups of pieces, each set against walls, in corners or on open floor, or by a mode of the game's own; with a `density`, `order` and `clearance`) give placements by seed, nothing overlapping and every way in joined. A house whose map puts no prop glyph on its floor is furnished so, each room by role and its yard by its house's `role` (`FURNISHINGS` in `furnishings.ts`; the glen's Cottage, the town), around what the map put in its yard; a house with a prop glyph inside is left as drawn (the Hut). **Landforms** (`cliff`, `cliff_water`, `forest`, `trail`; `game/src/kit/land/land.ts`) are drawn as land, with rock faces (the `cliff-rock.jpg` picture) wherever neighboring land is at another height; a `trail` edge tile is a dark road into the woods that a road on the map runs up to. **No map ends in nothing:** past each edge tile the land goes on to the horizon as that tile does (a cliff as its meadow top, water as its river, forest as more forest, a wall as the scene's `ground`); `SceneDef.outskirts` sets the height beyond each edge tile per side.

## Characters

Every character is a 3D model generated in Tripo3D (GLB, Mixamo skeleton) by Daniel into a models folder kept out of the repo, then built for the game with `node kindling/scripts/build-models.mjs <models folder> game/public/models game/models.json` (needs Kindling built). Mesh IDs are the file names (`Hero`, `KnightMale`, …), listed in `game/src/render/character-models.ts` with the props (`Sword`, bows, staffs, arrows, `Raven`); clips are shared from `clips.glb`. Clips made elsewhere come in as packs: plain GLBs on the Unreal mannequin's skeleton in that folder's `clips/`, which the build retargets into `clips.glb` (the ground rests `sit_ground_idle`, `sit_ground_crying`, `meditate`, `kneel`, `kneeling_tired`, `fixing_kneeling`, `pray` and `crouch_idle` are Mesh2Motion's, CC0). Kindling fits each clip to the body that plays it, raising the hips where a low pose would sink a broader body into the ground. Per-model build fixes live in `game/models.json`. What a held item looks like in the hand is `HELD` in `game/src/characters/HeldProps.ts`; NPCs get gear through `equip` in their scene entry, and clothes of their own through `dye` (`{ shirt: 0x4a6a9a }`), by the parts their model's `dyeable` finds on its texture (the town's villagers dress so by trade). `CharacterAnimation` picks clips; `CharacterPose` adds look-at, give/take reach, a lit torch held up, the bow shot, the sword moves (stab, slice, guard) with their white trails (`render/sword-fx.ts`), and spells cast from the staff's head (hex, smite, heal; `render/spell-fx.ts`, pictures in `game/public/textures/vfx.png` and `fireball.png`). What minds do as they think is shown by `director/ThoughtShow.ts` from `ArcDirector.onThought`: the Arc written live on a slate by its author (`ui/HudSlate.vue`), each order flying to its units along a ribbon of its own text (`render/arc-fx.ts`), and tool calls as an icon over the head (`ui/HudToolBadge.vue`), light (`render/tool-fx.ts`) and a free arm's pose (`CharacterPose.useTool`, which gives way to any move, line of speech, seat or cheer). A reply turned down shakes its slate in red with the reason, and a failed thought stays red. A slate's header lists the root verbs that have scrolled out of sight (`command ×2`). The AI log (`ui/HudAiLog.vue`) lists those same thoughts; its Full log switch, off by default, shows every prompt and reply instead. Each has a switch under Menu → Display → Minds at work, on by default, under one that hides them all (also the head button by the sound button). The thinking dots over a head have their own switch there (Thinking bubbles), apart from that one, and so does the character tooltip (Character tooltips, `characterTooltips`). The 5v5 scene gives its minds no tools, so tool calls show in the other scenes. Blows land through `director/hit-feel.ts`: hitstop, a starburst and dust, a shockwave and view shake for heavy blows, and the black-and-white impact frame for one that downs (`render/fight-fx.ts`). A blow that misses is dodged as it arrives (`CharacterPose.dodge`: a sidestep and lean away, a ghost where the body stood, a whoosh). **Emotes:** every pose and gesture is a row of `EMOTES` (`characters/emote-rows.ts`): its clips, part of the body, and what its target is to it. To add one, build its clip into `clips.glb` and add a row; nothing else. `durations` are the words a mind may choose for how long, and `hands` the hands it takes (`emoteRefusal`, in the verb gate, says why not). ArcDirector's `withEmotes` runs the verb `emote(action, target?)`, `director/emote-host.ts` plays it on `CharacterPose.emote` (Kindling `Animator.setLayer`), `wall-spots.ts` finds a wall to lean on, and setting off, a blow, a guard or a celebration ends it. **Rest:** chairs and beds are dressing props that `syncFurniture` also makes `Furniture`: named by the map, else after their house (`HutChair`), or skipped when something stands on them. `Seated` (on every character) sits, lies asleep and fishes on one; any walk gets up first. A chair facing water within cast (`overWater`) is a fishing seat: a bite a minute, a `SilverTrout` at even chances plus luck. `Belly` holds what eating does: full for 20 minutes (the `hungry` trait reads `full` for that long), `swift`, `lucky`. A mind asleep neither thinks nor hears. `Reading` (on every character) holds an open book below the eyes, sitting or standing, until it walks off or 5 minutes pass: `use` or `read` a book, and a `Bookshelf` prop (`CottageBookshelf`, a chest with no lid) holds five. While reading a mind gets no rethinks and carries the `reading` tag for its watches. A shut door no lock holds is no barrier: whoever walks up opens it (`openDoorAhead`), unlocking it if they carry its key, and shuts it behind them unless it is still locked. A lock is a condition for opening and nothing else: an open door lets anyone through, and anyone can close it (`close`). A door's legend `lockedFrom: 'outside'` (`Lock.lockedFrom`, the Cottage's) bars opening from that side only: indoors anyone opens it by walking up, its key opens it from outside, and neither unlocks it. All effects are built from Kindling's (`kindling/src/render/effects.ts`); sword moves time on Kindling `move()`. Lineup: `pnpm --filter @arc-director/kindling dev` → `http://localhost:5174/character.html` (`?right=Sword&left=ShamanBow&look=1`, more in `lineup.ts`). The raven is rigged by `build-models.mjs` `bird` and posed by `characters/raven-pose.ts`. The wolf, a beast (`CharacterModelDef.beast`: never the player's, no biped clips), keeps Tripo's quadruped rig, its bones named by `build-models.mjs` `quadruped`, and is posed by `characters/wolf-pose.ts` through `WolfAnimation`: walk, trot and gallop with each foot planted, a bite, a fall.

## Dev server

From the repo root:

```
pnpm --filter @arc-director/game dev
```

The game is served at `http://localhost:5173/` (Vite default). There is no path router. All deep links are **query params** on `/`.

## URL query schema

`scene` is the real deep link. **`player` / `ai` are testing flags** kept in the address bar (and localStorage). **`view` is agent-only:** never add it when playing as a user. Player pose (position + camera yaw) autosaves to localStorage; `view` overrides that pose when present.

| Param | Kind | Meaning |
|-------|------|---------|
| `scene` | play | Scene id, one lowercase word: `dungeon` (the crypt crawl), `glen`, `town` (the river town), `combat` (5v5) or `workshop` (a gamemaster builds what you ask). Omit (or unknown id) → the init screen (where NPCs think: LM Studio, or Gemma 4 in the browser through wllama), then the scene picker. A `scene` link skips the init screen. |
| `player` | test | `participant` = NPCs can see, hear, and walk to the player. `observer` = the player is imperceptible to NPCs. `camera` = an observer with no body: not rendered, no collider (screenshots without the player character). |
| `ai` | test | `1` = ArcDirector runs (NPCs think and move). `0` = paused (no inference, NPC motors frozen). Also `true`/`false`. |
| `view` | agent | Full camera shot: `x,y,z,yaw`. All four numbers or the param is ignored (no partial pose). X/Z are meters on the ground; Y is height; yaw is radians. `0` yaw looks toward −Z (north); `1.5708` (π/2) toward −X (west); `3.1416` (π) toward +Z (south). Yaw also faces the player. Camera follows the player. At runtime, the `set_camera` MCP tool's `view` (`{ x, y, z, yaw }`) does the same. |
| `focus` | agent | Watch expression (ArcDirector syntax) the camera follows: the player, as the camera's rig, glides to the middle of whom it picks, asked every 0.5 s as the player sees them. `others.filter(u => doing(u, "cleave"))`, `others.filter("Knight")`, `others.filter("Forager")`. Pair with `player=camera`. Also the `set_camera` MCP tool. |
| `zoom` | agent | Camera distance in meters, within the rig's range: from above 3 to the scene's `camera.maxZoom` (24 unless set: 48 in the workshop; default about 13), over the shoulder (the town) 1.4 to 7. Also `set_camera`. |
| `min-fps` | agent | Draws per second while the window is not focused. Focused play is unchanged. Omitted stays at 3, so a background view does not burn the GPU. `0` draws every frame. A positive number is that rate. The main menu's backdrop always draws every frame. Kept when returning to Scenes. |
| `stats` | test | `1` = render stats overlay (draw calls, triangles, geometries, textures, scene and screen memory, 30 s frame time, per-frame ms for director / simulate / render, JS heap). `render_stats` adds 600 s of per-second fps. Also readable over the control hub with the `render_stats` MCP tool. Kept when returning to Scenes. |
| `bench` | test | Opens a bench's panel, on the main menu or in a scene: `director` (ArcDirector Bench), `selector` (ArcSelector Bench) or `master` (ArcMaster Bench). While it is open, the panel writes its bar's settings below into the query, so the address bar links to what is on screen; closing it removes them all. A setting missing or unknown starts at its default. |
| `seed` | test | With `bench`: the Seed, a whole number from 0. |
| `temp` | test | With `bench`: the Temperature every model samples at, a number from 0 to 2; absent for each model's makers' own. Not on the ArcSelector Bench. |
| `format` | test | With `bench`: the Arc format, `text` (ArcText, the default), `json` (ArcJSON) or `unconstrained`. Not on the ArcSelector Bench. |
| `runs` | test | With `bench`: Runs per case, `1`, `2`, `3`, `5` or `10`. |
| `think-cap` | test | With `bench`: the Think cap, `500`, `1000` or `none`. Not on the ArcSelector Bench. |
| `quick` | test | With `bench`: `1` = Quick on, `0` = off. |
| `setup` | test | `1` = the init screen first, even once setup was done; continuing drops it and opens what the rest of the query names (a `scene`, a `bench` with its settings). A bench with no model to pick links here with its own query kept. |
| `session` | test | Client id for the control MCP hub. The page installs `window.arcControl` always; it opens a WebSocket to the hub in every scene when this is a non-empty value. On localhost an omitted one is `local`, written to the query, so every tab there has one. A second live page with the same id is renamed (`alpha-2`, `alpha-3`, …) and the query is updated. Cursor: `.cursor/mcp.json`. Claude Code: `.mcp.json`. Both run `mcp/dist/server.js`, so build it first: `pnpm --filter @arc-director/mcp build`. The dev server also keeps every game's AI log (a file per scene start, restart or load, with or without `session`) and every bench's (a file per model it runs, its entries named by case, run and seed), the newest 64 MB: `list_ai_logs`, and `read_ai_log` with `run` (0 = newest), so a reload loses nothing. |

**Defaults** (when the param is omitted and nothing is stored): **`player=observer`**, **`ai=1`**. Menu **Testing** settings write both to localStorage and the URL; they survive reloads. Query params override the stored values for the fields you set.

Pose comes from the last saved pose for that scene. **`view` overrides that pose as a whole.** World and the characters start fresh unless you press **Load** (Menu → Save): one save per scene in localStorage, a Kindling diff of the world plus `director.toJSON()`. A chunk spawns its objects the first time the player comes near (each chunk saved against its own first load), and far chunks park their objects instead of dropping them; every chunk's tiles are there from boot.

While a scene is running, the game `replaceState`s `player` and `ai`. It never injects `view`, and `session` only on localhost. If either is already in the query, it is kept. Returning to Scenes strips `view` / `player` / `ai` and leaves `session`.

### Examples

Init screen, then scene picker:

```
http://localhost:5173/
```

Play (autosave pose, default flags):

```
http://localhost:5173/?scene=dungeon
```

Agent forced test view (prefer this when checking a specific place):

```
http://localhost:5173/?scene=glen&view=8,0,12,1.57
```

Dungeon crawl (the Gatehouse, looking north up the web passage):

```
http://localhost:5173/?scene=dungeon&view=8,0,40,0
```

5v5 Combat (in the ruined sanctum, looking north):

```
http://localhost:5173/?scene=combat&view=32,0,11,0
```

ArcDirector Bench on the main menu (seed 7, ArcJSON format, no think cap, a quick check):

```
http://localhost:5173/?bench=director&seed=7&format=json&runs=3&think-cap=none&quick=1
```

### Testing / screenshots

When the work is visual or location-specific, **agents must pass `view`**. Do not treat a default spawn / last-autosave glance as enough.

1. Open a `scene` + `view` URL (include `player`/`ai` as needed). After moving, copy the bar. `view` stays in sync only if it was already present.
2. Wait until the canvas has rendered (models load).
3. Take a screenshot. Open the pause menu only with the top-right **Menu** button. Esc does not toggle it.

Need a distant chunk: put that X/Z in `view` so the camera, which loads what it could show, loads it.

Recommended flag values:

| What you are testing | Flags |
|----------------------|--------|
| World, meshes, lighting, HUD, streaming (no NPC motion or inference) | `player=observer&ai=0` |
| Watch NPCs act without them noticing you (default) | `player=observer&ai=1` |
| Talk, give, or otherwise interact as a visible player | `player=participant&ai=1` |
| Screenshots without the player character in them | `player=camera&ai=1` (add `focus` to follow the action) |

Example: glen screenshot with ArcDirector paused:

```
http://localhost:5173/?scene=glen&view=8,0,12,1.57&player=observer&ai=0
```

Example: 5v5 Combat with ArcDirector paused:

```
http://localhost:5173/?scene=combat&view=32,0,11,0&player=observer&ai=0
```

**Model tests:** write a trial file and run `node scripts/trial.mjs <trial-file>` (how-to in its header, example in `scripts/trial-example.mjs`, `--fake` for a dry run); never hand-roll a harness in the scratchpad.
