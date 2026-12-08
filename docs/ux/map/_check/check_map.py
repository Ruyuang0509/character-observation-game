from __future__ import annotations

import json
import sys
from collections import deque
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
WORLD_PATH = ROOT / "map" / "world_config.proposed.json"
ART_PATH = ROOT / "map" / "scene-art.proposed.json"
SCHEMA_PATH = ROOT.parent / "character-observation-game" / "docs" / "contracts" / "cog-contracts.v1.schema.json"


def tile_key(tile: dict[str, int]) -> tuple[int, int]:
    return tile["x"], tile["y"]


def neighbors(tile: tuple[int, int], width: int, height: int):
    x, y = tile
    for candidate in ((x, y - 1), (x - 1, y), (x + 1, y), (x, y + 1)):
        if 0 <= candidate[0] < width and 0 <= candidate[1] < height:
            yield candidate


def reachable(
    start: tuple[int, int],
    width: int,
    height: int,
    blocked: set[tuple[int, int]],
) -> set[tuple[int, int]]:
    if start in blocked:
        return set()
    seen = {start}
    queue = deque([start])
    while queue:
        current = queue.popleft()
        for candidate in neighbors(current, width, height):
            if candidate not in blocked and candidate not in seen:
                seen.add(candidate)
                queue.append(candidate)
    return seen


def inside(tile: tuple[int, int], bounds: dict[str, int]) -> bool:
    x, y = tile
    return (
        bounds["x"] <= x < bounds["x"] + bounds["w"]
        and bounds["y"] <= y < bounds["y"] + bounds["h"]
    )


def fail(errors: list[str], message: str) -> None:
    errors.append(message)


def validate_world_schema(world: dict, errors: list[str]) -> str:
    try:
        import jsonschema
    except ImportError:
        fail(errors, "缺少 python jsonschema，未執行 cog.v1 schema 驗證")
        return "SKIP"
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    wrapper = {
        "$schema": schema["$schema"],
        "$defs": schema["$defs"],
        "$ref": "#/$defs/WorldConfig",
    }
    validator = jsonschema.Draft202012Validator(wrapper)
    schema_errors = sorted(validator.iter_errors(world), key=lambda error: list(error.path))
    for error in schema_errors:
        path = "/" + "/".join(str(part) for part in error.path)
        fail(errors, f"cog.v1 {path}: {error.message}")
    return "PASS" if not schema_errors else "FAIL"


