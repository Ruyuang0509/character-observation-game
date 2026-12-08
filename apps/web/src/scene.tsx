import { Application, extend, useApplication, useTick } from "@pixi/react";
import {
  Container,
  Graphics,
  Text,
  type Graphics as GraphicsType,
  type Ticker,
} from "pixi.js";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import type {
  CharacterProfile,
  CommittedEvent,
  Position,
  WorldConfig,
} from "@cog/contracts";

import {
  SceneAmbientLineTimeline,
  type VisibleSceneAmbientLine,
} from "./ambient-lines.js";
import type { DisplayProjection } from "./player.js";
import {
  applySceneTickerState,
  SCENE_DYNAMIC_GRAPHICS_LIMIT,
  STATIC_CACHE_TEXTURE_COUNT,
  characterPoseForAnimation,
  characterPoseMotion,
  compensatedCharacterOutlineColor,
  SceneFocusController,
  characterTileOffsets,
  deriveActiveSceneAnimations,
  deriveSceneFocusTarget,
  focusTransitionDurationMs,
  loadSceneArtForWorld,
  reduceLifeTraces,
  resolveSceneBubblePlacements,
  resolveSceneLightingRenderTargets,
  resolveSceneFloorPixelColor,
  rgbMultiplierTint,
  sceneBubblePosition,
  sceneCharacterClothingColor,
  sceneDynamicGraphicsCount,
  sceneAnimationRenderPosition,
  sceneCharacterStagePosition,
  sceneEventReferenceAttributes,
  sceneLocationAt,
  sceneNameTagColors,
  resolveSceneLighting,
  type ActiveSceneAnimation,
  type CharacterActionLayer,
  type LifeTraceNotice,
  type ResolvedLifeTrace,
  type SceneArtV1,
  type SceneBubblePlacement,
  type SceneFocusTarget,
  type ScenePosition,
} from "./scene-art.js";

extend({ Container, Graphics, Text });

const CHARACTER_HAIR = 0x252b30;
const CHARACTER_SKIN = 0xd6bda7;
const SCENE_WOOD = 0x6d5949;
const SCENE_WOOD_DARK = 0x493a2e;
const SCENE_METAL = 0xc8d0cf;
const SCENE_FABRIC = 0x5e6f6d;
const SCENE_PLANT = 0x78966e;

export interface SceneUtterance {
  readonly eventId: string;
  readonly actorId: string;
  readonly text: string;
}

interface SceneProps {
  readonly worldConfig: WorldConfig;
  readonly profiles: readonly CharacterProfile[];
  readonly projection: DisplayProjection;
  readonly eventPrefix: readonly CommittedEvent[];
  readonly paused: boolean;
  readonly focusEvent?: CommittedEvent;
  readonly utterances?: readonly SceneUtterance[];
  readonly ambientEvents?: readonly CommittedEvent[];
}

const NO_AMBIENT_EVENTS: readonly CommittedEvent[] = [];

function sameFocus(
  left: SceneFocusTarget | undefined,
  right: SceneFocusTarget | undefined,
): boolean {
  return left?.locationId === right?.locationId
    && left?.actorId === right?.actorId
    && left?.markerPosition?.x === right?.markerPosition?.x
    && left?.markerPosition?.y === right?.markerPosition?.y;
}

function hexNumber(value: string): number {
  return Number.parseInt(value.slice(1), 16);
}

function mixWithBlack(value: string, blackAmount: number): number {
  const raw = hexNumber(value);
  const multiplier = 1 - blackAmount;
  const red = Math.round(((raw >> 16) & 0xff) * multiplier);
  const green = Math.round(((raw >> 8) & 0xff) * multiplier);
  const blue = Math.round((raw & 0xff) * multiplier);
  return (red << 16) | (green << 8) | blue;
}

function luminance(value: string): number {
  const raw = hexNumber(value);
  const channel = (shift: number): number => {
    const sample = ((raw >> shift) & 0xff) / 255;
    return sample <= 0.04045 ? sample / 12.92 : ((sample + 0.055) / 1.055) ** 2.4;
  };
  return channel(16) * 0.2126 + channel(8) * 0.7152 + channel(0) * 0.0722;
}

function sceneX(art: SceneArtV1, x: number): number {
  return art.grid.outer_wall_margin_px + x * art.grid.tile_size_reference_px;
}

function sceneY(art: SceneArtV1, y: number): number {
  return art.grid.outer_wall_margin_px + y * art.grid.tile_size_reference_px;
}

function floorForLocation(art: SceneArtV1, locationId: string | undefined): string {
  return art.floors.find((floor) => floor.location_id === locationId)?.base_color
    ?? art.walls.shadow_color;
}

function floorAt(
  art: SceneArtV1,
  worldConfig: WorldConfig,
  position: ScenePosition,
): string {
  return floorForLocation(art, sceneLocationAt(worldConfig, position)?.location_id);
}

function fillRect(
  graphics: GraphicsType,
  color: number,
  x: number,
  y: number,
  width: number,
  height: number,
  alpha = 1,
): void {
  graphics.setFillStyle({ color, alpha });
  graphics.rect(x, y, width, height);
  graphics.fill();
}

function strokeRect(
  graphics: GraphicsType,
  color: number,
  width: number,
  x: number,
  y: number,
  rectWidth: number,
  rectHeight: number,
  alpha = 1,
): void {
  graphics.setStrokeStyle({ color, width, alpha });
  graphics.rect(x, y, rectWidth, rectHeight);
  graphics.stroke();
}

function drawFloorLayer(
  graphics: GraphicsType,
  art: SceneArtV1,
  worldConfig: WorldConfig,
): void {
  graphics.clear();
  const tile = art.grid.tile_size_reference_px;
  const stageWidth = art.grid.width * tile + art.grid.outer_wall_margin_px * 2;
  const stageHeight = art.grid.height * tile + art.grid.outer_wall_margin_px * 2;
  fillRect(graphics, hexNumber(art.palette.surface_deep), 0, 0, stageWidth, stageHeight);
  for (const location of worldConfig.scene.locations) {
    const floor = art.floors.find((entry) => entry.location_id === location.location_id);
    if (floor === undefined) continue;
    const x = sceneX(art, location.bounds.x);
    const y = sceneY(art, location.bounds.y);
    const width = location.bounds.w * tile;
    const height = location.bounds.h * tile;
    fillRect(graphics, hexNumber(floor.base_color), x, y, width, height);
    graphics.setStrokeStyle({ color: hexNumber(floor.line_color), width: 1, alpha: 0.34 });
    if (floor.material.includes("wood") || floor.material.includes("rug")) {
      for (let line = floor.pattern_scale_px; line < height; line += floor.pattern_scale_px) {
        graphics.moveTo(x, y + line);
        graphics.lineTo(x + width, y + line);
      }
    } else {
      for (let line = floor.pattern_scale_px; line < width; line += floor.pattern_scale_px) {
        graphics.moveTo(x + line, y);
        graphics.lineTo(x + line, y + height);
      }
      for (let line = floor.pattern_scale_px; line < height; line += floor.pattern_scale_px) {
        graphics.moveTo(x, y + line);
        graphics.lineTo(x + width, y + line);
      }
    }
    graphics.stroke();
    if (floor.material === "paint_speckled_cork") {
      graphics.setFillStyle({ color: hexNumber(art.palette.xiaoqing), alpha: 0.34 });
      for (let index = 0; index < 8; index += 1) {
        graphics.circle(x + 8 + (index * 17) % Math.max(18, width - 12),
          y + 10 + (index * 23) % Math.max(18, height - 12), 1.5);
      }
      graphics.fill();
    }
  }
}

function drawDoor(
  graphics: GraphicsType,
  art: SceneArtV1,
  worldConfig: WorldConfig,
  door: SceneArtV1["doors"][number],
): void {
  const tile = art.grid.tile_size_reference_px;
  const x = sceneX(art, door.tile.x);
  const y = sceneY(art, door.tile.y);
  const adjacent = door.orientation === "north_south"
    ? [{ x: door.tile.x, y: door.tile.y - 1 }, { x: door.tile.x, y: door.tile.y + 1 }]
    : [{ x: door.tile.x - 1, y: door.tile.y }, { x: door.tile.x + 1, y: door.tile.y }];
  const floorColors = adjacent.map((position) => floorAt(art, worldConfig, position));
  const darker = floorColors.sort((left, right) => luminance(left) - luminance(right))[0]
    ?? art.walls.shadow_color;
  fillRect(graphics, hexNumber(darker), x, y, tile, tile);
  const threshold = tile * art.door_render.threshold_strip_ratio;
  const lineColor = mixWithBlack(darker, 0.45);
  if (door.orientation === "north_south") {
    fillRect(graphics, lineColor, x, y + (tile - threshold) / 2, tile, threshold, 0.72);
    graphics.setStrokeStyle({ color: lineColor, width: 1.5, alpha: 0.9 });
    graphics.moveTo(x + 2, y + tile / 2);
    graphics.lineTo(x + 2, y + tile - 2);
    graphics.stroke();
    graphics.setStrokeStyle({ color: lineColor, width: 1, alpha: 0.58 });
    graphics.moveTo(x + 2, y + tile / 2);
    graphics.arc(x + 2, y + tile / 2, tile / 2 - 2, 0, Math.PI / 2);
    graphics.stroke();
  } else {
    fillRect(graphics, lineColor, x + (tile - threshold) / 2, y, threshold, tile, 0.72);
    graphics.setStrokeStyle({ color: lineColor, width: 1.5, alpha: 0.9 });
    graphics.moveTo(x + tile / 2, y + 2);
    graphics.lineTo(x + tile - 2, y + 2);
    graphics.stroke();
    graphics.setStrokeStyle({ color: lineColor, width: 1, alpha: 0.58 });
    graphics.moveTo(x + tile / 2, y + 2);
    graphics.arc(x + tile / 2, y + 2, tile / 2 - 2, Math.PI / 2, Math.PI);
    graphics.stroke();
  }
}

