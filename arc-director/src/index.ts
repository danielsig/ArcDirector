// Every built-in shortcut (`withSight`, `getSight`, `addLMStudio`, …), on ArcDirector before a host calls one.
import './director/shortcuts.js';

export * from './host.js';

export type { JsonSchema } from './json.js';
export { pascalCase, sameWords, wordKey, wordsOf } from './text.js';
export { seeded, seedOf } from './random.js';

export type {
	ChatContent, ChatContentPart, ChatImagePart, ChatMessage, ChatRole, ChatTextPart, SpeakRequest, SpeechVoice, ToolCall, ToolChoice, TranscribeRequest, Transcript, VoicedLine,
} from './inference/provider.js';
export { chatContentText, DEFAULT_SAMPLING, RefusedRequestError, type LoadedAs, type Sampling } from './inference/provider.js';
export { SpeechEngine, type SpeechEngineConfig } from './inference/SpeechEngine.js';
export { showLoadingBar, type LoadingBarOptions } from './inference/loading-bar.js';
export { BROWSER_DECISION_MODELS, browserModelURL, BrowserProvider, DEFAULT_BROWSER_MODEL, Skaldic, SKALDIC_BROWSER_MODELS, inPageFetch, Wllama, type BrowserProviderOptions, type WllamaConfig } from './inference/browser.js';
export { fittingModel, gpuMemory, memoryOf, type GPUMemory } from './inference/device.js';
export { DownloadCanceled, ModelDownload, type DownloadObserver, type DownloadProgress, type DownloadSubscription } from './inference/download.js';
export { HttpProvider, loadConfigFits, type HttpProviderConfig, type HttpLoadConfig, type ModelSettings, type ReasoningEffort, serverRoot } from './inference/http.js';
export {
	type ApplyPromptTemplate, type PromptTemplateMessage,
} from './inference/assistant-reasoning.js';
export {
	PREFERRED_MODELS, MODEL_TIERS, asModelList, fetchModelCatalog, isEmbeddingModel, isLoadedModel, isReasoningModel,
	isVisionModel, reasoningOffMode, pickReasoningOption, modelGrade, isDecisionModel, isEncoderModel, findModel,
	pickSingleChatModel, modelIDsMatch, recommendedSampling, trainedOnArcDirector, type ModelInfo, type ModelModalities, type ModelTier,
	ReasoningOff, type ReasoningOption, REASONING_OPTIONS,
} from './inference/models.js';
export {
	lmStudioConfig, ollamaConfig, llamaCPPConfig, LM_STUDIO_URL, OLLAMA_URL, LLAMA_CPP_URL, Http, LMStudio, Ollama, LlamaCPP, type HttpConfig,
} from './inference/presets.js';

export type { Arc, CountMap, Step, StepArg } from './arc/arc-types.js';
export { arcSteps, firstStep, isArc } from './arc/arc-types.js';
export { ArcError, BlockedArcError } from './arc/arc-types.js';
export { Channel } from './arc/Channel.js';
export { VerbRegistry, STOCK_VERBS, STOCK_MOVE_VERBS, STOCK_ITEM_VERBS, STOCK_TRADE_VERBS, STOCK_HOLDER_VERBS, STOCK_MIND_VERBS, STOCK_ARC_VERBS, CHOOSE_VERB, GROUP_VERB, PASS_VERB, STOCK_VERB_DEFS, MIND_ONLY_VERBS, type StockVerb, type VerbArgMap, type VerbDef } from './arc/stock-verbs.js';
export type { ArgCheck, ArgConstraint, ArgPath } from './arc/constraints.js';
export { replySchema, verbHelp } from './arc/schema.js';
export { replyGrammar } from './arc/reply-grammar.js';
export { DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, MAX_ARC_DEPTH, validateArc } from './arc/validate.js';
export { parseArcText } from './arc/arc-parse.js';
export { formatArc, formatArcBlocks, formatStep } from './arc/arc-format.js';
export { arcFromJSON, arcJSONText, arcToJSON, parseArc } from './arc/wire.js';

