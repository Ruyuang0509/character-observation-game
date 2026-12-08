import type { CommittedEvent, Position, WorldConfig } from "@cog/contracts";

import bundledSceneArt from "./scene-art.v1.json" with { type: "json" };
import type { DisplayProjection } from "./player.js";

export type HexColor = `#${string}`;
export type Facing =
  | "north"
  | "east"
  | "south"
  | "west"
  | "north_west"
  | "north_east"
  | "south_west"
  | "south_east";
export type SceneLayer =
  | "floor"
  | "wall_shadow"
  | "furniture"
  | "decor"
  | "life_traces"
  | "lamp_pools_dim_overlay"
  | "characters"
  | "focus_marker"
  | "dom_bubbles";
export interface ScenePosition { readonly x: number; readonly y: number }
export interface PixelPoint { readonly x: number; readonly y: number }
export interface PixelSize { readonly w: number; readonly h: number }

export type SceneTraceSource =
  | { readonly kind: "object_occupied_by"; readonly object_id: string }
  | { readonly kind: "item_holder"; readonly item_id: string }
  | { readonly kind: "environment_weather" }
  | { readonly kind: "sim_tick_band" }
  | {
      readonly kind: "completed_affordance_count";
      readonly affordance_id: string;
      readonly join: "action_completed.cause_event_ids_to_action_started.affordance_id";
      readonly exclude_interrupted: true;
      readonly clamp_max: number;
    };

export interface SceneTrace {
  readonly trace_id: string;
  readonly location_id: string;
  readonly kind: string;
  readonly tile: ScenePosition;
  readonly offset_px: PixelPoint;
  readonly source: SceneTraceSource;
  readonly states: readonly {
    readonly when: string;
    readonly visual: string;
  }[];
}

export interface ResolvedLifeTrace {
  readonly trace_id: string;
  readonly location_id: string;
  readonly kind: string;
  readonly when: string;
  readonly visual: string;
}

export interface LifeTraceNotice {
  readonly trace_id: string;
  readonly when: string;
  readonly message: string;
}

export interface ReduceLifeTracesOptions {
  readonly onNotice?: (notice: LifeTraceNotice) => void;
}

export interface SceneArtV1 {
  readonly schema_version: "scene-art.v1";
  readonly scene_id: string;
  readonly content_version: string;
  readonly grid: {
    readonly width: number;
    readonly height: number;
    readonly tile_size_reference_px: number;
    readonly outer_wall_margin_px: number;
  };
  readonly palette: Readonly<Record<
    | "page"
    | "surface"
    | "surface_raised"
    | "surface_deep"
    | "ink"
    | "ink_muted"
    | "accent"
    | "info"
    | "warning"
    | "border"
    | "focus"
    | "xiaoqing"
    | "azhe"
    | "wenwen",
    HexColor
  >>;
  readonly layers: readonly SceneLayer[];
  readonly walls: {
    readonly fill_color: HexColor;
    readonly edge_color: HexColor;
    readonly shadow_color: HexColor;
    readonly shadow_offset_px: PixelPoint;
    readonly interior_render: {
      readonly slab_thickness_ratio: 0.3778;
      readonly slab_alignment: "centered";
      readonly tile_remainder: "adjoining_floor_shadow";
      readonly floor_shadow_black_mix: 0.48;
    };
    readonly outer: readonly {
      readonly side: "north" | "east" | "south" | "west";
      readonly start: number;
      readonly end: number;
      readonly thickness_px: number;
    }[];
    readonly interior_tiles: readonly ScenePosition[];
  };
  readonly doors: readonly {
    readonly door_id: string;
    readonly tile: ScenePosition;
    readonly connects: readonly [string, string];
    readonly orientation: "north_south" | "east_west";
    readonly style: "wood" | "frosted" | "open_frame" | "front_door";
  }[];
  readonly door_render: {
    readonly tile_fill: "darker_adjoining_floor";
    readonly threshold_strip_ratio: 0.1111;
    readonly door_leaf: "thin_line";
    readonly swing_arc: "quarter_circle";
    readonly maximum_lightness: "darker_adjoining_floor";
  };
  readonly floors: readonly {
    readonly location_id: string;
    readonly material: string;
    readonly base_color: HexColor;
    readonly line_color: HexColor;
    readonly pattern_scale_px: number;
  }[];
  readonly object_art: readonly {
    readonly object_id: string;
    readonly visual_key: string;
    readonly facing: Facing;
    readonly footprint_tiles: readonly ScenePosition[];
    readonly stand_tiles: readonly ScenePosition[];
  }[];
  readonly decor: readonly {
    readonly decor_id: string;
    readonly location_id: string;
    readonly kind: string;
    readonly tile: ScenePosition;
    readonly offset_px: PixelPoint;
    readonly size_px: PixelSize;
    readonly layer: "furniture" | "decor" | "life_traces";
  }[];
  readonly lamps: readonly {
    readonly lamp_id: string;
    readonly location_id: string;
    readonly center_tile: ScenePosition;
    readonly offset_px: PixelPoint;
    readonly radius_px: { readonly x: number; readonly y: number };
    readonly color: HexColor;
    readonly max_opacity: number;
    readonly occupied_by_object_id?: string;
  }[];
  readonly window: {
    readonly object_id: string;
    readonly edge: "north" | "east" | "south" | "west";
    readonly tile_span: { readonly from: ScenePosition; readonly to: ScenePosition };
    readonly frame_color: HexColor;
    readonly rain_color: HexColor;
    readonly rain_streaks_static: boolean;
    readonly rain_streaks_default_animated: boolean;
    readonly daylight_wash: {
      readonly edge: "south";
      readonly opacity: 0.13;
      readonly states: readonly ["day"];
    };
  };
  readonly lighting: {
    readonly time_bands: readonly {
      readonly band: "day" | "dusk" | "night" | "late_night";
      readonly start_minute: number;
      readonly end_minute: number;
    }[];
    readonly states: readonly {
      readonly band: "day" | "dusk" | "night" | "late_night";
      readonly weather: "clear" | "rain";
      readonly window_color: HexColor;
      readonly window_opacity: number;
      readonly ambient_tint: HexColor;
      readonly ambient_opacity: number;
      readonly lamp_multiplier: number;
      readonly rain_streaks: boolean;
      readonly non_focus_floor_lstar_target?: readonly [number, number];
    }[];
    readonly focus: {
      readonly max_focuses: 1;
      readonly non_focus_luminance: 0.625;
      readonly fade_ms: 180;
      readonly reduced_motion_fade_ms: 0;
      readonly minimum_change_interval_ms: 1000;
      readonly short_event_policy: "retain_previous_focus";
      readonly character_floor_contrast_min: 3;
    };
  };
  readonly traces: readonly SceneTrace[];
}

export interface SceneArtValidationIssue {
  readonly validator: number;
  readonly path: string;
  readonly message: string;
}

export interface SceneArtValidationOptions {
  readonly animatedRainPerformanceAccepted?: boolean;
}

export class SceneArtValidationError extends Error {
  public readonly issues: readonly SceneArtValidationIssue[];

  public constructor(issues: readonly SceneArtValidationIssue[]) {
    const details = issues.map((issue) => `${issue.path}：${issue.message}`).join("；");
    super(`場景美術資料無法載入：${details}`);
    this.name = "SceneArtValidationError";
    this.issues = issues;
  }
}

interface ValidationContext {
  readonly issues: SceneArtValidationIssue[];
}

type UnknownRecord = Record<string, unknown>;

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const FACING_VALUES = [
  "north", "east", "south", "west",
  "north_west", "north_east", "south_west", "south_east",
] as const;
export const SCENE_LAYER_ORDER = [
  "floor", "wall_shadow", "furniture", "decor", "life_traces",
  "lamp_pools_dim_overlay", "characters", "focus_marker", "dom_bubbles",
] as const satisfies readonly SceneLayer[];
export const STATIC_CACHE_LAYERS = SCENE_LAYER_ORDER.slice(0, 4);
export const STATIC_CACHE_TEXTURE_COUNT = 1;
export const SCENE_DYNAMIC_GRAPHICS_LIMIT = 30;

/**
 * Keep this in lockstep with the Graphics nodes composed by scene.tsx:
 * one life-trace batch, three global lighting shapes, one per lamp and room,
 * three per character (outline, fill, action plus prop), and one focus marker.
 */
export function sceneDynamicGraphicsCount(
  art: SceneArtV1,
  worldConfig: WorldConfig,
  characterCount: number,
): number {
  return 1 + 3 + art.lamps.length + worldConfig.scene.locations.length
    + characterCount * 3 + 1;
}

export interface SceneTickerLike {
  readonly start: () => void;
  readonly stop: () => void;
}

export interface SceneTickerApplicationLike {
  readonly ticker?: SceneTickerLike;
  readonly render: () => void;
}

/**
 * Apply the paused/running state only after Pixi has installed its ticker.
 * Returning false lets the caller retry after the asynchronous Application
 * initialisation finishes instead of dereferencing a missing ticker.
 */
export function applySceneTickerState(
  app: SceneTickerApplicationLike | null | undefined,
  isInitialised: boolean,
  paused: boolean,
): boolean {
  if (!isInitialised || app?.ticker === undefined) return false;
  if (paused) {
    app.ticker.stop();
    app.render();
  } else {
    app.ticker.start();
  }
  return true;
}

/** Event rows are a replay surface, so the engine-authored text is never rewritten here. */
export function formatCommittedEventText(event: CommittedEvent): string {
  return event.log_text;
}

export interface SceneEventReferenceAttributes {
  readonly "data-scene-event-id": string;
}

/**
 * Scene bubbles remain correlated with their committed event without joining
 * the chronological `[data-event-id]` stream owned by the event log.
 */
export function sceneEventReferenceAttributes(
  eventId: string,
): SceneEventReferenceAttributes {
  return { "data-scene-event-id": eventId };
}

const LAYER_ORDER = SCENE_LAYER_ORDER;
const BANDS = ["day", "dusk", "night", "late_night"] as const;
const WEATHER_GROUPS = ["clear", "rain"] as const;
const PALETTE_VALUES = {
  page: "#171A1D",
  surface: "#22262A",
  surface_raised: "#2B3035",
  surface_deep: "#1B1F22",
  ink: "#F1EEE8",
  ink_muted: "#B8B2A8",
  accent: "#79B8A8",
  info: "#8CAFE0",
  warning: "#E4B761",
  border: "#596168",
  focus: "#B8E1D6",
  xiaoqing: "#D78391",
  azhe: "#6EA4D0",
  wenwen: "#87B98B",
} as const;

function addIssue(
  context: ValidationContext,
  validator: number,
  path: string,
  message: string,
): void {
  context.issues.push({ validator, path, message });
}

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function objectValue(
  value: unknown,
  path: string,
  allowed: readonly string[],
  context: ValidationContext,
  required: readonly string[] = allowed,
): UnknownRecord {
  if (!isRecord(value)) {
    addIssue(context, 1, path, "必須是物件");
    return {};
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) addIssue(context, 1, `${path}.${key}`, "不允許未知欄位");
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) addIssue(context, 1, `${path}.${key}`, "缺少必要欄位");
  }
  return value;
}

function arrayValue(value: unknown, path: string, context: ValidationContext): readonly unknown[] {
  if (!Array.isArray(value)) {
    addIssue(context, 1, path, "必須是陣列");
    return [];
  }
  return value;
}

function stringValue(value: unknown, path: string, context: ValidationContext): string {
  if (typeof value !== "string" || value.length === 0) {
    addIssue(context, 1, path, "必須是非空字串");
    return "";
  }
  return value;
}

function enumValue<const T extends string>(
  value: unknown,
  path: string,
  allowed: readonly T[],
  context: ValidationContext,
): T {
  const parsed = stringValue(value, path, context);
  if (!allowed.some((entry) => entry === parsed)) {
    addIssue(context, 1, path, `必須是 ${allowed.join("、")} 其中之一`);
    return allowed[0] as T;
  }
  return parsed as T;
}

interface NumberRules {
  readonly min?: number;
  readonly max?: number;
  readonly positive?: boolean;
  readonly integer?: boolean;
  readonly exact?: number;
}