function drawWallLayer(
  graphics: GraphicsType,
  art: SceneArtV1,
  worldConfig: WorldConfig,
): void {
  graphics.clear();
  const tile = art.grid.tile_size_reference_px;
  const wallKeys = new Set(art.walls.interior_tiles.map((position) =>
    String(position.x) + "," + String(position.y)));
  for (const wall of art.walls.interior_tiles) {
    const x = sceneX(art, wall.x);
    const y = sceneY(art, wall.y);
    const horizontalNeighbours = Number(wallKeys.has(String(wall.x - 1) + "," + String(wall.y)))
      + Number(wallKeys.has(String(wall.x + 1) + "," + String(wall.y)));
    const verticalNeighbours = Number(wallKeys.has(String(wall.x) + "," + String(wall.y - 1)))
      + Number(wallKeys.has(String(wall.x) + "," + String(wall.y + 1)));
    const horizontal = horizontalNeighbours >= verticalNeighbours;
    const slab = tile * art.walls.interior_render.slab_thickness_ratio;
    const remainder = (tile - slab) / 2;
    if (horizontal) {
      const north = floorAt(art, worldConfig, { x: wall.x, y: wall.y - 1 });
      const south = floorAt(art, worldConfig, { x: wall.x, y: wall.y + 1 });
      fillRect(graphics, mixWithBlack(north, 0.48), x, y, tile, remainder);
      fillRect(graphics, mixWithBlack(south, 0.48), x, y + remainder + slab, tile, remainder);
      fillRect(graphics, hexNumber(art.walls.fill_color), x, y + remainder, tile, slab);
      strokeRect(graphics, hexNumber(art.walls.edge_color), 1, x, y + remainder, tile, slab);
    } else {
      const west = floorAt(art, worldConfig, { x: wall.x - 1, y: wall.y });
      const east = floorAt(art, worldConfig, { x: wall.x + 1, y: wall.y });
      fillRect(graphics, mixWithBlack(west, 0.48), x, y, remainder, tile);
      fillRect(graphics, mixWithBlack(east, 0.48), x + remainder + slab, y, remainder, tile);
      fillRect(graphics, hexNumber(art.walls.fill_color), x + remainder, y, slab, tile);
      strokeRect(graphics, hexNumber(art.walls.edge_color), 1, x + remainder, y, slab, tile);
    }
  }
  for (const door of art.doors) drawDoor(graphics, art, worldConfig, door);
  const gridX = art.grid.outer_wall_margin_px;
  const gridY = art.grid.outer_wall_margin_px;
  const gridWidth = art.grid.width * tile;
  const gridHeight = art.grid.height * tile;
  const margin = art.grid.outer_wall_margin_px;
  const wallColor = hexNumber(art.walls.fill_color);
  const frontDoor = art.doors.find((door) => door.style === "front_door");
  for (const outer of art.walls.outer) {
    if (outer.side === "north") {
      fillRect(graphics, wallColor, gridX + outer.start * tile, 0,
        (outer.end - outer.start) * tile, margin);
    } else if (outer.side === "east") {
      fillRect(graphics, wallColor, gridX + gridWidth, gridY + outer.start * tile,
        margin, (outer.end - outer.start) * tile);
    } else if (outer.side === "west") {
      fillRect(graphics, wallColor, 0, gridY + outer.start * tile,
        margin, (outer.end - outer.start) * tile);
    } else {
      const start = outer.start;
      const end = outer.end;
      if (frontDoor === undefined || frontDoor.tile.x < start || frontDoor.tile.x >= end) {
        fillRect(graphics, wallColor, gridX + start * tile, gridY + gridHeight,
          (end - start) * tile, margin);
      } else {
        fillRect(graphics, wallColor, gridX + start * tile, gridY + gridHeight,
          (frontDoor.tile.x - start) * tile, margin);
        fillRect(graphics, wallColor, gridX + (frontDoor.tile.x + 1) * tile,
          gridY + gridHeight, (end - frontDoor.tile.x - 1) * tile, margin);
      }
    }
  }
}

function drawObject(
  graphics: GraphicsType,
  art: SceneArtV1,
  objectArt: SceneArtV1["object_art"][number],
): void {
  const tile = art.grid.tile_size_reference_px;
  const anchor = objectArt.footprint_tiles.at(-1) ?? { x: 0, y: 0 };
  const minX = Math.min(...objectArt.footprint_tiles.map((point) => point.x));
  const minY = Math.min(...objectArt.footprint_tiles.map((point) => point.y));
  const maxX = Math.max(...objectArt.footprint_tiles.map((point) => point.x));
  const maxY = Math.max(...objectArt.footprint_tiles.map((point) => point.y));
  const x = sceneX(art, minX);
  const y = sceneY(art, minY);
  const width = (maxX - minX + 1) * tile;
  const height = (maxY - minY + 1) * tile;
  const key = objectArt.visual_key;
  const ownerColor = key.includes("rose") || key.includes("drawing")
    ? hexNumber(art.palette.xiaoqing)
    : key.includes("blue") || key.includes("monitor")
      ? hexNumber(art.palette.azhe)
      : key.includes("green") || key.includes("papers")
        ? hexNumber(art.palette.wenwen)
        : SCENE_FABRIC;
  if (key.startsWith("bed_")) {
    graphics.setFillStyle({ color: ownerColor });
    graphics.roundRect(x + 4, y + 3, width - 8, height - 6, 3);
    graphics.fill();
    graphics.setFillStyle({ color: hexNumber(art.palette.ink), alpha: 0.82 });
    graphics.roundRect(x + 7, y + 6, width - 14, tile * 0.42, 4);
    graphics.fill();
    strokeRect(graphics, SCENE_WOOD_DARK, 2, x + 4, y + 3, width - 8, height - 6);
    return;
  }
  if (key.startsWith("desk_")) {
    fillRect(graphics, SCENE_WOOD, x + 3, y + 8, tile - 6, tile - 13);
    strokeRect(graphics, SCENE_WOOD_DARK, 2, x + 3, y + 8, tile - 6, tile - 13);
    if (key === "desk_monitor") {
      fillRect(graphics, hexNumber(art.palette.surface_deep), x + 9, y + 10, tile - 18, 10);
    } else {
      fillRect(graphics, hexNumber(art.palette.ink), x + 8, y + 11, tile - 16, 12, 0.82);
    }
    return;
  }
  if (key === "bath_sink_round") {
    graphics.setFillStyle({ color: SCENE_METAL });
    graphics.ellipse(sceneX(art, anchor.x) + tile / 2, sceneY(art, anchor.y) + tile / 2,
      tile * 0.36, tile * 0.29);
    graphics.fill();
    graphics.setStrokeStyle({ color: hexNumber(art.palette.border), width: 2 });
    graphics.stroke();
    return;
  }
  if (key === "entry_bench") {
    fillRect(graphics, SCENE_WOOD, x + 4, y + 9, tile - 8, tile * 0.45);
    strokeRect(graphics, SCENE_WOOD_DARK, 2, x + 4, y + 9, tile - 8, tile * 0.45);
    return;
  }
  if (key === "fridge_note") {
    fillRect(graphics, SCENE_METAL, x + 4, y + 2, tile - 8, tile - 4);
    strokeRect(graphics, hexNumber(art.palette.surface_deep), 2, x + 4, y + 2, tile - 8, tile - 4);
    fillRect(graphics, hexNumber(art.palette.warning), x + 9, y + 8, 9, 7);
    return;
  }
  if (key === "gas_stove_two_burner") {
    fillRect(graphics, SCENE_METAL, x + 3, y + 5, tile - 6, tile - 8);
    graphics.setFillStyle({ color: hexNumber(art.palette.surface_deep) });
    graphics.circle(x + 12, y + 16, 5);
    graphics.circle(x + 24, y + 16, 5);
    graphics.fill();
    return;
  }
  if (key === "dining_table_square") {
    graphics.setFillStyle({ color: SCENE_WOOD });
    graphics.roundRect(x + 3, y + 3, tile - 6, tile - 6, 3);
    graphics.fill();
    strokeRect(graphics, SCENE_WOOD_DARK, 2, x + 3, y + 3, tile - 6, tile - 6);
    return;
  }
  if (key.startsWith("sofa_")) {
    graphics.setFillStyle({ color: SCENE_FABRIC });
    graphics.roundRect(x - 9, y + 5, tile + 18, tile - 10, 5);
    graphics.fill();
    strokeRect(graphics, hexNumber(art.palette.surface_deep), 2, x - 9, y + 5, tile + 18, tile - 10);
    return;
  }
  if (key.startsWith("tv_")) {
    fillRect(graphics, hexNumber(art.palette.surface_deep), x + 1, y + 8, tile - 2, 19);
    strokeRect(graphics, hexNumber(art.palette.border), 2, x + 1, y + 8, tile - 2, 19);
    return;
  }
  if (key === "rain_window_south") {
    const from = art.window.tile_span.from;
    const to = art.window.tile_span.to;
    const windowX = sceneX(art, from.x);
    const windowY = sceneY(art, from.y) - 5;
    const windowWidth = (to.x - from.x + 1) * tile;
    fillRect(graphics, hexNumber(art.palette.surface_deep), windowX, windowY, windowWidth, 10);
    graphics.setStrokeStyle({ color: hexNumber(art.window.frame_color), width: 2 });
    for (let pane = 0; pane <= to.x - from.x + 1; pane += 1) {
      graphics.moveTo(windowX + pane * tile, windowY);
      graphics.lineTo(windowX + pane * tile, windowY + 10);
    }
    graphics.stroke();
  }
}

function drawFurnitureLayer(
  graphics: GraphicsType,
  art: SceneArtV1,
): void {
  graphics.clear();
  for (const objectArt of art.object_art) drawObject(graphics, art, objectArt);
  drawDecorEntries(graphics, art, "furniture");
}

