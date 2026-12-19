import type { GameObject } from '@arc-director/kindling';
import type { ArcDirector, ControlRow } from 'arc-director';
import type { GameHost } from '../../director/adapter';
import { findObject } from '../../director/names';
import { Fountain } from '../../kit/fountain/fountain';

/** The Forge's heat, which its smith keeps up. */
const FORGE:readonly ControlRow[] = [{ kind: 'slider', name: 'heat', min: 0, max: 10, start: 3 }];
/** The Fountain's valve: what it does is the game's, so its block is empty. */
const FOUNTAIN:readonly ControlRow[] = [{ kind: 'button', name: 'Valve', arc: [] }];

/** The town's controls: the Forge's heat, and the Fountain's valve, which shuts its water off and turns it on again. */
export function addTownControls(host:GameHost, director:ArcDirector<GameObject>):ArcDirector<GameObject> {
	director.withControls().getControls()!
		.addControls('Forge', FORGE)
		.addControls('Fountain', FOUNTAIN)
		.onOperated(({ thing, control }) => {
			const fountain = thing === 'Fountain' && control === 'Valve' ? findObject(host.world, thing)?.getComponent(Fountain) : undefined;
			if (fountain) {
				fountain.isRunning = !fountain.isRunning;
			}
		});
	return director;
}