def main() -> int:
    errors: list[str] = []
    world = json.loads(WORLD_PATH.read_text(encoding="utf-8"))
    art = json.loads(ART_PATH.read_text(encoding="utf-8"))
    schema_status = validate_world_schema(world, errors)

    if art.get("schema_version") != "scene-art.v1":
        fail(errors, "scene-art schema_version 必須是 scene-art.v1")
    if art.get("scene_id") != world["scene"]["scene_id"]:
        fail(errors, "scene_id 不一致")
    if art.get("content_version") != world["content_version"]:
        fail(errors, "content_version 不一致")

    grid = world["scene"]["grid"]
    width, height = grid["width"], grid["height"]
    if art.get("grid", {}).get("width") != width or art.get("grid", {}).get("height") != height:
        fail(errors, "scene-art grid 與 WorldConfig 不一致")

    blocked_list = [tile_key(tile) for tile in grid["blocked_tiles"]]
    blocked = set(blocked_list)
    if len(blocked) != len(blocked_list):
        fail(errors, "blocked_tiles 有重複座標")
    for tile in blocked:
        if not (0 <= tile[0] < width and 0 <= tile[1] < height):
            fail(errors, f"blocked tile 越界：{tile}")

    wall_list = [tile_key(tile) for tile in art["walls"]["interior_tiles"]]
    walls = set(wall_list)
    if len(walls) != len(wall_list):
        fail(errors, "interior wall tiles 有重複座標")

    locations = {location["location_id"]: location for location in world["scene"]["locations"]}
    location_owner: dict[tuple[int, int], str] = {}
    max_location_tiles = 0
    for location_id, location in locations.items():
        bounds = location["bounds"]
        count = bounds["w"] * bounds["h"]
        max_location_tiles = max(max_location_tiles, count)
        if count > 40:
            fail(errors, f"{location_id} 有 {count} tiles，超過 40")
        if bounds["x"] + bounds["w"] > width or bounds["y"] + bounds["h"] > height:
            fail(errors, f"{location_id} bounds 越界")
        for y in range(bounds["y"], bounds["y"] + bounds["h"]):
            for x in range(bounds["x"], bounds["x"] + bounds["w"]):
                tile = (x, y)
                if tile in location_owner:
                    fail(errors, f"location overlap：{tile} 同時屬於 {location_owner[tile]} 與 {location_id}")
                location_owner[tile] = location_id
    for wall in walls:
        if wall in location_owner:
            fail(errors, f"wall tile {wall} 落入 location {location_owner[wall]}")
    for location_id, location in locations.items():
        for target_id in location["connects_to"]:
            if target_id not in locations:
                fail(errors, f"{location_id}.connects_to 引用不存在 location：{target_id}")
            elif location_id not in locations[target_id]["connects_to"]:
                fail(errors, f"connects_to 不對稱：{location_id} -> {target_id}")

    objects = {obj["object_id"]: obj for obj in world["scene"]["objects"]}
    object_art_list = art["object_art"]
    object_art = {entry["object_id"]: entry for entry in object_art_list}
    if len(object_art) != len(object_art_list):
        fail(errors, "object_art 有重複 object_id")
    if set(object_art) != set(objects):
        fail(errors, f"object_art object ids 不一致：缺 {set(objects) - set(object_art)}，多 {set(object_art) - set(objects)}")

    footprints: set[tuple[int, int]] = set()
    total_declared_seats = 0
    allowed_effects = {"hunger", "energy", "social", "fun"}
    origin = (0, 5)
    for object_id, obj in objects.items():
        entry = object_art.get(object_id)
        if entry is None:
            continue
        for affordance in obj["affordances"]:
            unknown_effects = set(affordance["effects"]) - allowed_effects
            if unknown_effects:
                fail(errors, f"{object_id}/{affordance['affordance_id']} 有未知 NeedEffects：{unknown_effects}")
            if "interruptible" not in affordance:
                fail(errors, f"{object_id}/{affordance['affordance_id']} 未明列 interruptible")
        anchor = tile_key(obj["tile"])
        footprint_list = [tile_key(tile) for tile in entry["footprint_tiles"]]
        footprint = set(footprint_list)
        if len(footprint) != len(footprint_list):
            fail(errors, f"{object_id} footprint 有重複 tile")
        if anchor not in footprint:
            fail(errors, f"{object_id} anchor {anchor} 不在 footprint")
        if not footprint.issubset(blocked):
            fail(errors, f"{object_id} footprint 未全部列入 blocked_tiles：{footprint - blocked}")
        if not all(inside(tile, locations[obj["location_id"]]["bounds"]) for tile in footprint):
            fail(errors, f"{object_id} footprint 超出自己的 location")
        if footprint & walls:
            fail(errors, f"{object_id} footprint 與 wall 重疊：{footprint & walls}")
        if footprints & footprint:
            fail(errors, f"{object_id} footprint 與另一物件重疊：{footprints & footprint}")
        footprints |= footprint

        capacity = max(affordance["capacity"] for affordance in obj["affordances"])
        seat_list = [tile_key(tile) for tile in entry["stand_tiles"]]
        total_declared_seats += len(seat_list)
        if len(seat_list) != capacity:
            fail(errors, f"{object_id} capacity {capacity} 但 stand_tiles 有 {len(seat_list)} 格")
        if len(set(seat_list)) != len(seat_list):
            fail(errors, f"{object_id} stand_tiles 不互異")
        occupied: set[tuple[int, int]] = set()
        for index, seat in enumerate(seat_list):
            if seat in blocked:
                fail(errors, f"{object_id} seat {index + 1} {seat} 不可走")
            if not inside(seat, locations[obj["location_id"]]["bounds"]):
                fail(errors, f"{object_id} seat {index + 1} {seat} 不在自己的 location")
            if abs(seat[0] - anchor[0]) + abs(seat[1] - anchor[1]) > 1:
                fail(errors, f"{object_id} seat {index + 1} {seat} 不在 anchor range-1")
            sequential_blocked = blocked | occupied
            if seat not in reachable(origin, width, height, sequential_blocked):
                fail(errors, f"{object_id} seat {index + 1} {seat} 在先前 seats 佔用後不可達")
            occupied.add(seat)

    expected_blocked = walls | footprints
    if blocked != expected_blocked:
        fail(errors, f"blocked_tiles 必須恰為 walls∪footprints：缺 {expected_blocked - blocked}，多 {blocked - expected_blocked}")

    walkable = {(x, y) for y in range(height) for x in range(width)} - blocked
    all_reachable = reachable(origin, width, height, blocked)
    if all_reachable != walkable:
        fail(errors, f"全圖不可達 walkable tiles：{sorted(walkable - all_reachable)}")

    door_list = art["doors"]
    door_ids = [door["door_id"] for door in door_list]
    if len(set(door_ids)) != len(door_ids):
        fail(errors, "door_id 重複")
    for door in door_list:
        tile = tile_key(door["tile"])
        if tile in blocked:
            fail(errors, f"door {door['door_id']} 位於 blocked tile {tile}")
        if tile not in all_reachable:
            fail(errors, f"door {door['door_id']} 不可達")
        for endpoint in door["connects"]:
            if endpoint != "outside" and endpoint not in locations:
                fail(errors, f"door {door['door_id']} endpoint 不存在：{endpoint}")
        adjacent_locations = {
            location_owner[candidate]
            for candidate in neighbors(tile, width, height)
            if candidate in location_owner
        }
        if "outside" in door["connects"]:
            if not (tile[0] in (0, width - 1) or tile[1] in (0, height - 1)):
                fail(errors, f"door {door['door_id']} 連 outside 但不在 grid 邊界")
            indoor = next(endpoint for endpoint in door["connects"] if endpoint != "outside")
            if tile not in location_owner or location_owner[tile] != indoor:
                fail(errors, f"door {door['door_id']} 前門 tile 必須屬於 {indoor}")
        else:
            if not set(door["connects"]).issubset(adjacent_locations):
                fail(errors, f"door {door['door_id']} 未鄰接兩端 location：{adjacent_locations}")

    floor_ids = [floor["location_id"] for floor in art["floors"]]
    if len(floor_ids) != len(set(floor_ids)) or set(floor_ids) != set(locations):
        fail(errors, "floors 必須對每個 location 恰有一筆")
    expected_layers = [
        "floor", "wall_shadow", "furniture", "decor", "life_traces",
        "lamp_pools_dim_overlay", "characters", "focus_marker", "dom_bubbles",
    ]
    if art["layers"] != expected_layers:
        fail(errors, "layers 順序不符合規格")

    print(f"JSON parse: PASS ({WORLD_PATH.name}, {ART_PATH.name})")
    print(f"cog.v1 WorldConfig schema: {schema_status}")
    print(f"grid: {width}x{height}; walls={len(walls)}; footprints={len(footprints)}; blocked={len(blocked)}; walkable={len(walkable)}")
    print(f"reachability: {len(all_reachable)}/{len(walkable)} walkable tiles from {origin}")
    print(f"doors: {len(door_list)}/{len(door_list)} reachable")
    print(f"locations: {len(locations)}; max bounds tile count={max_location_tiles}")
    print(f"objects: {len(objects)}; sequential capacity seats checked={total_declared_seats}")
    if errors:
        print("FAIL:")
        for error in errors:
            print("- " + error)
        return 1
    print("scene-art load-time invariants: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