function drawDecorEntries(
  graphics: GraphicsType,
  art: SceneArtV1,
  layer: SceneArtV1["decor"][number]["layer"],
): void {
  const scale = art.grid.tile_size_reference_px / art.grid.tile_size_reference_px;
  for (const decor of art.decor.filter((entry) => entry.layer === layer)) {
    const x = sceneX(art, decor.tile.x) + decor.offset_px.x * scale;
    const y = sceneY(art, decor.tile.y) + decor.offset_px.y * scale;
    const width = decor.size_px.w * scale;
    const height = decor.size_px.h * scale;
    const kind = decor.kind;
    if (kind.includes("plant")) {
      graphics.setStrokeStyle({ color: SCENE_PLANT, width: 3 });
      graphics.moveTo(x + width / 2, y + height);
      graphics.lineTo(x + width * 0.25, y + height * 0.25);
      graphics.moveTo(x + width / 2, y + height);
      graphics.lineTo(x + width * 0.78, y + height * 0.18);
      graphics.stroke();
    } else if (kind.includes("cable")) {
      graphics.setStrokeStyle({ color: hexNumber(art.palette.surface_deep), width: 2 });
      graphics.moveTo(x, y);
      graphics.bezierCurveTo(x + width, y, x, y + height, x + width, y + height);
      graphics.stroke();
    } else if (kind.includes("rug") || kind === "bath_mat" || kind === "blanket") {
      graphics.setFillStyle({
        color: kind === "bath_mat" ? hexNumber(art.palette.info) : SCENE_FABRIC,
        alpha: 0.58,
      });
      graphics.roundRect(x, y, width, height, 3);
      graphics.fill();
    } else if (kind === "towel") {
      fillRect(graphics, hexNumber(art.palette.ink), x, y, width, height, 0.82);
      strokeRect(graphics, hexNumber(art.palette.border), 1, x, y, width, height);
    } else if (kind.includes("photo") || kind.includes("paper") || kind === "drawing") {
      fillRect(graphics, hexNumber(art.palette.ink), x, y, width, height, 0.82);
      strokeRect(graphics, SCENE_WOOD_DARK, 1, x, y, width, height);
    } else if (kind === "umbrella_rack" || kind === "laundry_basket") {
      strokeRect(graphics, SCENE_WOOD_DARK, 2, x, y, width, height);
    } else if (kind.includes("table") || kind.includes("console")) {
      fillRect(graphics, SCENE_WOOD, x, y, width, height);
      strokeRect(graphics, SCENE_WOOD_DARK, 2, x, y, width, height);
    } else if (kind === "shoes") {
      graphics.setStrokeStyle({ color: hexNumber(art.palette.surface_deep), width: 4 });
      graphics.moveTo(x, y + height * 0.35);
      graphics.lineTo(x + width * 0.42, y + height * 0.55);
      graphics.moveTo(x + width * 0.55, y + height * 0.7);
      graphics.lineTo(x + width, y + height * 0.42);
      graphics.stroke();
    } else {
      fillRect(graphics, SCENE_WOOD_DARK, x, y, width, height, 0.74);
    }
  }
}

function drawDecorLayer(graphics: GraphicsType, art: SceneArtV1): void {
  graphics.clear();
  drawDecorEntries(graphics, art, "decor");
}

function drawLifeTraceVisual(
  graphics: GraphicsType,
  art: SceneArtV1,
  trace: SceneArtV1["traces"][number],
  resolved: ResolvedLifeTrace,
  projection: DisplayProjection,
): void {
  if (["off", "hidden", "none", "clear_glass"].includes(resolved.visual)) return;
  const tile = art.grid.tile_size_reference_px;
  let x = sceneX(art, trace.tile.x) + trace.offset_px.x;
  let y = sceneY(art, trace.tile.y) + trace.offset_px.y;
  const info = hexNumber(art.palette.info);
  const warning = hexNumber(art.palette.warning);
  const paper = hexNumber(art.palette.ink);
  const source = trace.source;
  if (source.kind === "item_holder") {
    const holder = projection.items.find((item) =>
      item.item_id === source.item_id)?.holder;
    if (holder?.kind === "character") {
      const position = projection.renderedPositions[holder.id];
      if (position !== undefined) {
        x = sceneX(art, position.x + 0.5);
        y = sceneY(art, position.y + 0.5);
      }
    } else if (holder?.kind === "object") {
      const objectArt = art.object_art.find((object) => object.object_id === holder.id);
      const anchor = objectArt?.footprint_tiles.at(-1);
      if (anchor !== undefined) {
        x = sceneX(art, anchor.x + 0.5);
        y = sceneY(art, anchor.y + 0.5);
      }
    }
  }
  if (resolved.visual === "warm_on") {
    graphics.setFillStyle({ color: warning, alpha: 0.74 });
    graphics.circle(x, y, 6);
    graphics.fill();
    return;
  }
  if (resolved.visual === "info_blue_on") {
    fillRect(graphics, info, x - 9, y - 5, 18, 10, 0.72);
    return;
  }
  if (resolved.visual === "stacked" || resolved.visual === "open_with_page_motion") {
    fillRect(graphics, paper, x - 9, y - 4, 18, 8, 0.86);
    if (resolved.visual === "open_with_page_motion") {
      graphics.setStrokeStyle({ color: SCENE_WOOD_DARK, width: 1.5 });
      graphics.moveTo(x, y - 4);
      graphics.lineTo(x + 7, y - 8);
      graphics.stroke();
    }
    return;
  }
  if (resolved.visual === "wet_in_rack" || resolved.visual === "on_character"
    || resolved.visual === "on_object") {
    graphics.setStrokeStyle({ color: info, width: 3 });
    graphics.moveTo(x, y + 10);
    graphics.lineTo(x, y - 7);
    graphics.arc(x, y - 7, 8, Math.PI, Math.PI * 2);
    graphics.stroke();
    return;
  }
  if (resolved.visual.includes("fridge") || resolved.visual === "on_table"
    || resolved.visual === "on_location") {
    graphics.setFillStyle({ color: warning });
    graphics.roundRect(x - 5, y - 4, 10, 8, 2);
    graphics.fill();
    return;
  }
  if (resolved.visual === "three_cold_puddles") {
    graphics.setFillStyle({ color: info, alpha: 0.34 });
    graphics.ellipse(x, y, 13, 4);
    graphics.ellipse(x + 14, y + 8, 9, 3);
    graphics.ellipse(x - 9, y + 12, 7, 2.5);
    graphics.fill();
    return;
  }
  if (resolved.visual === "genkan_to_kitchen") {
    graphics.setFillStyle({ color: info, alpha: 0.46 });
    for (let index = 0; index < 8; index += 1) {
      graphics.ellipse(x + index * tile * 0.68, y - index * 2.5, 2.5, 5);
    }
    graphics.fill();
    return;
  }
  if (resolved.visual === "static_info_blue_streaks") {
    const from = art.window.tile_span.from;
    const to = art.window.tile_span.to;
    const startX = sceneX(art, from.x);
    const windowY = sceneY(art, from.y) - 9;
    graphics.setStrokeStyle({ color: info, width: 2, alpha: 0.82 });
    for (let index = 0; index < (to.x - from.x + 1) * 2; index += 1) {
      const streakX = startX + 8 + index * tile / 2;
      graphics.moveTo(streakX, windowY);
      graphics.lineTo(streakX - 4, windowY + 9);
    }
    graphics.stroke();
    return;
  }
  if (resolved.visual.startsWith("info_blue_") || resolved.visual.startsWith("surface_deep_")
    || resolved.visual.startsWith("warning_")) {
    const from = art.window.tile_span.from;
    const to = art.window.tile_span.to;
    const tone = resolved.visual.startsWith("warning_")
      ? warning
      : resolved.visual.startsWith("info_blue_")
        ? info
        : hexNumber(art.palette.surface_deep);
    fillRect(graphics, tone, sceneX(art, from.x), sceneY(art, from.y) - 8,
      (to.x - from.x + 1) * tile, 8, 0.78);
    return;
  }
  const dishCount = resolved.visual === "one_bowl"
    ? 1
    : resolved.visual === "bowl_and_plate"
      ? 2
      : resolved.visual === "three_piece_stack"
        ? 3
        : 0;
  for (let index = 0; index < dishCount; index += 1) {
    graphics.setFillStyle({ color: paper, alpha: 0.9 });
    graphics.ellipse(x + index * 7, y - index * 4, 7, 3);
    graphics.fill();
    graphics.setStrokeStyle({ color: SCENE_WOOD_DARK, width: 1 });
    graphics.stroke();
  }
}

function LifeTraceLayer({
  art,
  projection,
  resolved,
}: {
  readonly art: SceneArtV1;
  readonly projection: DisplayProjection;
  readonly resolved: readonly ResolvedLifeTrace[];
}): React.JSX.Element {
  const draw = useCallback((graphics: GraphicsType) => {
    graphics.clear();
    drawDecorEntries(graphics, art, "life_traces");
    const byId = new Map(resolved.map((trace) => [trace.trace_id, trace]));
    for (const trace of art.traces) {
      const state = byId.get(trace.trace_id);
      if (state !== undefined) drawLifeTraceVisual(graphics, art, trace, state, projection);
    }
  }, [art, projection, resolved]);
  return <pixiGraphics draw={draw} label="life_traces" />;
}

function drawWindowGeometry(graphics: GraphicsType, art: SceneArtV1): void {
  graphics.clear();
  const tile = art.grid.tile_size_reference_px;
  const windowFrom = art.window.tile_span.from;
  const windowTo = art.window.tile_span.to;
  fillRect(
    graphics,
    0xffffff,
    sceneX(art, windowFrom.x),
    sceneY(art, windowFrom.y) - 10,
    (windowTo.x - windowFrom.x + 1) * tile,
    10,
  );
}

function drawAmbientGeometry(graphics: GraphicsType, art: SceneArtV1): void {
  graphics.clear();
  const tile = art.grid.tile_size_reference_px;
  fillRect(
    graphics,
    0xffffff,
    art.grid.outer_wall_margin_px,
    art.grid.outer_wall_margin_px,
    art.grid.width * tile,
    art.grid.height * tile,
  );
}

function drawDaylightGeometry(graphics: GraphicsType, art: SceneArtV1): void {
  graphics.clear();
  graphics.setFillStyle({ color: 0xffffff });
  const south = sceneY(art, art.grid.height);
  graphics.poly([
    sceneX(art, 12.5), south,
    sceneX(art, 15), south,
    sceneX(art, 13.8), sceneY(art, 8),
    sceneX(art, 13), sceneY(art, 8),
  ]);
  graphics.poly([
    sceneX(art, 16), south,
    sceneX(art, 19.5), south,
    sceneX(art, 18.2), sceneY(art, 8),
    sceneX(art, 17), sceneY(art, 8),
  ]);
  graphics.fill();
}

function drawLampGeometry(
  graphics: GraphicsType,
  art: SceneArtV1,
  lamp: SceneArtV1["lamps"][number],
): void {
  graphics.clear();
  const centerX = sceneX(art, lamp.center_tile.x) + lamp.offset_px.x;
  const centerY = sceneY(art, lamp.center_tile.y) + lamp.offset_px.y;
  graphics.setFillStyle({ color: 0xffffff });
  graphics.ellipse(centerX, centerY, lamp.radius_px.x, lamp.radius_px.y);
  graphics.fill();
  graphics.tint = hexNumber(lamp.color);
}

