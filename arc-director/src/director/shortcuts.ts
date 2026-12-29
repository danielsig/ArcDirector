import { withAcquaintance, AcquaintanceFeature } from '../character/AcquaintanceFeature.js';
import { withEmotes, EmotesFeature } from '../character/EmotesFeature.js';
import { withFeelings, FeelingFeature } from '../character/FeelingFeature.js';
import { withGoals, GoalsFeature } from '../character/GoalsFeature.js';
import { withMessengers, MessengersFeature } from '../collective/MessengersFeature.js';
import { withOwnMind, OwnMindFeature } from '../collective/OwnMindFeature.js';
import { withMOBA, withRPG, GenreFeature } from '../genre/genre.js';
import { addWllama, getWllama } from '../inference/browser.js';
import { addFake, getFake } from '../inference/fake.js';
import { addSpeechEngine, getSpeechEngine } from '../inference/SpeechEngine.js';
import { addHttp, addLlamaCPP, addLMStudio, addOllama, getHttp, getLlamaCPP, getLMStudio, getOllama } from '../inference/presets.js';
import { addJev, getJev } from '../inference/system-one.js';
import { withKnowledge, KnowledgeFeature } from '../mind/KnowledgeFeature.js';
import { withSkills, SkillsFeature } from '../mind/SkillsFeature.js';
import { withMap, MapFeature } from '../mind/MapFeature.js';
import { withScreenshot, ScreenshotFeature } from '../mind/ScreenshotFeature.js';
import { withSvgPerception, SvgPerceptionFeature } from '../mind/SvgPerceptionFeature.js';
import { withTalk, TalkFeature } from '../mind/TalkFeature.js';
import { withSTT, STTFeature } from '../speech/STTFeature.js';
import { withTTS, TTSFeature } from '../speech/TTSFeature.js';
import { InventoryFeature } from '../perception/carrying.js';
import { withHearing, HearingFeature } from '../perception/HearingFeature.js';
import { addRelays, withRelays, RelaysFeature } from '../perception/RelaysFeature.js';
import { withSight, SightFeature } from '../perception/SightFeature.js';
import { withRTS, RTSFeature } from '../rts/RTSFeature.js';
import { withSimpleMindQueue, withPriorityMindQueue } from '../think/queue.js';
import { withStealing, StealingFeature } from '../world/StealingFeature.js';
import { withWorldVerbs, WorldVerbsFeature } from '../world/WorldVerbsFeature.js';
import { ArcDirector } from './ArcDirector.js';
import { featureGetter } from './Feature.js';
import { addRegions, RegionsFeature } from './RegionsFeature.js';
import { withRequirements, RequirementsFeature } from './RequirementsFeature.js';
import { withVerbConstraints, VerbConstraintsFeature } from './VerbConstraintsFeature.js';
import { withAsyncWatches, AsyncWatchesFeature } from './AsyncWatchesFeature.js';
import { withSeems, SeemsFeature } from '../mind/SeemsFeature.js';
import { withDice, DiceFeature } from '../mind/DiceFeature.js';
import { withQuests, QuestsFeature } from '../character/QuestsFeature.js';
import { withWorldbuilding, WorldbuildingFeature } from '../world/WorldbuildingFeature.js';
import { withDials, DialsFeature } from '../world/DialsFeature.js';
import { withItemBehaviors, ItemBehaviorsFeature } from '../world/ItemBehaviorsFeature.js';
import { withRecipes, RecipesFeature } from '../world/RecipesFeature.js';
import { withControls, ControlsFeature } from '../world/ControlsFeature.js';
import { withReachability, ReachabilityFeature } from '../world/ReachabilityFeature.js';
import { withSimulation, SimulationFeature } from '../world/SimulationFeature.js';
import { addGuard, GuardFeature, withInventions } from '../judge/GuardFeature.js';
import { addVerifier, VerifierFeature } from '../judge/VerifierFeature.js';
import { addReviewer, ReviewerFeature } from '../judge/ReviewerFeature.js';

