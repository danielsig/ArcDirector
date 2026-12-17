// Character lineup for the game's models (`game/public/models`, built by `scripts/build-models.mjs`).
//   ?clip=idle        clip every character plays (any name in clips.glb)
//   ?models=Hero,Robe  which models (default: all characters)
//   ?spin=1           turn them slowly
//   ?yaw=0.6          fixed facing in radians (0 faces the camera)
//   ?gap=1.4          meters between them (default 0.85; sitting takes more)
//   ?ground=1         a floor under them, to see what touches it
//   ?base=/@fs/…/  load models from another folder (e.g. the raw sources, which keep their own clips)
//   ?clips=/@fs/…/clips.glb  another clip library (e.g. a fresh build, before it replaces the game's)
//   ?camY=0.4&camZ=6  camera height and distance; ?frames=60 waits that many frames before "ready"
//   ?right=Sword&left=ShamanBow  props in hand (grips in PROPS); ?draw=1 draws a left-hand bow to the right hand
//   ?turn=-90,0,120   every prop's turn in the hand instead (degrees, as a `Grip`'s)
//   ?look=1           heads turn to the camera; ?reach=right reaches that hand ahead at chest height
//   ?shoulder=1       a `ShoulderCamera` behind the first model instead: click to lock the pointer, which turns and tilts it
// The title turns to "ready" once every model has drawn, for headless screenshots.
import * as THREE from 'three';
import {
	Animator,
	Camera,
	Component,
	Game,
	GameObject,
	MeshRenderer,
	ShoulderCamera,
	create as makeMesh,
	registerToonClips,
	registerToonModel,
	toonClip,
	degrees,
	holdInHand,
	lookAt,
	reach,
	drawBow,
	humanBone,
	type Grip,
	type Hand,
} from '@arc-director/kindling';

const CHARACTERS = [
	'Hero', 'KnightMale', 'KnightFemale', 'Rogue', 'Scout', 'Sorceress', 'Witch', 'Shaman',
	'Robe', 'Merchant', 'Blacksmith', 'VillagerMale', 'VillagerFemale',
	'Ghoul', 'SkeletonWarrior', 'SkeletonArcher', 'SkeletonKing',
];

/** Hand-held props: height (m) and how the hand holds each. */
const PROPS:{ readonly [name:string]:{ height:number; grip:Grip } } = {
	Sword: { height: 1, grip: { handle: new THREE.Vector3(0, 0.87, 0), turn: degrees(-90, 0, -157.1) } },
	Staff: { height: 1.7, grip: { handle: new THREE.Vector3(0, 1.054, 0), turn: degrees(90, 0, 180) } },
	ShamanStaff: { height: 1.6, grip: { handle: new THREE.Vector3(0, 0.96, 0), turn: degrees(90, 0, 180) } },
	ShamanBow: { height: 1.2, grip: { turn: degrees(-90, 0, 57.3) } },
	SkeletalBow: { height: 1.2, grip: { turn: degrees(-90, 0, 57.3) } },
};

const params = new URLSearchParams(location.search);
const names = params.get('models')?.split(',') ?? CHARACTERS;
const clip = params.get('clip') ?? 'idle';
const spin = params.get('spin') === '1';
const yaw = Number(params.get('yaw') ?? 0);
const waitFrames = Number(params.get('frames') ?? 10);
const base = params.get('base') ?? import.meta.env.GAME_MODELS;

const game = new Game();
game.mount(document.body);
game.renderer?.applyLook({
	background: 0xf3eee4,
	fogNear: 60,
	fogFar: 120,
	exposure: 1.45,
	hemiSky: 0xd7ebff,
	hemiGround: 0x3d6b38,
	hemiIntensity: 1.35,
	fillColor: 0x8fb892,
	fillIntensity: 0.48,
	sun: { color: 0xfff6d8, intensity: 2.65 },
	ink: 0x2b1d12,
});

