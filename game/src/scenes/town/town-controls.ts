import type { GameObject } from '@arc-director/kindling';
import type { ArcDirector, Control } from 'arc-director';

/** The Forge's heat, which its smith keeps up. */
const FORGE:readonly Control[] = [{ kind: 'slider', name: 'heat', min: 0, max: 10, start: 3 }];
/** The Fountain's water, its own (`Fountain.running`), turned off and on again. */
const FOUNTAIN:readonly Control[] = [{ kind: 'toggle', name: 'running' }];

/** The town's controls: the Forge's heat, and the Fountain's toggle, which shuts its water off and turns it on again. */
export function addTownControls(director:ArcDirector<GameObject>):ArcDirector<GameObject> {
	director.withControls({ kinds: { toggle: { holds: 'switch', help: 'a toggle, on or off' } } }).getControls()!
		.addPanel({ on: 'Forge', rows: FORGE })
		.addPanel({ on: 'Fountain', rows: FOUNTAIN });
	return director;
}
