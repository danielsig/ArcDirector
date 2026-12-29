/**
 * The host contract: what a game implements or hands ArcDirector. `index.ts` exports it with the rest of the library.
 */

// The world: one interface, with parts that unlock verbs (`geometry`, `routes`, `transfers`, `useItem`, `getDescription`).
export { Approach, Medium, RESERVED_TAGS, Tiling, TransferKind } from './world/world-types.js';
export { Formation, PlacePart, PersonaPart, Travel, Side, ThingLayer, Turn } from './world/worldbuilding-types.js';
export type { ApproachAsk, BoxShape, HostWorld, ItemOutcome, Outcome, Passage, Pose, RayHit, Shape, ShapePart, SphereShape, Transfer, Vec, WorldGeometry, WorldRoutes, WorldTransfers } from './world/world-types.js';
export type { Against, AskedPlace, BuildStep, CharacterKind, CharacterTemplate, Compass, CountFormation, Facing, FormationAsk, FormationSpec, GroundPlace, IsClear, LineFacts, WayFormation, Made, PlaceRow, Placement, Repel, RoomSpec, Settled, SpawnKind, Spot, SpotArea, Standing, StandingGround, ThingKind, Worldbuilding } from './world/worldbuilding-types.js';
export type { Dial } from './world/DialsFeature.js';
export type { ValueSpec, ValueType } from './world/value-spec.js';
export type { ItemState } from './world/item-state.js';
export { Axes } from './world/axes.js';
export { WORLD_VERB_PART, type WorldPart } from './world/world-verbs.js';
export { Deal } from './world/deal.js';

// What a character perceives, as the host hands it over.
export { Bearing, BearingMode } from './perception/perception-types.js';
export type { Sighting, SeenObject, Sight } from './perception/perception-types.js';
export type { Inventory, ItemRow, ItemWords } from './perception/carrying.js';
export type { HearingRange, Sound } from './perception/hearing.js';
export { MapForm, MapLabel } from './mind/map.js';
export type { DrawMap, Landmark, MapDrawing, MapOptions, MapView, ServerCanvas } from './mind/map.js';
export type { TalkSense } from './mind/talk.js';

// The watch language: the values a world's queries and the game's own functions (`addFunctions`) hand it, and the game's own watches (`addWatches`).
export type { ExprEntity, ExprVal, NativeFn } from './expr/index.js';
export type { GameWatch } from './director/director-types.js';

// Specs: who the characters are, and what they may do.
export type { CharacterSpec, CollectiveSpec, GamemasterSpec, ItemRequirement, Requirement, Routine, RunnerSpec, VerbRequirement } from './director/director-types.js';
export type { Goal, Kit, KitSource } from './character/character-types.js';
export type { LawSpec } from './arc/laws.js';
export type { RegionSpec } from './director/RegionsFeature.js';
export type { ArgSpec, VerbArgKind, VerbDef, VerbSpec } from './arc/stock-verbs.js';
export type { JsonValue } from './json.js';

// What the director tells the host, and asks of it.
export type { CommandOrder, DirectorLog, NameObserver, Order, SeenName, RunnerCall, RunnerClass, TellOrder, VerbHandler } from './director/director-types.js';
export { ArcFormat } from './mind/mind-types.js';
export type { Judging, MindEvent, Sense, ThoughtEvent, ToolSpec } from './mind/mind-types.js';
export type { NameTarget } from './character/NameBook.js';
export type { ArcResult, ArcStatus, Join } from './arc/arc-types.js';
export { showNamingText, type NameOf, type NamingText } from './character/text-with-ids.js';
export type { Crowd } from './world/mover.js';
export { ThoughtReason } from './think/queue.js';
export type { PromptStyle } from './mind/prompt.js';

// Inference: the seam every model server is reached through.
export type {
	ChatRequest, ChatResponse, InferenceProvider, JsonSchemaResponseFormat, ToolDef,
} from './inference/provider.js';
export type { PickChat, PickTurn, SystemOne } from './inference/system-one.js';
export type { PickAsk, PickCandidate, PickSorter } from './director/ArcDirector.js';

// Genre hosts.
export type { RTSHost } from './rts/rts-types.js';
export type { MOBAHost, RPGHost } from './genre/genre.js';