function numberValue(
  value: unknown,
  path: string,
  context: ValidationContext,
  rules: NumberRules = {},
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    addIssue(context, 1, path, "必須是有限數值");
    return 0;
  }
  if (rules.integer === true && !Number.isInteger(value)) addIssue(context, 1, path, "必須是整數");
  if (rules.positive === true && value <= 0) addIssue(context, 1, path, "必須大於 0");
  if (rules.min !== undefined && value < rules.min) addIssue(context, 1, path, `不得小於 ${rules.min}`);
  if (rules.max !== undefined && value > rules.max) addIssue(context, 1, path, `不得大於 ${rules.max}`);
  if (rules.exact !== undefined && value !== rules.exact) addIssue(context, 1, path, `必須等於 ${rules.exact}`);
  return value;
}

function booleanValue(value: unknown, path: string, context: ValidationContext): boolean {
  if (typeof value !== "boolean") {
    addIssue(context, 1, path, "必須是布林值");
    return false;
  }
  return value;
}

function hexValue(value: unknown, path: string, context: ValidationContext): void {
  const parsed = stringValue(value, path, context);
  if (!HEX_COLOR.test(parsed)) addIssue(context, 1, path, "必須是六位十六進位色碼（例如 #8CAFE0）");
}

function tupleValue(
  value: unknown,
  path: string,
  length: number,
  context: ValidationContext,
): readonly unknown[] {
  const parsed = arrayValue(value, path, context);
  if (parsed.length !== length) addIssue(context, 1, path, `必須恰有 ${length} 個元素`);
  return parsed;
}

function positionValue(value: unknown, path: string, context: ValidationContext): void {
  const parsed = objectValue(value, path, ["x", "y"], context);
  numberValue(parsed["x"], `${path}.x`, context);
  numberValue(parsed["y"], `${path}.y`, context);
}

function pixelSizeValue(value: unknown, path: string, context: ValidationContext): void {
  const parsed = objectValue(value, path, ["w", "h"], context);
  numberValue(parsed["w"], `${path}.w`, context, { positive: true });
  numberValue(parsed["h"], `${path}.h`, context, { positive: true });
}

function validateTraceSource(value: unknown, path: string, context: ValidationContext): void {
  const candidate = isRecord(value) ? value : {};
  const kind = candidate["kind"];
  if (kind === "object_occupied_by") {
    const parsed = objectValue(value, path, ["kind", "object_id"], context);
    stringValue(parsed["object_id"], `${path}.object_id`, context);
    return;
  }
  if (kind === "item_holder") {
    const parsed = objectValue(value, path, ["kind", "item_id"], context);
    stringValue(parsed["item_id"], `${path}.item_id`, context);
    return;
  }
  if (kind === "environment_weather" || kind === "sim_tick_band") {
    objectValue(value, path, ["kind"], context);
    return;
  }
  if (kind === "completed_affordance_count") {
    const parsed = objectValue(
      value,
      path,
      ["kind", "affordance_id", "join", "exclude_interrupted", "clamp_max"],
      context,
    );
    stringValue(parsed["affordance_id"], `${path}.affordance_id`, context);
    enumValue(
      parsed["join"],
      `${path}.join`,
      ["action_completed.cause_event_ids_to_action_started.affordance_id"],
      context,
    );
    if (booleanValue(parsed["exclude_interrupted"], `${path}.exclude_interrupted`, context) !== true) {
      addIssue(context, 1, `${path}.exclude_interrupted`, "必須固定為 true");
    }
    numberValue(parsed["clamp_max"], `${path}.clamp_max`, context, { positive: true, integer: true });
    return;
  }
  const parsed = objectValue(value, path, ["kind"], context);
  stringValue(parsed["kind"], `${path}.kind`, context);
  addIssue(context, 1, `${path}.kind`, "不是允許的生活痕跡資料來源");
}

function validateStructure(value: unknown, context: ValidationContext): void {
  const root = objectValue(
    value,
    "$",
    [
      "schema_version", "scene_id", "content_version", "grid", "palette", "layers",
      "walls", "doors", "door_render", "floors", "object_art", "decor", "lamps",
      "window", "lighting", "traces",
    ],
    context,
  );
  enumValue(root["schema_version"], "$.schema_version", ["scene-art.v1"], context);
  stringValue(root["scene_id"], "$.scene_id", context);
  stringValue(root["content_version"], "$.content_version", context);

  const grid = objectValue(
    root["grid"],
    "$.grid",
    ["width", "height", "tile_size_reference_px", "outer_wall_margin_px"],
    context,
  );
  const gridWidth = numberValue(grid["width"], "$.grid.width", context, { positive: true, integer: true });
  const gridHeight = numberValue(grid["height"], "$.grid.height", context, { positive: true, integer: true });
  numberValue(grid["tile_size_reference_px"], "$.grid.tile_size_reference_px", context, { positive: true });
  numberValue(grid["outer_wall_margin_px"], "$.grid.outer_wall_margin_px", context, { positive: true });

  const paletteKeys = Object.keys(PALETTE_VALUES);
  const palette = objectValue(root["palette"], "$.palette", paletteKeys, context);
  for (const key of paletteKeys) hexValue(palette[key], `$.palette.${key}`, context);

  const layers = arrayValue(root["layers"], "$.layers", context);
  layers.forEach((layer, index) => {
    enumValue(layer, `$.layers[${index}]`, LAYER_ORDER, context);
  });

  const walls = objectValue(
    root["walls"],
    "$.walls",
    [
      "fill_color", "edge_color", "shadow_color", "shadow_offset_px",
      "interior_render", "outer", "interior_tiles",
    ],
    context,
  );
  hexValue(walls["fill_color"], "$.walls.fill_color", context);
  hexValue(walls["edge_color"], "$.walls.edge_color", context);
  hexValue(walls["shadow_color"], "$.walls.shadow_color", context);
  positionValue(walls["shadow_offset_px"], "$.walls.shadow_offset_px", context);
  const interiorRender = objectValue(
    walls["interior_render"],
    "$.walls.interior_render",
    ["slab_thickness_ratio", "slab_alignment", "tile_remainder", "floor_shadow_black_mix"],
    context,
  );
  numberValue(
    interiorRender["slab_thickness_ratio"],
    "$.walls.interior_render.slab_thickness_ratio",
    context,
    { exact: 0.3778 },
  );
  enumValue(interiorRender["slab_alignment"], "$.walls.interior_render.slab_alignment", ["centered"], context);
  enumValue(
    interiorRender["tile_remainder"],
    "$.walls.interior_render.tile_remainder",
    ["adjoining_floor_shadow"],
    context,
  );
  numberValue(
    interiorRender["floor_shadow_black_mix"],
    "$.walls.interior_render.floor_shadow_black_mix",
    context,
    { exact: 0.48 },
  );
  arrayValue(walls["outer"], "$.walls.outer", context).forEach((entry, index) => {
    const path = `$.walls.outer[${index}]`;
    const parsed = objectValue(entry, path, ["side", "start", "end", "thickness_px"], context);
    const side = enumValue(parsed["side"], `${path}.side`, ["north", "east", "south", "west"], context);
    const sideLength = side === "north" || side === "south" ? gridWidth : gridHeight;
    const start = numberValue(parsed["start"], `${path}.start`, context, {
      min: 0,
      max: sideLength,
      integer: true,
    });
    const end = numberValue(parsed["end"], `${path}.end`, context, {
      min: 0,
      max: sideLength,
      integer: true,
    });
    if (start >= end) addIssue(context, 1, path, "start 必須小於 end");
    numberValue(parsed["thickness_px"], `${path}.thickness_px`, context, { positive: true });
  });
  arrayValue(walls["interior_tiles"], "$.walls.interior_tiles", context).forEach((entry, index) => {
    positionValue(entry, `$.walls.interior_tiles[${index}]`, context);
  });

  arrayValue(root["doors"], "$.doors", context).forEach((entry, index) => {
    const path = `$.doors[${index}]`;
    const parsed = objectValue(
      entry,
      path,
      ["door_id", "tile", "connects", "orientation", "style"],
      context,
    );
    stringValue(parsed["door_id"], `${path}.door_id`, context);
    positionValue(parsed["tile"], `${path}.tile`, context);
    const connects = tupleValue(parsed["connects"], `${path}.connects`, 2, context);
    connects.forEach((endpoint, endpointIndex) => {
      stringValue(endpoint, `${path}.connects[${endpointIndex}]`, context);
    });
    enumValue(parsed["orientation"], `${path}.orientation`, ["north_south", "east_west"], context);
    enumValue(parsed["style"], `${path}.style`, ["wood", "frosted", "open_frame", "front_door"], context);
  });

  const doorRender = objectValue(
    root["door_render"],
    "$.door_render",
    ["tile_fill", "threshold_strip_ratio", "door_leaf", "swing_arc", "maximum_lightness"],
    context,
  );
  enumValue(doorRender["tile_fill"], "$.door_render.tile_fill", ["darker_adjoining_floor"], context);
  numberValue(doorRender["threshold_strip_ratio"], "$.door_render.threshold_strip_ratio", context, { exact: 0.1111 });
  enumValue(doorRender["door_leaf"], "$.door_render.door_leaf", ["thin_line"], context);
  enumValue(doorRender["swing_arc"], "$.door_render.swing_arc", ["quarter_circle"], context);
  enumValue(
    doorRender["maximum_lightness"],
    "$.door_render.maximum_lightness",
    ["darker_adjoining_floor"],
    context,
  );

  arrayValue(root["floors"], "$.floors", context).forEach((entry, index) => {
    const path = `$.floors[${index}]`;
    const parsed = objectValue(
      entry,
      path,
      ["location_id", "material", "base_color", "line_color", "pattern_scale_px"],
      context,
    );
    stringValue(parsed["location_id"], `${path}.location_id`, context);
    stringValue(parsed["material"], `${path}.material`, context);
    hexValue(parsed["base_color"], `${path}.base_color`, context);
    hexValue(parsed["line_color"], `${path}.line_color`, context);
    numberValue(parsed["pattern_scale_px"], `${path}.pattern_scale_px`, context, { positive: true });
  });

  arrayValue(root["object_art"], "$.object_art", context).forEach((entry, index) => {
    const path = `$.object_art[${index}]`;
    const parsed = objectValue(
      entry,
      path,
      ["object_id", "visual_key", "facing", "footprint_tiles", "stand_tiles"],
      context,
    );
    stringValue(parsed["object_id"], `${path}.object_id`, context);
    stringValue(parsed["visual_key"], `${path}.visual_key`, context);
    enumValue(parsed["facing"], `${path}.facing`, FACING_VALUES, context);
    arrayValue(parsed["footprint_tiles"], `${path}.footprint_tiles`, context).forEach((tile, tileIndex) => {
      positionValue(tile, `${path}.footprint_tiles[${tileIndex}]`, context);
    });
    arrayValue(parsed["stand_tiles"], `${path}.stand_tiles`, context).forEach((tile, tileIndex) => {
      positionValue(tile, `${path}.stand_tiles[${tileIndex}]`, context);
    });
  });

  arrayValue(root["decor"], "$.decor", context).forEach((entry, index) => {
    const path = `$.decor[${index}]`;
    const parsed = objectValue(
      entry,
      path,
      ["decor_id", "location_id", "kind", "tile", "offset_px", "size_px", "layer"],
      context,
    );
    stringValue(parsed["decor_id"], `${path}.decor_id`, context);
    stringValue(parsed["location_id"], `${path}.location_id`, context);
    stringValue(parsed["kind"], `${path}.kind`, context);
    positionValue(parsed["tile"], `${path}.tile`, context);
    positionValue(parsed["offset_px"], `${path}.offset_px`, context);
    pixelSizeValue(parsed["size_px"], `${path}.size_px`, context);
    enumValue(parsed["layer"], `${path}.layer`, ["furniture", "decor", "life_traces"], context);
  });

  arrayValue(root["lamps"], "$.lamps", context).forEach((entry, index) => {
    const path = `$.lamps[${index}]`;
    const parsed = objectValue(
      entry,
      path,
      [
        "lamp_id", "location_id", "center_tile", "offset_px", "radius_px", "color",
        "max_opacity", "occupied_by_object_id",
      ],
      context,
      ["lamp_id", "location_id", "center_tile", "offset_px", "radius_px", "color", "max_opacity"],
    );
    stringValue(parsed["lamp_id"], `${path}.lamp_id`, context);
    stringValue(parsed["location_id"], `${path}.location_id`, context);
    positionValue(parsed["center_tile"], `${path}.center_tile`, context);
    positionValue(parsed["offset_px"], `${path}.offset_px`, context);
    const radius = objectValue(parsed["radius_px"], `${path}.radius_px`, ["x", "y"], context);
    numberValue(radius["x"], `${path}.radius_px.x`, context, { positive: true });
    numberValue(radius["y"], `${path}.radius_px.y`, context, { positive: true });
    hexValue(parsed["color"], `${path}.color`, context);
    numberValue(parsed["max_opacity"], `${path}.max_opacity`, context, { min: 0, max: 1 });
    if (Object.hasOwn(parsed, "occupied_by_object_id")) {
      stringValue(parsed["occupied_by_object_id"], `${path}.occupied_by_object_id`, context);
    }
  });

  const windowValue = objectValue(
    root["window"],
    "$.window",
    [
      "object_id", "edge", "tile_span", "frame_color", "rain_color",
      "rain_streaks_static", "rain_streaks_default_animated", "daylight_wash",
    ],
    context,
  );
  stringValue(windowValue["object_id"], "$.window.object_id", context);
  enumValue(windowValue["edge"], "$.window.edge", ["north", "east", "south", "west"], context);
  const tileSpan = objectValue(windowValue["tile_span"], "$.window.tile_span", ["from", "to"], context);
  positionValue(tileSpan["from"], "$.window.tile_span.from", context);
  positionValue(tileSpan["to"], "$.window.tile_span.to", context);
  hexValue(windowValue["frame_color"], "$.window.frame_color", context);
  hexValue(windowValue["rain_color"], "$.window.rain_color", context);
  booleanValue(windowValue["rain_streaks_static"], "$.window.rain_streaks_static", context);
  booleanValue(windowValue["rain_streaks_default_animated"], "$.window.rain_streaks_default_animated", context);
  const daylightWash = objectValue(
    windowValue["daylight_wash"],
    "$.window.daylight_wash",
    ["edge", "opacity", "states"],
    context,
  );
  enumValue(daylightWash["edge"], "$.window.daylight_wash.edge", ["south"], context);
  numberValue(daylightWash["opacity"], "$.window.daylight_wash.opacity", context, { exact: 0.13 });
  const daylightStates = tupleValue(daylightWash["states"], "$.window.daylight_wash.states", 1, context);
  enumValue(daylightStates[0], "$.window.daylight_wash.states[0]", ["day"], context);

  const lighting = objectValue(root["lighting"], "$.lighting", ["time_bands", "states", "focus"], context);
  arrayValue(lighting["time_bands"], "$.lighting.time_bands", context).forEach((entry, index) => {
    const path = `$.lighting.time_bands[${index}]`;
    const parsed = objectValue(entry, path, ["band", "start_minute", "end_minute"], context);
    enumValue(parsed["band"], `${path}.band`, BANDS, context);
    numberValue(parsed["start_minute"], `${path}.start_minute`, context);
    numberValue(parsed["end_minute"], `${path}.end_minute`, context);
  });
  arrayValue(lighting["states"], "$.lighting.states", context).forEach((entry, index) => {
    const path = `$.lighting.states[${index}]`;
    const parsed = objectValue(
      entry,
      path,
      [
        "band", "weather", "window_color", "window_opacity", "ambient_tint",
        "ambient_opacity", "lamp_multiplier", "rain_streaks", "non_focus_floor_lstar_target",
      ],
      context,
      [
        "band", "weather", "window_color", "window_opacity", "ambient_tint",
        "ambient_opacity", "lamp_multiplier", "rain_streaks",
      ],
    );
    enumValue(parsed["band"], `${path}.band`, BANDS, context);
    enumValue(parsed["weather"], `${path}.weather`, WEATHER_GROUPS, context);
    hexValue(parsed["window_color"], `${path}.window_color`, context);
    numberValue(parsed["window_opacity"], `${path}.window_opacity`, context, { min: 0, max: 1 });
    hexValue(parsed["ambient_tint"], `${path}.ambient_tint`, context);
    numberValue(parsed["ambient_opacity"], `${path}.ambient_opacity`, context, { min: 0, max: 1 });
    numberValue(parsed["lamp_multiplier"], `${path}.lamp_multiplier`, context, { min: 0, max: 1 });
    booleanValue(parsed["rain_streaks"], `${path}.rain_streaks`, context);
    if (Object.hasOwn(parsed, "non_focus_floor_lstar_target")) {
      const target = tupleValue(
        parsed["non_focus_floor_lstar_target"],
        `${path}.non_focus_floor_lstar_target`,
        2,
        context,
      );
      numberValue(target[0], `${path}.non_focus_floor_lstar_target[0]`, context, { min: 0, max: 100 });
      numberValue(target[1], `${path}.non_focus_floor_lstar_target[1]`, context, { min: 0, max: 100 });
    }
  });
  const focus = objectValue(
    lighting["focus"],
    "$.lighting.focus",
    [
      "max_focuses", "non_focus_luminance", "fade_ms", "reduced_motion_fade_ms",
      "minimum_change_interval_ms", "short_event_policy", "character_floor_contrast_min",
    ],
    context,
  );
  numberValue(focus["max_focuses"], "$.lighting.focus.max_focuses", context, { exact: 1 });
  numberValue(focus["non_focus_luminance"], "$.lighting.focus.non_focus_luminance", context, { exact: 0.625 });
  numberValue(focus["fade_ms"], "$.lighting.focus.fade_ms", context, { exact: 180 });
  numberValue(focus["reduced_motion_fade_ms"], "$.lighting.focus.reduced_motion_fade_ms", context, { exact: 0 });
  numberValue(
    focus["minimum_change_interval_ms"],
    "$.lighting.focus.minimum_change_interval_ms",
    context,
    { exact: 1000 },
  );
  enumValue(
    focus["short_event_policy"],
    "$.lighting.focus.short_event_policy",
    ["retain_previous_focus"],
    context,
  );
  numberValue(
    focus["character_floor_contrast_min"],
    "$.lighting.focus.character_floor_contrast_min",
    context,
    { exact: 3 },
  );

  arrayValue(root["traces"], "$.traces", context).forEach((entry, index) => {
    const path = `$.traces[${index}]`;
    const parsed = objectValue(
      entry,
      path,
      ["trace_id", "location_id", "kind", "tile", "offset_px", "source", "states"],
      context,
    );
    stringValue(parsed["trace_id"], `${path}.trace_id`, context);
    stringValue(parsed["location_id"], `${path}.location_id`, context);
    stringValue(parsed["kind"], `${path}.kind`, context);
    positionValue(parsed["tile"], `${path}.tile`, context);
    positionValue(parsed["offset_px"], `${path}.offset_px`, context);
    validateTraceSource(parsed["source"], `${path}.source`, context);
    arrayValue(parsed["states"], `${path}.states`, context).forEach((state, stateIndex) => {
      const statePath = `${path}.states[${stateIndex}]`;
      const stateValue = objectValue(state, statePath, ["when", "visual"], context);
      stringValue(stateValue["when"], `${statePath}.when`, context);
      stringValue(stateValue["visual"], `${statePath}.visual`, context);
    });
  });
}