export {
	FORGETFULNESS, MemoryPool, MemorySharing, MemoryStore, recallChance, FORGOTTEN, type MemoryCategory, type MemoryDraft, type MemoryHolding, type MemoryJSON, type MemoryRecord, type Meaning, type RestsOn,
} from './memory/store.js';

export type { SightOpts, SightClause, Grouper, GrouperCtx, SeenGroup } from './perception/perception-types.js';
export { Grouping, Relation } from './perception/perception-types.js';
export { defaultLandmarkTier, groundAndFigure } from './perception/ground.js';
export { bareName } from './perception/lod.js';
export { basicPluralize, crowdsOf, DETAILS, GROUPERS, RELATIONS, Wording, type Detail, type DetailWords } from './perception/stringifiers.js';
export { formatSight, bearingOf, sightingOf, DEFAULT_SIGHT, DEFAULT_SIGHT_RANGE, sightClarityAt, type SightField, type SightRange } from './perception/sight.js';
export { AUDIBLE, DEFAULT_HEARING, LOUD, loudnessFor, type SoundListener, type SoundSource } from './perception/hearing.js';
export { formatInventory, InventoryFeature, itemText, rowsOf } from './perception/carrying.js';

export type { ConversationTurn, FollowUpOptions, LookupRound, ProgramEnd, StepFailure } from './mind/mind-types.js';
export { GOAL_PINNED_THOUGHTS, SPAWN_VERB, TUNE_VERB, type Identity, type Watches } from './character/character-types.js';
export { Knows, KNOWS_ALL, NameBook, STRANGER, type Heard, type NameBookJSON, type Naming } from './character/NameBook.js';
export type { TextSegment } from './character/text-with-ids.js';
export { Persona, type PersonaJSON, type PersonaSpec } from './character/Persona.js';
export { ArcRunner, Meet, NO_KIT, type ArcRunnerJSON, type Holder, type ProgramMark, type ProgramState, type RunnerDeps, type RunnerOptions } from './character/arc-runner.js';
export { Character, type CharacterJSON, type CharacterOptions } from './character/Character.js';
export { Gamemaster, GAMEMASTER_PRECEDENCE, type GamemasterJSON, type GamemasterOptions } from './character/Gamemaster.js';
export { goTo, goToPoint, isByCharacter } from './director/calls.js';
export { GAMEMASTER_TOOLS, GAMEMASTER_VERBS, STOCK_GAMEMASTER_VERB_DEFS, type StockGamemasterVerb } from './character/gamemaster-verbs.js';
export { DEFAULT_MAX_OPTIONS_PER_PICK, type Choice, type ChoicePrompt, type CodeChoice } from './character/choice.js';
export { Mind, DEFAULT_TOOL_ROUNDS, type MindDeps, type MindJSON, type MindOwner, type MindSettings, type ThoughtCall } from './mind/mind.js';
export { type WordMap } from './mind/ids.js';
export {
	asWatches, type WatchOps,
} from './character/watch.js';
export {
	DEFAULT_MAP_RESOLUTION, DEFAULT_YOU_SYMBOL,
} from './mind/map.js';
export { type MapAsk, type MapLook, type MapSVGLook } from './mind/MapFeature.js';
export {
	crowdKnowledge, type KnowledgeEntry, type KnowledgeSource, type CrowdKnowledgeSpec,
} from './mind/knowledge.js';
export { type ArcPick, type LastChoice, type Picked, type Reaction } from './arc/run.js';
export { runArc } from './arc/arc-machine.js';
export { DEFAULT_MIN_CHOICES, MAX_CHOICES } from './arc/choose.js';
export { PICK_FUNCTION } from './expr/expr-types.js';
export { ChatSystemOne, Jev, JevSystemOne, ModelSystemOne, type DecidingModel, type JevConfig, type JevOpts, type PickChat, type PickTurn } from './inference/system-one.js';
export { DEFAULT_REASONING_INSTRUCTIONS, DEFAULT_VERB_INSTRUCTIONS, DEFAULT_COLLECTIVE_INSTRUCTIONS, showArc, type ReasoningInstructions } from './mind/prompt.js';
export {
	DEFAULT_TALK_CONFIG, EchoHandling, SAY_TONES, secondsToSay, SayTone, TalkInstructions, type TalkStyle, type SayResult, type SayTo, type SayToneDef, type SpeechUtterance, type TalkConfig, type Repeats, type Echoes,
} from './mind/talk.js';
export { Language, languageCode } from './mind/language.js';

