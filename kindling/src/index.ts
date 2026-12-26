export { Component, type ComponentState } from './core/Component.js';
export { GameObject, allocID, allocSerial, resetAllocID } from './core/GameObject.js';
export { captureObjects, captureWorld, diffState, restorable, restoreWorld, saveWorld, type ChunkSave, type ObjectState, type WorldSave, type WorldState } from './core/save.js';
export { Transform, type Vec3 } from './core/Transform.js';
export { World } from './core/World.js';
export { Terrain, chunkBounds, gridKey, type Climb, type Cover, type Flight, type TerrainSample, type TileSpec } from './core/Terrain.js';
export { boundsOf, inBounds, type Bounds } from './core/bounds.js';
export { distanceXZ, type XZ } from './core/xz.js';
export type { ChunkCoord, LocalCoord, TileCoord } from './core/tile-coord.js';
export { NEIGHBORS4, SIDES, SIDE_OFFSETS, opposite, type Side } from './core/side.js';
export { Chunk } from './core/Chunk.js';
export { ChunkBound, ChunkStreamer, StreamingAnchor } from './core/ChunkStreamer.js';
export { Game, MAX_DT } from './core/Game.js';
export { Input, MOUSE_LEFT, PAD_AXES, PAD_BUTTONS, TOUCH_TAP, type PadAxis } from './core/Input.js';
export { Rigidbody } from './core/Rigidbody.js';
export { BoxCollider } from './core/BoxCollider.js';
export { linecast, tilesAlong, type LineHit, type LinecastOpts } from './core/linecast.js';
export { SHOVE_YIELD, stepPhysics, resolveBody, canOccupy, type BlockerOpts } from './core/physics.js';
export { clamp, hash, lerpAngle, yawToForward, yawToward } from './core/math.js';
export type { Constructor, ComponentClass, ComponentInit, KindlingTypes } from './core/core-types.js';

export { Camera, type ImpactFrame } from './render/Camera.js';
export { CameraRig } from './render/CameraRig.js';
export { ShoulderCamera } from './render/ShoulderCamera.js';
export { Light, polygonCookie, spotThrough, type LightKind } from './render/Light.js';
export { LightPool } from './render/LightPool.js';
export { MeshRenderer } from './render/MeshRenderer.js';
export { recolorColor, recolorMaterial, recolorVertices, releaseRecolor, type RecolorRule } from './render/recolor.js';
export { Renderer, hazeOf, type RendererLook, type RenderStats } from './render/Renderer.js';
export { hazeAt, skyAt, useHaze, type Haze } from './render/haze.js';
export { SkyDome } from './render/SkyDome.js';
export { ShadowCache, type ShadowMode, type ShadowSettings } from './render/ShadowCache.js';
export { OutlinePass, overInk, underInk } from './render/OutlinePass.js';
export {
	addEffect,
	addMeshEffect,
	afterimage,
	effectMaterial,
	puff,
	puffPicture,
	shockwave,
	starburst,
	streaks,
	sweep,
	type AfterimageLook,
	type PuffLook,
	type ShockwaveLook,
	type StarburstLook,
	type Streak,
	type SweepLook,
} from './render/effects.js';
export { keepPatternFrame, ToonMaterial, toonRamp, type PatternFrame, type ToonMaterialParameters, type ToonPattern } from './render/ToonMaterial.js';
export { PreviewMaterialKind, previewMaterial, previewRecipe, type PreviewBlend, type PreviewMaps, type PreviewMaterial, type PreviewShader, type PreviewToon, type PreviewUniform } from './render/preview-material.js';
export { PREVIEW_SETUP, exportPreview, type PreviewAnimation, type PreviewExport, type PreviewLight, type PreviewOrbit, type PreviewSetup } from './render/preview-export.js';
export { ScenePreview, type PreviewAnimator, type PreviewClock, type PreviewScene } from './render/ScenePreview.js';
export { bevelBox, blob, instanced, lathe, mergeParts, mergeStill, ribbon, solidMesh, tube, type PathPoint, type PosedPart, type ProfilePoint } from './render/mesh-kit.js';
export {
	insertAfterChunk,
	applyShaderFeatures,
	copyShaderPatches,
	patchSceneShader,
	patchShader,
	shaderPatchKeys,
	type ShaderInsert,
	type ShaderUniforms,
} from './render/shader.js';
export { useWangTiles, wangAtlas, type WangAtlas, type WangColor, type WangColors, type WangSource } from './render/wang.js';

export { Audio, type LoopSrc } from './audio/Audio.js';
export { AudioSource } from './audio/AudioSource.js';
export { Microphone } from './audio/Microphone.js';
export { Speaker } from './audio/Speaker.js';
export { overdrive, reverb } from './audio/filters.js';
export { scoreProblems } from './audio/midi.js';
export { midiHz } from './audio/synth.js';
export { distanceGain } from './audio/spatial.js';
export { registerInstrument, type InstrumentEnvelope, type InstrumentPlay } from './audio/instruments.js';
export { speech, voiceFor, type SpeechVoice } from './audio/speech.js';
export type {
	AudioClip,
	ListenerPose,
	Note,
	Score,
	SfxHandle,
	SfxKind,
	Vowel,
	SfxLayer,
	SfxOpts,
	SfxPatch,
	SoundFilter,
	Sporadic,
	Track,
	OverdriveFilter,
	ReverbFilter,
	Voice,
} from './audio/audio-types.js';

export {
	register,
	create,
	meshReady,
	proceduralBox,
	proceduralPlane,
	type MeshFactory,
} from './assets/meshes.js';
export { registerGltf } from './assets/gltf.js';
export {
	registerToonModel,
	registerToonClips,
	toonClip,
	toonModelData,
	humanBone,
	restTurn,
	setExpression,
	type ToonModelData,
	type ToonExpressionTarget,
	type ToonModelOptions,
} from './assets/toon-model.js';
export { holdInHand, holdAt, degrees, mirrored, lookAt, reach, placeFoot, orientHand, closeHand, crouch, drawBow, otherHand, palmOf, restFoot, type Hand, type Grip, type HeldPose, type Bend } from './assets/toon-pose.js';
export { Animator, type LayerClip } from './render/Animator.js';
export { ease, move, type MovePhase, type MoveSample, type MoveTiming } from './assets/move.js';
