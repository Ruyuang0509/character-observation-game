import { Application, extend, useApplication, useTick } from "@pixi/react";
import {
  Container,
  Graphics,
  Text,
  type Graphics as GraphicsType,
  type Ticker,
} from "pixi.js";
import {
  useCallback,
  useEffect,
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

import type { DisplayProjection } from "./player.js";
import {
  SceneFocusController,
  characterTileOffsets,
  deriveSceneFocusTarget,
  focusTransitionDurationMs,
  loadSceneArtForWorld,
  nonFocusDimAlpha,
  reduceLifeTraces,
  resolveSceneLighting,
  sceneBubblePosition,
  sceneLocationAt,
  type ResolvedLifeTrace,
  type SceneArtV1,
  type SceneFocusTarget,
  type SceneLightingState,
  type ScenePosition,
} from "./scene-art.js";

extend({ Container, Graphics, Text });

const CHARACTER_OUTLINE = 0xf1eee8;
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
}

function sameFocus(
  left: SceneFocusTarget | undefined,
  right: SceneFocusTarget | undefined,
): boolean {
  return left?.locationId === right?.locationId
    && left?.actorId === right?.actorId
    && left?.eventId === right?.eventId;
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
  eventPrefix,
}: {
  readonly art: SceneArtV1;
  readonly projection: DisplayProjection;
  readonly eventPrefix: readonly CommittedEvent[];
}): React.JSX.Element {
  const resolved = useMemo(
    () => reduceLifeTraces(art, projection, eventPrefix),
    [art, eventPrefix, projection],
  );
  const draw = useCallback((graphics: GraphicsType) => {
    graphics.clear();
    drawDecorEntries(graphics, art, "life_traces");
    const byId = new Map(resolved.map((trace) => [trace.trace_id, trace]));
    for (const trace of art.traces) {
      const state = byId.get(trace.trace_id);
      if (state !== undefined) drawLifeTraceVisual(graphics, art, trace, state, projection);
    }
  }, [art, resolved]);
  return <pixiGraphics draw={draw} label="life_traces" />;
}

function roomContainsCharacter(
  worldConfig: WorldConfig,
  projection: DisplayProjection,
  locationId: string,
): boolean {
  return Object.values(projection.renderedPositions).some((position) =>
    sceneLocationAt(worldConfig, position)?.location_id === locationId);
}

function objectIsOccupied(projection: DisplayProjection, objectId: string): boolean {
  return (projection.objects.find((object) => object.object_id === objectId)?.occupied_by.length ?? 0) > 0;
}

function lampConditionMultiplier(
  lamp: SceneArtV1["lamps"][number],
  focusLocationId: string | undefined,
  worldConfig: WorldConfig,
  projection: DisplayProjection,
): number {
  if (lamp.occupied_by_object_id !== undefined) {
    return objectIsOccupied(projection, lamp.occupied_by_object_id) ? 1 : 0;
  }
  if (lamp.lamp_id === "lamp_bath") {
    return focusLocationId === lamp.location_id
      || roomContainsCharacter(worldConfig, projection, lamp.location_id) ? 1 : 0;
  }
  if (lamp.lamp_id === "lamp_kitchen") return focusLocationId === lamp.location_id ? 1 : 0.32;
  if (lamp.lamp_id === "lamp_living") {
    return focusLocationId === lamp.location_id
      || objectIsOccupied(projection, "obj_sofa")
      || objectIsOccupied(projection, "obj_tv") ? 1 : 0.35;
  }
  return 1;
}