function tileKey(position: ScenePosition): string {
  return `${position.x},${position.y}`;
}

function isInsideGrid(position: ScenePosition, width: number, height: number): boolean {
  return Number.isInteger(position.x)
    && Number.isInteger(position.y)
    && position.x >= 0
    && position.x < width
    && position.y >= 0
    && position.y < height;
}

function isInsideLocation(
  position: ScenePosition,
  location: WorldConfig["scene"]["locations"][number],
): boolean {
  const { x, y, w, h } = location.bounds;
  return position.x >= x && position.x < x + w && position.y >= y && position.y < y + h;
}

function locationAt(
  worldConfig: WorldConfig,
  position: ScenePosition,
): WorldConfig["scene"]["locations"][number] | undefined {
  return worldConfig.scene.locations.find((location) => isInsideLocation(position, location));
}

function validateUnique(
  entries: readonly { readonly id: string; readonly path: string }[],
  validator: number,
  label: string,
  context: ValidationContext,
): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) addIssue(context, validator, entry.path, `${label} 不得重複：${entry.id}`);
    seen.add(entry.id);
  }
}

function validateTileCollectionUnique(
  positions: readonly { readonly tile: ScenePosition; readonly path: string }[],
  validator: number,
  label: string,
  context: ValidationContext,
): void {
  const seen = new Set<string>();
  for (const entry of positions) {
    const key = tileKey(entry.tile);
    if (seen.has(key)) addIssue(context, validator, entry.path, `${label} 含重複座標 (${key})`);
    seen.add(key);
  }
}

function adjacentTiles(position: ScenePosition, width: number, height: number): ScenePosition[] {
  return [
    { x: position.x + 1, y: position.y },
    { x: position.x - 1, y: position.y },
    { x: position.x, y: position.y + 1 },
    { x: position.x, y: position.y - 1 },
  ].filter((entry) => isInsideGrid(entry, width, height));
}

function reachableTiles(
  start: ScenePosition,
  width: number,
  height: number,
  blocked: ReadonlySet<string>,
): Set<string> {
  const reached = new Set<string>();
  if (!isInsideGrid(start, width, height) || blocked.has(tileKey(start))) return reached;
  const queue: ScenePosition[] = [start];
  reached.add(tileKey(start));
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    if (current === undefined) continue;
    for (const next of adjacentTiles(current, width, height)) {
      const key = tileKey(next);
      if (blocked.has(key) || reached.has(key)) continue;
      reached.add(key);
      queue.push(next);
    }
  }
  return reached;
}

function equalColor(left: string, right: string): boolean {
  return left.toUpperCase() === right.toUpperCase();
}

