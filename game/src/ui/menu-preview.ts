import * as THREE from 'three';
import { PREVIEW_SETUP, ScenePreview, useHaze, type PreviewExport, type PreviewScene } from '@arc-director/kindling';
import { getOrAdd } from 'arc-director/utils';
import { STILL_ASPECT, drawAsMenu } from '../engine/Showcase';
import { FALL_LANDING, animateFallLanding } from '../kit/land/waterfall';
import { GRASS_SWAY } from '../kit/land/grass-batch';
import { ROCK_RIPPLES, animateRockRipples } from '../kit/rocks/boulder';
import { SMOKE_ANIMATION, animateSmoke } from '../kit/smithy/Smoke';
import { TORCH_FLAME, TURN_TO_EYE, animateTorchFlame, animateTurnToEye } from '../kit/torches/torch';
import { TREE_SWAY } from '../kit/trees/trees';
import { fallFoamMat, fallMistMat, fallSheetMat, getNature, ripplePool, tickNature, toonWaterMat, windSway } from '../render/nature';
import { preloadArt } from '../render/preload-art';
import { FIRE_ANIMATION, animateFire } from '../render/spell-fx';
import { beachMat, dirtMat, riverRockMat, sandMat, toon } from '../render/toon';

/**
 * Whether the menu readies every scene's preview (`public/menu/preview/<id>/`) once it has drawn and is idle: fetched,
 * then drawn once off screen, so its shaders are built and its models on the GPU and a hovered card shows its own at
 * once. Off, each is fetched and drawn when its card is first hovered.
 */
const FETCHES_PREVIEWS_AHEAD = true;

const fetched = new Map<string, Promise<PreviewExport>>();
const loaded = new Map<string, Promise<PreviewScene>>();
let preview:ScenePreview | undefined;

/** The scene's preview files, fetched once. */
function fetchPreview(id:string):Promise<PreviewExport> {
	return getOrAdd(fetched, id, () => ScenePreview.fetch(`/menu/preview/${id}/${PREVIEW_SETUP}`));
}

/**
 * The game's materials whose shader edits (water flowing, falls pouring, a pool ringing, trees and grass in the wind, sand into lawn,
 * wet rock) a preview's materials take back. Their time is the nature clock, which {@link MenuPreview} moves on.
 */
function patchSources():THREE.Material[] {
	const { water } = getNature();
	const swaying = [TREE_SWAY, GRASS_SWAY].map((amount) => {
		const material = toon(0xffffff);
		windSway(material, amount);
		return material;
	});
	// A plain material that fades into the haze, as the shade under far woods does.
	const hazed = new THREE.MeshBasicMaterial();
	useHaze(hazed);
	const pool = toon(0xffffff);
	ripplePool(pool);
	return [hazed, pool, dirtMat(), sandMat(), beachMat(), riverRockMat(water), toonWaterMat(water, 'upper'), toonWaterMat(water, 'lower'), fallSheetMat(), fallFoamMat(), fallMistMat(), ...swaying];
}

/** What moves by itself in a scene's preview, as in play: flames, smoke, and the river ringing round falls and rocks. */
const ANIMATORS = {
	[FIRE_ANIMATION]: animateFire,
	[TORCH_FLAME]: animateTorchFlame,
	[TURN_TO_EYE]: animateTurnToEye,
	[SMOKE_ANIMATION]: animateSmoke,
	[FALL_LANDING]: animateFallLanding,
	[ROCK_RIPPLES]: animateRockRipples,
};

/** A scene's preview behind the menu, its water, falls and wind moving on the nature clock. */
class MenuPreview extends ScenePreview {
	public override tick(dt:number):void {
		super.tick(dt);
		tickNature(this.world.time);
	}
}

/** The one canvas every scene's preview draws on behind the menu, so shaders built for one serve the next. */
export function menuPreview():ScenePreview {
	if (!preview) {
		preview = new MenuPreview(STILL_ASPECT);
		preview.animators = ANIMATORS;
		if (preview.renderer) {
			drawAsMenu(preview.renderer);
		}
	}
	return preview;
}

/** Readies every scene's preview once the menu is idle, if the menu readies them ahead. */
export function fetchPreviewsAhead(ids:readonly string[]):void {
	if (FETCHES_PREVIEWS_AHEAD) {
		requestIdleCallback(() => {
			for (const id of ids) {
				fetchPreview(id).catch((err:unknown) => console.error(err));
			}
			void drawAhead(ids);
		});
	}
}

/** Draws each scene's preview once off screen, one after another, until a hovered card takes the canvas or the menu goes. */
async function drawAhead(ids:readonly string[]):Promise<void> {
	const canvas = menuPreview();
	for (const id of ids) {
		const scene = await loadPreview(id).catch(() => undefined);
		if (!scene || preview !== canvas || canvas.canvas?.isConnected) {
			return;
		}
		canvas.start();
		await canvas.show(scene);
		if (!canvas.canvas?.isConnected) {
			canvas.stop();
		}
	}
}

/** The scene's preview decoded and dressed, ready to show on {@link menuPreview}; once per scene while the menu stays up. */
export function loadPreview(id:string):Promise<PreviewScene> {
	return getOrAdd(loaded, id, async () => {
		const [files] = await Promise.all([fetchPreview(id), preloadArt()]);
		const canvas = menuPreview();
		if (canvas.patchSources.length === 0) {
			canvas.patchSources = patchSources();
		}
		return canvas.load(files);
	});
}

/** Frees every preview and the canvas: the menu is gone. Their files stay fetched. */
export function disposeMenuPreview():void {
	const canvas = preview;
	preview = undefined;
	const scenes = [...loaded.values()];
	loaded.clear();
	if (!canvas) {
		return;
	}
	void Promise.allSettled(scenes).then((results) => {
		for (const result of results) {
			if (result.status === 'fulfilled') {
				canvas.forget(result.value);
			}
		}
		canvas.dispose();
	});
}