function drawLightingFrame(
  graphics: GraphicsType,
  art: SceneArtV1,
  worldConfig: WorldConfig,
  projection: DisplayProjection,
  lighting: SceneLightingState,
  focusLocationId: string | undefined,
  dimAlpha: Readonly<Record<string, number>>,
): void {
  graphics.clear();
  const tile = art.grid.tile_size_reference_px;
  const gridX = art.grid.outer_wall_margin_px;
  const gridY = art.grid.outer_wall_margin_px;
  const gridWidth = art.grid.width * tile;
  const gridHeight = art.grid.height * tile;
  const windowFrom = art.window.tile_span.from;
  const windowTo = art.window.tile_span.to;
  fillRect(
    graphics,
    hexNumber(lighting.window_color),
    sceneX(art, windowFrom.x),
    sceneY(art, windowFrom.y) - 10,
    (windowTo.x - windowFrom.x + 1) * tile,
    10,
    lighting.window_opacity,
  );
  fillRect(
    graphics,
    hexNumber(lighting.ambient_tint),
    gridX,
    gridY,
    gridWidth,
    gridHeight,
    lighting.ambient_opacity,
  );
  if (lighting.band === "day") {
    graphics.setFillStyle({ color: hexNumber(art.palette.ink), alpha: art.window.daylight_wash.opacity });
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
  for (const lamp of art.lamps) {
    const condition = lampConditionMultiplier(
      lamp,
      focusLocationId,
      worldConfig,
      projection,
    );
    const alpha = Math.min(1, lamp.max_opacity * lighting.lamp_multiplier * condition);
    if (alpha <= 0) continue;
    const scale = tile / art.grid.tile_size_reference_px;
    const centerX = sceneX(art, lamp.center_tile.x) + lamp.offset_px.x * scale;
    const centerY = sceneY(art, lamp.center_tile.y) + lamp.offset_px.y * scale;
    graphics.setFillStyle({ color: hexNumber(lamp.color), alpha });
    graphics.ellipse(centerX, centerY, lamp.radius_px.x * scale, lamp.radius_px.y * scale);
    graphics.fill();
  }
  if (focusLocationId !== undefined) {
    for (const location of worldConfig.scene.locations) {
      const alpha = dimAlpha[location.location_id] ?? 0;
      if (alpha <= 0) continue;
      fillRect(
        graphics,
        0x000000,
        sceneX(art, location.bounds.x),
        sceneY(art, location.bounds.y),
        location.bounds.w * tile,
        location.bounds.h * tile,
        alpha,
      );
    }
    for (const door of art.doors) {
      if (door.connects.includes(focusLocationId)) continue;
      const alpha = Math.max(...door.connects.map((locationId) => dimAlpha[locationId] ?? 0));
      if (alpha > 0) {
        fillRect(graphics, 0x000000, sceneX(art, door.tile.x), sceneY(art, door.tile.y),
          tile, tile, alpha);
      }
    }
  }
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
  const graphicsRef = useRef<GraphicsType | null>(null);
  const dimValues = useRef<Record<string, number>>(Object.fromEntries(
    worldConfig.scene.locations.map((location) => [location.location_id, 0]),
  ));
  const transition = useRef<{
    from: Record<string, number>;
    to: Record<string, number>;
    elapsed: number;
    duration: number;
  } | null>(null);
  const lighting = useMemo(
    () => resolveSceneLighting(art, projection.simTick, projection.environment.weather),
    [art, projection.environment.weather, projection.simTick],
  );
  const drawCurrent = useCallback(() => {
    const graphics = graphicsRef.current;
    if (graphics === null) return;
    drawLightingFrame(
      graphics,
      art,
      worldConfig,
      projection,
      lighting,
      focus?.locationId,
      dimValues.current,
    );
  }, [art, focus?.locationId, lighting, projection, worldConfig]);

  useEffect(() => {
    const to = Object.fromEntries(worldConfig.scene.locations.map((location) => [
      location.location_id,
      focus === undefined || location.location_id === focus.locationId ? 0 : nonFocusDimAlpha(art),
    ]));
    const duration = paused ? 0 : focusTransitionDurationMs(art, reducedMotion);
    transition.current = {
      from: { ...dimValues.current },
      to,
      elapsed: 0,
      duration,
    };
    if (duration === 0) {
      dimValues.current = to;
      transition.current = null;
    }
    drawCurrent();
  }, [art, drawCurrent, focus, paused, reducedMotion, worldConfig.scene.locations]);

  useEffect(() => {
    drawCurrent();
  }, [drawCurrent]);

  useTick({
    isEnabled: !paused,
    callback: (ticker: Ticker) => {
      const active = transition.current;
      if (active === null) return;
      active.elapsed = Math.min(active.duration, active.elapsed + ticker.deltaMS);
      const progress = active.duration === 0 ? 1 : active.elapsed / active.duration;
      for (const [locationId, target] of Object.entries(active.to)) {
        const start = active.from[locationId] ?? 0;
        dimValues.current[locationId] = start + (target - start) * progress;
      }
      if (progress >= 1) transition.current = null;
      drawCurrent();
    },
  });
  return (
    <pixiGraphics
      ref={graphicsRef}
      label="lamp_pools_dim_overlay"
      draw={() => {}}
    />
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
): void {
  graphics.clear();
  const clothes = id === "chr_xiaoqing"
    ? hexNumber(art.palette.xiaoqing)
    : id === "chr_azhe"
      ? hexNumber(art.palette.azhe)
      : hexNumber(art.palette.wenwen);
  graphics.setFillStyle({ color: hexNumber(art.palette.surface_deep), alpha: 0.7 });
  graphics.ellipse(0, 13, id === "chr_azhe" ? 18 : 16, 5);
  graphics.fill();

  if (id === "chr_xiaoqing") {
    graphics.setFillStyle({ color: clothes });
    graphics.poly([-16, -2, -11, -8, 11, -8, 16, -2, 13, 14, 2, 14, -1, 17, -13, 13]);
    graphics.fill();
    graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
    graphics.poly([-16, -2, -11, -8, 11, -8, 16, -2, 13, 14, 2, 14, -1, 17, -13, 13]);
    graphics.stroke();
    graphics.setFillStyle({ color: CHARACTER_SKIN });
    graphics.circle(0, -16, 9);
    graphics.fill();
    graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
    graphics.circle(0, -16, 9);
    graphics.stroke();
    graphics.setFillStyle({ color: CHARACTER_HAIR });
    graphics.poly([-13, -17, -11, -27, -2, -31, 8, -28, 11, -19, 5, -23,
      -1, -17, -7, -24, -13, -17, -17, -13, -15, -22]);
    graphics.fill();
    graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
    graphics.poly([-13, -17, -11, -27, -2, -31, 8, -28, 11, -19, 5, -23,
      -1, -17, -7, -24, -13, -17, -17, -13, -15, -22]);
    graphics.stroke();
    return;
  }

  if (id === "chr_azhe") {
    graphics.setFillStyle({ color: clothes });
    graphics.poly([-18, -7, -11, -10, 11, -10, 18, -7, 15, 16, 4, 16,
      2, 2, -2, 2, -4, 16, -15, 16]);
    graphics.fill();
    graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
    graphics.poly([-18, -7, -11, -10, 11, -10, 18, -7, 15, 16, 4, 16,
      2, 2, -2, 2, -4, 16, -15, 16]);
    graphics.stroke();
    graphics.setFillStyle({ color: CHARACTER_SKIN });
    graphics.circle(0, -17, 9);
    graphics.fill();
    graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
    graphics.circle(0, -17, 9);
    graphics.stroke();
    fillRect(graphics, CHARACTER_HAIR, -11, -29, 22, 10);
    strokeRect(graphics, CHARACTER_OUTLINE, 2, -11, -29, 22, 10);
    return;
  }

  graphics.setFillStyle({ color: clothes });
  graphics.poly([-13, -8, 12, -8, 16, 16, -16, 16]);
  graphics.fill();
  graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
  graphics.poly([-13, -8, 12, -8, 16, 16, -16, 16]);
  graphics.stroke();
  graphics.setFillStyle({ color: CHARACTER_SKIN });
  graphics.circle(0, -17, 9);
  graphics.fill();
  graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
  graphics.circle(0, -17, 9);
  graphics.stroke();
  graphics.setFillStyle({ color: CHARACTER_HAIR });
  graphics.poly([-11, -18, -9, -28, 0, -32, 10, -27, 11, -15, 5, -23,
    -2, -17, -8, -24]);
  graphics.fill();
  graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
  graphics.poly([-11, -18, -9, -28, 0, -32, 10, -27, 11, -15, 5, -23,
    -2, -17, -8, -24]);
  graphics.stroke();
  graphics.setStrokeStyle({ color: CHARACTER_HAIR, width: 8 });
  graphics.moveTo(8, -24);
  graphics.bezierCurveTo(20, -19, 22, -5, 18, 3);
  graphics.stroke();
  graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 2 });
  graphics.moveTo(11, -27);
  graphics.bezierCurveTo(24, -18, 24, -4, 20, 5);
  graphics.stroke();
}