function validateSemanticRulesTwoThroughEight(
  art: SceneArtV1,
  worldConfig: WorldConfig,
  context: ValidationContext,
): void {
  const worldGrid = worldConfig.scene.grid;
  const width = worldGrid.width;
  const height = worldGrid.height;

  if (art.scene_id !== worldConfig.scene.scene_id) {
    addIssue(context, 2, "$.scene_id", `必須等於 WorldConfig 的 ${worldConfig.scene.scene_id}`);
  }
  const artVersion = sceneArtVersionForWorld(worldConfig);
  if (art.content_version !== artVersion) {
    addIssue(context, 2, "$.content_version", `必須等於 WorldConfig 的場景範本版本 ${artVersion}`);
  }
  if (art.grid.width !== width) addIssue(context, 2, "$.grid.width", `必須等於 WorldConfig 的 ${width}`);
  if (art.grid.height !== height) addIssue(context, 2, "$.grid.height", `必須等於 WorldConfig 的 ${height}`);

  const gridPositions: { readonly tile: ScenePosition; readonly path: string }[] = [];
  worldGrid.blocked_tiles.forEach((tile, index) => {
    gridPositions.push({ tile, path: `WorldConfig.scene.grid.blocked_tiles[${index}]` });
  });
  worldConfig.scene.objects.forEach((object, index) => {
    gridPositions.push({ tile: object.tile, path: `WorldConfig.scene.objects[${index}].tile` });
  });
  art.walls.interior_tiles.forEach((tile, index) => {
    gridPositions.push({ tile, path: `$.walls.interior_tiles[${index}]` });
  });
  art.doors.forEach((door, index) => {
    gridPositions.push({ tile: door.tile, path: `$.doors[${index}].tile` });
  });
  art.object_art.forEach((object, objectIndex) => {
    object.footprint_tiles.forEach((tile, tileIndex) => {
      gridPositions.push({ tile, path: `$.object_art[${objectIndex}].footprint_tiles[${tileIndex}]` });
    });
    object.stand_tiles.forEach((tile, tileIndex) => {
      gridPositions.push({ tile, path: `$.object_art[${objectIndex}].stand_tiles[${tileIndex}]` });
    });
  });
  art.decor.forEach((decor, index) => {
    gridPositions.push({ tile: decor.tile, path: `$.decor[${index}].tile` });
  });
  art.lamps.forEach((lamp, index) => {
    gridPositions.push({ tile: lamp.center_tile, path: `$.lamps[${index}].center_tile` });
  });
  art.traces.forEach((trace, index) => {
    gridPositions.push({ tile: trace.tile, path: `$.traces[${index}].tile` });
  });
  for (const entry of gridPositions) {
    if (!Number.isInteger(entry.tile.x) || !Number.isInteger(entry.tile.y)) {
      addIssue(context, 3, entry.path, "格線位置必須使用整數座標");
    } else if (!isInsideGrid(entry.tile, width, height)) {
      addIssue(context, 3, entry.path, `座標必須位於 ${width}×${height} 格線內`);
    }
  }
  const windowEndpoints = [
    { tile: art.window.tile_span.from, path: "$.window.tile_span.from" },
    { tile: art.window.tile_span.to, path: "$.window.tile_span.to" },
  ];
  for (const endpoint of windowEndpoints) {
    if (!Number.isInteger(endpoint.tile.x) || !Number.isInteger(endpoint.tile.y)) {
      addIssue(context, 3, endpoint.path, "窗框座標必須使用整數");
      continue;
    }
    const valid = art.window.edge === "north"
      ? endpoint.tile.y === 0 && endpoint.tile.x >= 0 && endpoint.tile.x < width
      : art.window.edge === "south"
        ? endpoint.tile.y === height && endpoint.tile.x >= 0 && endpoint.tile.x < width
        : art.window.edge === "west"
          ? endpoint.tile.x === 0 && endpoint.tile.y >= 0 && endpoint.tile.y < height
          : endpoint.tile.x === width && endpoint.tile.y >= 0 && endpoint.tile.y < height;
    if (!valid) addIssue(context, 3, endpoint.path, `必須位於宣告的 ${art.window.edge} 格線邊界`);
  }

  validateUnique(art.doors.map((entry, index) => ({ id: entry.door_id, path: `$.doors[${index}].door_id` })), 4, "door_id", context);
  validateUnique(art.decor.map((entry, index) => ({ id: entry.decor_id, path: `$.decor[${index}].decor_id` })), 4, "decor_id", context);
  validateUnique(art.lamps.map((entry, index) => ({ id: entry.lamp_id, path: `$.lamps[${index}].lamp_id` })), 4, "lamp_id", context);
  validateUnique(art.traces.map((entry, index) => ({ id: entry.trace_id, path: `$.traces[${index}].trace_id` })), 4, "trace_id", context);
  validateUnique(art.object_art.map((entry, index) => ({ id: entry.object_id, path: `$.object_art[${index}].object_id` })), 4, "object_art.object_id", context);

  const locationIds = new Set(worldConfig.scene.locations.map((entry) => entry.location_id));
  const objectIds = new Set(worldConfig.scene.objects.map((entry) => entry.object_id));
  const itemIds = new Set(worldConfig.items.map((entry) => entry.item_id));
  const affordanceIds = new Set(worldConfig.scene.objects.flatMap((object) =>
    object.affordances.map((affordance) => affordance.affordance_id)));
  validateUnique(worldConfig.scene.locations.map((entry, index) => ({ id: entry.location_id, path: `WorldConfig.scene.locations[${index}].location_id` })), 4, "location_id", context);
  validateUnique(worldConfig.scene.objects.map((entry, index) => ({ id: entry.object_id, path: `WorldConfig.scene.objects[${index}].object_id` })), 4, "object_id", context);
  validateUnique(worldConfig.items.map((entry, index) => ({ id: entry.item_id, path: `WorldConfig.items[${index}].item_id` })), 4, "item_id", context);
  const affordanceEntries = worldConfig.scene.objects.flatMap((object, objectIndex) =>
    object.affordances.map((affordance, affordanceIndex) => ({
      id: affordance.affordance_id,
      path: `WorldConfig.scene.objects[${objectIndex}].affordances[${affordanceIndex}].affordance_id`,
    })));
  validateUnique(affordanceEntries, 4, "affordance_id", context);

  const requireRef = (
    exists: boolean,
    path: string,
    type: string,
    id: string,
  ): void => {
    if (!exists) addIssue(context, 4, path, `引用不存在的 ${type}：${id}`);
  };
  worldConfig.scene.objects.forEach((object, index) => {
    requireRef(locationIds.has(object.location_id), `WorldConfig.scene.objects[${index}].location_id`, "location", object.location_id);
  });
  art.doors.forEach((door, index) => {
    door.connects.forEach((endpoint, endpointIndex) => {
      requireRef(endpoint === "outside" || locationIds.has(endpoint), `$.doors[${index}].connects[${endpointIndex}]`, "location", endpoint);
    });
  });
  art.floors.forEach((floor, index) => {
    requireRef(locationIds.has(floor.location_id), `$.floors[${index}].location_id`, "location", floor.location_id);
  });
  art.object_art.forEach((object, index) => {
    requireRef(objectIds.has(object.object_id), `$.object_art[${index}].object_id`, "object", object.object_id);
  });
  art.decor.forEach((decor, index) => {
    requireRef(locationIds.has(decor.location_id), `$.decor[${index}].location_id`, "location", decor.location_id);
  });
  art.lamps.forEach((lamp, index) => {
    requireRef(locationIds.has(lamp.location_id), `$.lamps[${index}].location_id`, "location", lamp.location_id);
    if (lamp.occupied_by_object_id !== undefined) {
      requireRef(objectIds.has(lamp.occupied_by_object_id), `$.lamps[${index}].occupied_by_object_id`, "object", lamp.occupied_by_object_id);
    }
  });
  requireRef(objectIds.has(art.window.object_id), "$.window.object_id", "object", art.window.object_id);
  art.traces.forEach((trace, index) => {
    requireRef(locationIds.has(trace.location_id), `$.traces[${index}].location_id`, "location", trace.location_id);
    if (trace.source.kind === "object_occupied_by") {
      requireRef(objectIds.has(trace.source.object_id), `$.traces[${index}].source.object_id`, "object", trace.source.object_id);
    } else if (trace.source.kind === "item_holder") {
      requireRef(itemIds.has(trace.source.item_id), `$.traces[${index}].source.item_id`, "item", trace.source.item_id);
    } else if (trace.source.kind === "completed_affordance_count") {
      requireRef(affordanceIds.has(trace.source.affordance_id), `$.traces[${index}].source.affordance_id`, "affordance", trace.source.affordance_id);
    }
  });

  if (worldConfig.scene.locations.length !== 8) {
    addIssue(context, 5, "WorldConfig.scene.locations", "apt4.0 必須恰有 8 個 location");
  }
  const ownedTiles = new Map<string, string>();
  worldConfig.scene.locations.forEach((location, index) => {
    const path = `WorldConfig.scene.locations[${index}].bounds`;
    const { x, y, w, h } = location.bounds;
    const validBounds = [x, y, w, h].every(Number.isInteger)
      && x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height;
    if (!validBounds) {
      addIssue(context, 5, path, "bounds 必須是格線內的正整數矩形");
      return;
    }
    if (w * h > 40) addIssue(context, 5, path, "location 面積不得超過 40 格");
    for (let tileY = y; tileY < y + h; tileY += 1) {
      for (let tileX = x; tileX < x + w; tileX += 1) {
        const key = `${tileX},${tileY}`;
        const previous = ownedTiles.get(key);
        if (previous !== undefined) addIssue(context, 5, path, `與 ${previous} 在 (${key}) 重疊`);
        else ownedTiles.set(key, location.location_id);
      }
    }
  });
  art.walls.interior_tiles.forEach((tile, index) => {
    const owner = ownedTiles.get(tileKey(tile));
    if (owner !== undefined) addIssue(context, 5, `$.walls.interior_tiles[${index}]`, `牆格不得屬於 location ${owner}`);
  });

  const floorIds = art.floors.map((entry) => entry.location_id);
  if (floorIds.length !== locationIds.size) addIssue(context, 6, "$.floors", "每個 location 必須恰有一筆 floor，且不得多出");
  for (const id of locationIds) {
    if (floorIds.filter((entry) => entry === id).length !== 1) addIssue(context, 6, "$.floors", `location ${id} 必須恰有一筆 floor`);
  }
  const artObjectIds = art.object_art.map((entry) => entry.object_id);
  if (artObjectIds.length !== objectIds.size) addIssue(context, 6, "$.object_art", "每個 WorldConfig object 必須恰有一筆 object_art，且不得多出");
  for (const id of objectIds) {
    if (artObjectIds.filter((entry) => entry === id).length !== 1) addIssue(context, 6, "$.object_art", `object ${id} 必須恰有一筆 object_art`);
  }

  const blockedSet = new Set(worldGrid.blocked_tiles.map(tileKey));
  const wallSet = new Set(art.walls.interior_tiles.map(tileKey));
  const footprintEntries: { readonly tile: ScenePosition; readonly path: string }[] = [];
  const occupiedFootprints = new Map<string, string>();
  worldConfig.scene.objects.forEach((object, objectIndex) => {
    const objectArtIndex = art.object_art.findIndex((entry) => entry.object_id === object.object_id);
    const objectArt = art.object_art[objectArtIndex];
    if (objectArt === undefined) return;
    const objectLocation = worldConfig.scene.locations.find((entry) => entry.location_id === object.location_id);
    if (!objectArt.footprint_tiles.some((tile) => tileKey(tile) === tileKey(object.tile))) {
      addIssue(context, 7, `$.object_art[${objectArtIndex}].footprint_tiles`, `必須包含 ${object.object_id} 的 anchor`);
    }
    objectArt.footprint_tiles.forEach((tile, tileIndex) => {
      const path = `$.object_art[${objectArtIndex}].footprint_tiles[${tileIndex}]`;
      const key = tileKey(tile);
      footprintEntries.push({ tile, path });
      if (objectLocation === undefined || !isInsideLocation(tile, objectLocation)) {
        addIssue(context, 7, path, `必須位於 object 所屬 location ${object.location_id}`);
      }
      const previous = occupiedFootprints.get(key);
      if (previous !== undefined && previous !== object.object_id) {
        addIssue(context, 7, path, `與 ${previous} 的 footprint 重疊`);
      } else {
        occupiedFootprints.set(key, object.object_id);
      }
      if (wallSet.has(key)) addIssue(context, 7, path, "footprint 不得與牆格重疊");
      if (!blockedSet.has(key)) addIssue(context, 7, path, "footprint 必須列入 WorldConfig blocked_tiles");
    });
    void objectIndex;
  });

  validateTileCollectionUnique(
    worldGrid.blocked_tiles.map((tile, index) => ({ tile, path: `WorldConfig.scene.grid.blocked_tiles[${index}]` })),
    8,
    "blocked_tiles",
    context,
  );
  validateTileCollectionUnique(
    art.walls.interior_tiles.map((tile, index) => ({ tile, path: `$.walls.interior_tiles[${index}]` })),
    8,
    "interior_tiles",
    context,
  );
  validateTileCollectionUnique(footprintEntries, 8, "footprint_tiles", context);
  const derivedBlocked = new Set([...wallSet, ...footprintEntries.map((entry) => tileKey(entry.tile))]);
  for (const key of blockedSet) {
    if (!derivedBlocked.has(key)) addIssue(context, 8, "WorldConfig.scene.grid.blocked_tiles", `含未被牆或 footprint 解釋的格子 (${key})`);
  }
  for (const key of derivedBlocked) {
    if (!blockedSet.has(key)) addIssue(context, 8, "WorldConfig.scene.grid.blocked_tiles", `缺少牆或 footprint 格子 (${key})`);
  }
  if (sceneArtVersionForWorld(worldConfig) === "apt4.0") {
    if (wallSet.size !== 51) addIssue(context, 8, "$.walls.interior_tiles", `apt4.0 必須有 51 格牆，目前為 ${wallSet.size}`);
    const footprintSet = new Set(footprintEntries.map((entry) => tileKey(entry.tile)));
    if (footprintSet.size !== 17) addIssue(context, 8, "$.object_art", `apt4.0 必須有 17 格 footprint，目前為 ${footprintSet.size}`);
    if (derivedBlocked.size !== 68 || blockedSet.size !== 68) {
      addIssue(context, 8, "WorldConfig.scene.grid.blocked_tiles", "apt4.0 推導與實際 blocked_tiles 都必須恰有 68 格");
    }
  }
}

