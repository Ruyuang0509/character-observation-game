export function pathIndexAtTick(
  pathLength: number,
  startedTick: number,
  endTick: number,
  displayTick: number,
  ticksPerTile?: number,
): number | null {
  if (!Number.isInteger(pathLength) || pathLength < 1) return null;
  const lastIndex = pathLength - 1;
  if (lastIndex === 0) return 0;
  const duration = endTick - startedTick;
  if (duration <= 0) return displayTick >= endTick ? lastIndex : 0;
  const elapsed = Math.max(0, Math.min(duration, displayTick - startedTick));
  if (ticksPerTile !== undefined && Number.isFinite(ticksPerTile) && ticksPerTile > 0) {
    return Math.min(lastIndex, Math.floor(elapsed / ticksPerTile));
  }
  return Math.min(lastIndex, Math.floor((elapsed * lastIndex) / duration));
}
