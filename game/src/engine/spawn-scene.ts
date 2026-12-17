import { ChunkStreamer, GameObject, register } from '@arc-director/kindling';
import { Named, Wallet } from './components';
import type { DemoWorld } from './demo-world';
import { WorldView } from './systems';
import { getDef } from '../items/defs';
import { equipItem } from '../items/equip';
import { instantiateDef } from '../items/instance';
import { THINGS } from '../kit/thing-registry';
import { loadCharacterModels } from '../render/character-models';
import { loadNature } from '../render/nature';
import { loadSpritesheet } from '../render/spritesheet';
import { bodyOf, type PlayerDef, type Scene } from '../scenes/scene';
import { decodeGlyphChunk } from '../world/decode-glyph-chunk';
import { spawnCamera, spawnNPC, spawnPlayer, spawnRaven, spawnRoom } from '../world/spawn';
import { SkyClock } from '../render/SkyClock';
import { Snowfall } from '../render/Snowfall';

/** The scene's purse, gear and name for the player. */
function dressPlayer(world:DemoWorld, def:PlayerDef | undefined):void {
	const player = world.player;
	if (!player || !def) {
		return;
	}
	const purse = player.getComponent(Wallet);
	if (purse && def.wallet !== undefined) {
		purse.coins = def.wallet;
	}
	for (const defID of def.equip ?? []) {
		equipItem(player, instantiateDef(getDef(defID)), world);
	}
	const named = player.getComponent(Named);
	if (named && def.name) {
		named.aliases = [...(named.aliases ?? []), def.name];
	}
}

/**
 * The scene: its chunks, player, characters, rooms, ravens and `camera` (the scene's own when unset) into `world`, its
 * things' meshes ready to draw, lit by its look. Returns its `Systems` object (not yet in the world, the land's view on it) and the chunk streamer.
 */
export function spawnScene(world:DemoWorld, scene:Scene, camera = scene.camera):{ systems:GameObject; stream:ChunkStreamer } {
	for (const thing of THINGS) {
		Object.entries(thing.meshes ?? {}).forEach(([id, make]) => register(id, make));
	}
	world.lightLevel = scene.lightLevel ?? 1;
	const decoded = scene.chunks.map(decodeGlyphChunk);
	decoded.forEach((d) => world.terrain.register(d.chunk));
	const startDecoded = decoded.find((d) => d.playerStart) ?? decoded[0];
	if (!startDecoded) {
		throw new Error(`scene ${scene.id} has no chunks`);
	}
	spawnPlayer(world, startDecoded.playerStart, startDecoded.chunk);
	dressPlayer(world, scene.player);
	scene.characters.forEach((member) => spawnNPC(world, bodyOf(member)));
	scene.rooms?.forEach((room) => spawnRoom(world, room));
	scene.ravens?.forEach((r, i) => spawnRaven(world, `Raven${i + 1}`, r.x, r.z, r.yaw));
	spawnCamera(world, camera);
	world.renderer?.applyLook(scene.look);
	world.renderer?.backdrop.clear();
	if (scene.backdrop) {
		world.renderer?.backdrop.add(scene.backdrop());
	}
	const systems = new GameObject('Systems', 'Systems');
	systems.addComponent(WorldView, { ground: scene.ground, outskirts: scene.outskirts });
	systems.addComponent(Snowfall);
	systems.addComponent(SkyClock, { cycle: scene.day });
	return { systems, stream: systems.addComponent(ChunkStreamer, { loadsEveryChunk: scene.loadsEveryChunk === true }) };
}

/** Models and art a scene draws with; cached, so a second scene loads at once. */
export async function loadSceneArt(scene:Scene):Promise<void> {
	const jobs:Promise<unknown>[] = [
		loadSpritesheet(),
		loadCharacterModels(),
	];
	// Sunlit scenes have trees.
	if (scene.look.sun) {
		jobs.push(loadNature());
	}
	try {
		await Promise.all(jobs);
	}
	catch (err) {
		console.error(err);
	}
}
