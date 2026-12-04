import type {
  CharacterState,
  Conversation,
  Position,
  Relationship,
  WorldState,
} from "@cog/contracts";

import { canonicalJson, EMPTY_EVENT_CHAIN_HASH, sha256, type CanonicalJsonValue } from "./hash.js";
import { SeededRng } from "./rng.js";
import type { CreateStateOptions, EngineState } from "./types.js";

export function cloneState(state: EngineState): EngineState {
  return JSON.parse(JSON.stringify(state)) as EngineState;
}

export function stateHash(world: WorldState): string {
  // The hash covers every WorldState field except its self-reference and run identity, so imported copies retain the same world-content hash.
  const { state_hash: _ignoredHash, run_id: _ignoredRunId, ...hashable } = world;
  return "sha256:" + sha256(canonicalJson(hashable as unknown as CanonicalJsonValue));
}

export function withStateHash(state: EngineState): EngineState {
  const hash = stateHash(state.world);
  return { ...state, world: { ...state.world, state_hash: hash } };
}

export function createEngineState(options: CreateStateOptions): EngineState {
  const rng = new SeededRng(options.seed);
  const relationships = options.worldConfig.initial_relationships.map((entry) => ({ ...entry })) as Relationship[];
  const objects = options.worldConfig.scene.objects.map((object) => ({
    object_id: object.object_id,
    entity_version: 1,
    occupied_by: [] as [],
    flags: {},
  }));
  const items = options.worldConfig.items.map((item) => ({
    item_id: item.item_id,
    entity_version: 1,
    holder: options.itemHolders[item.item_id] ?? { kind: "location" as const, id: options.worldConfig.scene.locations[0]?.location_id ?? "none" },
  }));
  const knowledge = options.profiles.flatMap((profile) => [
    ...profile.backstory_facts.map((fact) => ({
      character_id: profile.character_id,
      fact_id: fact.fact_id,
      via: "profile" as const,
      event_id: null,
    })),
    ...profile.secrets.map((fact) => ({
      character_id: profile.character_id,
      fact_id: fact.fact_id,
      via: "profile" as const,
      event_id: null,
    })),
  ]);
  const world: WorldState = {
    schema_version: "cog.v1",
    run_id: options.runId,
    state_version: 0,
    sim_tick: options.worldConfig.time.start_tick,
    last_event_seq: 0,
    rng_state: rng.serialize(),
    characters: options.characters,
    relationships,
    objects,
    items,
    conversations: [],
    threads: [],
    knowledge,
    environment: {
      weather: options.weather ?? "clear",
      flags: {},
      next_director_tick: options.worldConfig.time.start_tick + 120,
    },
    state_hash: "sha256:" + "00".repeat(32),
  };
  const factTexts = Object.fromEntries(options.profiles.flatMap((profile) => [
    ...profile.backstory_facts.map((fact) => [fact.fact_id, fact.text] as const),
    ...profile.secrets.map((fact) => [fact.fact_id, fact.text] as const),
  ]));
  const state: EngineState = {
    worldConfig: options.worldConfig,
    profiles: options.profiles,
    world,
    memories: [],
    events: [],
    pendingDecisions: [],
    eventChainHead: EMPTY_EVENT_CHAIN_HASH,
    runtime: {
      decisions: {},
      inFlight: {},
      items: Object.fromEntries(options.worldConfig.items.map((definition) => [
        definition.item_id,
        { definition, ownerId: options.itemOwners?.[definition.item_id] ?? null },
      ])),
      factTexts,
      // Absence means the character has never had a model decision and is
      // therefore outside the drama cooldown.
      lastModelDecisionTick: {},
      awaitingReply: {},
    },
  };
  return withStateHash(state);
}

export function characterById(state: EngineState, characterId: string): CharacterState | undefined {
  return state.world.characters.find((character) => character.character_id === characterId);
}

export function profileName(state: EngineState, characterId: string): string {
  return state.profiles.find((profile) => profile.character_id === characterId)?.name ?? characterId;
}

export function locationAt(state: EngineState, position: Position): string | undefined {
  return state.worldConfig.scene.locations.find((location) =>
    position.x >= location.bounds.x &&
    position.y >= location.bounds.y &&
    position.x < location.bounds.x + location.bounds.w &&
    position.y < location.bounds.y + location.bounds.h)?.location_id;
}

export function entityVersion(state: EngineState, entityId: string): number | undefined {
  const character = characterById(state, entityId);
  if (character !== undefined) return character.entity_version;
  const object = state.world.objects.find((entry) => entry.object_id === entityId);
  if (object !== undefined) return object.entity_version;
  const item = state.world.items.find((entry) => entry.item_id === entityId);
  if (item !== undefined) return item.entity_version;
  const conversation = state.world.conversations.find((entry) => entry.conversation_id === entityId);
  if (conversation !== undefined) return conversation.turn_count;
  return undefined;
}

export function computeReadSet(state: EngineState, entityIds: readonly string[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const entityId of [...new Set(entityIds)].sort()) {
    const version = entityVersion(state, entityId);
    if (version !== undefined) result[entityId] = version;
  }
  return result;
}

export function isReadSetStale(
  state: EngineState,
  readSet: Readonly<Record<string, number>>,
): boolean {
  return Object.entries(readSet).some(([entityId, expected]) =>
    entityVersion(state, entityId) !== expected);
}

export function reservedObjectIds(state: EngineState): string[] {
  return [...new Set(Object.values(state.runtime.inFlight).flatMap((action) =>
    action.reservedObjectIds))].sort();
}

export function manhattan(left: Position, right: Position): number {
  return Math.abs(left.x - right.x) + Math.abs(left.y - right.y);
}

export function relationshipFor(
  state: EngineState,
  fromId: string,
  toId: string,
): Relationship | undefined {
  return state.world.relationships.find((entry) => entry.from_id === fromId && entry.to_id === toId);
}

export function conversationFor(
  state: EngineState,
  conversationId: string | null,
): Conversation | undefined {
  if (conversationId === null) return undefined;
  return state.world.conversations.find((conversation) =>
    conversation.conversation_id === conversationId);
}
