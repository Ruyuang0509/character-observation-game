import type { Memory } from "@cog/contracts";

export interface MemorySelectionContext {
  readonly currentTick: number;
  readonly relevantIds: readonly string[];
}

export function memoryScore(memory: Memory, context: MemorySelectionContext): number {
  const elapsed = Math.max(0, context.currentTick - memory.created_tick);
  const recency = 0.995 ** elapsed;
  const importance = memory.importance / 10;
  const relevant = new Set(context.relevantIds);
  const overlap = memory.about_ids.filter((id) => relevant.has(id)).length;
  const relevance = memory.about_ids.length === 0 ? 0 : overlap / memory.about_ids.length;
  return recency + importance + 1.5 * relevance;
}

export function selectMemories(
  memories: readonly Memory[],
  context: MemorySelectionContext,
): Memory[] {
  return memories
    .map((memory) => ({ memory, score: memoryScore(memory, context) }))
    .sort((left, right) =>
      right.score - left.score ||
      right.memory.created_tick - left.memory.created_tick ||
      left.memory.memory_id.localeCompare(right.memory.memory_id))
    .slice(0, 12)
    .map(({ memory }) => memory);
}