function validateSemanticRulesNineThroughEighteen(
  art: SceneArtV1,
  worldConfig: WorldConfig,
  options: SceneArtValidationOptions,
  context: ValidationContext,
): void {
  const width = worldConfig.scene.grid.width;
  const height = worldConfig.scene.grid.height;
  const start = { x: 0, y: 5 } as const;
  const blockedSet = new Set(worldConfig.scene.grid.blocked_tiles.map(tileKey));
  const locationIds = new Set(worldConfig.scene.locations.map((entry) => entry.location_id));

  worldConfig.scene.objects.forEach((object) => {
    const objectArtIndex = art.object_art.findIndex((entry) => entry.object_id === object.object_id);
    const objectArt = art.object_art[objectArtIndex];
    if (objectArt === undefined) return;
    const maxCapacity = object.affordances.reduce(
      (highest, affordance) => Math.max(highest, affordance.capacity),
      0,
    );
    if (objectArt.stand_tiles.length !== maxCapacity) {
      addIssue(
        context,
        9,
        `$.object_art[${objectArtIndex}].stand_tiles`,
        `席位數必須等於最大 capacity ${maxCapacity}`,
      );
    }
    validateTileCollectionUnique(
      objectArt.stand_tiles.map((tile, index) => ({
        tile,
        path: `$.object_art[${objectArtIndex}].stand_tiles[${index}]`,
      })),
      9,
      `${object.object_id} stand_tiles`,
      context,
    );
    const objectLocation = worldConfig.scene.locations.find((entry) => entry.location_id === object.location_id);
    objectArt.stand_tiles.forEach((tile, tileIndex) => {
      const path = `$.object_art[${objectArtIndex}].stand_tiles[${tileIndex}]`;
      if (blockedSet.has(tileKey(tile))) addIssue(context, 9, path, "席位必須可走，不能列在 blocked_tiles");
      if (objectLocation === undefined || !isInsideLocation(tile, objectLocation)) {
        addIssue(context, 9, path, `席位必須位於 object 所屬 location ${object.location_id}`);
      }
      const distance = Math.abs(tile.x - object.tile.x) + Math.abs(tile.y - object.tile.y);
      if (distance > 1) addIssue(context, 9, path, "席位與 object anchor 的 Manhattan distance 必須 ≤1");
    });

    const sequentiallyBlocked = new Set(blockedSet);
    objectArt.stand_tiles.forEach((tile, tileIndex) => {
      const reached = reachableTiles(start, width, height, sequentiallyBlocked);
      if (!reached.has(tileKey(tile))) {
        addIssue(
          context,
          10,
          `$.object_art[${objectArtIndex}].stand_tiles[${tileIndex}]`,
          "從 (0,5) 出發且先前席位已占用時仍必須可達",
        );
      }
      sequentiallyBlocked.add(tileKey(tile));
    });
  });

  const reached = reachableTiles(start, width, height, blockedSet);
  const walkableCount = width * height - blockedSet.size;
  if (reached.size !== walkableCount) {
    addIssue(context, 11, "WorldConfig.scene.grid", `全圖可走格應全部連通，目前 ${reached.size}/${walkableCount}`);
  }
  if (sceneArtVersionForWorld(worldConfig) === "apt4.0"
      && (reached.size !== 172 || walkableCount !== 172)) {
    addIssue(context, 11, "WorldConfig.scene.grid", `apt4.0 必須可達 172/172 格，目前 ${reached.size}/${walkableCount}`);
  }

  art.doors.forEach((door, index) => {
    const path = `$.doors[${index}]`;
    const key = tileKey(door.tile);
    if (blockedSet.has(key)) addIssue(context, 12, `${path}.tile`, "門洞必須可走，不能列在 blocked_tiles");
    if (!reached.has(key)) addIssue(context, 12, `${path}.tile`, "門洞必須可由 (0,5) 到達");
    const outsideCount = door.connects.filter((entry) => entry === "outside").length;
    if (outsideCount > 0) {
      if (outsideCount !== 1 || !door.connects.some((entry) => locationIds.has(entry))) {
        addIssue(context, 12, `${path}.connects`, "外門必須連接一個 location 與 outside");
      }
      const onBoundary = door.tile.x === 0
        || door.tile.x === width - 1
        || door.tile.y === 0
        || door.tile.y === height - 1;
      if (!onBoundary) addIssue(context, 12, `${path}.tile`, "外門必須位於格線邊界");
      const insideId = door.connects.find((entry) => entry !== "outside");
      const owner = locationAt(worldConfig, door.tile)?.location_id;
      if (insideId !== undefined && owner !== insideId) {
        addIssue(context, 12, `${path}.tile`, `外門 tile 必須屬於 ${insideId}`);
      }
      if (door.door_id !== "d_front" || door.style !== "front_door") {
        addIssue(context, 12, path, "apt4.0 的 outside 連線只能是 front_door 樣式的 d_front");
      }
      return;
    }
    const [leftId, rightId] = door.connects;
    if (leftId === rightId) addIssue(context, 12, `${path}.connects`, "室內門兩端不得相同");
    const adjacentOwners = new Set(
      adjacentTiles(door.tile, width, height)
        .map((tile) => locationAt(worldConfig, tile)?.location_id)
        .filter((entry): entry is string => entry !== undefined),
    );
    if (!adjacentOwners.has(leftId) || !adjacentOwners.has(rightId)) {
      addIssue(context, 12, `${path}.tile`, `四鄰格必須同時接觸 ${leftId} 與 ${rightId}`);
    }
  });

  worldConfig.scene.locations.forEach((location, index) => {
    const path = `WorldConfig.scene.locations[${index}].connects_to`;
    const seen = new Set<string>();
    for (const targetId of location.connects_to) {
      if (!locationIds.has(targetId)) addIssue(context, 13, path, `引用不存在的 location：${targetId}`);
      if (targetId === location.location_id) addIssue(context, 13, path, "connects_to 不得連到自己");
      if (seen.has(targetId)) addIssue(context, 13, path, `connects_to 不得重複：${targetId}`);
      seen.add(targetId);
      const target = worldConfig.scene.locations.find((entry) => entry.location_id === targetId);
      if (target !== undefined && !target.connects_to.includes(location.location_id)) {
        addIssue(context, 13, path, `${location.location_id} ↔ ${targetId} 必須雙向列出`);
      }
    }
  });
  art.doors.forEach((door, index) => {
    if (door.connects.includes("outside")) return;
    const [leftId, rightId] = door.connects;
    const left = worldConfig.scene.locations.find((entry) => entry.location_id === leftId);
    const right = worldConfig.scene.locations.find((entry) => entry.location_id === rightId);
    if (left !== undefined && right !== undefined
      && (!left.connects_to.includes(rightId) || !right.connects_to.includes(leftId))) {
      addIssue(context, 13, `$.doors[${index}].connects`, "室內門兩端必須出現在雙方 connects_to");
    }
  });

  if (art.layers.length !== LAYER_ORDER.length
    || art.layers.some((layer, index) => layer !== LAYER_ORDER[index])) {
    addIssue(context, 14, "$.layers", `圖層順序必須精確為 ${LAYER_ORDER.join(" → ")}`);
  }
  art.decor.forEach((decor, index) => {
    if (!art.layers.includes(decor.layer)) addIssue(context, 14, `$.decor[${index}].layer`, "decor layer 必須存在於固定圖層順序");
  });

  if (art.lighting.time_bands.length !== BANDS.length) {
    addIssue(context, 15, "$.lighting.time_bands", "必須恰有四個 time band");
  }
  validateUnique(
    art.lighting.time_bands.map((entry, index) => ({ id: entry.band, path: `$.lighting.time_bands[${index}].band` })),
    15,
    "time band",
    context,
  );
  const minuteCoverage = Array.from({ length: 1440 }, () => 0);
  art.lighting.time_bands.forEach((timeBand, index) => {
    const path = `$.lighting.time_bands[${index}]`;
    const { start_minute: bandStart, end_minute: bandEnd } = timeBand;
    if (!Number.isInteger(bandStart) || !Number.isInteger(bandEnd)
      || bandStart < 0 || bandStart >= 1440 || bandEnd < 0 || bandEnd > 1440
      || bandStart === bandEnd) {
      addIssue(context, 15, path, "time band 必須是 [0,1440] 內、起訖不同的整數分鐘");
      return;
    }
    for (let minute = 0; minute < 1440; minute += 1) {
      const active = bandStart < bandEnd
        ? minute >= bandStart && minute < bandEnd
        : minute >= bandStart || minute < bandEnd;
      if (active) minuteCoverage[minute] = (minuteCoverage[minute] ?? 0) + 1;
    }
  });
  const badMinute = minuteCoverage.findIndex((count) => count !== 1);
  if (badMinute >= 0) {
    addIssue(context, 15, "$.lighting.time_bands", `time band 在第 ${badMinute} 分鐘有缺口或重疊`);
  }
  const expectedStateKeys = BANDS.flatMap((band) => WEATHER_GROUPS.map((weather) => `${band}:${weather}`));
  const stateKeys = art.lighting.states.map((state) => `${state.band}:${state.weather}`);
  if (stateKeys.length !== expectedStateKeys.length) {
    addIssue(context, 15, "$.lighting.states", "四時段×晴雨必須恰有 8 筆 lighting state");
  }
  validateUnique(
    stateKeys.map((id, index) => ({ id, path: `$.lighting.states[${index}]` })),
    15,
    "band×weather state",
    context,
  );
  for (const expected of expectedStateKeys) {
    if (!stateKeys.includes(expected)) addIssue(context, 15, "$.lighting.states", `缺少 ${expected} state`);
  }

  for (const [key, expected] of Object.entries(PALETTE_VALUES)) {
    const actual = art.palette[key as keyof typeof PALETTE_VALUES];
    if (!equalColor(actual, expected)) addIssue(context, 16, `$.palette.${key}`, `必須等於 visual-directions token ${expected}`);
  }
  if (!equalColor(art.window.frame_color, art.palette.border)) {
    addIssue(context, 16, "$.window.frame_color", "必須等於 palette.border");
  }
  if (!equalColor(art.window.rain_color, art.palette.info)) {
    addIssue(context, 16, "$.window.rain_color", "必須等於 palette.info");
  }
  art.lamps.forEach((lamp, index) => {
    const expected = lamp.lamp_id === "lamp_bath" ? art.palette.ink : art.palette.warning;
    if (!equalColor(lamp.color, expected)) {
      addIssue(context, 16, `$.lamps[${index}].color`, `燈色必須等於 ${lamp.lamp_id === "lamp_bath" ? "palette.ink" : "palette.warning"}`);
    }
  });
  art.lighting.states.forEach((state, index) => {
    const expectedWindow = state.band === "night" || state.band === "late_night"
      ? state.weather === "rain" ? art.palette.info : art.palette.surface_deep
      : art.palette.info;
    const expectedAmbient = state.band === "day"
      ? art.palette.info
      : state.band === "dusk"
        ? "#596D80"
        : art.palette.page;
    if (!equalColor(state.window_color, expectedWindow)) {
      addIssue(context, 16, `$.lighting.states[${index}].window_color`, `不符合 ${state.band}/${state.weather} 的 palette 系統色`);
    }
    if (!equalColor(state.ambient_tint, expectedAmbient)) {
      addIssue(context, 16, `$.lighting.states[${index}].ambient_tint`, `不符合 ${state.band}/${state.weather} 的 palette 系統色`);
    }
  });

  art.traces.forEach((trace, index) => {
    const path = `$.traces[${index}]`;
    if (trace.states.length < 2) addIssue(context, 17, `${path}.states`, "每個 trace 至少需要兩個 state");
    if (trace.source.kind === "item_holder") {
      const genericObjectStates = trace.states.filter((state) => state.when === "object:*");
      if (genericObjectStates.length !== 1) {
        addIssue(context, 17, `${path}.states`, "item holder 必須恰有一個 object:* 安全狀態");
      }
    }
    if (trace.source.kind === "completed_affordance_count") {
      if (trace.source.join !== "action_completed.cause_event_ids_to_action_started.affordance_id") {
        addIssue(context, 17, `${path}.source.join`, "只接受固定的 completed→started join");
      }
      if (trace.source.exclude_interrupted !== true) {
        addIssue(context, 17, `${path}.source.exclude_interrupted`, "必須排除被中斷 action");
      }
      if (!Number.isInteger(trace.source.clamp_max) || trace.source.clamp_max <= 0) {
        addIssue(context, 17, `${path}.source.clamp_max`, "clamp_max 必須是正整數");
      }
    }
  });

  if (art.window.rain_streaks_default_animated
    && options.animatedRainPerformanceAccepted !== true) {
    addIssue(context, 18, "$.window.rain_streaks_default_animated", "P1 必須為 false；啟用前需有效能驗收旗標");
  }
}

