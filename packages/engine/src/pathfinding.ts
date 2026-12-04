import type { Position } from "@cog/contracts";

export interface GridMap {
  readonly width: number;
  readonly height: number;
  readonly blocked: readonly Position[];
}

function key(position: Position): string {
  return position.x + "," + position.y;
}

function heuristic(left: Position, right: Position): number {
  return Math.abs(left.x - right.x) + Math.abs(left.y - right.y);
}

function comparePosition(left: Position, right: Position): number {
  return left.y - right.y || left.x - right.x;
}

export function findPath(grid: GridMap, start: Position, goal: Position): Position[] | null {
  const inBounds = (position: Position): boolean =>
    position.x >= 0 && position.y >= 0 && position.x < grid.width && position.y < grid.height;
  if (!inBounds(start) || !inBounds(goal)) return null;
  const blocked = new Set(grid.blocked.map(key));
  blocked.delete(key(start));
  if (blocked.has(key(goal))) return null;
  const startKey = key(start);
  const goalKey = key(goal);
  const open = new Map<string, Position>([[startKey, { ...start }]]);
  const cameFrom = new Map<string, string>();
  const positions = new Map<string, Position>([[startKey, { ...start }]]);
  const gScore = new Map<string, number>([[startKey, 0]]);
  while (open.size > 0) {
    const current = [...open.values()].sort((left, right) => {
      const leftG = gScore.get(key(left)) ?? Number.POSITIVE_INFINITY;
      const rightG = gScore.get(key(right)) ?? Number.POSITIVE_INFINITY;
      const leftH = heuristic(left, goal);
      const rightH = heuristic(right, goal);
      return leftG + leftH - (rightG + rightH) || leftH - rightH || comparePosition(left, right);
    })[0];
    if (current === undefined) break;
    const currentKey = key(current);
    if (currentKey === goalKey) {
      const path: Position[] = [{ ...current }];
      let cursor = currentKey;
      while (cameFrom.has(cursor)) {
        cursor = cameFrom.get(cursor) ?? startKey;
        const position = positions.get(cursor);
        if (position !== undefined) path.push({ ...position });
      }
      return path.reverse();
    }
    open.delete(currentKey);
    const neighbors = [
      { x: current.x, y: current.y - 1 },
      { x: current.x - 1, y: current.y },
      { x: current.x + 1, y: current.y },
      { x: current.x, y: current.y + 1 },
    ].filter((position) => inBounds(position) && !blocked.has(key(position)));
    for (const neighbor of neighbors) {
      const neighborKey = key(neighbor);
      const tentative = (gScore.get(currentKey) ?? Number.POSITIVE_INFINITY) + 1;
      if (tentative < (gScore.get(neighborKey) ?? Number.POSITIVE_INFINITY)) {
        cameFrom.set(neighborKey, currentKey);
        positions.set(neighborKey, neighbor);
        gScore.set(neighborKey, tentative);
        open.set(neighborKey, neighbor);
      }
    }
  }
  return null;
}

export function pathToRange(
  grid: GridMap,
  start: Position,
  target: Position,
  range: number,
): Position[] | null {
  const candidates: Position[] = [];
  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      if (Math.abs(x - target.x) + Math.abs(y - target.y) <= range) candidates.push({ x, y });
    }
  }
  const paths = candidates
    .map((goal) => findPath(grid, start, goal))
    .filter((path): path is Position[] => path !== null);
  paths.sort((left, right) =>
    left.length - right.length ||
    comparePosition(left[left.length - 1] ?? start, right[right.length - 1] ?? start));
  return paths[0] ?? null;
}