function tileInsideLocation(
  location: WorldConfig["scene"]["locations"][number],
  tile: ScenePosition,
): boolean {
  return tile.x >= location.bounds.x
    && tile.y >= location.bounds.y
    && tile.x < location.bounds.x + location.bounds.w
    && tile.y < location.bounds.y + location.bounds.h;
}

function drawRoomMultiplierGeometry(
  graphics: GraphicsType,
  art: SceneArtV1,
  worldConfig: WorldConfig,
  location: WorldConfig["scene"]["locations"][number],
): void {
  graphics.clear();
  const tile = art.grid.tile_size_reference_px;
  fillRect(
    graphics,
    0xffffff,
    sceneX(art, location.bounds.x),
    sceneY(art, location.bounds.y),
    location.bounds.w * tile,
    location.bounds.h * tile,
  );
  for (const door of art.doors) {
    if (!door.connects.includes(location.location_id) || tileInsideLocation(location, door.tile)) {
      continue;
    }
    const x = sceneX(art, door.tile.x);
    const y = sceneY(art, door.tile.y);
    if (door.orientation === "north_south") {
      const locationIsNorth = location.bounds.y + location.bounds.h <= door.tile.y;
      fillRect(graphics, 0xffffff, x, y + (locationIsNorth ? 0 : tile / 2), tile, tile / 2);
    } else {
      const locationIsWest = location.bounds.x + location.bounds.w <= door.tile.x;
      fillRect(graphics, 0xffffff, x + (locationIsWest ? 0 : tile / 2), y, tile / 2, tile);
    }
  }
  graphics.blendMode = "multiply";
}

function FixedLampGraphic({
  art,
  lamp,
  register,
}: {
  readonly art: SceneArtV1;
  readonly lamp: SceneArtV1["lamps"][number];
  readonly register: (graphics: GraphicsType | null) => void;
}): React.JSX.Element {
  const draw = useCallback((graphics: GraphicsType) => {
    drawLampGeometry(graphics, art, lamp);
  }, [art, lamp]);
  return (
    <pixiGraphics
      ref={register}
      label={lamp.lamp_id}
      draw={draw}
    />
  );
}

function FixedRoomMultiplierGraphic({
  art,
  worldConfig,
  location,
  register,
}: {
  readonly art: SceneArtV1;
  readonly worldConfig: WorldConfig;
  readonly location: WorldConfig["scene"]["locations"][number];
  readonly register: (graphics: GraphicsType | null) => void;
}): React.JSX.Element {
  const draw = useCallback((graphics: GraphicsType) => {
    drawRoomMultiplierGeometry(graphics, art, worldConfig, location);
  }, [art, location, worldConfig]);
  return (
    <pixiGraphics
      ref={register}
      label={"room_multiplier:" + location.location_id}
      draw={draw}
    />
  );
}

function sameNumberRecord(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): boolean {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every((key) => left[key] === right[key]);
}

function LightingLayer({
  art,
  worldConfig,
  projection,
  focus,
  paused,
  reducedMotion,
}: {
  readonly art: SceneArtV1;
  readonly worldConfig: WorldConfig;
  readonly projection: DisplayProjection;
  readonly focus: SceneFocusTarget | undefined;
  readonly paused: boolean;
  readonly reducedMotion: boolean;
}): React.JSX.Element {
  const targets = useMemo(
    () => resolveSceneLightingRenderTargets(
      art,
      worldConfig,
      projection,
      focus?.locationId,
    ),
    [art, focus?.locationId, projection, worldConfig],
  );
  const lighting = targets.lighting;
  const lampRefs = useRef(new Map<string, GraphicsType>());
  const roomRefs = useRef(new Map<string, GraphicsType>());
  const roomMultipliers = useRef<Record<string, number>>({ ...targets.roomMultipliers });
  const lampAlphas = useRef<Record<string, number>>({ ...targets.lampAlphas });
  const transition = useRef<{
    roomFrom: Record<string, number>;
    roomTo: Record<string, number>;
    lampFrom: Record<string, number>;
    lampTo: Record<string, number>;
    elapsed: number;
    duration: number;
  } | null>(null);
  const drawWindow = useCallback((graphics: GraphicsType) => {
    drawWindowGeometry(graphics, art);
  }, [art]);
  const drawAmbient = useCallback((graphics: GraphicsType) => {
    drawAmbientGeometry(graphics, art);
  }, [art]);
  const drawDaylight = useCallback((graphics: GraphicsType) => {
    drawDaylightGeometry(graphics, art);
  }, [art]);
  const applyTweenValues = useCallback(() => {
    for (const [locationId, multiplier] of Object.entries(roomMultipliers.current)) {
      const room = roomRefs.current.get(locationId);
      if (room !== undefined) room.tint = rgbMultiplierTint(multiplier);
    }
    for (const [lampId, alpha] of Object.entries(lampAlphas.current)) {
      const lamp = lampRefs.current.get(lampId);
      if (lamp !== undefined) lamp.alpha = alpha;
    }
  }, []);

  useEffect(() => {
    const roomTo = { ...targets.roomMultipliers };
    const lampTo = { ...targets.lampAlphas };
    const activeTarget = transition.current;
    const mustFinishImmediately = activeTarget !== null && (paused || reducedMotion);
    if (!mustFinishImmediately
        && sameNumberRecord(activeTarget?.roomTo ?? roomMultipliers.current, roomTo)
        && sameNumberRecord(activeTarget?.lampTo ?? lampAlphas.current, lampTo)) {
      applyTweenValues();
      return;
    }
    const duration = paused ? 0 : focusTransitionDurationMs(art, reducedMotion);
    transition.current = {
      roomFrom: { ...roomMultipliers.current },
      roomTo,
      lampFrom: { ...lampAlphas.current },
      lampTo,
      elapsed: 0,
      duration,
    };
    if (duration === 0) {
      roomMultipliers.current = roomTo;
      lampAlphas.current = lampTo;
      transition.current = null;
    }
    applyTweenValues();
  }, [
    applyTweenValues,
    art,
    paused,
    reducedMotion,
    targets,
  ]);

  useTick({
    isEnabled: !paused,
    callback: (ticker: Ticker) => {
      const active = transition.current;
      if (active === null) return;
      active.elapsed = Math.min(active.duration, active.elapsed + ticker.deltaMS);
      const progress = active.duration === 0 ? 1 : active.elapsed / active.duration;
      for (const [locationId, target] of Object.entries(active.roomTo)) {
        const start = active.roomFrom[locationId] ?? 1;
        roomMultipliers.current[locationId] = start + (target - start) * progress;
      }
      for (const [lampId, target] of Object.entries(active.lampTo)) {
        const start = active.lampFrom[lampId] ?? 0;
        lampAlphas.current[lampId] = start + (target - start) * progress;
      }
      applyTweenValues();
      if (progress >= 1) transition.current = null;
    },
  });
  return (
    <pixiContainer label="lamp_pools_dim_overlay">
      <pixiGraphics
        label="window_light"
        draw={drawWindow}
        tint={hexNumber(lighting.window_color)}
        alpha={lighting.window_opacity}
      />
      <pixiGraphics
        label="ambient_tint"
        draw={drawAmbient}
        tint={hexNumber(lighting.ambient_tint)}
        alpha={lighting.ambient_opacity}
      />
      <pixiGraphics
        label="daylight_wash"
        draw={drawDaylight}
        tint={hexNumber(art.palette.ink)}
        alpha={lighting.band === "day" ? art.window.daylight_wash.opacity : 0}
      />
      {art.lamps.map((lamp) => (
        <FixedLampGraphic
          key={lamp.lamp_id}
          art={art}
          lamp={lamp}
          register={(graphics) => {
            if (graphics === null) lampRefs.current.delete(lamp.lamp_id);
            else {
              lampRefs.current.set(lamp.lamp_id, graphics);
              graphics.alpha = lampAlphas.current[lamp.lamp_id] ?? 0;
            }
          }}
        />
      ))}
      {worldConfig.scene.locations.map((location) => (
        <FixedRoomMultiplierGraphic
          key={location.location_id}
          art={art}
          worldConfig={worldConfig}
          location={location}
          register={(graphics) => {
            if (graphics === null) roomRefs.current.delete(location.location_id);
            else {
              roomRefs.current.set(location.location_id, graphics);
              graphics.tint = rgbMultiplierTint(
                roomMultipliers.current[location.location_id] ?? 1,
              );
            }
          }}
        />
      ))}
    </pixiContainer>
  );
}

function StaticLayers({
  art,
  worldConfig,
}: {
  readonly art: SceneArtV1;
  readonly worldConfig: WorldConfig;
}): React.JSX.Element {
  const containerRef = useRef<Container | null>(null);
  const drawFloor = useCallback((graphics: GraphicsType) => {
    drawFloorLayer(graphics, art, worldConfig);
  }, [art, worldConfig]);
  const drawWalls = useCallback((graphics: GraphicsType) => {
    drawWallLayer(graphics, art, worldConfig);
  }, [art, worldConfig]);
  const drawFurniture = useCallback((graphics: GraphicsType) => {
    drawFurnitureLayer(graphics, art);
  }, [art]);
  const drawDecor = useCallback((graphics: GraphicsType) => {
    drawDecorLayer(graphics, art);
  }, [art]);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    container.cacheAsTexture({ resolution: 1, antialias: true });
    container.updateCacheTexture();
    return () => {
      container.cacheAsTexture(false);
    };
  }, [art.content_version, art.scene_id]);

  return (
    <pixiContainer ref={containerRef} label="static_scene_cache">
      <pixiGraphics draw={drawFloor} label="floor" />
      <pixiGraphics draw={drawWalls} label="wall_shadow" />
      <pixiGraphics draw={drawFurniture} label="furniture" />
      <pixiGraphics draw={drawDecor} label="decor" />
      {worldConfig.scene.locations.map((location) => (
        <pixiText
          key={location.location_id}
          text={location.name}
          x={sceneX(art, location.bounds.x) + 5}
          y={sceneY(art, location.bounds.y) + location.bounds.h * art.grid.tile_size_reference_px - 17}
          style={{
            fill: hexNumber(art.palette.ink),
            fontFamily: "system-ui, sans-serif",
            fontSize: 11,
            fontWeight: "600",
          }}
          alpha={0.72}
        />
      ))}
    </pixiContainer>
  );
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent): void => {
      setReduced(event.matches);
    };
    setReduced(media.matches);
    media.addEventListener("change", onChange);
    return () => {
      media.removeEventListener("change", onChange);
    };
  }, []);
  return reduced;
}