export {
	evaluate, parse, dummyEntity, watchScore, ExprError, ScoldReason, DEFAULT_TRUE_SCORE, type Catalog, type EvalResult,
} from './expr/index.js';
export type { Stringifiers } from './perception/stringifiers.js';
export {
	PriorityMindQueue, SimpleMindQueue, type PriorityMindQueueOpts, type SimpleMindQueueOpts, type ThoughtRow,
	type MayThink, type MindQueue, type MindQueueOpts,
} from './think/queue.js';
export {
	Collective, STOCK_COLLECTIVE_VERBS, STOCK_COLLECTIVE_VERB_DEFS, STOCK_FORMATION_VERBS, shortTag, OwnMindFeature, type OwnMindCase, type OwnMindOptions, type CollectiveJSON,
	type CollectiveOptions, type StockCollectiveVerb, MessengersFeature, type CarriedOrder, type MessengerAsk, type MessengerEvent, type MessengersOptions,
} from './collective/index.js';
export { DEFAULT_MAX_LAWS, lawGroup, type Law } from './arc/laws.js';
export { ArcDirector, type DirectorJSON, type ChooseAsk, type ChooseOptions, type PickAsk, type PickCandidate, type PickSorter } from './director/ArcDirector.js';
export { Ticker } from './director/Ticker.js';
export { type Rejected } from './arc/compile.js';
export { Feature, type Change, type FeatureTick, type HeldReply, type PromptPart, type WatchKernels } from './director/Feature.js';
export { GoalsFeature, type GoalsOptions } from './character/GoalsFeature.js';
export { EmotesFeature, NO_EMOTE } from './character/EmotesFeature.js';
export {
	EmoteKind, EmotePart, type AloneEmote, type AtEmote, type EmoteArgs, type EmoteBase, type EmoteCall, type EmoteDef, type EmotesOptions, type SeenAlone, type SeenEither, type SeenTargeted, type ShownEmote,
	type TowardEmote, type WithEmote,
} from './character/emote-types.js';
export { FeelingFeature, feelLine, type FeelingCase, type FeelingsOptions } from './character/FeelingFeature.js';
export { AcquaintanceFeature, type AcquaintanceOptions } from './character/AcquaintanceFeature.js';
export { FEELINGS, Feeling, feelingsIn, type FeelingMap, type FeelingDef, type FeelingLevels, type Mood } from './character/feeling.js';
export { RegionsFeature, type RegionShape } from './director/RegionsFeature.js';
export { RequirementsFeature } from './director/RequirementsFeature.js';
export { ControlReach, ControlsFeature, CONTROL_VERB_DEFS, SECTION, STOCK_CONTROL_KINDS, type BlockFailed, type Control, type ControlAction, type ControlKind, type ControlPress, type ControlRow, type ControlsOptions, type ControlUse, type ControlView, type LayoutWriterOptions, type Operated, type Panel, type PanelView } from './world/ControlsFeature.js';
export { SCREEN, STOCK_SPOTS, type Layout, type Slot } from './world/control-layout.js';
export { Automaton, type AutomatonJSON } from './world/Automaton.js';
export { ThingValues, type ThingValuesJSON } from './world/ThingValues.js';
export { STOCK_VALUE_TYPES } from './world/value-spec.js';
export { VerbConstraintsFeature, type VerbConstraint, type VerbConstraints } from './director/VerbConstraintsFeature.js';
export { AsyncWatchesFeature, type AsyncWatchOptions } from './director/AsyncWatchesFeature.js';
export { SeemsFeature, type SeemsAsk, type SeemsOptions } from './mind/SeemsFeature.js';
export { DiceFeature, MAX_DICE, MAX_SIDES, parseDice, rollDice, type DiceOptions, type DiceTerm } from './mind/DiceFeature.js';
export { QuestsFeature, QUEST_VERB_DEFS, type QuestEvent, type QuestGivingUp, type QuestRecord, type QuestsJSON, type QuestsOptions, type ThreadTries } from './character/QuestsFeature.js';
export { storyProblems } from './character/story.js';
export { ThreadState, type Story, type StoryCharacter, type StoryGate, type StoryGoal, type StoryKit, type StoryOptions, type StoryProblem, type StoryRepeat, type StoryStart, type StoryStep, type StoryThread, type ThreadRules, type ThreadStanding } from './character/story-types.js';
export { WorldbuildingFeature, WORLDBUILDING_VERB_DEFS, type WorldbuildingJSON, type WorldbuildingOptions } from './world/WorldbuildingFeature.js';
export { alongPath } from './world/formation.js';
export { Ground, type GroundNames } from './world/points.js';
export { DialsFeature, type DialsJSON } from './world/DialsFeature.js';
export { ItemBehaviorsFeature, type ItemBehavior, type ItemEffect, type ItemKinds, type MadeItem } from './world/ItemBehaviorsFeature.js';
export { isSameState, REMAINING, type ItemValue } from './world/item-state.js';
export { RecipesFeature, type Making, type Recipe } from './world/RecipesFeature.js';
export { ReachabilityFeature, type ReachabilityOptions } from './world/ReachabilityFeature.js';
export { SimulationFeature, type SimCall, type SimMeasures, type SimStage, type SimTemplate, type SimulationOptions, type WorldSim } from './world/SimulationFeature.js';
export { MapHistory, type Changes, type MapHistoryJSON, type MapValues } from './world/MapHistory.js';
export { JudgeFeature, type CaseQuestion, type OpenFix } from './judge/JudgeFeature.js';
export { GUARD_OF_INVENTIONS, GuardFeature, INVENTION_GUARD, INVENTION_RULE, type GuardCase, type GuardOptions, type Invention, type InventionsOptions } from './judge/GuardFeature.js';
export { VERIFIED_VERBS, VerifierFeature, type VerifierOptions } from './judge/VerifierFeature.js';
export { ReviewerFeature, type ReviewerOptions } from './judge/ReviewerFeature.js';
export { GUARDED_VERBS, INVENTED_VERBS, type JudgeVerb } from './judge/judge-verbs.js';
export type { CriteriaVerdict, JudgeAlways, JudgeAsk, JudgeOptions, JudgeToolCalls, JudgeToolSpec } from './judge/judge-types.js';
export { ShownAnswer } from './mind/ShownAnswer.js';
export { SenseReading } from './mind/SenseReading.js';
export { sectionsOf, type PromptSections } from './director/prompt-sections.js';
export { SightFeature, type Look, type NoticeRule, type SightOptions } from './perception/SightFeature.js';
export { SIGHT_RELEVANCE, SightReason, type SightNear } from './perception/relevance.js';
export { HearingFeature, type HearingOptions } from './perception/HearingFeature.js';
export { RelaysFeature, type RelaySpec, type RelaysOptions } from './perception/RelaysFeature.js';
export { CueKind, cutRecording, searchRecording, transcriptOf, type Cue, type Recording } from './perception/recordings.js';
export { MapFeature } from './mind/MapFeature.js';
export { ScreenshotFeature, type ScreenshotAsk, type ScreenshotOptions, type ScreenshotView } from './mind/ScreenshotFeature.js';
export { SvgPerceptionFeature, type SvgPerception, type SvgPerceptionOptions } from './mind/SvgPerceptionFeature.js';
export { RTSFeature } from './rts/RTSFeature.js';
export { KnowledgeFeature, DEFAULT_MENTION_CAP, type KnowledgeOptions } from './mind/KnowledgeFeature.js';
export { SkillsFeature, type Skill } from './mind/SkillsFeature.js';
export { TalkFeature, type SpokenLabel, type TalkOptions } from './mind/TalkFeature.js';
export { DEFAULT_MAX_VOCABULARY, DEFAULT_MIN_SPEECH, DEFAULT_SILENCE, STTFeature, type SpokenLine, type STTOptions, type TranscriptionOptions } from './speech/STTFeature.js';
export { DEFAULT_MAX_PENDING, TTSFeature, type TTSOptions } from './speech/TTSFeature.js';
export { fromWav, secondsOf, toWav, type SpeechAudio } from './inference/speech-audio.js';
export { OffersFeature } from './world/OffersFeature.js';
export { WorldVerbsFeature, type WorldVerbsOptions } from './world/WorldVerbsFeature.js';
export { StealingFeature, STEAL_VERB_DEF, type StealingOptions } from './world/StealingFeature.js';
export { Verbs } from './director/Verbs.js';
export { Registry } from './director/Registry.js';
export { search, searchTool, type SearchCandidate, type SearchMove, type SearchResult, type SearchSpec } from './search/search.js';
export { RTS_COMMANDER_VERBS } from './rts/rts.js';
export { STOCK_CITY_VERBS, STOCK_ECONOMY_VERBS, STOCK_RTS_VERB_DEFS, STOCK_RTS_VERBS, STOCK_SIDE_VERBS, STOCK_UNIT_VERBS, type StockRTSVerb } from './rts/rts-verbs.js';
export type { KindSpec, Policy, WorkDone } from './rts/rts-types.js';
export { GenreFeature, STOCK_MOBA_VERB_DEFS, STOCK_RPG_VERB_DEFS } from './genre/genre.js';
export { ModelRegistry, type LiveModel } from './director/model-registry.js';
export { ModelRole } from './director/ModelRole.js';
export { DEFAULT_BATCH_WAIT, DEFAULT_MAX_PARALLEL, ModelProvider, type ModelSpec, type ProvidedModel, type ProviderConfig } from './director/ModelProvider.js';
export { ModelSlots, URGENT, type LeaseClaim, type ModelChat, type ModelLeases, type ModelRun } from './director/ModelSlots.js';
export { TokenRatio } from './inference/TokenRatio.js';
export { emptyInferClock } from './director/director-types.js';
export type {
	ArcRunnerOptions, ArcRunnerSpec, Condition, DirectorLog, Duration, InferClock, StockVerbArgs, StockVerbName, VerbArgs, VerbGate, AliasPart, VerbAlias,
} from './director/director-types.js';