function normalizeItemHolderObjectFallbacks(art: SceneArtV1): SceneArtV1 {
  let changed = false;
  const traces = art.traces.map((trace) => {
    if (trace.source.kind !== "item_holder" ||
        trace.states.some((state) => state.when === "object:*")) return trace;
    changed = true;
    return {
      ...trace,
      states: [...trace.states, { when: "object:*", visual: "on_object" }],
    };
  });
  return changed ? { ...art, traces } : art;
}

export function parseSceneArtV1(
  value: unknown,
  worldConfig: WorldConfig,
  options: SceneArtValidationOptions = {},
): SceneArtV1 {
  const context: ValidationContext = { issues: [] };
  validateStructure(value, context);
  if (context.issues.length > 0) throw new SceneArtValidationError(context.issues);

  const art = normalizeItemHolderObjectFallbacks(value as SceneArtV1);
  validateSemanticRulesTwoThroughEight(art, worldConfig, context);
  validateSemanticRulesNineThroughEighteen(art, worldConfig, options, context);
  if (context.issues.length > 0) throw new SceneArtValidationError(context.issues);
  return art;
}

export const parseSceneArt = parseSceneArtV1;
export const BUNDLED_SCENE_ART_DOCUMENT: unknown = bundledSceneArt;

export function sceneArtVersionForWorld(worldConfig: WorldConfig): string {
  return worldConfig.scene_template_version ?? worldConfig.content_version;
}

export function loadSceneArtFromSources(
  worldConfig: WorldConfig,
  sources: readonly unknown[],
  options: SceneArtValidationOptions = {},
): SceneArtV1 {
  const artVersion = sceneArtVersionForWorld(worldConfig);
  const matching = sources.find((source) => isRecord(source)
    && source["scene_id"] === worldConfig.scene.scene_id
    && source["content_version"] === artVersion);
  if (matching === undefined) {
    const versionKey = worldConfig.scene_template_version === undefined
      ? "content_version"
      : "scene_template_version";
    throw new SceneArtValidationError([{
      validator: 2,
      path: "$",
      message: `找不到 scene_id=${worldConfig.scene.scene_id}、${versionKey}=${artVersion} 的 scene-art`,
    }]);
  }
  return parseSceneArtV1(matching, worldConfig, options);
}

export function loadSceneArtForWorld(
  worldConfig: WorldConfig,
  options: SceneArtValidationOptions = {},
): SceneArtV1 {
  return loadSceneArtFromSources(worldConfig, [bundledSceneArt], options);
}

export const loadSceneArt = loadSceneArtForWorld;

export function countCompletedAffordance(
  eventPrefix: readonly CommittedEvent[],
  affordanceId: string,
  clampMax = Number.MAX_SAFE_INTEGER,
): number {
  const starts = new Map(eventPrefix
    .filter((event) => event.type === "action_started")
    .map((event) => [event.event_id, event]));
  const interruptedStarts = new Set<string>();
  for (const event of eventPrefix) {
    if (event.type !== "action_interrupted") continue;
    for (const causeId of event.cause_event_ids) interruptedStarts.add(causeId);
    const explicitStartId = event.payload["started_event_id"];
    if (typeof explicitStartId === "string") interruptedStarts.add(explicitStartId);
  }

  let count = 0;
  for (const event of eventPrefix) {
    if (event.type !== "action_completed") continue;
    const matchingStartId = event.cause_event_ids.find((causeId) => {
      const started = starts.get(causeId);
      return started?.payload["affordance_id"] === affordanceId;
    });
    if (matchingStartId === undefined || interruptedStarts.has(matchingStartId)) continue;
    count = Math.min(clampMax, count + 1);
  }
  return count;
}

export type SceneTimeBand = SceneArtV1["lighting"]["time_bands"][number]["band"];
export type SceneWeatherGroup = SceneArtV1["lighting"]["states"][number]["weather"];
export type SceneLightingState = SceneArtV1["lighting"]["states"][number];

export function sceneTimeBandAt(art: SceneArtV1, simTick: number): SceneTimeBand {
  const minute = ((simTick % 1440) + 1440) % 1440;
  const band = art.lighting.time_bands.find((entry) =>
    entry.start_minute < entry.end_minute
      ? minute >= entry.start_minute && minute < entry.end_minute
      : minute >= entry.start_minute || minute < entry.end_minute);
  if (band === undefined) {
    throw new Error("生活痕跡無法解析 sim_tick=" + simTick + " 的時段");
  }
  return band.band;
}

export function sceneWeatherGroup(weather: string): SceneWeatherGroup {
  return weather === "rain" || weather === "storm" ? "rain" : "clear";
}

/** Resolve the exact, data-authored entry in the four-times-of-day by weather matrix. */
export function resolveSceneLighting(
  art: SceneArtV1,
  simTick: number,
  weather: string,
): SceneLightingState {
  const band = sceneTimeBandAt(art, simTick);
  const weatherGroup = sceneWeatherGroup(weather);
  const state = art.lighting.states.find((entry) =>
    entry.band === band && entry.weather === weatherGroup);
  if (state === undefined) {
    throw new Error(`場景燈光缺少 ${band} × ${weatherGroup} 狀態`);
  }
  return state;
}

export const SCENE_ANIMATION_KEYS = [
  "cook",
  "open_fridge",
  "sit",
  "watch_screen",
  "talk_gesture",
  "walk",
  "idle",
  "sleep",
  "work_desk",
  "wash",
] as const;

export type SceneAnimationKey = typeof SCENE_ANIMATION_KEYS[number];

export interface ActiveSceneAnimation {
  readonly key: SceneAnimationKey;
  readonly startedEventId?: string;
  readonly objectId?: string;
  readonly destination?: ScenePosition;
}

function isSceneAnimationKey(value: string): value is SceneAnimationKey {
  return (SCENE_ANIMATION_KEYS as readonly string[]).includes(value);
}

function eventPosition(value: unknown): ScenePosition | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const position = value as Record<string, unknown>;
  return Number.isInteger(position["x"]) && Number.isInteger(position["y"])
    ? { x: position["x"] as number, y: position["y"] as number }
    : undefined;
}

function animationFromStartedEvent(
  worldConfig: WorldConfig,
  event: CommittedEvent,
): ActiveSceneAnimation {
  const rawPath = event.payload["path"];
  const destination = eventPosition(Array.isArray(rawPath) ? rawPath.at(-1) : undefined);
  const affordanceId = event.payload["affordance_id"];
  if (typeof affordanceId === "string") {
    for (const object of worldConfig.scene.objects) {
      const affordance = object.affordances.find((entry) =>
        entry.affordance_id === affordanceId);
      if (affordance !== undefined && isSceneAnimationKey(affordance.animation_key)) {
        return {
          key: affordance.animation_key,
          startedEventId: event.event_id,
          objectId: object.object_id,
          ...(destination === undefined ? {} : { destination }),
        };
      }
    }
  }
  const actionType = event.payload["action_type"];
  if (actionType === "move_to") {
    return {
      key: "walk",
      startedEventId: event.event_id,
      ...(destination === undefined ? {} : { destination }),
    };
  }
  if (actionType === "talk_to") {
    return { key: "talk_gesture", startedEventId: event.event_id };
  }
  return { key: "idle", startedEventId: event.event_id };
}

/**
 * Rebuild the visible action pose from the committed prefix and its matching
 * display projection. It never reads the newer server WorldState.
 */
export function deriveActiveSceneAnimations(
  worldConfig: WorldConfig,
  eventPrefix: readonly CommittedEvent[],
  projection?: DisplayProjection,
): Readonly<Record<string, ActiveSceneAnimation>> {
  const active = new Map<string, ActiveSceneAnimation>();
  for (const event of eventPrefix) {
    if (event.actor_id === null) continue;
    if (event.type === "action_started") {
      active.set(event.actor_id, animationFromStartedEvent(worldConfig, event));
      continue;
    }
    if (event.type !== "action_completed" && event.type !== "action_interrupted") continue;
    const current = active.get(event.actor_id);
    if (current === undefined) continue;
    if (event.cause_event_ids.length === 0
        || current.startedEventId === undefined
        || event.cause_event_ids.includes(current.startedEventId)) {
      active.delete(event.actor_id);
    }
  }
  return Object.fromEntries([...active].map(([actorId, animation]) => {
    const position = projection?.renderedPositions[actorId];
    if (position === undefined || animation.destination === undefined
        || (position.x === animation.destination.x && position.y === animation.destination.y)) {
      return [actorId, animation];
    }
    return [actorId, { ...animation, key: "walk" as const }];
  }));
}

export type CharacterActionLayer =
  | "none"
  | "stride"
  | "reach"
  | "seated"
  | "sleeping"
  | "desk_hands"
  | "wash_hands"
  | "cook_hands"
  | "talk_hand";

export interface CharacterPoseSpec {
  readonly animationKey: SceneAnimationKey;
  readonly bodyRotation: number;
  readonly bodyScaleX: number;
  readonly bodyScaleY: number;
  readonly bodyOffsetY: number;
  readonly actionLayer: CharacterActionLayer;
  readonly motionAxis: "none" | "x" | "y" | "rotation";
  readonly motionAmplitude: number;
}

const CHARACTER_POSE_SPECS: Readonly<Record<SceneAnimationKey, CharacterPoseSpec>> = {
  idle: {
    animationKey: "idle", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 1, bodyOffsetY: 0,
    actionLayer: "none", motionAxis: "none", motionAmplitude: 0,
  },
  walk: {
    animationKey: "walk", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 1, bodyOffsetY: 0,
    actionLayer: "stride", motionAxis: "rotation", motionAmplitude: 0.08,
  },
  talk_gesture: {
    animationKey: "talk_gesture", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 1, bodyOffsetY: 0,
    actionLayer: "talk_hand", motionAxis: "rotation", motionAmplitude: 0.18,
  },
  sleep: {
    animationKey: "sleep", bodyRotation: 0, bodyScaleX: 0.78, bodyScaleY: 1.05, bodyOffsetY: 1,
    actionLayer: "sleeping", motionAxis: "none", motionAmplitude: 0,
  },
  sit: {
    animationKey: "sit", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 0.72, bodyOffsetY: 8,
    actionLayer: "seated", motionAxis: "none", motionAmplitude: 0,
  },
  watch_screen: {
    animationKey: "watch_screen", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 0.76, bodyOffsetY: 7,
    actionLayer: "seated", motionAxis: "none", motionAmplitude: 0,
  },
  open_fridge: {
    animationKey: "open_fridge", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 0.94, bodyOffsetY: 2,
    actionLayer: "reach", motionAxis: "x", motionAmplitude: 2,
  },
  cook: {
    animationKey: "cook", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 0.92, bodyOffsetY: 2,
    actionLayer: "cook_hands", motionAxis: "x", motionAmplitude: 2,
  },
  work_desk: {
    animationKey: "work_desk", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 0.9, bodyOffsetY: 3,
    actionLayer: "desk_hands", motionAxis: "x", motionAmplitude: 0,
  },
  wash: {
    animationKey: "wash", bodyRotation: 0, bodyScaleX: 1, bodyScaleY: 0.9, bodyOffsetY: 3,
    actionLayer: "wash_hands", motionAxis: "y", motionAmplitude: 3,
  },
};

export function characterPoseForAnimation(
  animation: ActiveSceneAnimation,
): CharacterPoseSpec {
  const base = CHARACTER_POSE_SPECS[animation.key];
  if (animation.key !== "work_desk") return base;
  const motionAmplitude = animation.objectId === "obj_desk_xiaoqing"
    ? 4
    : animation.objectId === "obj_desk_azhe"
      ? 3
      : animation.objectId === "obj_desk_wenwen"
        ? 3.5
        : 0;
  return { ...base, motionAmplitude };
}

export function sceneAnimationRenderPosition(
  worldConfig: WorldConfig,
  animation: ActiveSceneAnimation,
  projectedPosition: Position,
): Position {
  if (animation.key !== "sleep" || animation.objectId === undefined) {
    return projectedPosition;
  }
  const bed = worldConfig.scene.objects.find((object) =>
    object.object_id === animation.objectId);
  return bed === undefined ? projectedPosition : { ...bed.tile };
}

export interface CharacterPoseMotion {
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
}