function drawCharacterSilhouette(
  graphics: GraphicsType,
  art: SceneArtV1,
  id: string,
  layer: "fill" | "outline",
  animationKey: ActiveSceneAnimation["key"],
): void {
  graphics.clear();
  const clothes = hexNumber(sceneCharacterClothingColor(art, id));
  const outline = layer === "outline";
  if (!outline && animationKey !== "sleep") {
    graphics.setFillStyle({ color: hexNumber(art.palette.surface_deep), alpha: 0.7 });
    graphics.ellipse(0, 13, id === "chr_azhe" ? 18 : 16, 5);
    graphics.fill();
  }

  if (id === "chr_xiaoqing") {
    const body = [-16, -2, -11, -8, 11, -8, 16, -2, 13, 14, 2, 14, -1, 17, -13, 13];
    const hair = [-13, -17, -11, -27, -2, -31, 8, -28, 11, -19, 5, -23,
      -1, -17, -7, -24, -13, -17, -17, -13, -15, -22];
    if (outline) {
      graphics.setStrokeStyle({ color: 0xffffff, width: 4 });
      graphics.poly(body);
      graphics.stroke();
      graphics.circle(0, -16, 9);
      graphics.stroke();
      graphics.poly(hair);
      graphics.stroke();
    } else {
      graphics.setFillStyle({ color: clothes });
      graphics.poly(body);
      graphics.fill();
      graphics.setFillStyle({ color: CHARACTER_SKIN });
      graphics.circle(0, -16, 9);
      graphics.fill();
      graphics.setFillStyle({ color: CHARACTER_HAIR });
      graphics.poly(hair);
      graphics.fill();
    }
    return;
  }

  if (id === "chr_azhe") {
    const body = [-18, -7, -11, -10, 11, -10, 18, -7, 15, 16, 4, 16,
      2, 2, -2, 2, -4, 16, -15, 16];
    if (outline) {
      graphics.setStrokeStyle({ color: 0xffffff, width: 4 });
      graphics.poly(body);
      graphics.stroke();
      graphics.circle(0, -17, 9);
      graphics.stroke();
      strokeRect(graphics, 0xffffff, 4, -11, -29, 22, 10);
    } else {
      graphics.setFillStyle({ color: clothes });
      graphics.poly(body);
      graphics.fill();
      graphics.setFillStyle({ color: CHARACTER_SKIN });
      graphics.circle(0, -17, 9);
      graphics.fill();
      fillRect(graphics, CHARACTER_HAIR, -11, -29, 22, 10);
    }
    return;
  }

  const body = [-13, -8, 12, -8, 16, 16, -16, 16];
  const hair = [-11, -18, -9, -28, 0, -32, 10, -27, 11, -15, 5, -23,
    -2, -17, -8, -24];
  if (outline) {
    graphics.setStrokeStyle({ color: 0xffffff, width: 4 });
    graphics.poly(body);
    graphics.stroke();
    graphics.circle(0, -17, 9);
    graphics.stroke();
    graphics.poly(hair);
    graphics.stroke();
    graphics.setStrokeStyle({ color: 0xffffff, width: 12 });
    graphics.moveTo(8, -24);
    graphics.bezierCurveTo(20, -19, 22, -5, 18, 3);
    graphics.stroke();
  } else {
    graphics.setFillStyle({ color: clothes });
    graphics.poly(body);
    graphics.fill();
    graphics.setFillStyle({ color: CHARACTER_SKIN });
    graphics.circle(0, -17, 9);
    graphics.fill();
    graphics.setFillStyle({ color: CHARACTER_HAIR });
    graphics.poly(hair);
    graphics.fill();
    graphics.setStrokeStyle({ color: CHARACTER_HAIR, width: 8 });
    graphics.moveTo(8, -24);
    graphics.bezierCurveTo(20, -19, 22, -5, 18, 3);
    graphics.stroke();
  }
}

function drawCharacterProp(
  graphics: GraphicsType,
  art: SceneArtV1,
  objectId: string | undefined,
): void {
  if (objectId === "obj_desk_xiaoqing") {
    graphics.setStrokeStyle({ color: hexNumber(art.palette.xiaoqing), width: 3 });
    graphics.moveTo(-7, 0);
    graphics.lineTo(7, -5);
    graphics.stroke();
  } else if (objectId === "obj_desk_azhe") {
    fillRect(graphics, hexNumber(art.palette.info), -8, -4, 16, 7, 0.84);
    graphics.setStrokeStyle({ color: 0xffffff, width: 1 });
    for (let key = -5; key <= 5; key += 5) {
      graphics.moveTo(key, -4);
      graphics.lineTo(key, 3);
    }
    graphics.stroke();
  } else if (objectId === "obj_desk_wenwen") {
    graphics.setFillStyle({ color: hexNumber(art.palette.ink), alpha: 0.9 });
    graphics.poly([-8, -5, 0, -3, 8, -6, 8, 4, 0, 2, -8, 4]);
    graphics.fill();
    graphics.setStrokeStyle({ color: SCENE_WOOD_DARK, width: 1 });
    graphics.moveTo(0, -3);
    graphics.lineTo(0, 2);
    graphics.stroke();
  }
}

function drawCharacterAction(
  graphics: GraphicsType,
  layer: CharacterActionLayer,
): void {
  graphics.clear();
  if (layer === "none") return;
  graphics.setStrokeStyle({ color: 0xffffff, width: 5 });
  if (layer === "sleeping") {
    graphics.moveTo(-15, 2);
    graphics.lineTo(15, 2);
  } else if (layer === "stride") {
    graphics.moveTo(-5, 8);
    graphics.lineTo(-11, 18);
    graphics.moveTo(5, 8);
    graphics.lineTo(11, 18);
  } else if (layer === "seated") {
    graphics.moveTo(-7, 8);
    graphics.lineTo(-14, 14);
    graphics.lineTo(-5, 16);
    graphics.moveTo(7, 8);
    graphics.lineTo(14, 14);
    graphics.lineTo(5, 16);
  } else if (layer === "reach") {
    graphics.moveTo(9, -5);
    graphics.lineTo(20, -12);
  } else if (layer === "talk_hand") {
    graphics.moveTo(10, -4);
    graphics.lineTo(17, -13);
    graphics.lineTo(15, -20);
  } else if (layer === "desk_hands") {
    graphics.moveTo(-9, -2);
    graphics.lineTo(-5, -15);
    graphics.moveTo(9, -2);
    graphics.lineTo(5, -15);
  } else if (layer === "wash_hands") {
    graphics.moveTo(-9, -2);
    graphics.lineTo(-4, -17);
    graphics.moveTo(9, -2);
    graphics.lineTo(4, -17);
  } else if (layer === "cook_hands") {
    graphics.moveTo(-10, -2);
    graphics.lineTo(-2, -16);
    graphics.moveTo(10, -2);
    graphics.lineTo(3, -14);
  }
  graphics.stroke();
  graphics.setStrokeStyle({
    color: layer === "sleeping" ? CHARACTER_HAIR : CHARACTER_SKIN,
    width: 2,
  });
  if (layer === "sleeping") {
    graphics.moveTo(-15, 2);
    graphics.lineTo(15, 2);
  } else if (layer === "stride") {
    graphics.moveTo(-5, 8);
    graphics.lineTo(-11, 18);
    graphics.moveTo(5, 8);
    graphics.lineTo(11, 18);
  } else if (layer === "seated") {
    graphics.moveTo(-7, 8);
    graphics.lineTo(-14, 14);
    graphics.lineTo(-5, 16);
    graphics.moveTo(7, 8);
    graphics.lineTo(14, 14);
    graphics.lineTo(5, 16);
  } else if (layer === "reach") {
    graphics.moveTo(9, -5);
    graphics.lineTo(20, -12);
  } else if (layer === "talk_hand") {
    graphics.moveTo(10, -4);
    graphics.lineTo(17, -13);
    graphics.lineTo(15, -20);
  } else if (layer === "desk_hands") {
    graphics.moveTo(-9, -2);
    graphics.lineTo(-5, -15);
    graphics.moveTo(9, -2);
    graphics.lineTo(5, -15);
  } else if (layer === "wash_hands") {
    graphics.moveTo(-9, -2);
    graphics.lineTo(-4, -17);
    graphics.moveTo(9, -2);
    graphics.lineTo(4, -17);
  } else if (layer === "cook_hands") {
    graphics.moveTo(-10, -2);
    graphics.lineTo(-2, -16);
    graphics.moveTo(10, -2);
    graphics.lineTo(3, -14);
  }
  graphics.stroke();
}