export type { CrowdSettings, MoveOpts, ServingSpot } from './world/mover.js';
export { type Offer, type OfferMatch } from './world/offers.js';
export { awayGoal, findRoute, isOpen, pointGoal, type Blocked, type Route, type RouteGoal, type RouteWorld } from './world/route.js';
export { LandPlan } from './land/LandPlan.js';
export { Border, GroundFact, type BaseKind, type BorderKind, type BorderLine, type GridKind, type GroundFacts, type LandArea, type LandKind, type LandOptions, type LaidLine, type LandLot, type LandSample, type LandSite, type LandZone, type LineKind, type NaturalKind, type Neighbors, type ZoneSpec } from './land/land-types.js';
export type { LandSurveyOptions } from './land/LandSurvey.js';
export { fromMiddle, PLAN_GLYPHS, planBuilding, planKind, planShell, planShellRooms, roundWing, type BuildingKind, type BuildingPlan, type BuildingShell, type BuildingSpec, type ShellSpec, type Wing, type WingCells, type WingDoor, type WingSide } from './layout/building-plan.js';
export { Floor, furnish, MODES, type Companion, type Furnishing, type Group, type Mode, type Part, type Piece, type PiecePlacement, type PieceSpot, type Space } from './layout/furnish.js';
export type { Cell } from './layout/grid.js';
export { planRooms, type Room, type RoomDoor, type RoomPlan, type RoomsSpec } from './layout/room-plan.js';
