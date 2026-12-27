# Kindling

Kindling is a small, Unity-style game runtime built on Three.js. It uses Unity's nouns (`Game`, `World`, `GameObject`, `Transform`, `Component`) and a similar lifecycle, but it is not a Unity clone.

Kindling **owns** the canvas, the `Renderer`, the requestAnimationFrame loop and the Three.js scene (`world.native`). You **subclass** `Game`, `World` and `Component`, and tell Kindling about your own `World` and `Chunk` types through `KindlingTypes` (see [Subclassing](#subclassing)). The playground, or your own UI, only mounts the canvas; the simulation never lives in UI state. A GameObject is identified by its `id`.

```sh
pnpm dev     # playground at http://localhost:5174/
pnpm test
```

Without a `document` (headless, as in Node tests), `renderer` and `canvas` are `undefined`, but `tick(dt)` still runs the component loop and physics.

---

## Unity mapping

| Unity | Kindling |
|-------|----------|
| `MonoBehaviour` | `Component` (subclass it and override hooks) |
| `GameObject` | `GameObject` (`id`, `name`, always has a `Transform`) |
| `Transform` parent/child | `parent =`; the Three.js `Object3D` tree stays in sync |
| `Awake` / `OnEnable` / `Start` | `awake` / `onEnable` / `start` |
| `FixedUpdate` / `Update` / `LateUpdate` | `fixedUpdate` / `update` / `lateUpdate` |
| `OnDisable` / `OnDestroy` | `onDisable` / `onDestroy` |
| Script execution order | `static order` (lower runs first, per hook) |
| `Time.time` / `deltaTime` / `fixedDeltaTime` | The world's own clock: `world.time`, `world.deltaTime`, `world.fixedDeltaTime` (defaults to 0.02). Each world keeps its own, so a second world stepped beside the first runs on its own time |
| `Rigidbody` + box collider | `Rigidbody` (XZ) + `BoxCollider` |
| Camera / light / mesh / audio | `Camera`, `Light`, `MeshRenderer`, `AudioSource` |

The differences that matter:

- There is no scene file and no inspector.
- `Transform.position`, `yaw`, `pitch` and `roll` are in **world** space. The local values are `localPosition` and `localYaw`.
- Physics is 2.5D: things move on XZ, with an optional Y snap to the terrain.
- Destroying an object is queued until the end of the world's `step`.

---

## Quick start

```ts
const game = new Game(); // or `new Game(new MyWorld())`
game.mount(document.body);

const cube = new GameObject('cube');
cube.addComponent(MeshRenderer, { meshID: 'cube' });
game.world.add(cube);

const camGo = new GameObject('camera');
camGo.transform.position.y = 4;
camGo.transform.position.z = 8;
camGo.addComponent(Camera);
game.world.add(camGo);

game.start(); // each animation frame: tick, then render
```

`MeshRenderer.meshID` looks the mesh up in a registry. The built-in IDs are `cube` and `plane`. Procedural meshes and loaded glTF files are registered the same way: `register(id, () => cloneOrBuild())`.

---

## Core types

### `Game<W extends World>`

Creates a `World` (or uses the one you pass in) and, when there is a `document`, a `Renderer`.

| Method | What it does |
|--------|----------------|
| `mount(parent)` | Appends the canvas to `parent` and sizes it. |
| `start()` | Calls `onStart()`, then starts the animation frame loop. |
| `stop()` | Cancels the loop. |
| `tick(dt)` | Clamps `dt` and steps the world (`world.step(dt)`). While `paused`, only runs `lateUpdate(0)`. |
| `destroy(go)` | Queues `world.destroy(go)`. |
| `dispose()` | Stops the loop, destroys every object (`onDisable`, `onDestroy`), then lets go of input, audio and the renderer. |

`unfocusedHz` (default `3`) caps how often the canvas is drawn while the page is not focused. Set it on your `Game` instance.

Set `paused` to freeze the simulation. Frames still tick and draw, but the world's clock stands still and components run only `lateUpdate`, with a `dt` of 0. To do extra work every frame, override `tick` and call `super.tick(dt)`; to work around drawing (timing it, say), override `draw(now)` and call `super.draw(now)`. `world.resetTime(t)` restarts the world's clock at `t` (a loaded save's time, for example) with no fixed steps owed.

Override `onStart` for one-off setup when the loop begins.

### `World`

| | |
|--|--|
| `objects` | A flat list of every registered GameObject, children included. |
| `native` | The `THREE.Scene`. |
| `terrain` | The ground: chunks, tiles and what stands where. See [Terrain and chunks](#terrain-and-chunks). |
| `add(go)` | Registers the whole tree, parents its root to the scene and runs `awakeAll`. |
| `remove(go)` | Unregisters the object and its children right away, still attached to it, so `add` brings the tree back. `onDestroy` is not called. |
| `destroy(go)` | Queues the object to be destroyed at the end of `step`. Its children go with it. |
| `step(dt)` | One frame: moves the clock on by `dt` and runs the component loop. `Game.tick` calls it; step a world no `Game` runs (one played headless beside another) yourself. |
| `dispose()` | Destroys every object (`onDisable`, `onDestroy`), then lets go of input and audio. |
| `findByID(id)` | The first object in `objects` with that ID. |
| `forEachComponent(ctor, fn)` | Calls `fn` with each object's enabled `ctor` component. The components of a type are listed once, and again when `structure` has moved on. |
| `structure` | A count that moves on whenever an object joins or leaves, or a component is added to one of its objects or removed. The frame's hooks and `forEachComponent` list components by it instead of walking every object each frame. |
| `placement` | A count that moves on at each `reindex` that found something moved, joined or gone: an answer worked out from where things stand (`blocker`, `linecast`, `forEachNear`) holds until it has. |
| `objectsInTile(tx, tz)` | Spatial hash lookup: the objects whose position falls in that tile (using `tileSize`, or 1 when it is 0). |
| `colliderGrid` | Every enabled `BoxCollider`, in each tile its footprint (pad included) touches. A collider joins when enabled, leaves when disabled, destroyed or removed with its object, and moves at `reindex` once it has crossed into other tiles. `forEachIn(minTx, minTz, maxTx, maxTz, fn)` gives each collider in a range of tiles once; `newWalk()` and `forEachNew(tx, tz, walk, fn)` give each once along any tiles walked. |
| `forEachNear(area, fn)` | Broad phase: every object whose enabled `BoxCollider` touches a tile `area` (a `Bounds`) touches, plus the objects with none centered in one, each once. Check the exact overlap yourself. |
| `blocker(body, x, z, { from? })` | What `body` would run into standing at that point, by the same tests physics pushes bodies out with: a solid collider with no `Rigidbody`, else `'terrain'` (a blocked tile's solids, or ground it cannot step to `from` where it is), else nothing. With `from`, whatever it would run into on the straight way from there counts too, except what it already touches, which it may leave. Plan routes with it and they are walkable. A cylinder stops a body standing over its middle, and one stepping from somewhere where its middle, or a side of it square on, would meet the axis; a body whose corner only brushes one slides round it. With `body` undefined, what stands at the point itself. |
| `linecast(from, to, { filter? })` | The first thing on the straight line between two 3D points (Unity's `Physics.Linecast`), as a `LineHit` (`hit`: the object or `'terrain'`, `t` along the line, `point`): a solid collider (a box or upright cylinder from its object's Y up `size.y`), a block (a blocked tile with no `deck`, `top` meters above its height, `terrain.blockHeight` by default) or a blocked tile's `solids` (as tall), or the ground where the line dips under the top of a tile's floor. What either end is inside never stops it, so a line from one body's eyes to another's passes out of the first and into the second. `filter` picks the colliders that count. Where two things meet the line at the same point, a collider comes before the terrain, and of two colliders the one with the lower `id`. It tests only the colliders `colliderGrid` has in the tiles the line crosses, and walks the tiles with `tilesAlong(terrain, a, b, visit)`, exported: each tile the line from `a` to `b` crosses, in order, with the stretch of the line in it (`t0` to `t1`), stepping diagonally through a corner, until `visit` returns `false`. |
| `reindex()` | Brings the spatial hash of positions and `colliderGrid` up to date: only for what moved or changed its collider's size since the last call, and for everything once an object has joined or left. Physics does this each step, after moving things, so queries see positions (and added or removed objects) as they were at that step. |

A GameObject can belong to only one World.

### `GameObject`

```ts
new GameObject(id?, name?)  // id defaults to allocID(); name defaults to id
```

Every GameObject has a `transform`. `addComponent` refuses a second `Transform`, and `removeComponent` never removes it. Components are only ever created by `addComponent`, so a component can never sit on two objects. `Component` itself is abstract.

| | |
|--|--|
| `addComponent(ctor, init?)` | Adds `new ctor()`, with the `init` fields set first. If the object is already in a world, `awake` and then `onEnable` run. Passing `{ enabled: false }` skips `onEnable`. |
| `removeComponent(c \| ctor)` | Removes a component right away: that instance, or every instance of that class (`Component` means all of them except the `Transform`). Calls `onDisable` (if it was enabled), then `onDestroy` (if it had awoken). |
| `getComponent(ctor)` | The first match, `Transform` included. |
| `getOrAddComponent(ctor)` | `getComponent`, or adds a `new ctor()` if there is none. |
| `getComponentsInChildren(ctor)` | Matches on this object, then on its descendants. |
| `parent` | Assigning it reparents the object in both Kindling and Three.js, keeping its world position and rotation. `undefined` unparents it. If the new parent is in a world and this object is not, this object is added to that world too. |
| `children` | The direct children (read-only), in the order they were parented. |
| `timeScale` | How fast time runs for this object (1 is normal, 0 is stopped). Its components' `update`, `fixedUpdate` and `lateUpdate` get `dt` scaled by `timeRate`, and its `Rigidbody` moves at that rate. `world.time` and `world.after` are not affected. |
| `hitstop(seconds)` | Stops this object's time for that many seconds of game time, for example when a blow lands. Overlapping stops last until the latest one ends. `timeRate` is `timeScale`, or 0 while a stop is in effect. |

`allocID(prefix?)` and `resetAllocID()` are for tests and for objects without a name.

### `Transform`

A `Transform` wraps a `THREE.Object3D` (`transform.object3D`). `position` is a world-space `{ x, y, z }` with setters. The Euler order is **YXZ**.

| World | Local |
|-------|--------|
| `position`, `setWorldPosition` | `localPosition` |
| `yaw` / `pitch` / `roll` | `localYaw` |
| `forward` / `right` / `up` | world only |
| `scale` (uniform) | `localScale` |

`forward` is Kindling's forward, **−Z**. Assigning `parent` keeps the world position and rotation.

### Ground-plane types

The ground is XZ, and these name its shapes. A function that only reads a point takes two numbers (`tileAtWorld(x, z)`, `inBounds(box, x, z)`); one that stores, returns or forwards one takes an `XZ`.

| | |
|--|--|
| `XZ`, `distanceXZ(a, b)` | A point or direction on the ground, `{ x, z }`, and the ground distance between two points or GameObjects (a GameObject counts at its position). A `Transform.position` is an `XZ` too. |
| `Bounds`, `inBounds(box, x, z)`, `boundsOf(points, pad)` | A box on the ground, `{ minX, maxX, minZ, maxZ }`: a chunk, a collider's footprint, `TerrainSample.solids`. `inBounds` holds `min` up to, not at, `max`. `boundsOf` is the box round some points, `pad` wider each side. |
| `TileCoord`, `ChunkCoord`, `LocalCoord` | A tile `{ tx, tz }`, a chunk `{ cx, cz }`, a tile inside its chunk `{ localX, localZ }`. Not points: `tileCenter` and `worldCellCenter` make one. |
| `Side`, `SIDES`, `SIDE_OFFSETS`, `opposite(side)`, `NEIGHBORS4` | A side of a tile (`north` is −Z), the four clockwise from north, one tile toward each as a `TileCoord`, the side across, and the four steps as `[dx, dz]` (east, west, south, north). |

---

## Components

Subclass `Component` and override only the hooks you need. Hooks you leave alone are skipped entirely (dispatch checks `!== Component.prototype[hook]`).

```ts
class Spin extends Component {
	static order = 10;
	speed = 0.35;

	override update(dt: number): void {
		this.gameObject.transform.yaw += dt * this.speed;
	}
}
```

### Instance callbacks

| Hook | When it runs |
|------|------|
| `awake()` | Once: the first time the GameObject is in a world, or when the component is added to an object that already is. |
| `onEnable()` / `onDisable()` | After `awake`, whenever `enabled` becomes true or false. Also when the object is destroyed (`onDisable`, then `onDestroy`). |
| `start()` | Once: on the first `step` after `awake`, **after** any `fixedUpdate` that frame. Skipped while the component is disabled. |
| `fixedUpdate(dt)` | On every fixed step (`world.fixedDeltaTime`). It may run any number of times in one frame, including zero. |
| `update(dt)` | Once per `step`, with the frame's `dt`. |
| `lateUpdate(dt)` | After `stepPhysics`. |
| `onDestroy()` | When the object is destroyed at the end of the frame, after `onDisable`. `World.remove` does not call it. |

`awoken` and `started` tell you whether `awake` and `start` have run. Setting `enabled` before the object is in a world does not fire `onEnable` or `onDisable` yet.

### Type-level dispatch

Components are grouped by **constructor**, and the groups are sorted by `static order` (default 0, lower runs first). That order applies to `fixedUpdate`, `update` and `lateUpdate`.

A class can also have optional **batch** hooks: static methods that run once per type, before each instance's own hook:

```ts
class Flock extends Component {
	static update(dt: number, list: Flock[]): void {
		// every Flock instance this frame
	}
	override update(dt: number): void { /* each instance */ }
}
```

A static hook is only used if the class **owns** that property (`Object.hasOwn`), so a subclass never inherits its parent's batch hook by accident.

Disabled components are left out of dispatch and of `start`.

---

## Frame loop

```text
start() → onStart()
every animation frame:
  tick(dt)          // clamp to MAX_DT (0.05)
    world.step(dt)  // advance world.deltaTime / world.time
      while a fixed step is due
        fixedUpdate(fixedDeltaTime)
      start() on enabled components that have not started
      world.runTimers()   // world.after(seconds, fn) calls that are due
      update(dt)
      stepPhysics(world, dt)
      lateUpdate(dt)
      updateEffects(dt)   // effects from addEffect move on
      world.flushDestroy()
  renderer.render()
```

Instance hooks get `dt` multiplied by their object's `timeRate` (see `GameObject.timeScale`); type-level hooks get it unscaled. `world.after(seconds, fn)` calls `fn` once that much game time has passed (time spent paused does not count). `world.fixedDeltaTime` defaults to `0.02`, and `world.resetTime()` restores the defaults.

---

## Physics

`stepPhysics` moves things on XZ only, then can snap them to the ground on Y. Each step has three stages:

1. **Move.** Every enabled `Rigidbody` moves by `velocity * dt` on XZ, keeping its previous position in `prevX` / `prevZ`. Then `World.reindex()` runs, so collision pairs come from the spatial hash instead of testing every pair of objects.
2. **Collide.** Every enabled, solid, non-trigger `BoxCollider` on an object that also has a `Rigidbody` is checked against:
   - the tile grid, through `world.terrain.sample`, when `terrain.tileSize > 0`: it is pushed out of `blocked` cells back the way it came in (along Z out of a cell it walked into head-on, never sideways along a wall), or only out of the cell's `solids` when it lists them. Past the edge of a map (once any chunk is registered) every cell is blocked, so a body stops at the map's edge;
   - other solid boxes (it is pushed out along X or Z);
   - static round obstacles: a `shape: 'cylinder'` collider (diameter `size.x`) pushes the box straight out from its axis, so bodies slide around barrels and wells instead of snapping to one side;
   - other padded bodies: when both colliders have `pad > 0`, they **shove** each other along the walking direction (`SHOVE_YIELD`) instead of blocking;
   - cliffs: the sample's `height` and `climbable` decide whether the step was allowed, and if not, the body goes back to its previous XZ position.
3. **Ground.** A `Rigidbody` with `grounded` enabled always snaps its Y to the sample's `worldY`.

`Terrain.sample` returns `{ surface, height, worldY, blocked, climbable, wade, solids? }`, or `undefined` off the map. A body already in a `wade` tile (a river) walks on through others and out; none walks in. `solids` (world XZ boxes) makes a blocked tile only partly solid, as for a wall one board thick down its middle: bodies collide with the boxes and stand in the rest of the cell, while routes and sight that go by `blocked` still treat the cell as a wall.

`Rigidbody` has `kinematic` and `mass`, but `stepPhysics` does not use them yet.

---

## Terrain and chunks

`world.terrain` is a `Terrain`: the tile grid, split into square `Chunk<T>`s. Each chunk holds `size` × `size` tiles, each `cellSize` meters wide, stored row by row, and sits at chunk coordinate `origin`. A tile is a `TileSpec` plus the host's own fields: `surface` (the host's word for its top, never read here), `height` in whole tile heights, `deck` (meters feet stand above that: a floor sheet, a riverbed), `blocked`, `wade`, `top` (how tall a block stands, for `linecast`), and `climb`.

**Climbs.** A tile with a `climb` is a stair or slope: its head at its own height, its foot `rise` lower (one `tileHeight` by default), in `steps` (`terrain.steps`, 4, by default; 0 is a smooth slope). Its `flights` (tile-local `foot` → `head`, each with an optional `width`, `from` / `to` share of the rise and `steps`) may turn a corner or start mid-tile; left out, it is one straight flight up toward `climbAt(tile)`: the open floor at its height among its neighbors (across chunk borders), else a higher climb, else away from lower ground. `sample` puts feet on the highest flight over a point (the foot where none is), `flightsAt(tile)` spells the shorthand out, `climbEnds(tile)` names the sides a route may step on and off by, and the default `solidsOf` stands side strips (`stairSide`, kept `stairMouth` back from an open end) along each flight rising more than `stepOver`.

```ts
world.terrain.tileSize = 1;
world.terrain.chunkSize = 16;
world.terrain.tileHeight = 0.7;
world.terrain.register(new Chunk('meadow', { cx: 0, cz: 0 }, 16, 1, tiles)); // must match chunkSize / tileSize
world.terrain.tileAtWorld(3.5, 7.5); // tiles[7 * 16 + 3]
world.terrain.sample(3.5, 7.5);      // feet at height * tileHeight + deck
```

Every registered chunk's tiles answer, whether its objects are in the world or not; a chunk asked for that is not registered comes from `fetch(cx, cz)` once (override it to decode or download on demand; a miss is remembered). `addCover({ bounds, sample })` lays a surface feet rest on over tiles (a lowered drawbridge, a road): where it answers, its height wins and the tile is not blocked. A host subclasses `Terrain` to override `spawn(chunk)` (a chunk's objects, the first time it loads), `solidsOf` (boxes inside a blocked tile: a wall one board thick) or `sample`, and names the subclass in `KindlingTypes.terrain` and as its world's `terrain` field. Lookups: `chunkAt(cx, cz)`, `chunkAtWorld(x, z)`, `chunkCoordAt(x, z)`, `tileCoordAt(x, z)`, `tileCenter({ tx, tz })`, `bounds()` (every registered chunk; the exported `chunkBounds(chunks)` boxes any list).

Chunk helpers: `tile(localX, localZ)`, `forEachTile((tile, localX, localZ) => …)`, `tileAtWorld`, `worldToLocal`, `worldCellCenter`, `worldOriginX/Z`, `distanceTo(x, z)`.

**Streaming.** Put a `ChunkStreamer` on one object. On each `lateUpdate` it loads (`terrain.load`) the chunks within `viewRadius` of an enabled `StreamingAnchor` (measured in meters to the chunk's edge), and unloads the ones farther away than `viewRadius + hysteresis`. An enabled `Camera` is an anchor too, of its `sight` (how far along the ground it can show anything: the scene fog's far end, else `far`, at the corners of the view), so nothing the camera could show is missing whichever way it turns. Without any anchors or cameras, nothing changes. A streamer with `loadsEveryChunk` loads every chunk and unloads none, for a world whose things must all work at once, far from the camera too; the camera's `far` still bounds what is drawn.

**Out of sight.** A loaded chunk past every camera's `sight` (by 8 m more once in sight) is out of sight, and the streamer sets `isInSight` false on its `ChunkBound` objects (their children follow): each leaves the scene graph, so no camera draws it, it casts no shadow and no render pass walks it, and its components whose class sets `static restsUnseen = true` get no `fixedUpdate`, `update` or `lateUpdate`. Kindling's `MeshRenderer`, `Animator`, `Light` and `AudioSource` rest unseen; a component the world runs on (a timer, a collider it moves) leaves it false and runs on wherever it is. With no camera, everything is in sight.

Unloading a chunk **parks** every object whose `ChunkBound.chunkID` is that chunk's `id` (with `World.remove`). Loading the chunk again adds the same objects back exactly as they were, so `spawn` never runs twice for one chunk; `terrain.objectsOf(chunk)` is its objects, in the world or parked. An object removed or destroyed while parked is dropped from its chunk and does not come back. `terrain.loadAll()` loads everything.

---

## Saves

A save stores what changed since the scene was built, not a copy of the whole scene.

```ts
class Door extends Component {
	static override saved = ['open'];   // JSON fields only
	open = false;
}

const fresh = captureWorld(world);  // right after building the scene, before any chunk loads
const save = saveWorld(world, fresh); // later: changed fields, removed IDs, each chunk's own, the allocID counter
restoreWorld(rebuilt, save, (recipe) => spawn(rebuilt, recipe));
```

- **Chunks.** `captureWorld` keeps the world's own objects (those with no `ChunkBound`). Each chunk's objects are captured by `Terrain.load` the first time it loads, and `saveWorld` takes `Terrain.save()`: each chunk that has loaded against that, parked ones included, and the restored slices still waiting for a chunk that has not, so nothing has to load to be saved. `restoreWorld` applies a chunk's part when it loads (at once if it already has).

- **`static saved`** lists the fields a component keeps. `saveState()` and `loadState()` read and write them. Override those two for state that is not a plain field: `Transform` saves its world pose, and `BoxCollider` its `solid` and `isTrigger`.
- **Diffs.** Objects are matched by `id`, and components by class name (a second component of the same class on one object is `Name#1`). Only the fields that changed are stored. Class names must survive minification (`esbuild.keepNames`).
- **New objects.** An object that the fresh scene does not have is stored whole, along with its `GameObject.recipe`: plain data that the host's spawner builds the object from. `restoreWorld` calls `spawn(recipe)`, then applies the saved state. What a host puts in a chunk without a recipe, making it again itself after a load, takes its saved state when the host calls `terrain.adopt()`.
- **Components added since.** A component an object gained in play (a thing that comes to hold items) is saved with the rest; a fresh object lacks it, so a save gives it back only where its kind was handed to `restorable` (`restorable(Container)`), else it is skipped.
- **IDs.** A fresh scene must mint the same IDs every time, so call `resetAllocID()` before building it. The save carries the `allocID` counter, so restored objects never collide with new ones.

---

## Rendering

`Renderer` creates the WebGL canvas, a hemisphere light with an ambient fill, an optional directional sun, fog and shadows. It renders through the first **enabled** `Camera` in `world.objects`. `backdrop` is a group that stands where that camera does at every frame, drawn after the sky and before the world: far scenery (a ring of mountains, a skyline) with no parallax. What it holds takes no fog, and where it reaches past the camera's `far` it is drawn shrunk toward the camera to stay within, which looks the same. `detailMaps` (on by default) samples normal and metalness maps; turning it off frees them from the GPU. `snapshot(camera, width?)` draws the world as any camera sees it, its fog pushed past what the camera reaches, and returns a JPEG data URL; the frame is drawn again at once, so the screen never shows it.

**Shadows.** `shadows` is a `ShadowMode`, carried out by `ShadowCache`, which mixes cached shadow maps with live ones. Every light that casts shadows keeps a still map of the casters that are not moving. That map is only redrawn when a caster within the light's reach appears, moves or disappears, or when the light itself moves. Skinned meshes, whatever their bones hold, and anything in motion count as moving casters until they settle. The modes are:

- `off` frees the shadow maps.
- `static` uses the still maps only. Skinned models cast soft capsule shadows instead: one upright capsule each, taken from the bind pose, for the 16 models nearest the camera. These block every point and directional light on `ToonMaterial` surfaces.
- `dynamic` (the default) copies the still maps into live ones each frame and draws only the moving casters on top, for the sun and for the `maxMovingShadows` nearest point lights with moving casters.

**Point lights.** Three.js builds every lit shader for how many point lights the scene has and how many of them cast shadows, and builds them all again when either count changes, which freezes the game (for seconds on a laptop). So the renderer's `LightPool` keeps a fixed count of point light slots (`pointLightSlots`, 24; changing it builds the shaders again, so it is a setting, never changed in play), and every point light shows only while it holds one; the free slots hold dark spare lights far below the world. A torch lit or a fire catching takes a free slot, and one put out, or streamed out with its chunk, leaves one, so neither recompiles. The slots go to the lights that matter most where the camera looks, ranked four times a second: each is worth its intensity, less the farther it stands in lengths of its reach (`distance`), and one holding a slot a little more, so lights of about equal worth do not trade it back and forth. The rest wait, unseen, and come back as slots free up. The sun is no point light and always shines. The shadowed count never changes: dark spares cast to keep it at `maxPointShadows`, and the pool keeps a free slot for each shadow its lights leave. A dark point light costs every lit pixel one branch, not its light and shadow.

**New materials.** A material three has never drawn has its shaders built at its first draw, and that frame waits on the driver (a few hundred ms a shader on a laptop's GPU). So the renderer's `ShaderHold` looks over the scene each frame for whatever shows with such a material, has three build its shaders in the background, and keeps it hidden until they are built: what is spawned shows a moment late instead of freezing the game. What shares a material already built shows at once. `heldForShaders` counts what waits.

The look's sun frames every still caster from `sun.from`, the way from the ground toward it (high in the east-south-east when unset); a new way bakes its map again. `pointShadowMapSize` (default 256) and `directionalShadowMapSize` (default 1024) set the size of the maps, clamped to the GPU's largest texture size. `maxPixelRatio` (default 2) caps the device pixels drawn across a CSS pixel: at 1 a dense display is drawn at its CSS size and stretched, a quarter of the pixels to fill at a ratio of 2, for a GPU that fills slowly.

The sun's shadow can come in two parts (every directional light is shadowed by every directional shadow map together, and outside its own area a map reads as unshadowed):

- `sunArea`: the XZ box the sun's still map covers (the playable map, say), so it is not spread over scenery far off.
- `sunFocus` / `sunMoverSize` (`dynamic` only): the square where moving things cast, drawn every frame into a map of their own; the sun's map then holds still casters only and is never copied per frame. Keep the focus set while the mode lasts: adding or removing its light recompiles every lit shader. It takes a texture unit a point shadow would have used, so `maxPointShadows` shrinks by one.

**Stats.** `graphicsMemory()` estimates how many bytes of GPU memory are in use: `framebufferMemory()` (the drawing buffers, which grow with the window) plus `sceneMemory()` (shadow maps, geometry and textures). `stats()` returns the last frame's draw calls and triangles, the live geometry and texture counts, both memory figures, the point light slots with the lights lit in them and waiting (`lightSlots`, `lightsLit`, `lightsWaiting`), and `frameMS` (the average frame time over the last 30 s). `frameMS(windowMS)` on its own is cheap, since it does not walk the scene, so it suits an FPS readout.

| | |
|--|--|
| `Camera` | A perspective camera. Its `native` is parented to the GameObject's `Object3D`, and it syncs fov, near and far on each `update`. With a `coverAspect` (width over height of a picture) the lens narrows on a wider canvas, so the view crops top and bottom as that picture covering the canvas would. It also has effects for blows, timed in game time: `shake(m, s)`; `punch(m, s)`, a push toward where the camera looks that springs back; and `impact(at, s)`, a black-and-white impact frame. In an impact frame, anything standing off the ground within about 2 m of `at` (the middle of the body that was struck) becomes a white silhouette inked in black, and everything else turns black, with speed lines bursting out from the target. The colors invert for the second half. The `Renderer` passes `impactFrame` on to the `OutlinePass`. |
| `Light` | A `point`, `directional` or `spot` light. `offsetX/Y/Z` is a local offset (Z runs along Kindling's forward). A `spot` shines along the object's forward in a cone (`angle`, `penumbra`) and casts a shadow like a lamp's; a `cookie` texture cast across it lights only what it covers, from `shadowNear` on. `spotThrough(from, corners)` aims a spot to light only through an opening (`polygonCookie`), so one set far off shines through what stands between, its rays near parallel. |
| `MeshRenderer` | Instantiates `meshID` from the registry, with an optional `color`, `shaderInserts` and `shaderUniforms`, recolored by `recolor(rules)` (see Recolor). |
| `CameraRig` | The base of a component that carries the view behind something it follows: `targetID`, `yaw` (easing toward `orbitYaw`, which the host's input writes), `pitch`, `distance` between `minDistance` and `maxDistance`, `follow(id, yaw)` to follow another target from now on, turning to `yaw`, and `snap()` to jump to where it eases to. A host asks for `CameraRig` where it only turns or reads the view, so it never asks which rig it holds. |
| `ShoulderCamera` | A `CameraRig` close behind its target and `shoulder` meters to its right, looking past its shoulder through a 58 degree lens. It turns about a point `pivotHeight` over the target's feet; the pointer's up and down tilts it between `minPitch` and `maxPitch`, the wheel or a pinch moves it nearer or farther, and where `World.linecast` finds something between that point and where it would stand, it stops `clearance` short; a subclass keeps it within spaces of its own by overriding `getClearPart` (a room under its ceiling). A `follow` glides the point to its new target in `glide` seconds while the view turns to `yaw`. |
| `applyLook(look)` | Sets the background, fog, exposure, hemisphere light, fill, optional sun (and the way to it, `sun.from`) and optional `sky`: a dome from `horizon` up to `zenith` behind everything, with no fog. |
| `projectToCanvas` / `pickGround` | Projects a point onto the screen, and picks a point on the ground plane. |

`MeshRenderer` waits until `meshReady(meshID)` is true. Changing `meshID` rebuilds the mesh.

**Shader patches.** `insertAfterChunk` and `applyShaderFeatures` insert GLSL after one of Three.js's documented `#include <chunk>` lines (see the pulsing cube in the playground). `patchShader(material, key, edit)` stacks a raw edit on top of earlier ones and skips a key the material already has, so patches combine instead of replacing each other's `onBeforeCompile`.

**Wang tiles.** `wangAtlas(colors, tile)` builds edge-matched tiles from the colors an edge can take (`WangColor`): each a ground picture, of which a diamond centered on the edge shows on both sides of it, and small pictures strewn whole over it (pebbles, leaves) with how much they cover. Every way four edges can take them is a tile: its ground is its edges' diamonds blended along its diagonals, each edge's strewn pictures lie across it alike in both tiles that share it, and the tile's own lie whole inside it, thicker toward its edges that cover more. So tiles whose edges match join with no seam and no two look alike inside, from one picture and no new art. Colors come in kinds (`WangColors.kinds`: bare sand and pebbly sand). `useWangTiles(material, atlas, tilesPerUV, patch)` draws a material whose map is the atlas's texture as Wang tiles over its mesh's UVs, one texture read a pixel: each edge's color is picked at the edge's middle, so neighbors match, its kind by a smooth noise so kinds lie in patches about `patch` tiles across, and which color of the kind by a hash, so a large stretch of ground shows no rows or grid. A ground opts in by giving its material an atlas and that one call.

**Toon look.** `ToonMaterial` is a `MeshToonMaterial` with:

- a hard-stepped light ramp (`bands`);
- a tint on the side facing away from the light (`shade`);
- a back-light `rim`;
- drawn `pattern`s (`brick`, `plank`, `thatch`, `stone`, `meadow`), computed from the world position, so they need no textures or UVs;
- a `door` pattern drawn over the mesh's UVs (0–1 across and up the leaf), so it swings with the leaf: upright boards from foot to head;
- `beam` and `post`: one piece of wood, its grain along it and no seams or joints, level on its sides for a beam and upright for a post;
- `patternFrame: 'part'`, which lays the pattern over each part's own frame instead of the world, so boards follow a part however it is turned. `keepPatternFrame(geo)` keeps that frame on a geometry, and `mergeParts` and instancing carry it;
- `bump`, how far the pattern's seams, joints, mortar and stone gaps sink, in meters, shown by light alone: the normal is bent by the slope of the pattern's height (from screen derivatives, as a bump map is), and each direct light is shaded by the height, sunk parts taking less, with two samples toward the light for what stands between; ambient light a little too. No texture and no offset, and it fades out with the pattern's lines. Unless set it is a share of `patternScale` for `brick`, `stone` and `plank`; 0 leaves it out of the shader.

A pattern's `patternScale` is the height of one course in meters on the sides (for `door`, one board's width in UV units), and `topScale` is the same on faces that point up. `brickLength` is in meters, and `topAxis` is the direction the rows run on flat tops (stairs point it uphill). Together they let courses and joints line up with step heights and tread depths.

`outline: false` draws no ink for a surface's own edges, such as grass or water; an inked surface in front of it still draws its full line over it. Opaque surfaces write alpha -1 as the mask; transparent ones keep their alpha for blending and leave the mask beneath them untouched (set `transparent` before `outline`).

The mesh kit (`lathe`, `bevelBox`, `tube`, `blob`, `ribbon`) builds prop geometry in meters, with Y up; `solidMesh(geo, mat, cast = true)` is a mesh that receives shadows and casts them. The host supplies the materials and any instancing.

`Renderer.outline` (an `OutlinePass`) draws ink lines from the scene's depth in a single fullscreen pass, with no extra draw calls per object. Set its `color` per scene with `RendererLook.ink`, and its `width`, how far ink reaches to each side of an edge, in pixels at 1080p with the camera 10 meters up; lines thin with the square root of camera height, down to one pixel. Set `enabled = false` to render straight to the canvas. The ink is drawn after everything else, transparent objects included; `overInk(material)` lets an effect (a flame, a glow, a trail) wipe out the ink beneath it, in proportion to how much it covers. Other see-through materials need `underInk(material)` so that ink falls on them as on whatever is behind them; ToonMaterial's `outline: false` does this for its transparent surfaces.

**Effects** (`render/effects.ts`). `addEffect(scene, object, update, dispose)` adds a short-lived effect that is drawn over the ink and casts no shadow. Its `update(age)` runs once a frame in game time and returns false when the effect is done. `addMeshEffect` is the version for a mesh that owns its geometry and material, and `effectMaterial` makes an unlit, see-through shader. Each of these primitives takes its look as data:

- `streaks`: needles of light shooting out from their roots
- `sweep`: a crescent ribbon between two edges of a motion, such as a blade's swing
- `starburst`: inked spikes where a blow lands
- `puff`: a cloud of dust or smoke billowing out (`puffPicture(colors)` draws the cloud's picture)
- `shockwave`: a ring racing out across the ground
- `afterimage`: a fading, flat ghost of a posed model

**Scene previews.** `exportPreview(world, speed, stills?)` takes a light copy of a world as its renderer last drew it: every mesh and sprite its camera (on a `CameraRig`) could show while circling what it looks at `speed` radians a second, or from any of the `stills` (poses that stand still), tested against the view at every 5 degrees of the orbit, with what stands just out of view kept as long as it casts a shadow into it, each LOD at the level the nearest of those poses draws, and skinned bodies frozen in the pose they stand in and no skeletons. Each model keeps how near the camera comes to it (`userData.seenFrom`, meters), so a packer may simplify what is seen only from afar the more. They are written as GLB models (`world.glb`, `characters.glb`, `backdrop.glb` for the renderer's backdrop), plus a `PreviewSetup` (`preview.json`, `PREVIEW_SETUP`): the look, the light level, the sun's shadow area, the lamps, the orbit and the stills. What moves by itself names how on its object as `userData.animate`, a `PreviewAnimation` (`{ kind, ...settings }`), kept in the preview even on an object that draws nothing (smoke rising from a chimney). Each material travels as its maps and a `PreviewMaterial` recipe in the model's extras (`previewRecipe`, read back by `previewMaterial`): toon, unlit, Lambert, standard, sprite and plain shader materials, with the keys of their shader patches but those only their own scene draws with (`patchSceneShader`: a baked map of that scene, say). Points, lines and shaders reading textures are left out. `ScenePreview` is a `Game` that shows such a preview with no simulation: `ScenePreview.fetch(url)` fetches its files (bytes only), `load(files)` decodes them (meshopt-compressed models welcome) and dresses each material from its recipe, taking each shader patch from the first of `patchSources` that has it (a patch none has throws: the preview was exported from older code, so export it again), and `show(scene)` puts it on the canvas, held at the start of its orbit until it has drawn whole (nothing waits on its shaders, every still shadow baked: `Renderer.shadowsSettling`), then circling; `show(scene, orbit)` shows it from another orbit, such as one of its `stills`, which stands still. Each frame its `animators` (a host's `PreviewAnimator`s, by kind, handed a `PreviewClock`) move on what animates; a host that has more to move each frame (a shared time uniform) overrides `tick`. One preview shows at a time, so shaders built for one serve the next; `forget(scene)` frees one.

**Moves** (`assets/move.ts`). `move(timing, windUp, t)` samples a slow–fast–slow move: it anticipates with a sink, strikes in a `snap`, holds the impact, carries through and settles. It returns the `phase`, `u` (from the ready pose to the strike pose) and the `weight` of the animation clip underneath. `ease` holds the easing functions.

---

## Audio

`world.audio` is a Web Audio mixer. Its music scores are procedural.

`playMusic` plays a `Score` or a `Track`: a finished audio file (`recording`, a URL or an `ArrayBuffer`) on the music output, so music volume and mute apply, but dry, without the music bus's room reverb. By default a track plays from 0 to the end of the file and then repeats. Give `start` and `end` in seconds (or, with the track's `bpm`, in beats) to play from 0 until `end`, then jump back to `start` and repeat that span; `id` names it and `gain` scales it. The promise `playMusic` returns resolves once the music plays (a track is fetched and decoded first). Pause, seek and the beat clock work on a track the same way they do on a score (at 60 BPM, so one beat is one second; the bar ends at `end`).

Without an `AudioContext` (in Node tests, or headless) the mixer does nothing and stays silent. While a score, track or loop is playing, the mixer schedules itself, so you only call `update()` yourself when headless.

```ts
world.audio.connectUnlock(canvas); // click / key / touch → resume
await world.audio.resume();
world.audio.playMusic(score);
await world.audio.playMusic({ recording: '/theme.mp3', start: 8, end: 120 }); // finished file, dry, loops 8–120 s
world.audio.playSfx(patch, { x, z }); // optional world position
world.audio.playLoop('river', patch, { x, z, hear: 16 });
world.audio.stopLoop('river');
world.audio.playLoop('radio', score, { x, z, hear: 12 });
world.audio.setListener(x, y, z, yaw); // HRTF stereo; yaw 0 faces Kindling −Z
world.audio.musicVolume = 0.5;
world.audio.sfxVolume = 0.8;
world.audio.voiceVolume = 0.8; // clips (`playClip`)
world.audio.snapVolumes(); // the volumes set take hold at once, not gliding
world.audio.muted = false;
world.audio.warnDropped = true; // one console.warn per drop reason
world.audio.pauseMusic();
world.audio.unpauseMusic();
world.audio.seekMusic(8);
world.audio.stopMusic();
```

`playMusic` and `playLoop` throw on an invalid `Score` (they run the same checks as `piece()`). The first sound effect played before `resume` is queued and plays once audio unlocks; any others before then are dropped with a warning. Pass a **stable** object to `playLoop` (not a fresh patch or `piece()` every frame), or the sound restarts. A `Score` played at a position is spatialized with HRTF, like the sound of a river: it uses the SFX volume and has no music reverb or pause. It can play at the same time as `playMusic`.

An `AudioSource` on a GameObject plays sound effects and loops at its `transform.position` (world x/y/z). A one-shot's `gain` is multiplied by the source's. A disabled source is silent. Other components play sounds through it:

```ts
const speaker = go.addComponent(AudioSource, { hear: 12 });
speaker.play(knock);     // one-shot
speaker.loop = radio;    // patch or score; follows the object
speaker.loop = undefined;     // stop
```

**Instruments.** These are built in (exported from `@arc-director/kindling/score`, and all defined in `src/audio/instruments.ts`): `pad`, `pluck` (guitar or harp), `lead`, `bass`, `bell`, `drum` (MIDI notes below 40 are a "dum", below 45 a "tek", and anything higher a "tap"), `air`, `piano`, `violin`, `cello`, `strings` (a string section: short notes chug, long ones sing), `brass`, `horn`, `flute`, `guitar`, `twelveString`, `koto`, `choir` (a wordless "oo" opening to "ah") and `timpani` (it rings on, so a fast run of notes is a roll). For anything else, call `registerInstrument` before `piece` or `playMusic`.

```ts
import { registerInstrument } from '@arc-director/kindling';
export const sitar = registerInstrument('sitar', 'percussive', (ctx, dest, noise, when, midi, dur, gain) => { /* oscillators */ });
```

A `percussive` instrument fixes a note's loudness when the note starts. A `sustaining` instrument lets a diminuendo or crescendo change the volume of a note that is already playing (pad, bass, lead, air, violin, cello, strings, brass, horn, flute and choir are sustaining). A sustaining track also ties a note to the same pitch right after it, so a repeated pitch plays as one long note; `track(strings, { envelope: 'percussive' })` plays each one anew. You can override the other way with `track(piano, { envelope: 'sustaining' })`.

**Filters** are inserts:

- `reverb({ mix, decay, tone, size })` adds a short room on top of the dry signal. `size` (0–1) adds reflections and spreads them out; 0.5 gives four stock taps.
- `overdrive({ drive, tone, level })` is a waveshaper followed by a lowpass tone control. A clipped sound comes out loud whatever goes in, so use `level` to turn it back down.

Filters go on a track (`track(lead, { filters: [overdrive()] })`), on a whole piece (`piece({ filters: [reverb()] })` or `score.filters`), or on a sound effect patch (`patch.filters`), and they run in series, first to last. Voice filters run first, then the score's filters, then the music bus's room, which `playMusic` always adds. A score or sound effect played at a position skips that room, so add `reverb()` to it when it should ring out.

### Scores (`@arc-director/kindling/score`)

You can pass a hand-built `{ bpm, loop, voices }` to `playMusic`, or compile one:

```ts
import { arpeggio, bar, chord, root, track, pad, pluck, bass, piece } from '@arc-director/kindling/score';

const bed = track(pad, { cutoff: 640 });
const harp = track(pluck);
const low = track(bass, { transpose: -12 });
const score = piece({ bpm: 96, id: 'hi' }, [
	bar(8, bed(chord('C')), harp(arpeggio('C')), low(root('C'))),
	bar(8, bed(chord('G')), harp(arpeggio('G')), low(root('G'))),
]);
```

`piece({ loops: 1, ... })` plays once; `-1`, or leaving `loops` out, repeats forever. `piece({ start: 8, ... })` makes the first 8 beats an intro: they play once, and every repeat starts from beat 8; `end` is the beat it jumps back at (the same `start` and `end` a `Track` has, in beats). A `callback(fn)` between bars, or after the last one, runs when playback reaches that beat, so it can stop the music, swap the song, or anything else.

Notation:

- `c4:2` is C4 for 2 beats, and `r:4` is a rest of four beats.
- Notes without a duration share one beat between them (`g4 b4 d5 b4` is four sixteenth notes).
- `|` is only there for readability when notes have `:n` durations.
- `chord('C')` plays all of a chord's tones together, for `beats` if you pass it, or else for the whole bar. `D-`, `Bb2` and `C#7` work too.
- `.range('a2', 'a5')` or `.range(0, 3)` keeps every chord tone within that span. `.include(0, 3)` or `.include('c3', 'c4')` keeps just those tones, and `.exclude(1, 2)` drops them from the span.
- `root('C')` is the chord's lowest tone.
- `arpeggio('C')` plays the tones one after another (leave out `beats` to fill the bar).
- `changes(['D-', 4], ['C', 4])` is a list of chords. Pass it to `chord`, `arpeggio` or `root`, or call `ch.as(fn)` for any other voicing.

Each **part** in a `bar` starts on that bar's downbeat, so the parts play on top of each other. Notes that follow one another belong in **one** track call: `low('c2:4 g2:4')`. To start a second idea later, open it with a rest: `low('c2:4'), low('r:4 g2:4')`. Two `track(bass)` calls make two separate tracks, each with its own gain and cutoff.

The dynamics are `pp`, `p`, `mp`, `mf`, `f` and `ff`. A mark comes right after the notes it applies to. `crescendo(f)` and `diminuendo(p)` shape `sustaining` instruments; on the others, a note's velocity is set when it starts.

`slot()` stores a phrase so it can be played again or varied with `.with` / `.without`. `start()` and `end()` trim the piece while you listen to it. `callback(fn)` fires when playback reaches that point.

### Sound effects

A sound effect patch is built from layers:

- `noise`, `thump`, `click`, `creak`, `pluck`, `fm` and `chirp`
- `bee` and `boo`: speech syllables modeled on recordings, each starting with a "b"
- `crackle`: random pops (`rate` per second) through a bandpass, for fire, sparks and grit; it loops too
- `metal`: the inharmonic partials of a struck bar, for clashes and clangs
- `formant`: a throat's buzz shaped into a `vowel`, for grunts, shouts and cries
- `rumble`: low rolling noise over a sub tone, for the tail of thunder or the ground cracking

`noise`, `crackle` and `rumble` layers take an `attack` (swell in, hold, then die away) and a `cutoffTo` (a filter sweep). `opts.dur` and `opts.freq` apply to **every** layer. A patch's `vary` (0–1) changes the pitch (by up to ±4 semitones × `vary`) and loudness each time it plays, so repeats never sound the same.

A patch played as a loop runs its layers only while it is within `hear`, so loops far off cost nothing. Its `sporadic` one-shots play now and then over the loop, each on average every `every` seconds at random: a fire's pops and hisses over its roar, a drip in a cave.

```ts
const fire:SfxPatch = {
	layers: [{ kind: 'noise', dur: 1, cutoff: 400 }, { kind: 'crackle', dur: 1, rate: 30, cutoff: 3800 }],
	sporadic: [{ patch: pop, every: 2.5 }, { patch: hiss, every: 16 }],
};
```

**Speech.** `speech(text, voice, seconds?)` builds an Animal Crossing–style babble patch from a spoken line. It plays one `bee` or `boo` per syllable on a pentatonic scale, with sentence intonation, and fits the line to exactly `seconds` when you pass it. Rounded vowels get a "boo" and the rest a "bee", read by ten English spelling rules (silent e, vowel teams, r-colored vowels, …). A `SpeechVoice` sets the `pitch`, `rate` and `range` (how much the intonation moves), and `voiceFor(seed, [lowHz, highHz])` makes a varied one. The `Speaker` component (an `AudioSource`) builds a line in its own voice with `line(text, seconds?)` and plays it at its transform with `say(line)`. Any `voice` fields you leave unset come from `voiceFor(id)`.

**Clips and the microphone.** `AudioSource.playClip(clip)` plays an `AudioClip` (mono samples and their rate, such as a voiced line) once at its transform, posed as a sound effect is (`world.audio.playClip(clip, { x, z })` without a component), on the voice output: `voiceVolume` sets its loudness apart from the music's and the sound effects'. A volume set glides in over about a tenth of a second, without a click; `snapVolumes()` after setting them makes them take hold at once instead, so a game can cut the others the moment the player speaks and glide them back after. `Microphone` records the player: `start()` while a key is held, `stop()` answers what was said as one `AudioClip`. While it records, `level` is how loud it hears the player (0 to 1), for a meter that shows it listens. It takes the voice as it is said: noise suppression and gain control are off, since they mute parts of words. The browser asks the player first, on a secure page only; `Microphone.isAllowed()` says whether it already let the page, so a game can wait for a long press before asking.

**Position.** Sound effects played at a position use HRTF; music is centered. Volume stays full up to 1 m away, drops steeply, then fades slowly, and is muted beyond `hear`. `falloff` scales both slopes.

---

## Meshes

```ts
register('crate', () => proceduralBox(0x886644));
// Clones the glTF scene; does not attach it.
await registerGltf('tri', '/triangle.gltf');
```

`MeshRenderer` uses `create(id)` and `meshReady(id)`. `registerGltf` is async, and the renderer keeps retrying until the factory exists.

**Toon models.** `scripts/build-models.mjs` turns a folder of Tripo GLBs into slim game GLBs plus one shared library of animation clips (`clips.glb`), which also takes clips made elsewhere: GLBs on the Unreal mannequin's skeleton in the folder's `clips/`. It also rigs bows and birds that come without a rig. A clip is fitted to each model that plays it: retargeted to its rig, with the hips raised wherever a low pose (a sit, a kneel) would put that body through the ground. `registerToonModel(id, url, { height, brightness, bands })` loads one model (a character or a prop), and `registerToonClips(url)` loads the clip library. Each `MeshRenderer` instance is a skinned clone with `ToonMaterial`s, facing −Z.

`Animator` plays clips on it (`clip`), a move over them once (`playOnce`), and clips over parts of the body (`setLayer('arms', { clip: 'fold_arms', only: ['LeftShoulder', 'RightShoulder'], loop: true })`, `setLayer('arms', undefined)` to end it), and `toonClip` fits library clips to each body. Every frame starts from the clip's pose, so bones you pose on top never pile up. After the clip, every frame, you can:

- put a prop in a hand with `holdInHand(mesh, 'right', prop, grip)`: a `Grip` is where on the prop the fist closes and the prop's turn in the hand (`degrees(x, y, z)`), mirrored for the left;
- hold it somewhere with `holdAt(mesh, 'right', prop, { at, turn, elbow }, weight)`: the hand takes the turn that carries the prop so, and the arm reaches to put its handle at `at`, the elbow toward `elbow` (no aiming to solve: lerp and slerp between poses);
- turn the head with `lookAt(mesh, point, weight)`;
- bend an arm toward a point with `reach(mesh, 'right', point, weight)` (two-bone IK);
- draw a rigged bow's string with `drawBow(bow, nock)`.

`humanBone(mesh, 'head')` and `restTurn(mesh, bone)` give you the bones. `otherHand(hand)` is the hand a `Hand` is not. `scripts/shoot.mjs <url> <out.png>` screenshots a page in headless Chrome once the page's title is `ready` (the playground's `character.html?shot=turnaround|faces` works this way).

**Recolor.** A `RecolorRule` (`{ from, to, threshold, amount, mask? }`) moves colors near `from` onto `to`, each keeping its own offset from `from`, so a dyed shirt keeps its folds and shading. Nearness is in OKLab, by hue and chroma with lightness counting a third: colors within 0.6 of `threshold` move fully, fading to none at 1.4 of it. `amount` (0 to 1) is how far they move, and `mask(u, v)` (0 to 1, by the mesh's texture coordinates) keeps a rule to part of the texture, where its color is found elsewhere too (the whites of the eyes, skin of the same browns). Rules apply in order.

```ts
const renderer = npc.getComponent(MeshRenderer)!;
renderer.recolor([{ from: 0xdcae83, to: 0x4a6a9a, threshold: 0.065, amount: 1 }]);
renderer.recolor([]); // its own colors again
```

`MeshRenderer.recolor` gives each material of its mesh a recolored copy (`recolorMaterial`): its map baked anew on a canvas once, or with no map its color. Copies are shared by every caller with the same material and rules, so twenty characters dyed alike draw from one texture, and the last one handed back (`releaseRecolor`) is disposed. With no canvas (a headless run) a map is kept as it is. `recolorVertices(geometry, rules)` applies rules to a geometry's vertex colors as it is built, so merged and instanced meshes still draw as one; `recolorColor(color, rules)` gives one color.

---

## Subclassing

A typical host:

- `class MyGame extends Game<MyWorld>` passes in its own `World`, sets `paused` to pause, and overrides `tick` (calling `super.tick`) for extra work each frame.
- `class MyTerrain extends Terrain` sets `tileSize` and `chunkSize`, overrides `spawn` and what else it needs; `class MyWorld extends World` sets `override readonly terrain:MyTerrain = new MyTerrain(this)` and adds its own queries.
- It fills in `KindlingTypes` once, and from then on `go.world`, `world.terrain`, its `chunks` and `tileAtWorld` return its own types everywhere. `GameObject` and `Component` need no subclass for that:

```ts
declare module '@arc-director/kindling' {
	interface KindlingTypes {
		world:MyWorld;
		chunk:MyChunk;
	}
}
```

**Input.** `world.input` (an `Input`) handles the keyboard, the mouse, fingers and pointer lock on the canvas. `Game` attaches it and clears its per-frame fields (`pressed`, `released` and the look and wheel deltas) after each frame. Keys are named by `KeyboardEvent.code`; the left button on the locked canvas is the key `MOUSE_LEFT`, so `key` holds it, `pressed` clicks it and `released` lets it go. `Game` reads the gamepads each frame (`readPads`): a pad's buttons are keys too (`PAD_BUTTONS`: `PadA`, `PadLT`, `PadStart`, …, the standard layout's), and its sticks are read with `axis('PadLeftX')` (`PAD_AXES`), -1 to 1, +Y up, 0 within a dead zone; every pad plugged in counts as one. Gestures (a double tap, a long press) are the host's binding code's. Set `input.captures` to the keys whose browser default (scrolling, moving focus) the game should take over.

Fingers on the canvas feed the same fields: a drag is `lookDeltaX` / `lookDeltaY`, a quick tap presses the key `TOUCH_TAP` and moves the mouse there, and two fingers add `pinch` (a ratio) and `twist` (radians, clockwise). `input.touch` says no mouse or trackpad is attached (`any-pointer: fine`), so the host can show its touch controls; `requestLock` does nothing then. With one attached, fingers do nothing of their own, so a laptop with a touch screen plays as any other. On-screen controls are the host's to draw: a stick writes `stickX` / `stickY`, a button calls `press(code)` with the key it stands for.

Kindling has no UI framework, no scene format, and no gameplay systems beyond the types above.

---

## Layout

```text
src/
  index.ts           public API
  core/              Game, World, GameObject, Transform, physics
  render/            Renderer, Camera, camera rigs, Light, MeshRenderer, shader inserts, effects
  assets/            mesh registry, glTF
  audio/             procedural mixer, instruments, SFX, speech
  score/             score authoring (`@arc-director/kindling/score`)
playground/          Vite demos (cube, parenting, glTF, lights) and the character.html lineup
scripts/             build-models.mjs (Tripo GLBs to game models), shoot.mjs (headless screenshots)
```