function AnimatedCharacter({
  art,
  id,
  name,
  position,
  sharedTileOffset,
  animation,
  outlineColor,
  paused,
  reducedMotion,
  dimmed,
  focused,
}: {
  readonly art: SceneArtV1;
  readonly id: string;
  readonly name: string;
  readonly position: Position;
  readonly sharedTileOffset: number;
  readonly animation: ActiveSceneAnimation;
  readonly outlineColor: string;
  readonly paused: boolean;
  readonly reducedMotion: boolean;
  readonly dimmed: boolean;
  readonly focused: boolean;
}): React.JSX.Element {
  const containerRef = useRef<Container | null>(null);
  const poseRef = useRef<Container | null>(null);
  const fillRef = useRef<Container | null>(null);
  const outlineRef = useRef<Container | null>(null);
  const actionMotionRef = useRef<Container | null>(null);
  const initialStagePosition = useRef(
    sceneCharacterStagePosition(art, position, sharedTileOffset),
  );
  const target = useRef({ ...initialStagePosition.current });
  const firstPosition = useRef(true);
  const brightness = useRef(1);
  const brightnessTransition = useRef<{
    from: number;
    to: number;
    elapsed: number;
    duration: number;
  } | null>(null);
  const motionElapsed = useRef(0);
  const [hovered, setHovered] = useState(false);
  const pose = useMemo(
    () => characterPoseForAnimation(animation),
    [animation.key, animation.objectId],
  );
  const drawFill = useCallback((graphics: GraphicsType) => {
    drawCharacterSilhouette(graphics, art, id, "fill", animation.key);
  }, [animation.key, art, id]);
  const drawOutline = useCallback((graphics: GraphicsType) => {
    drawCharacterSilhouette(graphics, art, id, "outline", animation.key);
  }, [animation.key, art, id]);
  const drawAction = useCallback((graphics: GraphicsType) => {
    drawCharacterAction(graphics, pose.actionLayer);
    drawCharacterProp(
      graphics,
      art,
      animation.key === "work_desk" ? animation.objectId : undefined,
    );
  }, [animation.key, animation.objectId, art, pose.actionLayer]);
  const nameTagColors = useMemo(() => sceneNameTagColors(art), [art]);

  useEffect(() => {
    target.current = { ...sceneCharacterStagePosition(art, position, sharedTileOffset) };
    const container = containerRef.current;
    if (container !== null && (firstPosition.current || paused)) {
      container.position.set(target.current.x, target.current.y);
      firstPosition.current = false;
    }
  }, [art, paused, position, sharedTileOffset]);

  useEffect(() => {
    const poseContainer = poseRef.current;
    if (poseContainer !== null) {
      poseContainer.rotation = pose.bodyRotation;
      poseContainer.scale.set(pose.bodyScaleX, pose.bodyScaleY);
      poseContainer.y = pose.bodyOffsetY;
    }
    motionElapsed.current = 0;
    const actionMotion = actionMotionRef.current;
    if (actionMotion !== null) {
      actionMotion.position.set(0, 0);
      actionMotion.rotation = 0;
    }
  }, [pose]);

  useEffect(() => {
    if (outlineRef.current !== null) {
      outlineRef.current.tint = hexNumber(outlineColor);
    }
  }, [outlineColor]);

  useEffect(() => {
    const to = dimmed ? art.lighting.focus.non_focus_luminance : 1;
    const duration = paused ? 0 : focusTransitionDurationMs(art, reducedMotion);
    brightnessTransition.current = {
      from: brightness.current,
      to,
      elapsed: 0,
      duration,
    };
    if (duration === 0) {
      brightness.current = to;
      brightnessTransition.current = null;
      if (fillRef.current !== null) fillRef.current.tint = rgbMultiplierTint(to);
    }
  }, [art, dimmed, paused, reducedMotion]);

  useEffect(() => {
    if (!paused && !reducedMotion) return;
    const actionMotion = actionMotionRef.current;
    if (actionMotion !== null) {
      actionMotion.position.set(0, 0);
      actionMotion.rotation = 0;
    }
  }, [paused, reducedMotion]);

  useTick({
    isEnabled: !paused,
    callback: (ticker: Ticker) => {
      const container = containerRef.current;
      if (container !== null) {
        const progress = 1 - (1 - 0.18) ** ticker.deltaTime;
        container.x += (target.current.x - container.x) * progress;
        container.y += (target.current.y - container.y) * progress;
      }
      const activeBrightness = brightnessTransition.current;
      const fill = fillRef.current;
      if (activeBrightness !== null && fill !== null) {
        activeBrightness.elapsed = Math.min(
          activeBrightness.duration,
          activeBrightness.elapsed + ticker.deltaMS,
        );
        const progress = activeBrightness.duration === 0
          ? 1
          : activeBrightness.elapsed / activeBrightness.duration;
        brightness.current = activeBrightness.from
          + (activeBrightness.to - activeBrightness.from) * progress;
        fill.tint = rgbMultiplierTint(brightness.current);
        if (progress >= 1) brightnessTransition.current = null;
      }
      const actionMotion = actionMotionRef.current;
      if (actionMotion !== null) {
        motionElapsed.current += ticker.deltaMS;
        const motion = characterPoseMotion(pose, motionElapsed.current, reducedMotion);
        actionMotion.position.set(motion.x, motion.y);
        actionMotion.rotation = motion.rotation;
      }
    },
  });

  return (
    <pixiContainer
      ref={containerRef}
      label={"character:" + id}
      x={initialStagePosition.current.x}
      y={initialStagePosition.current.y}
      eventMode="static"
      cursor="pointer"
      accessible
      accessibleTitle={name}
      accessibleHint={name + "，目前位於公寓場景中"}
      tabIndex={0}
      onPointerOver={() => { setHovered(true); }}
      onPointerOut={() => { setHovered(false); }}
      onMouseOver={() => { setHovered(true); }}
      onMouseOut={() => { setHovered(false); }}
    >
      <pixiContainer ref={poseRef}>
        <pixiContainer ref={outlineRef}>
          <pixiGraphics draw={drawOutline} />
        </pixiContainer>
        <pixiContainer ref={fillRef}>
          <pixiGraphics draw={drawFill} />
          <pixiContainer ref={actionMotionRef} y={-2}>
            <pixiGraphics draw={drawAction} />
          </pixiContainer>
        </pixiContainer>
      </pixiContainer>
      {(hovered || focused) && (
        <pixiText
          text={name}
          y={-48}
          anchor={{ x: 0.5, y: 1 }}
          style={{
            fill: hexNumber(nameTagColors.foreground),
            fontFamily: "system-ui, sans-serif",
            fontSize: 12,
            fontWeight: "600",
            stroke: { color: hexNumber(nameTagColors.outline), width: 4 },
          }}
        />
      )}
    </pixiContainer>
  );
}

function CharacterLayer({
  art,
  worldConfig,
  profiles,
  projection,
  eventPrefix,
  focus,
  paused,
  reducedMotion,
}: {
  readonly art: SceneArtV1;
  readonly worldConfig: WorldConfig;
  readonly profiles: readonly CharacterProfile[];
  readonly projection: DisplayProjection;
  readonly eventPrefix: readonly CommittedEvent[];
  readonly focus: SceneFocusTarget | undefined;
  readonly paused: boolean;
  readonly reducedMotion: boolean;
}): React.JSX.Element {
  const profileMap = useMemo(
    () => new Map(profiles.map((profile) => [profile.character_id, profile])),
    [profiles],
  );
  const offsets = useMemo(
    () => characterTileOffsets(projection.renderedPositions),
    [projection.renderedPositions],
  );
  const animations = useMemo(
    () => deriveActiveSceneAnimations(worldConfig, eventPrefix, projection),
    [eventPrefix, projection, worldConfig],
  );
  return (
    <pixiContainer label="characters">
      {Object.entries(projection.renderedPositions).map(([id, position]) => {
        const animation = animations[id] ?? { key: "idle" as const };
        const renderPosition = sceneAnimationRenderPosition(
          worldConfig,
          animation,
          position,
        );
        const location = sceneLocationAt(worldConfig, renderPosition)?.location_id;
        const floorPixel = resolveSceneFloorPixelColor(
          art,
          worldConfig,
          projection,
          focus?.locationId,
          renderPosition,
        );
        return (
          <AnimatedCharacter
            key={id}
            art={art}
            id={id}
            name={profileMap.get(id)?.name ?? id}
            position={renderPosition}
            sharedTileOffset={animation.key === "sleep" ? 0 : offsets[id] ?? 0}
            animation={animation}
            outlineColor={compensatedCharacterOutlineColor(art, floorPixel)}
            paused={paused}
            reducedMotion={reducedMotion}
            dimmed={focus !== undefined && location !== focus.locationId}
            focused={focus?.actorId === id}
          />
        );
      })}
    </pixiContainer>
  );
}

function FocusMarker({
  art,
  worldConfig,
  focus,
}: {
  readonly art: SceneArtV1;
  readonly worldConfig: WorldConfig;
  readonly focus: SceneFocusTarget | undefined;
}): React.JSX.Element {
  const draw = useCallback((graphics: GraphicsType) => {
    graphics.clear();
    if (focus === undefined) return;
    const location = worldConfig.scene.locations.find((entry) =>
      entry.location_id === focus.locationId);
    if (location === undefined) return;
    const tile = art.grid.tile_size_reference_px;
    graphics.setStrokeStyle({ color: hexNumber(art.palette.warning), width: 2, alpha: 0.9 });
    graphics.roundRect(
      sceneX(art, location.bounds.x) + 2,
      sceneY(art, location.bounds.y) + 2,
      location.bounds.w * tile - 4,
      location.bounds.h * tile - 4,
      3,
    );
    graphics.stroke();
    if (focus.markerPosition !== undefined) {
      graphics.setStrokeStyle({ color: hexNumber(art.palette.focus), width: 2 });
      graphics.circle(
        sceneX(art, focus.markerPosition.x + 0.5),
        sceneY(art, focus.markerPosition.y + 0.5),
        21,
      );
      graphics.stroke();
    }
  }, [art, focus, worldConfig.scene.locations]);
  return <pixiGraphics draw={draw} label="focus_marker" />;
}