const held = (['left', 'right'] as const).flatMap((hand) => {
	const prop = params.get(hand);
	return prop ? [{ hand, prop }] : [];
});
await Promise.all([
	registerToonClips(params.get('clips') ?? `${import.meta.env.GAME_MODELS}clips.glb`),
	...names.map((n) => registerToonModel(n, `${base}${n}.glb`, { height: 1.7 })),
	...held.map(({ prop }) => registerToonModel(prop, `${import.meta.env.GAME_MODELS}${prop}.glb`, { height: PROPS[prop]?.height ?? 1 })),
]);

/** Props, head turn, reach and bow draw from the query, every frame after the clip. */
class Pose extends Component {
	private _props:{ hand:Hand; prop:THREE.Object3D }[] | undefined;

	public override lateUpdate():void {
		const root = this.gameObject.getComponent(MeshRenderer)?.mesh;
		if (!root) {
			return;
		}
		this._props ??= held.flatMap(({ hand, prop }) => {
			const obj = makeMesh(prop);
			const [x = 0, y = 0, z = 0] = params.get('turn')?.split(',').map(Number) ?? [];
			const grip = params.has('turn') ? { ...PROPS[prop]?.grip, turn: degrees(x, y, z) } : PROPS[prop]?.grip ?? { turn: new THREE.Quaternion() };
			return obj && holdInHand(root, hand, obj, grip) ? [{ hand, prop: obj }] : [];
		});
		if (params.get('look') === '1') {
			lookAt(root, cam.transform.worldPositionVec(new THREE.Vector3()), 1);
		}
		const side = (params.get('reach') ?? undefined) as Hand | undefined;
		if (side) {
			const p = this.gameObject.transform.position;
			const ahead = new THREE.Vector3(0, 0, -0.45).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.gameObject.transform.yaw);
			reach(root, side, new THREE.Vector3(p.x, p.y + 1.1, p.z).add(ahead), 1);
		}
		const bow = this._props.find((h) => h.hand === 'left')?.prop;
		const pull = humanBone(root, 'rightHand');
		if (bow) {
			drawBow(bow, params.get('draw') === '1' && pull ? pull.getWorldPosition(new THREE.Vector3()) : undefined);
		}
	}
}

class Turn extends Component {
	public override update(dt:number):void {
		this.gameObject.transform.yaw += dt * 0.5;
	}
}

/** Turns the shoulder camera with the pointer. */
class Steer extends Component {
	public rig!:ShoulderCamera;

	public override update():void {
		this.rig.orbitYaw -= this.gameObject.world!.input.lookDeltaX * 0.0024;
	}
}

const gap = Number(params.get('gap') ?? 0.85);
// Yaw π turns a model toward the camera, which looks down −Z.
const figures = names.map((name, i) => {
	const go = new GameObject(name);
	go.transform.position.x = (i - (names.length - 1) / 2) * gap;
	go.transform.yaw = Math.PI + yaw;
	go.addComponent(MeshRenderer, { meshID: name });
	go.addComponent(Animator, { clip, speed: Number(params.get('rate') ?? 1) });
	go.addComponent(Pose);
	if (spin) {
		go.addComponent(Turn);
	}
	game.world.add(go);
	return go;
});

const width = names.length * gap;
if (params.get('ground') === '1') {
	const ground = new GameObject('ground');
	ground.addComponent(MeshRenderer, { meshID: 'plane', color: 0xcfc6b4 });
	game.world.add(ground);
}
const cam = new GameObject('camera');
cam.transform.position.y = Number(params.get('camY') ?? 0.9);
cam.transform.position.z = Number(params.get('camZ') ?? Math.max(6, width * 0.95));
if (params.get('shoulder') === '1') {
	const rig = cam.addComponent(ShoulderCamera, { targetID: figures[0]!.id, pivotHeight: 1.4 });
	cam.addComponent(Steer, { rig });
	game.renderer?.canvas.addEventListener('click', () => game.world.input.requestLock());
}
cam.addComponent(Camera, { fov: 21 });
game.world.add(cam);

game.start();
// For poking at from devtools or `shoot.mjs` EVAL.
Object.assign(window, { game, figures, toonClip });

let frames = 0;
function wait():void {
	if (figures.every((go) => go.getComponent(MeshRenderer)?.mesh) && !game.renderer?.heldForShaders && ++frames > waitFrames) {
		document.title = 'ready';
		return;
	}
	requestAnimationFrame(wait);
}
wait();