function drawCharacterProp(
  graphics: GraphicsType,
  art: SceneArtV1,
  objectId: string | undefined,
): void {
  graphics.clear();
  if (objectId === "obj_desk_xiaoqing") {
    graphics.setStrokeStyle({ color: hexNumber(art.palette.xiaoqing), width: 3 });
    graphics.moveTo(-7, 0);
    graphics.lineTo(7, -5);
    graphics.stroke();
  } else if (objectId === "obj_desk_azhe") {
    fillRect(graphics, hexNumber(art.palette.info), -8, -4, 16, 7, 0.84);
    graphics.setStrokeStyle({ color: CHARACTER_OUTLINE, width: 1 });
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

function propMotionAmplitude(objectId: string | undefined): number {
  if (objectId === "obj_desk_xiaoqing") return 4;
  if (objectId === "obj_desk_azhe") return 3;
  if (objectId === "obj_desk_wenwen") return 3.5;
  return 0;
}

function AnimatedCharacter({
  art,
  id,
  name,
  position,
  sharedTileOffset,
  activeObjectId,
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
  readonly activeObjectId: string | undefined;
  readonly paused: boolean;
  readonly reducedMotion: boolean;
  readonly dimmed: boolean;
  readonly focused: boolean;
}): React.JSX.Element {
  const containerRef = useRef<Container | null>(null);
  const propRef = useRef<Container | null>(null);
  const target = useRef({ x: 0, y: 0 });
  const firstPosition = useRef(true);
  const brightness = useRef(1);
  const brightnessTransition = useRef<{
    from: number;
    to: number;
    elapsed: number;
    duration: number;
  } | null>(null);
  const propElapsed = useRef(0);
  const [hovered, setHovered] = useState(false);
  const draw = useCallback((graphics: GraphicsType) => {
    drawCharacterSilhouette(graphics, art, id);
  }, [art, id]);
  const drawProp = useCallback((graphics: GraphicsType) => {
    drawCharacterProp(graphics, art, activeObjectId);
  }, [activeObjectId, art]);

  useEffect(() => {
    const tile = art.grid.tile_size_reference_px;
    target.current = {
      x: sceneX(art, position.x + 0.5) + sharedTileOffset,
      y: sceneY(art, position.y + 0.5),
    };
    const container = containerRef.current;
    if (container !== null && (firstPosition.current || paused)) {
      container.position.set(target.current.x, target.current.y);
      firstPosition.current = false;
    }
    const prop = propRef.current;
    if (prop !== null && (paused || reducedMotion)) prop.x = 0;
    void tile;
  }, [art, paused, position, reducedMotion, sharedTileOffset]);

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
      const shade = Math.round(to * 255);
      if (containerRef.current !== null) {
        containerRef.current.tint = (shade << 16) | (shade << 8) | shade;
      }
    }
  }, [art, dimmed, paused, reducedMotion]);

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
      if (activeBrightness !== null && container !== null) {
        activeBrightness.elapsed = Math.min(
          activeBrightness.duration,
          activeBrightness.elapsed + ticker.deltaMS,
        );
        const progress = activeBrightness.duration === 0
          ? 1
          : activeBrightness.elapsed / activeBrightness.duration;
        brightness.current = activeBrightness.from
          + (activeBrightness.to - activeBrightness.from) * progress;
        const shade = Math.round(brightness.current * 255);
        container.tint = (shade << 16) | (shade << 8) | shade;
        if (progress >= 1) brightnessTransition.current = null;
      }
      const prop = propRef.current;
      const amplitude = propMotionAmplitude(activeObjectId);
      if (prop !== null && amplitude > 0 && !reducedMotion) {
        propElapsed.current += ticker.deltaMS;
        prop.x = Math.sin((propElapsed.current / 700) * Math.PI * 2) * amplitude;
      }
    },
  });

  return (
    <pixiContainer
      ref={containerRef}
      label={"character:" + id}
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
      <pixiGraphics draw={draw} />
      <pixiContainer ref={propRef} y={-2}>
        <pixiGraphics draw={drawProp} />
      </pixiContainer>
      {(hovered || focused) && (
        <pixiText
          text={name}
          y={-48}
          anchor={{ x: 0.5, y: 1 }}
          style={{
            fill: hexNumber(art.palette.ink),
            fontFamily: "system-ui, sans-serif",
            fontSize: 12,
            fontWeight: "600",
            stroke: { color: hexNumber(art.palette.surface_deep), width: 4 },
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
  focus,
  paused,
  reducedMotion,
}: {
  readonly art: SceneArtV1;
  readonly worldConfig: WorldConfig;
  readonly profiles: readonly CharacterProfile[];
  readonly projection: DisplayProjection;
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
  const occupiedObjectByActor = useMemo(() => {
    const result = new Map<string, string>();
    for (const object of projection.objects) {
      for (const actorId of object.occupied_by) result.set(actorId, object.object_id);
    }
    return result;
  }, [projection.objects]);
  return (
    <pixiContainer label="characters">
      {Object.entries(projection.renderedPositions).map(([id, position]) => {
        const location = sceneLocationAt(worldConfig, position)?.location_id;
        return (
          <AnimatedCharacter
            key={id}
            art={art}
            id={id}
            name={profileMap.get(id)?.name ?? id}
            position={position}
            sharedTileOffset={offsets[id] ?? 0}
            activeObjectId={occupiedObjectByActor.get(id)}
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
  projection,
  focus,
}: {
  readonly art: SceneArtV1;
  readonly worldConfig: WorldConfig;
  readonly projection: DisplayProjection;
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
    const actorPosition = focus.actorId === undefined
      ? undefined
      : projection.renderedPositions[focus.actorId];
    if (actorPosition !== undefined) {
      graphics.setStrokeStyle({ color: hexNumber(art.palette.focus), width: 2 });
      graphics.circle(
        sceneX(art, actorPosition.x + 0.5),
        sceneY(art, actorPosition.y + 0.5),
        21,
      );
      graphics.stroke();
    }
  }, [art, focus, projection.renderedPositions, worldConfig.scene.locations]);
  return <pixiGraphics draw={draw} label="focus_marker" />;
}

function TickerGate({
  paused,
  revision,
}: {
  readonly paused: boolean;
  readonly revision: string;
}): null {
  const { app } = useApplication();
  useEffect(() => {
    if (paused) {
      app.ticker.stop();
      app.render();
    } else {
      app.ticker.start();
    }
  }, [app, paused]);
  useEffect(() => {
    if (paused) app.render();
  }, [app, paused, revision]);
  return null;
}

function speakerColor(art: SceneArtV1, actorId: string): string {
  if (actorId === "chr_xiaoqing") return art.palette.xiaoqing;
  if (actorId === "chr_azhe") return art.palette.azhe;
  return art.palette.wenwen;
}

function BubbleOverlay({
  art,
  projection,
  utterances,
}: {
  readonly art: SceneArtV1;
  readonly projection: DisplayProjection;
  readonly utterances: readonly SceneUtterance[];
}): React.JSX.Element {
  return (
    <div className="scene-dom-bubbles" aria-label="場景台詞">
      {utterances.slice(-2).map((utterance, index, entries) => {
        const position = projection.renderedPositions[utterance.actorId];
        if (position === undefined) return null;
        const placement = sceneBubblePosition(art, position);
        const style = {
          "--scene-bubble-left": String(placement.leftPercent) + "%",
          "--scene-bubble-top": String(placement.topPercent) + "%",
          "--scene-speaker-color": speakerColor(art, utterance.actorId),
        } as CSSProperties;
        const older = index < entries.length - 1;
        const className = [
          "scene-speech-bubble",
          placement.below ? "scene-speech-bubble-below" : "",
          older ? "scene-speech-bubble-older" : "",
        ].filter(Boolean).join(" ");
        return (
          <div
            key={utterance.eventId}
            className={className}
            style={style}
            data-event-id={utterance.eventId}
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
}: SceneProps): React.JSX.Element {
  const art = useMemo(() => loadSceneArtForWorld(worldConfig), [worldConfig]);
  const reducedMotion = useReducedMotion();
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
  const revision = String(projection.simTick) + ":" + String(focusEvent?.event_id ?? "none");

  return (
    <div
      className="scene-canvas"
      role="img"
      aria-label="20×12 三房公寓觀察舞台，角色、燈光與生活痕跡依目前回放事件顯示"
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
        <TickerGate paused={paused} revision={revision} />
        <StaticLayers art={art} worldConfig={worldConfig} />
        <LifeTraceLayer art={art} projection={projection} eventPrefix={eventPrefix} />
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
          focus={focus}
          paused={paused}
          reducedMotion={reducedMotion}
        />
        <FocusMarker
          art={art}
          worldConfig={worldConfig}
          projection={projection}
          focus={focus}
        />
      </Application>
      <BubbleOverlay art={art} projection={projection} utterances={utterances} />
    </div>
  );
}