function TickerGate({
  paused,
  revision,
}: {
  readonly paused: boolean;
  readonly revision: string;
}): null {
  const { app, isInitialised } = useApplication();
  useEffect(() => {
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const apply = (): void => {
      if (cancelled || applySceneTickerState(app, isInitialised, paused)) return;
      retryTimer = setTimeout(apply, 16);
    };
    apply();
    return () => {
      cancelled = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [app, isInitialised, paused, revision]);
  return null;
}

function speakerColor(art: SceneArtV1, actorId: string): string {
  if (actorId === "chr_xiaoqing") return art.palette.xiaoqing;
  if (actorId === "chr_azhe") return art.palette.azhe;
  return art.palette.wenwen;
}

export interface SceneAmbientBlockingRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface SceneAmbientLinePlacement {
  readonly mode: "right" | "left" | "above" | "below";
  readonly left: number;
  readonly top: number;
}

export interface SceneAmbientSpeechBubble {
  readonly actorId: string;
  readonly text: string;
  readonly placement: SceneBubblePlacement;
}

const NO_AMBIENT_SPEECH_BUBBLES: readonly SceneAmbientSpeechBubble[] = [];

export interface SceneAmbientLinePlacementInput {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly lineWidth: number;
  readonly lineHeight: number;
  readonly gap: number;
  readonly blockingRect: SceneAmbientBlockingRect;
  readonly preferBelow: boolean;
}

function clampLayoutValue(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(Math.max(minimum, maximum), value));
}

export function resolveSceneAmbientLinePlacement({
  anchorX,
  anchorY,
  stageWidth,
  stageHeight,
  lineWidth,
  lineHeight,
  gap,
  blockingRect,
  preferBelow,
}: SceneAmbientLinePlacementInput): SceneAmbientLinePlacement {
  const boundedStageWidth = Math.max(0, stageWidth);
  const boundedStageHeight = Math.max(0, stageHeight);
  const boundedLineWidth = Math.min(Math.max(0, lineWidth), boundedStageWidth);
  const boundedLineHeight = Math.min(Math.max(0, lineHeight), boundedStageHeight);
  const boundedGap = Math.max(0, gap);
  const blocking = {
    left: Math.min(anchorX, blockingRect.left),
    right: Math.max(anchorX, blockingRect.right),
    top: Math.min(anchorY, blockingRect.top),
    bottom: Math.max(anchorY, blockingRect.bottom),
  };
  const alignedTop = clampLayoutValue(
    anchorY - boundedLineHeight / 2,
    0,
    boundedStageHeight - boundedLineHeight,
  );
  const right = blocking.right + boundedGap;
  if (right + boundedLineWidth <= boundedStageWidth) {
    return { mode: "right", left: right, top: alignedTop };
  }
  const left = blocking.left - boundedGap - boundedLineWidth;
  if (left >= 0) return { mode: "left", left, top: alignedTop };

  const centeredLeft = clampLayoutValue(
    anchorX - boundedLineWidth / 2,
    0,
    boundedStageWidth - boundedLineWidth,
  );
  const aboveCandidate = {
    mode: "above" as const,
    top: blocking.top - boundedGap - boundedLineHeight,
  };
  const belowCandidate = {
    mode: "below" as const,
    top: blocking.bottom + boundedGap,
  };
  const verticalCandidates = preferBelow
    ? [belowCandidate, aboveCandidate] as const
    : [aboveCandidate, belowCandidate] as const;
  const fitting = verticalCandidates.find(({ top }) => (
    top >= 0 && top + boundedLineHeight <= boundedStageHeight
  ));
  if (fitting !== undefined) {
    return { mode: fitting.mode, left: centeredLeft, top: fitting.top };
  }

  const first = verticalCandidates[0];
  const second = verticalCandidates[1];
  const firstTop = clampLayoutValue(
    first.top,
    0,
    boundedStageHeight - boundedLineHeight,
  );
  const secondTop = clampLayoutValue(
    second.top,
    0,
    boundedStageHeight - boundedLineHeight,
  );
  const fallback = Math.abs(first.top - firstTop) <= Math.abs(second.top - secondTop)
    ? { mode: first.mode, top: firstTop }
    : { mode: second.mode, top: secondTop };
  return { mode: fallback.mode, left: centeredLeft, top: fallback.top };
}

function speechBubbleForActor(
  speechBubbles: readonly SceneAmbientSpeechBubble[],
  actorId: string,
): SceneAmbientSpeechBubble | undefined {
  return speechBubbles.find((speechBubble) => speechBubble.actorId === actorId);
}

function sameAmbientSpeechBubble(
  previous: SceneAmbientSpeechBubble | undefined,
  next: SceneAmbientSpeechBubble | undefined,
): boolean {
  return previous?.text === next?.text
    && previous?.placement.leftPercent === next?.placement.leftPercent
    && previous?.placement.topPercent === next?.placement.topPercent
    && previous?.placement.below === next?.placement.below
    && previous?.placement.mode === next?.placement.mode;
}

export function sameAmbientOverlayActorState(
  ambientLines: readonly VisibleSceneAmbientLine[],
  previousPositions: Readonly<Record<string, Position | undefined>>,
  nextPositions: Readonly<Record<string, Position | undefined>>,
  previousSpeechBubbles: readonly SceneAmbientSpeechBubble[],
  nextSpeechBubbles: readonly SceneAmbientSpeechBubble[],
): boolean {
  if (ambientLines.length === 0) return true;
  const comparedActors = new Set<string>();
  for (const ambientLine of ambientLines) {
    if (comparedActors.has(ambientLine.actorId)) continue;
    comparedActors.add(ambientLine.actorId);
    const previous = previousPositions[ambientLine.actorId];
    const next = nextPositions[ambientLine.actorId];
    if (previous?.x !== next?.x || previous?.y !== next?.y) return false;
    if (!sameAmbientSpeechBubble(
      speechBubbleForActor(previousSpeechBubbles, ambientLine.actorId),
      speechBubbleForActor(nextSpeechBubbles, ambientLine.actorId),
    )) return false;
  }
  return true;
}

function sameAmbientPlacements(
  previous: ReadonlyMap<string, SceneAmbientLinePlacement>,
  next: ReadonlyMap<string, SceneAmbientLinePlacement>,
): boolean {
  if (previous.size !== next.size) return false;
  for (const [eventId, placement] of previous) {
    const candidate = next.get(eventId);
    if (candidate?.mode !== placement.mode
        || candidate.left !== placement.left
        || candidate.top !== placement.top) {
      return false;
    }
  }
  return true;
}

export function SceneAmbientOverlay({
  art,
  projection,
  ambientLines,
  speechBubbles = NO_AMBIENT_SPEECH_BUBBLES,
  stageWidth,
}: {
  readonly art: SceneArtV1;
  readonly projection: DisplayProjection;
  readonly ambientLines: readonly VisibleSceneAmbientLine[];
  readonly speechBubbles?: readonly SceneAmbientSpeechBubble[];
  readonly stageWidth?: number;
}): React.JSX.Element {
  const elementByEventId = useRef(new Map<string, HTMLSpanElement>());
  const [measuredPlacements, setMeasuredPlacements] = useState<
    ReadonlyMap<string, SceneAmbientLinePlacement>
  >(new Map());

  useLayoutEffect(() => {
    if (ambientLines.length === 0) {
      setMeasuredPlacements((current) => current.size === 0 ? current : new Map());
      return;
    }
    const firstElement = elementByEventId.current.get(ambientLines[0]?.eventId ?? "");
    const stageElement = firstElement?.parentElement;
    if (stageElement === null || stageElement === undefined) return;
    const stageRect = stageElement.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;
    const speechActors = new Set(speechBubbles.map(({ actorId }) => actorId));
    const speechBubbleElements = speechActors.size === 0 ? [] : Array.from(
      stageElement.querySelectorAll<HTMLElement>(".scene-speech-bubble"),
    );
    const nextPlacements = new Map<string, SceneAmbientLinePlacement>();

    for (const ambientLine of ambientLines) {
      const element = elementByEventId.current.get(ambientLine.eventId);
      const position = projection.renderedPositions[ambientLine.actorId];
      if (element === undefined || position === undefined) continue;
      const anchor = sceneBubblePosition(art, position);
      const anchorX = stageRect.width * anchor.leftPercent / 100;
      const anchorY = stageRect.height * anchor.topPercent / 100;
      const lineRect = element.getBoundingClientRect();
      const computedStyle = getComputedStyle(element);
      const measuredGap = Number.parseFloat(computedStyle.paddingLeft);
      const gap = Number.isFinite(measuredGap) ? measuredGap : 0;
      const actorRadius = Math.max(lineRect.height / 2, gap);
      let blockingRect: SceneAmbientBlockingRect = {
        left: anchorX - actorRadius,
        right: anchorX + actorRadius,
        top: anchorY - actorRadius,
        bottom: anchorY + actorRadius,
      };
      let preferBelow = anchor.below;
      const speechBubble = speechActors.has(ambientLine.actorId)
        ? speechBubbleElements.find(
          (candidate) => candidate.dataset["sceneActorId"] === ambientLine.actorId,
        )
        : undefined;
      if (speechBubble !== undefined) {
        const speechRect = speechBubble.getBoundingClientRect();
        const relativeSpeechRect = {
          left: speechRect.left - stageRect.left,
          right: speechRect.right - stageRect.left,
          top: speechRect.top - stageRect.top,
          bottom: speechRect.bottom - stageRect.top,
        };
        blockingRect = {
          left: Math.min(blockingRect.left, relativeSpeechRect.left),
          right: Math.max(blockingRect.right, relativeSpeechRect.right),
          top: Math.min(blockingRect.top, relativeSpeechRect.top),
          bottom: Math.max(blockingRect.bottom, relativeSpeechRect.bottom),
        };
        if (relativeSpeechRect.bottom <= anchorY) preferBelow = true;
        else if (relativeSpeechRect.top >= anchorY) preferBelow = false;
      }
      nextPlacements.set(ambientLine.eventId, resolveSceneAmbientLinePlacement({
        anchorX,
        anchorY,
        stageWidth: stageRect.width,
        stageHeight: stageRect.height,
        lineWidth: lineRect.width,
        lineHeight: lineRect.height,
        gap,
        blockingRect,
        preferBelow,
      }));
    }

    setMeasuredPlacements((current) => (
      sameAmbientPlacements(current, nextPlacements) ? current : nextPlacements
    ));
  }, [ambientLines, art, projection.renderedPositions, speechBubbles, stageWidth]);

  return (
    <>
      {ambientLines.flatMap((ambientLine) => {
        const position = projection.renderedPositions[ambientLine.actorId];
        if (position === undefined) return [];
        const anchor = sceneBubblePosition(art, position);
        const placement = measuredPlacements.get(ambientLine.eventId);
        const style = {
          "--scene-ambient-left": placement === undefined
            ? String(anchor.leftPercent) + "%"
            : String(placement.left) + "px",
          "--scene-ambient-top": placement === undefined
            ? String(anchor.topPercent) + "%"
            : String(placement.top) + "px",
        } as CSSProperties;
        return [(
          <span
            key={ambientLine.eventId}
            ref={(element) => {
              if (element === null) elementByEventId.current.delete(ambientLine.eventId);
              else elementByEventId.current.set(ambientLine.eventId, element);
            }}
            className="scene-ambient-line"
            style={style}
            data-positioned={placement !== undefined}
            data-placement={placement?.mode ?? "pending"}
            data-scene-actor-id={ambientLine.actorId}
            aria-hidden="true"
          >
            {ambientLine.text}
          </span>
        )];
      })}
    </>
  );
}

interface TrackedSceneAmbientOverlayProps {
  readonly art: SceneArtV1;
  readonly projection: DisplayProjection;
  readonly ambientEvents: readonly CommittedEvent[];
  readonly speechBubbles: readonly SceneAmbientSpeechBubble[];
  readonly stageWidth: number;
  readonly timeline: SceneAmbientLineTimeline;
}

const TrackedSceneAmbientOverlay = memo(function TrackedSceneAmbientOverlay({
  art,
  projection,
  ambientEvents,
  speechBubbles,
  stageWidth,
  timeline,
}: TrackedSceneAmbientOverlayProps): React.JSX.Element {
  const [expiryRevision, setExpiryRevision] = useState(0);
  timeline.update(ambientEvents, Date.now());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expireWhenDue = (): void => {
      const nextExpiryMs = timeline.nextExpiryMs;
      if (nextExpiryMs === null) return;
      const remainingMs = nextExpiryMs - Date.now();
      if (remainingMs > 0) {
        timer = setTimeout(expireWhenDue, Math.max(1, remainingMs));
        return;
      }
      if (timeline.expire(Date.now())) setExpiryRevision((current) => current + 1);
    };
    expireWhenDue();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [ambientEvents, expiryRevision, timeline]);

  return (
    <SceneAmbientOverlay
      art={art}
      projection={projection}
      ambientLines={timeline.lines}
      speechBubbles={speechBubbles}
      stageWidth={stageWidth}
    />
  );
}, (previous, next) => {
  if (previous.ambientEvents !== next.ambientEvents) return false;
  if (previous.timeline !== next.timeline) return false;
  if (next.timeline.lines.length === 0) return true;
  return previous.art === next.art
    && previous.stageWidth === next.stageWidth
    && sameAmbientOverlayActorState(
      next.timeline.lines,
      previous.projection.renderedPositions,
      next.projection.renderedPositions,
      previous.speechBubbles,
      next.speechBubbles,
    );
});