export function characterPoseMotion(
  pose: CharacterPoseSpec,
  elapsedMs: number,
  reducedMotion: boolean,
): CharacterPoseMotion {
  if (reducedMotion || pose.motionAxis === "none" || pose.motionAmplitude === 0) {
    return { x: 0, y: 0, rotation: 0 };
  }
  const amount = Math.sin((elapsedMs / 700) * Math.PI * 2) * pose.motionAmplitude;
  return {
    x: pose.motionAxis === "x" ? amount : 0,
    y: pose.motionAxis === "y" ? amount : 0,
    rotation: pose.motionAxis === "rotation" ? amount : 0,
  };
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function colorChannels(value: string): readonly [number, number, number] {
  const raw = Number.parseInt(value.slice(1), 16);
  return [(raw >> 16) & 0xff, (raw >> 8) & 0xff, raw & 0xff];
}

function channelsToHex(channels: readonly [number, number, number]): HexColor {
  return ("#" + channels
    .map((channel) => Math.round(Math.max(0, Math.min(255, channel)))
      .toString(16).padStart(2, "0"))
    .join("").toUpperCase()) as HexColor;
}

export function compositeSceneColor(
  base: string,
  overlay: string,
  alpha: number,
): HexColor {
  const baseChannels = colorChannels(base);
  const overlayChannels = colorChannels(overlay);
  const amount = clampUnit(alpha);
  return channelsToHex([
    baseChannels[0] * (1 - amount) + overlayChannels[0] * amount,
    baseChannels[1] * (1 - amount) + overlayChannels[1] * amount,
    baseChannels[2] * (1 - amount) + overlayChannels[2] * amount,
  ]);
}

export function multiplySceneColor(color: string, multiplier: number): HexColor {
  const channels = colorChannels(color);
  const amount = clampUnit(multiplier);
  return channelsToHex([
    channels[0] * amount,
    channels[1] * amount,
    channels[2] * amount,
  ]);
}

export function rgbMultiplierTint(multiplier: number): number {
  const channel = Math.round(clampUnit(multiplier) * 255);
  return (channel << 16) | (channel << 8) | channel;
}

export function sceneRelativeLuminance(color: string): number {
  const channels = colorChannels(color);
  const linear = (channel: number): number => {
    const sample = channel / 255;
    return sample <= 0.04045
      ? sample / 12.92
      : ((sample + 0.055) / 1.055) ** 2.4;
  };
  return linear(channels[0]) * 0.2126
    + linear(channels[1]) * 0.7152
    + linear(channels[2]) * 0.0722;
}

/** CIELAB L* for an sRGB colour using the D65 relative luminance above. */
export function sceneLightnessLstar(color: string): number {
  const y = sceneRelativeLuminance(color);
  return y <= 216 / 24_389
    ? y * (24_389 / 27)
    : 116 * Math.cbrt(y) - 16;
}

export function sceneContrastRatio(left: string, right: string): number {
  const leftLuminance = sceneRelativeLuminance(left);
  const rightLuminance = sceneRelativeLuminance(right);
  const lighter = Math.max(leftLuminance, rightLuminance);
  const darker = Math.min(leftLuminance, rightLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

export function sceneCharacterClothingColor(
  art: SceneArtV1,
  characterId: string,
): HexColor {
  if (characterId === "chr_xiaoqing") return art.palette.xiaoqing;
  if (characterId === "chr_azhe") return art.palette.azhe;
  return art.palette.wenwen;
}

export interface SceneNameTagColors {
  readonly foreground: HexColor;
  readonly outline: HexColor;
}

export function sceneNameTagColors(art: SceneArtV1): SceneNameTagColors {
  return {
    foreground: art.palette.ink,
    outline: art.palette.surface_deep,
  };
}

export interface SceneFocusTarget {
  readonly locationId: string;
  readonly actorId?: string;
  readonly eventId?: string;
  /** World-space marker target captured when this focus is accepted. */
  readonly markerPosition?: ScenePosition;
}

export interface SceneFocusDecision {
  readonly target: SceneFocusTarget | undefined;
  readonly changed: boolean;
}

function sameSceneFocus(
  left: SceneFocusTarget | undefined,
  right: SceneFocusTarget | undefined,
): boolean {
  return left?.locationId === right?.locationId
    && left?.actorId === right?.actorId
    && left?.markerPosition?.x === right?.markerPosition?.x
    && left?.markerPosition?.y === right?.markerPosition?.y;
}

function snapshotSceneFocus(target: SceneFocusTarget): SceneFocusTarget {
  return {
    ...target,
    ...(target.markerPosition === undefined
      ? {}
      : { markerPosition: { ...target.markerPosition } }),
  };
}

export class SceneFocusController {
  private current: SceneFocusTarget | undefined;
  private lastChangeAt = Number.NEGATIVE_INFINITY;

  public constructor(private readonly minimumChangeIntervalMs: number) {}

  public update(candidate: SceneFocusTarget | undefined, now = Date.now()): SceneFocusDecision {
    if (candidate === undefined) return { target: this.current, changed: false };
    if (this.current === undefined) {
      this.current = snapshotSceneFocus(candidate);
      this.lastChangeAt = now;
      return { target: this.current, changed: true };
    }
    if (sameSceneFocus(this.current, candidate)) return { target: this.current, changed: false };
    if (now - this.lastChangeAt < this.minimumChangeIntervalMs) {
      return { target: this.current, changed: false };
    }
    this.current = snapshotSceneFocus(candidate);
    this.lastChangeAt = now;
    return { target: this.current, changed: true };
  }
}

export function sceneLocationAt(
  worldConfig: WorldConfig,
  position: Position,
): WorldConfig["scene"]["locations"][number] | undefined {
  return locationAt(worldConfig, position);
}

function projectionObjectIsOccupied(
  projection: DisplayProjection,
  objectId: string,
): boolean {
  return (projection.objects.find((object) =>
    object.object_id === objectId)?.occupied_by.length ?? 0) > 0;
}

function projectionRoomContainsCharacter(
  worldConfig: WorldConfig,
  projection: DisplayProjection,
  locationId: string,
): boolean {
  return Object.values(projection.renderedPositions).some((position) =>
    sceneLocationAt(worldConfig, position)?.location_id === locationId);
}

/** Resolve the authored lamp condition without changing its fixed geometry. */
export function sceneLampConditionMultiplier(
  lamp: SceneArtV1["lamps"][number],
  focusLocationId: string | undefined,
  worldConfig: WorldConfig,
  projection: DisplayProjection,
): number {
  if (lamp.occupied_by_object_id !== undefined) {
    return projectionObjectIsOccupied(projection, lamp.occupied_by_object_id) ? 1 : 0;
  }
  if (lamp.lamp_id === "lamp_bath") {
    return focusLocationId === lamp.location_id
      || projectionRoomContainsCharacter(worldConfig, projection, lamp.location_id) ? 1 : 0;
  }
  if (lamp.lamp_id === "lamp_kitchen") {
    return focusLocationId === lamp.location_id ? 1 : 0;
  }
  if (lamp.lamp_id === "lamp_living") {
    return focusLocationId === lamp.location_id
      || projectionObjectIsOccupied(projection, "obj_sofa")
      || projectionObjectIsOccupied(projection, "obj_tv") ? 1 : 0;
  }
  return 1;
}

export function resolveSceneLampAlpha(
  lamp: SceneArtV1["lamps"][number],
  lighting: SceneLightingState,
  focusLocationId: string | undefined,
  worldConfig: WorldConfig,
  projection: DisplayProjection,
): number {
  const condition = sceneLampConditionMultiplier(
    lamp,
    focusLocationId,
    worldConfig,
    projection,
  );
  return Math.min(1, lamp.max_opacity * lighting.lamp_multiplier * condition);
}

export function sceneNonFocusMultiplier(
  art: SceneArtV1,
  locationId: string | undefined,
  focusLocationId: string | undefined,
): number {
  return focusLocationId === undefined || locationId === focusLocationId
    ? 1
    : art.lighting.focus.non_focus_luminance;
}

export interface SceneLightingRenderTargets {
  readonly lighting: SceneLightingState;
  readonly roomMultipliers: Readonly<Record<string, number>>;
  readonly lampAlphas: Readonly<Record<string, number>>;
}

/** Values that must already be present on the very first Pixi frame. */
export function resolveSceneLightingRenderTargets(
  art: SceneArtV1,
  worldConfig: WorldConfig,
  projection: DisplayProjection,
  focusLocationId: string | undefined,
): SceneLightingRenderTargets {
  const lighting = resolveSceneLighting(
    art,
    projection.simTick,
    projection.environment.weather,
  );
  return {
    lighting,
    roomMultipliers: Object.fromEntries(worldConfig.scene.locations.map((location) => [
      location.location_id,
      sceneNonFocusMultiplier(art, location.location_id, focusLocationId),
    ])),
    lampAlphas: Object.fromEntries(art.lamps.map((lamp) => [
      lamp.lamp_id,
      resolveSceneLampAlpha(lamp, lighting, focusLocationId, worldConfig, projection),
    ])),
  };
}

function floorColorAtPosition(
  art: SceneArtV1,
  worldConfig: WorldConfig,
  position: Position,
): HexColor {
  const locationId = sceneLocationAt(worldConfig, position)?.location_id;
  const floor = art.floors.find((entry) => entry.location_id === locationId);
  if (floor !== undefined) return floor.base_color;
  const door = art.doors.find((entry) =>
    entry.tile.x === position.x && entry.tile.y === position.y);
  if (door === undefined) return art.walls.shadow_color;
  const adjoining = door.connects
    .map((entry) => art.floors.find((floorEntry) =>
      floorEntry.location_id === entry)?.base_color)
    .filter((entry): entry is HexColor => entry !== undefined);
  return adjoining.reduce<HexColor>(
    (darkest, color) =>
      sceneRelativeLuminance(color) < sceneRelativeLuminance(darkest) ? color : darkest,
    adjoining[0] ?? art.walls.shadow_color,
  );
}

function pointInsidePolygon(
  point: { readonly x: number; readonly y: number },
  polygon: readonly { readonly x: number; readonly y: number }[],
): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    if (currentPoint === undefined || previousPoint === undefined) continue;
    const crosses = (currentPoint.y > point.y) !== (previousPoint.y > point.y)
      && point.x < (previousPoint.x - currentPoint.x)
        * (point.y - currentPoint.y)
        / (previousPoint.y - currentPoint.y)
        + currentPoint.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

function pointInsideDaylight(position: Position): boolean {
  const point = { x: position.x + 0.5, y: position.y + 0.5 };
  return [
    [
      { x: 12.5, y: 12 }, { x: 15, y: 12 },
      { x: 13.8, y: 8 }, { x: 13, y: 8 },
    ],
    [
      { x: 16, y: 12 }, { x: 19.5, y: 12 },
      { x: 18.2, y: 8 }, { x: 17, y: 8 },
    ],
  ].some((polygon) => pointInsidePolygon(point, polygon));
}

function pointInsideLamp(
  art: SceneArtV1,
  lamp: SceneArtV1["lamps"][number],
  position: Position,
): boolean {
  const tile = art.grid.tile_size_reference_px;
  const centerX = lamp.center_tile.x + lamp.offset_px.x / tile;
  const centerY = lamp.center_tile.y + lamp.offset_px.y / tile;
  const radiusX = lamp.radius_px.x / tile;
  const radiusY = lamp.radius_px.y / tile;
  const dx = (position.x + 0.5 - centerX) / radiusX;
  const dy = (position.y + 0.5 - centerY) / radiusY;
  return dx * dx + dy * dy <= 1;
}

/**
 * CPU mirror of the authored Pixi colour stack at a character's tile centre.
 * Unit tests use this in place of rendered-pixel sampling in the browser sandbox.
 */
export function resolveSceneFloorPixelColor(
  art: SceneArtV1,
  worldConfig: WorldConfig,
  projection: DisplayProjection,
  focusLocationId: string | undefined,
  position: Position,
): HexColor {
  const lighting = resolveSceneLighting(
    art,
    projection.simTick,
    projection.environment.weather,
  );
  let color = compositeSceneColor(
    floorColorAtPosition(art, worldConfig, position),
    lighting.ambient_tint,
    lighting.ambient_opacity,
  );
  if (lighting.band === "day" && pointInsideDaylight(position)) {
    color = compositeSceneColor(color, art.palette.ink, art.window.daylight_wash.opacity);
  }
  for (const lamp of art.lamps) {
    if (!pointInsideLamp(art, lamp, position)) continue;
    const alpha = resolveSceneLampAlpha(
      lamp,
      lighting,
      focusLocationId,
      worldConfig,
      projection,
    );
    color = compositeSceneColor(color, lamp.color, alpha);
  }
  const locationId = sceneLocationAt(worldConfig, position)?.location_id;
  const door = art.doors.find((entry) =>
    entry.tile.x === position.x && entry.tile.y === position.y);
  const touchesFocus = focusLocationId !== undefined && door?.connects.includes(focusLocationId);
  const multiplier = touchesFocus
    ? 1
    : sceneNonFocusMultiplier(art, locationId, focusLocationId);
  return multiplySceneColor(color, multiplier);
}

export function compensatedCharacterOutlineColor(
  art: SceneArtV1,
  floorPixel: string,
): HexColor {
  return sceneContrastRatio(art.palette.ink, floorPixel)
    >= sceneContrastRatio(art.palette.surface_deep, floorPixel)
    ? art.palette.ink
    : art.palette.surface_deep;
}

export function deriveSceneFocusTarget(
  worldConfig: WorldConfig,
  projection: DisplayProjection,
  event: CommittedEvent | undefined,
): SceneFocusTarget | undefined {
  if (event === undefined) return undefined;
  const objectLocations = new Map(worldConfig.scene.objects.map((object) => [
    object.object_id,
    object.location_id,
  ]));
  const locationIds = new Set(worldConfig.scene.locations.map((location) => location.location_id));
  const explicitIds = [
    event.payload["object_id"],
    event.payload["location_id"],
    event.payload["target_id"],
  ];
  const actorMarker = event.actor_id === null
    ? undefined
    : projection.renderedPositions[event.actor_id];
  for (const rawId of explicitIds) {
    if (typeof rawId !== "string") continue;
    const objectLocation = objectLocations.get(rawId);
    if (objectLocation !== undefined) {
      return {
        locationId: objectLocation,
        ...(event.actor_id === null ? {} : { actorId: event.actor_id }),
        eventId: event.event_id,
        ...(actorMarker === undefined ? {} : { markerPosition: { ...actorMarker } }),
      };
    }
    if (locationIds.has(rawId)) {
      return {
        locationId: rawId,
        ...(event.actor_id === null ? {} : { actorId: event.actor_id }),
        eventId: event.event_id,
        ...(actorMarker === undefined ? {} : { markerPosition: { ...actorMarker } }),
      };
    }
    const targetPosition = projection.renderedPositions[rawId];
    const targetLocation = targetPosition === undefined
      ? undefined
      : sceneLocationAt(worldConfig, targetPosition);
    if (targetPosition !== undefined && targetLocation !== undefined) {
      return {
        locationId: targetLocation.location_id,
        actorId: rawId,
        eventId: event.event_id,
        markerPosition: { ...targetPosition },
      };
    }
  }
  if (event.actor_id === null) return undefined;
  const actorPosition = projection.renderedPositions[event.actor_id];
  const actorLocation = actorPosition === undefined
    ? undefined
    : sceneLocationAt(worldConfig, actorPosition);
  return actorPosition === undefined || actorLocation === undefined ? undefined : {
    locationId: actorLocation.location_id,
    actorId: event.actor_id,
    eventId: event.event_id,
    markerPosition: { ...actorPosition },
  };
}

export function focusTransitionDurationMs(art: SceneArtV1, reducedMotion: boolean): number {
  return reducedMotion
    ? art.lighting.focus.reduced_motion_fade_ms
    : art.lighting.focus.fade_ms;
}

export function characterTileOffsets(
  positions: Readonly<Record<string, Position>>,
): Readonly<Record<string, number>> {
  const groups = new Map<string, string[]>();
  for (const [id, position] of Object.entries(positions)) {
    const key = String(position.x) + "," + String(position.y);
    const group = groups.get(key) ?? [];
    group.push(id);
    groups.set(key, group);
  }
  const offsets: Record<string, number> = {};
  for (const ids of groups.values()) {
    ids.sort((left, right) => left.localeCompare(right));
    if (ids.length === 1) {
      const only = ids[0];
      if (only !== undefined) offsets[only] = 0;
      continue;
    }
    const spacing = Math.min(10, 14 / (ids.length - 1));
    ids.forEach((id, index) => {
      offsets[id] = (index - (ids.length - 1) / 2) * spacing;
    });
  }
  return offsets;
}

/**
 * Worst-case outline/ponytail/action extents of the authored silhouettes.
 * The padding keeps antialiasing off the renderer's clipping boundary.
 */
export const SCENE_CHARACTER_VISUAL_EXTENTS = {
  left: 28,
  right: 28,
  top: 34,
  bottom: 21,
  padding: 2,
} as const;

export function sceneCharacterStagePosition(
  art: SceneArtV1,
  position: Position,
  sharedTileOffset = 0,
): Readonly<{ x: number; y: number }> {
  const tile = art.grid.tile_size_reference_px;
  const margin = art.grid.outer_wall_margin_px;
  const stageWidth = art.grid.width * tile + margin * 2;
  const stageHeight = art.grid.height * tile + margin * 2;
  const rawX = margin + (position.x + 0.5) * tile + sharedTileOffset;
  const rawY = margin + (position.y + 0.5) * tile;
  return {
    x: Math.max(
      SCENE_CHARACTER_VISUAL_EXTENTS.left + SCENE_CHARACTER_VISUAL_EXTENTS.padding,
      Math.min(
        stageWidth - SCENE_CHARACTER_VISUAL_EXTENTS.right
          - SCENE_CHARACTER_VISUAL_EXTENTS.padding,
        rawX,
      ),
    ),
    y: Math.max(
      SCENE_CHARACTER_VISUAL_EXTENTS.top + SCENE_CHARACTER_VISUAL_EXTENTS.padding,
      Math.min(
        stageHeight - SCENE_CHARACTER_VISUAL_EXTENTS.bottom
          - SCENE_CHARACTER_VISUAL_EXTENTS.padding,
        rawY,
      ),
    ),
  };
}

export function sceneBubblePosition(
  art: SceneArtV1,
  position: Position,
): { readonly leftPercent: number; readonly topPercent: number; readonly below: boolean } {
  const tile = art.grid.tile_size_reference_px;
  const margin = art.grid.outer_wall_margin_px;
  const width = art.grid.width * tile + margin * 2;
  const height = art.grid.height * tile + margin * 2;
  const left = ((margin + (position.x + 0.5) * tile) / width) * 100;
  const top = ((margin + (position.y + 0.5) * tile) / height) * 100;
  return {
    leftPercent: Math.max(12, Math.min(88, left)),
    topPercent: Math.max(10, Math.min(92, top)),
    below: position.y < 2,
  };
}

export interface SceneBubbleCandidate {
  readonly eventId: string;
  readonly position: Position;
}

export interface SceneBubblePlacement {
  readonly eventId: string;
  readonly leftPercent: number;
  readonly topPercent: number;
  readonly below: boolean;
  readonly mode: "bubble" | "marker";
}

interface BubbleRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function estimatedBubbleRect(
  art: SceneArtV1,
  placement: ReturnType<typeof sceneBubblePosition>,
  stageWidth: number,
): BubbleRect {
  const worldWidth = art.grid.width * art.grid.tile_size_reference_px
    + art.grid.outer_wall_margin_px * 2;
  const worldHeight = art.grid.height * art.grid.tile_size_reference_px
    + art.grid.outer_wall_margin_px * 2;
  const stageHeight = stageWidth * worldHeight / worldWidth;
  const width = Math.min(256, stageWidth * 0.42);
  const height = 64;
  const centerX = stageWidth * placement.leftPercent / 100;
  const anchorY = stageHeight * placement.topPercent / 100;
  const top = placement.below ? anchorY + 16 : anchorY - height - 8;
  return {
    left: centerX - width / 2,
    right: centerX + width / 2,
    top,
    bottom: top + height,
  };
}

function bubbleRectsOverlap(left: BubbleRect, right: BubbleRect): boolean {
  const clearance = 8;
  return left.left < right.right + clearance
    && left.right + clearance > right.left
    && left.top < right.bottom + clearance
    && left.bottom + clearance > right.top;
}

/**
 * Keep each speaker's current dialogue cue. Working newest-first, collapse an
 * older cue to the event marker whenever its authored box collides with a newer
 * visible bubble.
 */
export function resolveSceneBubblePlacements(
  art: SceneArtV1,
  candidates: readonly SceneBubbleCandidate[],
  stageWidth: number,
): readonly SceneBubblePlacement[] {
  const logicalWidth = art.grid.width * art.grid.tile_size_reference_px
    + art.grid.outer_wall_margin_px * 2;
  const measuredWidth = stageWidth > 0 ? stageWidth : logicalWidth;
  const placements: SceneBubblePlacement[] = candidates.map((candidate) => ({
    eventId: candidate.eventId,
    ...sceneBubblePosition(art, candidate.position),
    mode: "bubble" as const,
  }));
  const newerBubbleRects: BubbleRect[] = [];
  for (let index = placements.length - 1; index >= 0; index -= 1) {
    const placement = placements[index];
    if (placement === undefined) continue;
    const rect = estimatedBubbleRect(art, placement, measuredWidth);
    if (newerBubbleRects.some((newer) => bubbleRectsOverlap(rect, newer))) {
      placements[index] = { ...placement, mode: "marker" };
    } else {
      newerBubbleRects.push(rect);
    }
  }
  return placements;
}

function itemHolderState(trace: SceneTrace, projection: DisplayProjection): string {
  if (trace.source.kind !== "item_holder") throw new Error("trace source is not an item holder");
  const itemId = trace.source.item_id;
  const holder = projection.items.find((item) => item.item_id === itemId)?.holder;
  if (holder === undefined) return "missing";
  const exact = holder.kind + ":" + holder.id;
  if (trace.states.some((state) => state.when === exact)) return exact;
  const wildcard = holder.kind + ":*";
  return trace.states.some((state) => state.when === wildcard) ? wildcard : exact;
}

function traceStateKey(
  art: SceneArtV1,
  trace: SceneTrace,
  projection: DisplayProjection,
  eventPrefix: readonly CommittedEvent[],
): string {
  if (trace.source.kind === "object_occupied_by") {
    const objectId = trace.source.object_id;
    const object = projection.objects.find((entry) => entry.object_id === objectId);
    return (object?.occupied_by.length ?? 0) === 0 ? "empty" : "nonempty";
  }
  if (trace.source.kind === "item_holder") return itemHolderState(trace, projection);
  if (trace.source.kind === "environment_weather") {
    return projection.environment.weather === "rain" || projection.environment.weather === "storm"
      ? "rain|storm"
      : "other";
  }
  if (trace.source.kind === "sim_tick_band") return sceneTimeBandAt(art, projection.simTick);
  return String(countCompletedAffordance(
    eventPrefix,
    trace.source.affordance_id,
    trace.source.clamp_max,
  ));
}

/** Visual reducer: it never mutates or feeds back into authoritative state. */
export function reduceLifeTraces(
  art: SceneArtV1,
  projection: DisplayProjection,
  eventPrefix: readonly CommittedEvent[],
  options: ReduceLifeTracesOptions = {},
): readonly ResolvedLifeTrace[] {
  return art.traces.flatMap((trace) => {
    const when = traceStateKey(art, trace, projection, eventPrefix);
    const state = trace.states.find((candidate) => candidate.when === when);
    if (state === undefined) {
      options.onNotice?.({
        trace_id: trace.trace_id,
        when,
        message: "生活痕跡 " + trace.trace_id + " 沒有對應狀態 " + when + "，已略過。",
      });
      return [];
    }
    return [{
      trace_id: trace.trace_id,
      location_id: trace.location_id,
      kind: trace.kind,
      when: state.when,
      visual: state.visual,
    }];
  });
}

/** Stable FNV-1a hash of the pure, authored trace state in scene-art order. */
export function sceneTraceStateHash(
  art: SceneArtV1,
  projection: DisplayProjection,
  eventPrefix: readonly CommittedEvent[],
): string {
  const bytes = new TextEncoder().encode(JSON.stringify(
    reduceLifeTraces(art, projection, eventPrefix),
  ));
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}