/**
 * The one place the built-in features', queues' and providers' shortcuts go onto `ArcDirector`: each `with*` / `add*`
 * is written and declared beside its feature, queue or provider, a feature's `get*` is declared there and built here,
 * and `index.ts` imports this once the class exists, so a host has them whatever it imports first.
 */
Object.assign(ArcDirector.prototype, {
	withGoals,
	getGoals: featureGetter(GoalsFeature),
	withOwnMind,
	getOwnMind: featureGetter(OwnMindFeature),
	withMessengers,
	getMessengers: featureGetter(MessengersFeature),
	withWorldVerbs,
	getWorldVerbs: featureGetter(WorldVerbsFeature),
	withStealing,
	getStealing: featureGetter(StealingFeature),
	addRegions,
	getRegions: featureGetter(RegionsFeature),
	withRequirements,
	getRequirements: featureGetter(RequirementsFeature),
	withVerbConstraints,
	getVerbConstraints: featureGetter(VerbConstraintsFeature),
	addGuard,
	getGuards: featureGetter(GuardFeature),
	withInventions,
	addVerifier,
	getVerifiers: featureGetter(VerifierFeature),
	addReviewer,
	getReviewers: featureGetter(ReviewerFeature),
	withReachability,
	getReachability: featureGetter(ReachabilityFeature),
	withSimulation,
	getSimulation: featureGetter(SimulationFeature),
	withAsyncWatches,
	getAsyncWatches: featureGetter(AsyncWatchesFeature),
	withSeems,
	getSeems: featureGetter(SeemsFeature),
	withDice,
	getDice: featureGetter(DiceFeature),
	withQuests,
	getQuests: featureGetter(QuestsFeature),
	withWorldbuilding,
	getWorldbuilding: featureGetter(WorldbuildingFeature),
	withDials,
	getDials: featureGetter(DialsFeature),
	withItemBehaviors,
	getItemBehaviors: featureGetter(ItemBehaviorsFeature),
	withRecipes,
	getRecipes: featureGetter(RecipesFeature),
	withControls,
	getControls: featureGetter(ControlsFeature),
	withSight,
	getSight: featureGetter(SightFeature),
	getInventory: featureGetter(InventoryFeature),
	withHearing,
	getHearing: featureGetter(HearingFeature),
	withTalk,
	getTalk: featureGetter(TalkFeature),
	addRelays,
	withRelays,
	getRelays: featureGetter(RelaysFeature),
	withSTT,
	getSTT: featureGetter(STTFeature),
	withTTS,
	getTTS: featureGetter(TTSFeature),
	withEmotes,
	getEmotes: featureGetter(EmotesFeature),
	withFeelings,
	getFeelings: featureGetter(FeelingFeature),
	withAcquaintance,
	getAcquaintance: featureGetter(AcquaintanceFeature),
	withMap,
	getMap: featureGetter(MapFeature),
	withScreenshot,
	getScreenshot: featureGetter(ScreenshotFeature),
	withSvgPerception,
	getSvgPerception: featureGetter(SvgPerceptionFeature),
	withKnowledge,
	getKnowledge: featureGetter(KnowledgeFeature),
	withSkills,
	getSkills: featureGetter(SkillsFeature),
	withRTS,
	getRTS: featureGetter(RTSFeature),
	withRPG,
	withMOBA,
	getGenre: featureGetter(GenreFeature),
	withPriorityMindQueue,
	withSimpleMindQueue,
	addLMStudio,
	getLMStudio,
	addOllama,
	getOllama,
	addLlamaCPP,
	getLlamaCPP,
	addHttp,
	getHttp,
	addWllama,
	getWllama,
	addJev,
	getJev,
	addFake,
	getFake,
	addSpeechEngine,
	getSpeechEngine,
} satisfies Partial<ArcDirector>);
