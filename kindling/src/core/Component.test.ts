import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { BoxCollider } from './BoxCollider.js';
import { Component } from './Component.js';
import { Game } from './Game.js';
import { GameObject, resetAllocID } from './GameObject.js';

class Probe extends Component {
	public static log:string[] = [];

	public override awake():void {
		Probe.log.push('awake');
	}

	public override onEnable():void {
		Probe.log.push('onEnable');
	}

	public override onDisable():void {
		Probe.log.push('onDisable');
	}

	public override start():void {
		Probe.log.push('start');
	}

	public override fixedUpdate(dt:number):void {
		Probe.log.push('fixed');
	}

	public override update(dt:number):void {
		Probe.log.push('update');
	}

	public override onDestroy():void {
		Probe.log.push('onDestroy');
	}
}

class Batch extends Component {
	public static log:string[] = [];

	public static update(dt:number, list:Batch[]):void {
		Batch.log.push(`static:${list.length}`);
	}

	public override update(dt:number):void {
		Batch.log.push('instance');
	}
}

describe('component loop', () => {
	beforeEach(() => {
		resetAllocID();
		Probe.log = [];
		Batch.log = [];
	});

	it('runs awake, onEnable, start, then update', () => {
		const game = new Game();
		const go = new GameObject('probe');
		go.addComponent(Probe);
		game.world.add(go);
		assert.deepEqual(Probe.log, ['awake', 'onEnable']);
		game.tick(0.01);
		assert.deepEqual(Probe.log, ['awake', 'onEnable', 'start', 'update']);
	});

	it('runs fixedUpdate before start on a full fixed step', () => {
		const game = new Game();
		const go = new GameObject('probe');
		go.addComponent(Probe);
		game.world.add(go);
		game.tick(game.world.fixedDeltaTime);
		assert.deepEqual(Probe.log, ['awake', 'onEnable', 'fixed', 'start', 'update']);
	});

	it('calls static update once, then instance update', () => {
		const game = new Game();
		const a = new GameObject('a');
		const b = new GameObject('b');
		a.addComponent(Batch);
		b.addComponent(Batch);
		game.world.add(a);
		game.world.add(b);
		game.tick(0.01);
		assert.deepEqual(Batch.log, ['static:2', 'instance', 'instance']);
	});

	it('skips update when enabled is false and fires onDisable / onEnable', () => {
		const game = new Game();
		const go = new GameObject('probe');
		const probe = go.addComponent(Probe);
		game.world.add(go);
		probe.enabled = false;
		game.tick(0.01);
		assert.ok(!Probe.log.includes('start'));
		assert.ok(!Probe.log.includes('update'));
		assert.ok(Probe.log.includes('onDisable'));
		probe.enabled = true;
		game.tick(0.01);
		assert.ok(Probe.log.includes('onEnable'));
		assert.ok(Probe.log.includes('start'));
		assert.ok(Probe.log.includes('update'));
	});

	it('forEachComponent skips disabled components', () => {
		const game = new Game();
		const on = new GameObject('on');
		const off = new GameObject('off');
		on.addComponent(Probe);
		off.addComponent(Probe).enabled = false;
		game.world.add(on);
		game.world.add(off);
		const seen:string[] = [];
		game.world.forEachComponent(Probe, (c, go) => seen.push(go.id));
		assert.deepEqual(seen, ['on']);
	});

	it('destroys at end of frame and removes from World', () => {
		const game = new Game();
		const parent = new GameObject('parent');
		const child = new GameObject('child');
		parent.addComponent(Probe);
		child.parent = parent;
		game.world.add(parent);
		assert.equal(game.world.objects.length, 2);
		game.destroy(parent);
		assert.ok(game.world.findByID('parent'));
		game.tick(0.01);
		assert.equal(game.world.findByID('parent'), undefined);
		assert.equal(game.world.findByID('child'), undefined);
		assert.equal(game.world.objects.length, 0);
		assert.ok(Probe.log.includes('onDestroy'));
	});

	it('remove unlinks a child and keeps its world position', () => {
		const game = new Game();
		const parent = new GameObject('parent');
		const child = new GameObject('child');
		parent.transform.position.x = 1;
		child.transform.position.x = 5;
		child.parent = parent;
		game.world.add(parent);
		game.world.remove(child);
		assert.equal(child.parent, undefined);
		assert.equal(parent.children.length, 0);
		assert.equal(game.world.findByID('child'), undefined);
		assert.ok(game.world.findByID('parent'));
		assert.ok(Math.abs(child.transform.position.x - 5) < 1e-5);
	});

	it('remove unregisters the whole tree at once without destroying it, and add brings it back', () => {
		const game = new Game();
		const parent = new GameObject('parent');
		const child = new GameObject('child');
		parent.addComponent(Probe);
		child.addComponent(BoxCollider);
		child.parent = parent;
		game.world.add(parent);
		game.world.remove(parent);
		assert.deepEqual([game.world.findByID('parent'), game.world.findByID('child'), child.world], [undefined, undefined, undefined]);
		assert.equal(child.parent, parent);
		assert.equal(game.world.blocker(undefined, 0, 0), undefined);
		game.tick(0.01);
		assert.ok(!Probe.log.includes('onDestroy'));
		game.world.add(parent);
		game.world.reindex();
		assert.ok(game.world.findByID('child'));
		assert.equal(game.world.blocker(undefined, 0, 0), child);
	});

	it('runs lateUpdate after update', () => {
		class Late extends Component {
			public log:string[] = [];
			public override update(dt:number):void {
				this.log.push('update');
			}
			public override lateUpdate(dt:number):void {
				this.log.push('late');
			}
		}
		const game = new Game();
		const go = new GameObject('late');
		const late = go.addComponent(Late);
		game.world.add(go);
		game.tick(0.01);
		assert.deepEqual(late.log, ['update', 'late']);
	});

	it('sorts update groups by static order', () => {
		const log:string[] = [];
		class High extends Component {
			public static override order = 20;
			public override update(dt:number):void {
				log.push('high');
			}
		}
		class Low extends Component {
			public static override order = 5;
			public override update(dt:number):void {
				log.push('low');
			}
		}
		const game = new Game();
		const a = new GameObject('a');
		a.addComponent(High);
		const b = new GameObject('b');
		b.addComponent(Low);
		game.world.add(a);
		game.world.add(b);
		game.tick(0.01);
		assert.deepEqual(log, ['low', 'high']);
	});

	it('sets init fields before awake', () => {
		class Seen extends Component {
			public label = '';
			public atAwake = '';
			public override awake():void {
				this.atAwake = this.label;
			}
		}
		const game = new Game();
		const go = new GameObject('seen');
		game.world.add(go);
		const seen = go.addComponent(Seen, { label: 'set' });
		assert.equal(seen.atAwake, 'set');
		const off = go.addComponent(Probe, { enabled: false });
		assert.equal(off.enabled, false);
		assert.deepEqual(Probe.log, ['awake']);
	});

	it('removeComponent drops one instance, firing onDisable then onDestroy', () => {
		const game = new Game();
		const go = new GameObject('probe');
		const a = go.addComponent(Probe);
		const b = go.addComponent(Probe);
		game.world.add(go);
		Probe.log = [];
		go.removeComponent(a);
		assert.deepEqual(Probe.log, ['onDisable', 'onDestroy']);
		assert.equal(go.getComponent(Probe), b);
	});

	it('removeComponent by class drops every match but never Transform', () => {
		const game = new Game();
		const go = new GameObject('probe');
		go.addComponent(Probe);
		go.addComponent(Probe);
		go.addComponent(Batch);
		game.world.add(go);
		go.removeComponent(Probe);
		assert.equal(go.getComponent(Probe), undefined);
		assert.ok(go.getComponent(Batch));
		go.removeComponent(Component);
		assert.deepEqual(go.components(), [go.transform]);
		assert.throws(() => go.removeComponent(go.transform));
	});

	it('skips update on a component removed earlier in the same frame', () => {
		class Remover extends Component {
			public static override order = -1;
			public override update(dt:number):void {
				this.gameObject.removeComponent(Probe);
			}
		}
		const game = new Game();
		const go = new GameObject('probe');
		go.addComponent(Remover);
		go.addComponent(Probe);
		game.world.add(go);
		game.tick(0.01);
		assert.ok(!Probe.log.includes('update'));
	});

	it('starts and updates a component added to an object in the world, and one on an object added later', () => {
		const game = new Game();
		const first = new GameObject('first');
		game.world.add(first);
		game.tick(0.005);
		first.addComponent(Probe);
		game.tick(0.005);
		assert.deepEqual(Probe.log, ['awake', 'onEnable', 'start', 'update']);
		const second = new GameObject('second');
		second.addComponent(Batch);
		game.world.add(second);
		game.tick(0.005);
		assert.deepEqual(Batch.log, ['static:1', 'instance']);
		game.world.remove(second);
		game.tick(0.005);
		assert.deepEqual(Batch.log, ['static:1', 'instance'], 'gone with its object');
	});

	it('starts a component its object\'s start adds, in the same frame', () => {
		class Adder extends Component {
			public override start():void {
				this.gameObject.addComponent(Probe);
			}
		}
		const game = new Game();
		const go = new GameObject('adder');
		go.addComponent(Adder);
		game.world.add(go);
		game.tick(0.01);
		assert.deepEqual(Probe.log, ['awake', 'onEnable', 'start', 'update']);
	});

	it('forEachComponent gives the components as they are now: one added since, none removed', () => {
		const game = new Game();
		const [a, b] = [new GameObject('a'), new GameObject('b')];
		a.addComponent(Probe);
		game.world.add(a);
		game.world.add(b);
		const seen = ():string[] => {
			const ids:string[] = [];
			game.world.forEachComponent(Probe, (c, go) => ids.push(go.id));
			return ids;
		};
		assert.deepEqual(seen(), ['a']);
		b.addComponent(Probe);
		assert.deepEqual(seen(), ['a', 'b']);
		a.removeComponent(Probe);
		assert.deepEqual(seen(), ['b']);
		game.world.remove(b);
		assert.deepEqual(seen(), []);
	});

	it('reindex finds an object in the tile it moved to, one that joined since, and none that left', () => {
		const game = new Game();
		game.world.terrain.tileSize = 1;
		const [a, b] = [new GameObject('a'), new GameObject('b')];
		game.world.add(a);
		game.world.reindex();
		const at = (tx:number, tz:number):string[] => game.world.objectsInTile(tx, tz).map((go) => go.id);
		assert.deepEqual([at(0, 0), at(3, 2)], [['a'], []]);
		a.transform.position.x = 3.5;
		a.transform.position.z = 2.5;
		game.world.add(b);
		game.world.reindex();
		assert.deepEqual([at(0, 0), at(3, 2)], [['b'], ['a']]);
		b.transform.position.x = 3.2;
		b.transform.position.z = 2.2;
		game.world.reindex();
		assert.deepEqual([at(0, 0), at(3, 2)], [[], ['a', 'b']]);
		game.world.remove(a);
		game.world.reindex();
		assert.deepEqual(at(3, 2), ['b']);
	});
});
