# Agent notes

This repo is an **LLM NPC framework** with a small 3D game attached so we can test it. The library is the product; the game is the host. No backwards compatibility below version 1.0.0: the library is still experimental, so a changed format or API replaces the old one and nothing reads the old one. From 1.0.0 on, backwards compatibility follows semantic versioning. We prioritize code quality and library easy-of-use and extendibility, and code simplicity. Do not simplify anything with large surface area (referenced a lot) without user confirmation for maximum future proofing while still avoiding overengineering. We follow SOLID and POLA principles and keep things DRY and prefer refactors that yield less code (especially less code for the game host) over solutions that look like afterthoughts. For every problem being solved, wheneever there's a more elegant solution that results in less overall code in the codebase, always propose it to the user with emphasis on the simplicity and extendability gains (if any). Push back on hacks. When asked to edits anything that reaches the context of any AI model (e.g. sight, verbs, prompt) then also check the AI log and report back those problems to the user after finishing the task with possible solutions.

**Code says what is.** The code, its comments, its test names and the READMEs are the product: an open source library thousands of game developers will read. They describe how this platform's code behaves now, and nothing else. The code is not a notebook for agents. Never write into it:

- what was: earlier behavior, names, formats or bugs, or why something changed (from 1.0.0 on, deprecations and backwards compatibility excepted);
- what will be: plans, TODOs, "for now", "until a trial shows", plan steps or sections, anything gitignored (`brainstorming/`);
- test and trial results, scores, sample counts, dates, and wordings or names that were tried and dropped;
- what another engine or port does, unless it affects what that very code does (`Axes.Unity`, or the Unreal mannequin's bone names in the model build, do).

Say the present-tense reason instead, if one is needed ("so a small model does not copy it back"). Plans, port notes and trial results go in `brainstorming/refactor/`. **Any agent making code edits that meets a violation fixes it at once, without asking, even outside its task** (an agent that only reads or plans reports it).

**Never show an LLM a nested example unindented.** Tiny models need the indent to follow the nesting, so every example with nesting that reaches a model's context is indented, in any format (Arc JSON too: `arcJSONBlocks`, through `showArc` in `arc-director/src/mind/prompt.ts`), and models are expected to write nesting indented. A rare exception: a block may stay on one line when none of its verbs holds a block of its own and it is under 40 characters, braces included (`follow(Bram) while { say("Come") ; say("Hurry") }`). Keep examples from ending in long runs of closing brackets: a small model recites them from memory, even inside a string it has not closed.

| Folder | Package | Job |
|--------|---------|-----|
| `arc-director/` | `arc-director` | Engine-agnostic characters, minds and collectives: arcs, memory, perception, talk, HTTP inference. No Vue, no Three, no physics. |
| `kindling/` | `@arc-director/kindling` | GameObject runtime: `Game`, `World`, `Component`, tick, physics, Three.js view. Hosts subclass; they do not own this. |
| `game/` | `@arc-director/game` | Example host used for testing: walkable world, items, streaming chunks, Vue HUD, adapter into ArcDirector. Subclasses Kindling. |
| `brainstorming/` | none | Concept art and old notes. |

pnpm workspace at the repo root (`package.json`, `pnpm-workspace.yaml`).

## Stack

- **Language:** TypeScript (strict), pnpm workspaces, not a single root `src/`. 2–3 letter acronyms `ID` / `HP` / `NPC` / `URL` / `UTC` (`NPCDirector`, `npcID`; never `Id`, `Hp`, `Npc`, `Url`, `Utc`). Not units (`Mb` ≠ `MB`, `Ms` ≠ `MS`).
- **File names** (TypeScript). Name a file as C# or C++ would. A file whose content is one class or one type, with at most what belongs to it, is PascalCase and named after it, exactly (`Persona.ts`, `SceneRTS.ts`, `NPCInput.ts`). Every other file is kebab-case: lowercase words joined by `-`, acronyms as plain lowercase words, no `_` (`sight.ts`, `game-verbs.ts`, `npc-input.ts`). A file that mixes functions, constants, types or classes is kebab-case, even when it centers on one class; it does too much, and splits later. Folders are lowercase, kebab-case when more than one word (`prompt-snapshots/`). No two files share a name anywhere in the repo, ignoring case and `-`, except `index.ts` and `index.html`; `pnpm lint` checks this and the casing. Config files are exempt from every naming rule: `package.json`, `tsconfig.json`, `.gitignore`, `vite.config.ts`, `eslint.config.ts` and the like. A test is its subject's name plus `.test` (`Persona.test.ts`). When a name is taken, use the class it holds, or a folder or purpose word in front (`rts-types.ts`, `watch-score.ts`). A host class that would share a library class's name takes the `Demo` prefix; the library keeps the plain name.
- **Interfaces over types:** an exported object type is an `interface` (`extends` for what it adds to another), because Cursor and VS Code show each field's reference count above an interface (code lens); `type` only for unions, functions and mapped or derived types (`Omit<…>`). The most referenced are converted; write new ones as interfaces.
- **`arc-director`:** pure TS library. Local models over HTTP (LM Studio / Ollama).
- **`kindling`:** Unity-shaped runtime. Owns canvas, `Renderer`, frame loop, `GameObject` / `Transform` / physics. Three.js is the scene graph.
- **`game`:** Vue 3 (Composition API, one SFC per file) + Vite. Subclasses Kindling `Game` / `World` / `Component`, and registers its `DemoWorld` / `DemoChunk` in `KindlingTypes` (`game/src/engine/demo-world.ts`). Simulation is not Vue state; HUD is DOM over the canvas.

## Kindling (rough)

Unity-shaped, not Unity. `@arc-director/kindling` owns the canvas, `Renderer`, RAF loop, and scene (`world.native`). Hosts **subclass** `Game` / `World` / `Component` and fill in `KindlingTypes` so `go.world` and chunks come back as their own types; they do not own this package. Identity on a GameObject is `id`. Deeper API: `kindling/README.md`. Playground: `pnpm --filter @arc-director/kindling dev` → `http://localhost:5174/`.

### Types

| Type | Role |
|------|------|
| `Game` | Canvas, renderer, `start`/`stop`, `tick` → `simulate`. Generic over `World`. |
| `World` | Object list, Three.js `Scene`, `add` / `remove` / `destroy`, `terrain`, `blocker` (what a body would run into standing somewhere or on the straight way there, by physics' own tests), `linecast` (the first thing on a 3D line: what sight and hearing ask, eye to eye). |
| `GameObject` | `id`, `name`, `parent`/`children`, component list. |
| `Transform` | Always present. Wraps `Object3D`. `position` / `yaw` / `pitch` / `roll` are world. |
| `Component` | Host logic. `enabled`, `static order`. |
| `Time` | `time`, `deltaTime`, `fixedDeltaTime` (0.02), `fixedTime`. Clamp `MAX_DT` = 0.05. |
| `Input` | Keyboard, mouse, fingers and pointer lock on `world.input`. `Game` attaches it and clears per-frame presses after each frame. A finger drag is the look deltas, a tap the key `TOUCH_TAP`, two fingers add `pinch` / `twist`; on-screen controls write `stickX` / `stickY` and `press(code)`. |
| `Rigidbody` | XZ `velocity`; optional `grounded` Y snap. |
| `BoxCollider` | XZ AABB, or an upright cylinder (`shape: 'cylinder'`, diameter `size.x`) for static round obstacles; `solid` / `isTrigger` / `pad` (shove). |
| `Terrain` / `Chunk` / `ChunkStreamer` | `world.terrain`: every chunk of the scene registered (tiles readable loaded or not), `sample` (what physics and routes stand on), covers, and loading. The streamer loads chunks near `StreamingAnchor`s and within a `Camera`'s `sight` (out to the fog), and parks far `ChunkBound` objects. |
| `Camera` / `Light` / `MeshRenderer` | View. Renderer finds the first enabled `Camera`. |
| `Renderer` | WebGL, fog/hemi/fill/sun look, resize. Null when headless. |
| `Audio` | Procedural mixer on `world.audio`. Scores + HRTF stereo SFX, no sample files. Silent when headless. |
| `captureWorld` / `saveWorld` / `restoreWorld` | Saves: fields listed in `static saved`, diffed against the freshly built scene, each chunk against its own first load. Objects the scene lacks rebuild from `GameObject.recipe`. |

### Hierarchy

Assigning `GameObject.parent` reparents in both Kindling and Three.js and keeps the world pose. `children` is the readonly direct-child list. Adding a parent to a world registers the whole tree. `World.destroy` / `Game.destroy` queues end-of-frame destroy (children follow, `onDestroy`). `World.remove` unregisters an object and its children now (no `onDestroy`; they stay its children, so `add` brings the tree back).

### Component callbacks

Lifecycle (Unity-like): `awake` + `onEnable` when the object joins a world → `fixedUpdate` (if a fixed step is due) → `start` once → `update` → physics → `lateUpdate` → end-of-frame destroy (`onDisable` then `onDestroy`). Toggle `enabled` fires `onEnable` / `onDisable`. Disabled components skip `start` and the tick hooks.

Per type: `static order` (lower first). Optional `static update` / `fixedUpdate` / `lateUpdate(dt, list)` run once per type, then instance overrides.

### Frame

`simulate(dt)`: drain `fixedUpdate` → `start` → `update` → `stepPhysics` → `lateUpdate` → `flushDestroy`. Pause with `Game.paused`: frames still tick and draw, `Time` stands still. Hosts that do extra frame work override `tick` and call `super.tick(dt)`. `Time.time` is the one game clock (`resetTime(t)` restarts it at a loaded save's time).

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

Scene maps are glyph tiles, one picture per scene in its folder (`game/src/scenes/<id>/<id>-map.ts`, beside its legend, characters and knowledge). Every kind a map can place is a folder in `game/src/kit/` (`door/`, `houses/`, `land/`, `trees/`, …) holding its logic and its mesh, and a `Thing` in `THINGS` (`kit/thing-registry.ts`) that spawns it from its legend defs; a kind only one scene uses lives there too. **Thin walls** (`wood_wall`, `window`; `game/src/kit/walls/thin-wall.ts`) are a board down the middle of the cell that runs out to every walled or doorway neighbor (one glyph, all 16 shapes): the cell stays `blocked` for routes and sight, bodies collide only with the boards (`TerrainSample.solids`), and the floor either side continues the neighbors. **Houses** (`game/src/kit/houses/buildings.ts`) are any door set in thin walls: named after the door (`HutDoor` makes `Hut`), roofed to their wall line, each with a road to the nearest bridge. A side can be a stone wall the house stands against (leave that side's thin walls out); the door legend's `chimney: false` drops the chimney. A row of one named counter glyph is one shop counter, reaching any wall at its ends. **Furnishing** (`furnish` in `arc-director/src/layout/`, beside `planRooms` and `planBuilding`): a `Space` of plain cells (ground, openings, walls, windows) and a `Furnishing` (groups of pieces, each set against walls, in corners or on open floor, or by a mode of the game's own; with a `density`, `order` and `clearance`) give placements by seed, nothing overlapping and every way in joined. A house whose map puts no prop glyph on its floor is furnished so, each room and its yard by role (`FURNISHINGS` in `furnishings.ts`; the glen's Cottage), around what the map put in its yard; a house with a prop glyph inside is left as drawn (the Hut, the shops). **Landforms** (`cliff`, `cliff_water`, `forest`, `trail`; `game/src/kit/land/land.ts`) are drawn as land, with rock faces (the `cliff-rock.jpg` picture) wherever neighboring land is at another height; a `trail` edge tile is a dark road into the woods that a road on the map runs up to. **No map ends in nothing:** past each edge tile the land goes on to the horizon as that tile does (a cliff as its meadow top, water as its river, forest as more forest, a wall as the scene's `ground`); `SceneDef.outskirts` sets the height beyond each edge tile per side.

## Characters

Every character is a 3D model generated in Tripo3D (GLB, Mixamo skeleton) by Daniel into `brainstorming/3Dmodels/` (gitignored), then built for the game with `node kindling/scripts/build-models.mjs brainstorming/3Dmodels game/public/models game/models.json` (needs Kindling built). Mesh IDs are the file names (`Hero`, `KnightMale`, …), listed in `game/src/render/character-models.ts` with the props (`Sword`, bows, staffs, arrows, `Raven`); clips are shared from `clips.glb`. Clips made elsewhere come in as packs: plain GLBs on the Unreal mannequin's skeleton in `brainstorming/3Dmodels/clips/`, which the build retargets into `clips.glb` (the ground rests `sit_ground_idle`, `sit_ground_crying`, `meditate`, `kneel`, `kneeling_tired`, `fixing_kneeling`, `pray` and `crouch_idle` are Mesh2Motion's, CC0). Kindling fits each clip to the body that plays it, raising the hips where a low pose would sink a broader body into the ground. Per-model build fixes live in `game/models.json`. What a held item looks like in the hand is `HELD` in `game/src/characters/HeldProps.ts`; NPCs get gear through `equip` in their scene entry. `CharacterAnimation` picks clips; `CharacterPose` adds look-at, give/take reach, a lit torch held up, the bow shot, the sword moves (stab, slice, guard) with their white trails (`render/sword-fx.ts`), and spells cast from the staff's head (hex, smite, heal; `render/spell-fx.ts`, pictures in `game/public/textures/vfx.png` and `fireball.png`, packed from `brainstorming/vfx-sprite-sheet.png` and `fireball-animation.png`). What minds do as they think is shown by `director/ThoughtShow.ts` from `ArcDirector.onThought`: the Arc written live on a slate by its author (`ui/HudSlate.vue`), each order flying to its units along a ribbon of its own text (`render/arc-fx.ts`), and tool calls as an icon over the head (`ui/HudToolBadge.vue`), light (`render/tool-fx.ts`) and a free arm's pose (`CharacterPose.useTool`, which gives way to any move, line of speech, seat or cheer). A reply turned down shakes its slate in red with the reason, and a failed thought stays red. A slate's header lists the root verbs that have scrolled out of sight (`command ×2`). The AI log (`ui/HudAiLog.vue`) lists those same thoughts; its Full log switch, off by default, shows every prompt and reply instead. Each has a switch under Menu → Display → Minds at work, on by default, under one that hides them all (also the head button by the sound button). The thinking dots over a head have their own switch there (Thinking bubbles), apart from that one, and so does the character tooltip (Character tooltips, `characterTooltips`). The 5v5 scene gives its minds no tools, so tool calls show in the other scenes. Blows land through `director/hit-feel.ts`: hitstop, a starburst and dust, a shockwave and view shake for heavy blows, and the black-and-white impact frame for one that downs (`render/fight-fx.ts`). A blow that misses is dodged as it arrives (`CharacterPose.dodge`: a sidestep and lean away, a ghost where the body stood, a whoosh). **Emotes:** every pose and gesture is a row of `EMOTES` (`characters/emote-rows.ts`): its clips, part of the body, and what its target is to it. To add one, build its clip into `clips.glb` and add a row; nothing else. `durations` are the words a mind may choose for how long, and `hands` the hands it takes (`emoteRefusal`, in the verb gate, says why not). ArcDirector's `withEmotes` runs the verb `emote(action, target?)`, `director/emote-host.ts` plays it on `CharacterPose.emote` (Kindling `Animator.setLayer`), `wall-spots.ts` finds a wall to lean on, and setting off, a blow, a guard or a celebration ends it. **Rest:** chairs and beds are dressing props that `syncFurniture` also makes `Furniture`: named by the map, else after their house (`HutChair`), or skipped when something stands on them. `Seated` (on every character) sits, lies asleep and fishes on one; any walk gets up first. A chair facing water within cast (`overWater`) is a fishing seat: a bite a minute, a `SilverTrout` at even chances plus luck. `Belly` holds what eating does: full for 20 minutes (the `hungry` trait reads `full` for that long), `swift`, `lucky`. A mind asleep neither thinks nor hears. `Reading` (on every character) holds an open book below the eyes, sitting or standing, until it walks off or 5 minutes pass: `use` or `read` a book, and a `Bookshelf` prop (`CottageBookshelf`, a chest with no lid) holds five. While reading a mind gets no rethinks and carries the `reading` tag for its watches. A shut door no lock holds is no barrier: whoever walks up opens it (`openDoorAhead`), unlocking it if they carry its key, and shuts it behind them unless it is still locked. A lock is a condition for opening and nothing else: an open door lets anyone through, and anyone can close it (`close`). A door's legend `lockedFrom: 'outside'` (`Lock.lockedFrom`, the Cottage's) bars opening from that side only: indoors anyone opens it by walking up, its key opens it from outside, and neither unlocks it. All effects are built from Kindling's (`kindling/src/render/effects.ts`); sword moves time on Kindling `move()`. Lineup: `pnpm --filter @arc-director/kindling dev` → `http://localhost:5174/character.html` (`?right=Sword&left=ShamanBow&look=1`, more in `lineup.ts`). The raven is rigged by `build-models.mjs` `bird` and posed by `characters/raven-pose.ts`.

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
| `scene` | play | Scene id, one lowercase word: `dungeon` (the crypt crawl), `glen`, `marketplace`, or `combat` (5v5); by link only, `workshop` (a gamemaster builds what you ask) and `camp` (a mining camp on a cliff's shelf, started from its checked-in build: `Scene.build`). Omit (or unknown id) → the init screen (where NPCs think: LM Studio, or Gemma 4 in the browser through wllama), then the scene picker. A `scene` link skips the init screen. |
| `player` | test | `participant` = NPCs can see, hear, and walk to the player. `observer` = the player is imperceptible to NPCs. `camera` = an observer with no body: not rendered, no collider (screenshots without the player character). |
| `ai` | test | `1` = ArcDirector runs (NPCs think and move). `0` = paused (no inference, NPC motors frozen). Also `true`/`false`. |
| `view` | agent | Full camera shot: `x,y,z,yaw`. All four numbers or the param is ignored (no partial pose). X/Z are meters on the ground; Y is height; yaw is radians. `0` yaw looks toward −Z (north); `1.5708` (π/2) toward −X (west); `3.1416` (π) toward +Z (south). Yaw also faces the player. Camera follows the player. At runtime, the `set_camera` MCP tool's `view` (`{ x, y, z, yaw }`) does the same. |
| `focus` | agent | Watch expression (ArcDirector syntax) the camera follows: the player, as the camera's rig, glides to the middle of whom it picks, asked every 0.5 s as the player sees them. `others.filter(u => doing(u, "cleave"))`, `others.filter("Knight")`, `others.filter("Forager")`. Pair with `player=camera`. Also the `set_camera` MCP tool. |
| `zoom` | agent | Camera distance in meters (3 to the scene's `camera.maxZoom`, 24 unless set: 48 in the workshop; default about 13). Also `set_camera`. |
| `min-fps` | agent | Draws per second while the window is not focused. Focused play is unchanged. Omitted stays at 3, so a background view does not burn the GPU. `0` draws every frame. A positive number is that rate. The main menu's backdrop always draws every frame. Kept when returning to Scenes. |
| `stats` | test | `1` = render stats overlay (draw calls, triangles, geometries, textures, scene and screen memory, 30 s frame time, per-frame ms for director / simulate / render, JS heap). `render_stats` adds 600 s of per-second fps. Also readable over the control hub with the `render_stats` MCP tool. Kept when returning to Scenes. |
| `session` | test | Client id for the control MCP hub. The page installs `window.arcControl` always; it opens a WebSocket to the hub in every scene when this is a non-empty value. On localhost an omitted one is `local`, written to the query, so every tab there has one. A second live page with the same id is renamed (`alpha-2`, `alpha-3`, …) and the query is updated. Cursor: `.cursor/mcp.json`. Claude Code: `.mcp.json`. Both run `mcp/dist/server.js`, so build it first: `pnpm --filter @arc-director/mcp build`. The dev server also keeps every game's AI log (a file per scene start, restart or load, with or without `session`) in `logs/ai/`, the newest 64 MB: `list_ai_logs`, and `read_ai_log` with `run` (0 = newest), so a reload loses nothing. |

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

Marketplace (south bank by the main footbridge, looking north):

```
http://localhost:5173/?scene=marketplace&view=16,0,20,0
```

Dungeon crawl (the Gatehouse, looking north up the web passage):

```
http://localhost:5173/?scene=dungeon&view=8,0,40,0
```

5v5 Combat (in the ruined sanctum, looking north):

```
http://localhost:5173/?scene=combat&view=32,0,11,0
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

Example: marketplace with ArcDirector paused:

```
http://localhost:5173/?scene=marketplace&view=16,0,20,0&player=observer&ai=0
```

Example: 5v5 Combat with ArcDirector paused:

```
http://localhost:5173/?scene=combat&view=32,0,11,0&player=observer&ai=0
```

**Model tests:** write a trial file and run `node scripts/trial.mjs <trial-file>` (how-to in its header, example in `scripts/trial-example.mjs`, `--fake` for a dry run); never hand-roll a harness in the scratchpad.