function BubbleOverlay({
  art,
  projection,
  utterances,
  ambientEvents,
}: {
  readonly art: SceneArtV1;
  readonly projection: DisplayProjection;
  readonly utterances: readonly SceneUtterance[];
  readonly ambientEvents: readonly CommittedEvent[];
}): React.JSX.Element {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const logicalWidth = art.grid.width * art.grid.tile_size_reference_px
    + art.grid.outer_wall_margin_px * 2;
  const [stageWidth, setStageWidth] = useState(logicalWidth);
  const ambientTimelineRef = useRef<SceneAmbientLineTimeline | null>(null);
  if (ambientTimelineRef.current === null) {
    ambientTimelineRef.current = new SceneAmbientLineTimeline();
  }
  const ambientTimeline = ambientTimelineRef.current;
  useEffect(() => {
    const overlay = overlayRef.current;
    if (overlay === null) return;
    const measure = (): void => {
      const measured = overlay.getBoundingClientRect().width;
      if (measured > 0) setStageWidth(measured);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(overlay);
    return () => {
      observer.disconnect();
    };
  }, []);
  const visibleUtterances = useMemo(() => utterances.flatMap((utterance) => {
    const position = projection.renderedPositions[utterance.actorId];
    return position === undefined ? [] : [{ utterance, position }];
  }), [projection.renderedPositions, utterances]);
  const placements = useMemo(() => resolveSceneBubblePlacements(
    art,
    visibleUtterances.map(({ utterance, position }) => ({
      eventId: utterance.eventId,
      position,
    })),
    stageWidth,
  ), [art, stageWidth, visibleUtterances]);
  const placementByEvent = useMemo(() => new Map(placements.map((placement) => [
    placement.eventId,
    placement,
  ])), [placements]);
  const ambientSpeechBubbles = useMemo(() => visibleUtterances.flatMap(({ utterance }) => {
    const placement = placementByEvent.get(utterance.eventId);
    return placement === undefined || placement.mode !== "bubble" ? [] : [{
      actorId: utterance.actorId,
      text: utterance.text,
      placement,
    }];
  }), [placementByEvent, visibleUtterances]);
  return (
    <div ref={overlayRef} className="scene-dom-bubbles" aria-label="場景台詞">
      <TrackedSceneAmbientOverlay
        art={art}
        projection={projection}
        ambientEvents={ambientEvents}
        speechBubbles={ambientSpeechBubbles}
        stageWidth={stageWidth}
        timeline={ambientTimeline}
      />
      {visibleUtterances.map(({ utterance }) => {
        const placement = placementByEvent.get(utterance.eventId);
        if (placement === undefined) return null;
        const style = {
          "--scene-bubble-left": String(placement.leftPercent) + "%",
          "--scene-bubble-top": String(placement.topPercent) + "%",
          "--scene-speaker-color": speakerColor(art, utterance.actorId),
        } as CSSProperties;
        if (placement.mode === "marker") {
          return (
            <span
              key={utterance.eventId}
              className="scene-event-marker"
              style={style}
              data-scene-actor-id={utterance.actorId}
              {...sceneEventReferenceAttributes(utterance.eventId)}
              aria-hidden="true"
            />
          );
        }
        const className = [
          "scene-speech-bubble",
          placement.below ? "scene-speech-bubble-below" : "",
        ].filter(Boolean).join(" ");
        return (
          <div
            key={utterance.eventId}
            className={className}
            style={style}
            data-scene-actor-id={utterance.actorId}
            {...sceneEventReferenceAttributes(utterance.eventId)}
          >
            <blockquote>{utterance.text}</blockquote>
          </div>
        );
      })}
    </div>
  );
}

export function ApartmentScene({
  worldConfig,
  profiles,
  projection,
  eventPrefix,
  paused,
  focusEvent,
  utterances = [],
  ambientEvents = NO_AMBIENT_EVENTS,
}: SceneProps): React.JSX.Element {
  const art = useMemo(() => loadSceneArtForWorld(worldConfig), [worldConfig]);
  const reducedMotion = useReducedMotion();
  const traceReduction = useMemo(() => {
    const notices: LifeTraceNotice[] = [];
    const traces = reduceLifeTraces(art, projection, eventPrefix, {
      onNotice: (notice) => notices.push(notice),
    });
    return { notices, traces };
  }, [art, eventPrefix, projection]);
  const reportedTraceNotices = useRef(new Set<string>());
  const [traceNoticeVisible, setTraceNoticeVisible] = useState(false);
  useEffect(() => {
    let hasNewNotice = false;
    for (const notice of traceReduction.notices) {
      const key = notice.trace_id + ":" + notice.when;
      if (reportedTraceNotices.current.has(key)) continue;
      reportedTraceNotices.current.add(key);
      hasNewNotice = true;
      console.warn(notice.message);
    }
    if (hasNewNotice) {
      setTraceNoticeVisible(true);
    } else if (traceReduction.notices.length === 0) {
      setTraceNoticeVisible(false);
    }
  }, [traceReduction.notices]);
  const focusCandidate = useMemo(
    () => deriveSceneFocusTarget(worldConfig, projection, focusEvent),
    [focusEvent, projection, worldConfig],
  );
  const focusController = useMemo(
    () => new SceneFocusController(art.lighting.focus.minimum_change_interval_ms),
    [art.content_version, art.lighting.focus.minimum_change_interval_ms, art.scene_id],
  );
  const [focus, setFocus] = useState<SceneFocusTarget | undefined>();
  useEffect(() => {
    setFocus(undefined);
  }, [focusController]);
  useEffect(() => {
    const decision = focusController.update(focusCandidate);
    if (decision.changed) {
      setFocus((current) => sameFocus(current, decision.target) ? current : decision.target);
    }
  }, [focusCandidate, focusController]);

  const tile = art.grid.tile_size_reference_px;
  const width = art.grid.width * tile + art.grid.outer_wall_margin_px * 2;
  const height = art.grid.height * tile + art.grid.outer_wall_margin_px * 2;
  const resolution = typeof window === "undefined"
    ? 1
    : Math.min(2, window.devicePixelRatio || 1);
  const lighting = resolveSceneLighting(
    art,
    projection.simTick,
    projection.environment.weather,
  );
  const dynamicGraphicsCount = sceneDynamicGraphicsCount(
    art,
    worldConfig,
    Object.keys(projection.renderedPositions).length,
  );
  const revision = [
    art.content_version,
    projection.simTick,
    projection.environment.weather,
    eventPrefix.at(-1)?.event_id ?? "none",
    focus?.eventId ?? "none",
    reducedMotion ? "reduced" : "motion",
  ].join(":");

  return (
    <>
      <div
        className="scene-canvas"
        role="img"
        aria-label="20×12 三房公寓觀察舞台，角色、燈光與生活痕跡依目前回放事件顯示"
        data-scene-band={lighting.band}
        data-scene-weather={lighting.weather}
        data-scene-focus={focus?.locationId ?? "none"}
        data-scene-reduced-motion={reducedMotion ? "true" : "false"}
        data-scene-dynamic-graphics={dynamicGraphicsCount}
        data-scene-dynamic-graphics-limit={SCENE_DYNAMIC_GRAPHICS_LIMIT}
        data-scene-static-cache-textures={STATIC_CACHE_TEXTURE_COUNT}
      >
        <Application
          className="scene-pixi-canvas"
          width={width}
          height={height}
          resolution={resolution}
          background={hexNumber(art.palette.surface_deep)}
          antialias
          autoStart={!paused}
        >
          <StaticLayers art={art} worldConfig={worldConfig} />
          <LifeTraceLayer art={art} projection={projection} resolved={traceReduction.traces} />
          <LightingLayer
            art={art}
            worldConfig={worldConfig}
            projection={projection}
            focus={focus}
            paused={paused}
            reducedMotion={reducedMotion}
          />
          <CharacterLayer
            art={art}
            worldConfig={worldConfig}
            profiles={profiles}
            projection={projection}
            eventPrefix={eventPrefix}
            focus={focus}
            paused={paused}
            reducedMotion={reducedMotion}
          />
          <FocusMarker
            art={art}
            worldConfig={worldConfig}
            focus={focus}
          />
          <TickerGate paused={paused} revision={revision} />
        </Application>
        <BubbleOverlay
          art={art}
          projection={projection}
          utterances={utterances}
          ambientEvents={ambientEvents}
        />
      </div>
      {traceNoticeVisible && (
        <div className="status" role="status">
          有一個生活痕跡無法顯示，已略過。
        </div>
      )}
    </>
  );
}
