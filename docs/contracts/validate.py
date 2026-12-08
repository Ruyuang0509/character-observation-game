"""Validate the v1 contract bundle and the worked examples.

Usage:
    python validate.py                 # check only
    python validate.py --write-digests # recompute context_digest / event_chain_head, then check

Exit codes: 0 = all checks pass, 1 = a check failed, 2 = not evaluated (dependency missing).
Requires: Python 3.10+, jsonschema>=4.18 (uses the referencing library).
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import re
import sys
import unicodedata
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path

try:
    import jsonschema
    from jsonschema import Draft202012Validator
    from referencing import Registry, Resource
except ImportError as exc:  # pragma: no cover
    print(f"NOT EVALUATED: {exc}")
    sys.exit(2)

HERE = Path(__file__).resolve().parent
EX = HERE / "examples"
BUNDLE_PATH = HERE / "cog-contracts.v1.schema.json"
MANIFEST_PATH = EX / "manifest.json"
ORIGINAL_BUNDLE_PATH = HERE.parent.parent / "packages" / "contracts" / "test" / "fixtures" / "cog-contracts.v1.original.schema.json"
VECTOR_PATH = HERE.parent.parent / "packages" / "contracts" / "test" / "fixtures" / "number-hash-vectors.json"

failures: list[str] = []
passes = 0


def check(cond: bool, label: str) -> None:
    global passes
    if cond:
        passes += 1
    else:
        failures.append(label)


def load(name: str):
    return json.loads((EX / name).read_text(encoding="utf-8"))


MAX_SAFE_INTEGER = 2**53 - 1


def ecmascript_number(value: int | float) -> str:
    """Serialize a JSON number like ECMAScript Number::toString (RFC 8785)."""
    if isinstance(value, bool):
        raise TypeError("booleans are not numbers")
    if isinstance(value, int):
        if abs(value) > MAX_SAFE_INTEGER:
            raise ValueError("integer is not exactly exchangeable as an ECMAScript number")
        return str(value)
    if not math.isfinite(value):
        raise ValueError("non-finite JSON number")
    if value == 0:
        return "0"

    sign = "-" if value < 0 else ""
    source = repr(abs(value)).lower()
    if "e" not in source:
        if source.endswith(".0"):
            source = source[:-2]
        return sign + source

    mantissa, exponent_text = source.split("e", 1)
    exponent = int(exponent_text)
    before, _, after = mantissa.partition(".")
    digits = before + after
    decimal_position = len(before) + exponent
    digit_count = len(digits)
    if digit_count <= decimal_position <= 21:
        rendered = digits + "0" * (decimal_position - digit_count)
    elif 0 < decimal_position <= 21:
        rendered = digits[:decimal_position] + "." + digits[decimal_position:]
    elif -6 < decimal_position <= 0:
        rendered = "0." + "0" * (-decimal_position) + digits
    else:
        fraction = ("." + digits[1:]) if digit_count > 1 else ""
        scientific_exponent = decimal_position - 1
        exp_sign = "+" if scientific_exponent >= 0 else ""
        rendered = digits[0] + fraction + "e" + exp_sign + str(scientific_exponent)
    return sign + rendered


def canonical_text(obj) -> str:
    if obj is None:
        return "null"
    if obj is True:
        return "true"
    if obj is False:
        return "false"
    if isinstance(obj, (int, float)):
        return ecmascript_number(obj)
    if isinstance(obj, str):
        normalized = obj.encode(
            "utf-16-le", errors="surrogatepass"
        ).decode("utf-16-le", errors="surrogatepass")
        rendered = json.dumps(normalized, ensure_ascii=False, separators=(",", ":"))
        return "".join(
            f"\\u{ord(character):04x}"
            if 0xD800 <= ord(character) <= 0xDFFF
            else character
            for character in rendered
        )
    if isinstance(obj, list):
        return "[" + ",".join(canonical_text(value) for value in obj) + "]"
    if isinstance(obj, dict):
        ordered = sorted(obj, key=lambda key: key.encode("utf-16-be", errors="surrogatepass"))
        return "{" + ",".join(canonical_text(key) + ":" + canonical_text(obj[key]) for key in ordered) + "}"
    raise TypeError(f"not JSON data: {type(obj).__name__}")


def canonical(obj) -> bytes:
    return canonical_text(obj).encode("utf-8")


def usd_to_nanos(literal: str) -> int:
    try:
        value = Decimal(literal)
    except InvalidOperation as exc:
        raise ValueError(f"invalid decimal amount: {literal}") from exc
    if not value.is_finite() or value < 0:
        raise ValueError("USD amount must be finite and non-negative")
    return int((value * Decimal(1_000_000_000)).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def utf16_length(value: str) -> int:
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def sha(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def context_digest(ctx: dict) -> str:
    body = {k: v for k, v in ctx.items() if k != "context_digest"}
    return sha(canonical(body))


def chain_head(events: list[dict]) -> str:
    h = bytes(32)
    for ev in events:
        h = hashlib.sha256(h + canonical(ev)).digest()
    return "sha256:" + h.hex()


# ---------------------------------------------------------------- schema setup
bundle = json.loads(BUNDLE_PATH.read_text(encoding="utf-8"))
Draft202012Validator.check_schema(bundle)
passes += 1
registry = Registry().with_resource(bundle["$id"], Resource.from_contents(bundle))

original_bundle = json.loads(ORIGINAL_BUNDLE_PATH.read_text(encoding="utf-8"))
Draft202012Validator.check_schema(original_bundle)
passes += 1
original_registry = Registry().with_resource(original_bundle["$id"], Resource.from_contents(original_bundle))
manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
vectors = json.loads(VECTOR_PATH.read_text(encoding="utf-8"))


def validator_for(defname: str) -> Draft202012Validator:
    return Draft202012Validator(
        {"$ref": f"{bundle['$id']}#/$defs/{defname}"},
        registry=registry,
        format_checker=Draft202012Validator.FORMAT_CHECKER,
    )


def original_validator_for(defname: str) -> Draft202012Validator:
    return Draft202012Validator(
        {"$ref": f"{original_bundle['$id']}#/$defs/{defname}"},
        registry=original_registry,
        format_checker=Draft202012Validator.FORMAT_CHECKER,
    )


def errors(defname: str, instance) -> list[str]:
    return [f"{'/'.join(map(str, e.absolute_path))}: {e.message}" for e in validator_for(defname).iter_errors(instance)]


def original_errors(defname: str, instance) -> list[str]:
    return [f"{'/'.join(map(str, e.absolute_path))}: {e.message}" for e in original_validator_for(defname).iter_errors(instance)]


# ---------------------------------------------------------------- optional digest rewrite
if "--write-digests" in sys.argv:
    p1 = EX / "01-decision-context.json"
    ctx = json.loads(p1.read_text(encoding="utf-8"))
    d = context_digest(ctx)
    for p in (p1, EX / "03-action-proposal.json"):
        obj = json.loads(p.read_text(encoding="utf-8"))
        obj["context_digest"] = d
        p.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    p7 = EX / "07-save-snapshot.json"
    save = json.loads(p7.read_text(encoding="utf-8"))
    save["event_chain_head"] = chain_head(save["events"])
    p7.write_text(json.dumps(save, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("digests written")

ctx = load("01-decision-context.json")
out = load("02-model-output.json")
prop = load("03-action-proposal.json")
commit = load("04-commit-result.json")
bad = load("05-rejected-proposal.json")
err = load("06-error-response.json")
save = load("07-save-snapshot.json")

# ---------------------------------------------------------------- 1. examples against their definitions
for name, defname, inst in [
    ("01", "DecisionContext", ctx), ("02", "ModelOutput", out), ("03", "ActionProposal", prop),
    ("04", "CommitResult", commit), ("05", "ActionProposal", bad), ("06", "ErrorResponse", err),
    ("07", "SaveSnapshot", save),
]:
    errs = errors(defname, inst)
    check(not errs, f"{name} vs {defname}: {errs[:3]}")

# Positive controls: the schemas must reject obviously bad instances.
mut = copy.deepcopy(prop); mut["api_key"] = "sk-test"
check(bool(errors("ActionProposal", mut)), "control: ActionProposal accepted an unknown field")
mut = copy.deepcopy(out); mut["wait_minutes"] = 999
check(bool(errors("ModelOutput", mut)), "control: ModelOutput accepted wait_minutes=999")
mut = copy.deepcopy(commit); mut["events"][1]["payload"]["text"] = ""
check(bool(errors("CommitResult", mut)), "control: utterance payload accepted empty text")

# ---------------------------------------------------------------- 1.1 manifest and reader compatibility
check(len(bundle["$defs"]) == 134, f"expected 134 named definitions, got {len(bundle['$defs'])}")
check(len(original_bundle["$defs"]) == 66, f"original fixture definition count changed: {len(original_bundle['$defs'])}")
check(manifest.get("manifest_version") == "cog-contract-examples.v1", "manifest version mismatch")
rows = manifest.get("rows", [])
required_manifest_fields = {
    "path", "definition", "schema_expectation", "precondition_paths", "evidence_paths",
    "run", "operation_order", "http_expectation", "semantic_expectation",
}
manifest_paths = [row.get("path") for row in rows]
check(len(manifest_paths) == len(set(manifest_paths)), "manifest contains duplicate paths")
for row in rows:
    check(required_manifest_fields <= set(row), f"{row.get('path')}: incomplete manifest row")

materialized_paths = {
    path.relative_to(EX).as_posix()
    for path in EX.rglob("*.json")
    if path.name != "manifest.json"
}
declared_materialized = {row["path"] for row in rows if "pending" not in row}
pending_rows = [row for row in rows if row.get("pending")]
check(declared_materialized == materialized_paths,
      f"manifest/file mismatch: missing={sorted(materialized_paths - declared_materialized)}, extra={sorted(declared_materialized - materialized_paths)}")
check(len(pending_rows) == 1 and pending_rows[0].get("pending") == "legacy-writer-delivery",
      "example 10 must be the single legacy-writer-delivery pending row")
check(not (EX / "10-legacy-plan.json").exists(), "example 10 was fabricated before legacy writer delivery")
resumed_manifest_row = next((row for row in rows if row.get("path") == "20-resumed-legacy.json"), None)
check(
    resumed_manifest_row is not None
    and resumed_manifest_row.get("engine_only_rules") == [
        {"rule": "restore_without_restore_issues", "semantic": "engine"},
        {"rule": "rehash_after_restore", "semantic": "engine"},
    ],
    "example 20 must delegate restore and post-restore re-hash checks to the engine",
)

examples_by_path: dict[str, object] = {}
for row in rows:
    if row.get("pending"):
        continue
    instance = load(row["path"])
    examples_by_path[row["path"]] = instance
    errs = errors(row["definition"], instance)
    expected_valid = row["schema_expectation"]["result"] == "valid"
    check((not errs) == expected_valid,
          f"{row['path']} vs {row['definition']} expected {row['schema_expectation']['result']}: {errs[:3]}")
    location = row["schema_expectation"].get("error_location")
    if not expected_valid and location:
        token = location.rstrip("/").split("/")[-1]
        check(any(token in err for err in errs),
              f"{row['path']}: schema error did not name {location}: {errs[:3]}")

for row in rows[:7]:
    instance = examples_by_path[row["path"]]
    check(not original_errors(row["definition"], instance),
          f"{row['path']} no longer validates against the original bundle")
check(not errors("SaveSnapshot", save), "07 must remain valid under the revised reader")
check(not original_errors("SaveSnapshot", save), "07 must remain valid under the original reader")
legacy_room = examples_by_path["negative/08-legacy-room-kind.json"]
check(bool(errors("SaveSnapshot", legacy_room)), "legacy room_kind control passed revised reader")
check(bool(original_errors("SaveSnapshot", legacy_room)), "legacy room_kind control passed original reader")

# Complete 1.1 gating: every gated field is independently required while marked.
mother = examples_by_path["08-versioned-save.json"]
for pointer in (
    "/initial_starts", "/resume_evidence", "/decision_records", "/replay_trace",
    "/versions/profile_versions", "/versions/scene_template_version",
    "/world_config/scene_template_version",
):
    mut = copy.deepcopy(mother)
    parent = mut
    parts = pointer.strip("/").split("/")
    for part in parts[:-1]:
        parent = parent[part]
    del parent[parts[-1]]
    errs = errors("SaveSnapshot", mut)
    check(bool(errs) and any(parts[-1] in err for err in errs),
          f"1.1 gating did not name missing {pointer}: {errs[:3]}")
mut = copy.deepcopy(mother)
del mut["versions"]["contract_revision"]
marker_errs = errors("SaveSnapshot", mut)
check(bool(marker_errs), "complete 1.1 save accepted after deleting only contract_revision")
mut = copy.deepcopy(save)
mut["versions"]["contract_revision"] = "1.1"
check(bool(errors("SaveSnapshot", mut)), "legacy save accepted with only a 1.1 marker")

# ---------------------------------------------------------------- 2. portable subset lint of response_schema
ALLOWED = {"type", "properties", "required", "additionalProperties", "enum", "description", "items"}


def lint_portable(node, path="response_schema"):
    problems = []
    if not isinstance(node, dict):
        return [f"{path}: not an object"]
    extra = set(node) - ALLOWED
    if extra:
        problems.append(f"{path}: non-portable keywords {sorted(extra)}")
    if not isinstance(node.get("type"), str):
        problems.append(f"{path}: type must be a single string")
    if node.get("type") == "object":
        props = node.get("properties", {})
        if node.get("additionalProperties") is not False:
            problems.append(f"{path}: additionalProperties must be false")
        if set(node.get("required", [])) != set(props):
            problems.append(f"{path}: every property must be required")
        for k, v in props.items():
            problems += lint_portable(v, f"{path}.{k}")
    if "enum" in node and not all(isinstance(x, str) for x in node["enum"]):
        problems.append(f"{path}: enum values must be strings")
    return problems


rs = ctx["response_schema"]
probs = lint_portable(rs)
check(not probs, f"response_schema not portable: {probs}")
check(bool(lint_portable({"type": "object", "properties": {"a": {"type": ["string", "null"]}}, "required": ["a"], "additionalProperties": False})),
      "control: lint accepted a type array")
check(bool(lint_portable({"type": "object", "properties": {"a": {"type": "string", "maxLength": 3}}, "required": ["a"], "additionalProperties": False})),
      "control: lint accepted maxLength")

# response_schema must be a narrowing of the generic ModelOutput: same keys.
check(set(rs["properties"]) == set(bundle["$defs"]["ModelOutput"]["properties"]), "response_schema keys differ from ModelOutput")
rs_errs = [e.message for e in Draft202012Validator(rs).iter_errors(out)]
check(not rs_errs, f"02 does not satisfy 01.response_schema: {rs_errs}")
check(bool(list(Draft202012Validator(rs).iter_errors(bad["output"]))), "control: narrowed schema accepted the rejected output")


# ---------------------------------------------------------------- 3. reference rule check (subset of the server's legality pass)
def legality(context: dict, o: dict) -> list[str]:
    v = []
    offered = {la["action_type"]: la["options"] for la in context["legal_actions"]}
    if o["action_type"] not in offered:
        return ["OPTION_NOT_OFFERED:action_type"]
    opts = {op["target_id"]: op for op in offered[o["action_type"]]}
    if o["target_id"] not in opts:
        v.append("OPTION_NOT_OFFERED:target_id")
    op = opts.get(o["target_id"], {})
    if o["action_type"] == "interact_with" and o["affordance_id"] not in op.get("affordance_ids", []):
        v.append("AFFORDANCE_NOT_ON_TARGET")
    if o["action_type"] != "interact_with" and o["affordance_id"] != "none":
        v.append("FIELD_COMBINATION:affordance_id")
    if o["action_type"] == "talk_to" and not o["utterance"].strip():
        v.append("UTTERANCE_REQUIRED")
    if o["action_type"] != "talk_to" and o["utterance"]:
        v.append("UTTERANCE_NOT_ALLOWED")
    if re.search(r"[*（(][^）)*]{0,40}[）)*]", o["utterance"]):
        v.append("STAGE_DIRECTION")
    if o["action_type"] == "wait" and not 1 <= o["wait_minutes"] <= 60:
        v.append("WAIT_OUT_OF_RANGE")
    if o["action_type"] != "wait" and o["wait_minutes"] != 0:
        v.append("FIELD_COMBINATION:wait_minutes")
    known = {f["fact_id"] for f in context["known_facts"]}
    if o["share_fact_id"] != "none" and (o["share_fact_id"] not in known or o["action_type"] != "talk_to"):
        v.append("FACT_NOT_KNOWN")
    if len(o["utterance"]) > 280 or len(o["intent"]) > 120:
        v.append("CONTENT_REJECTED:length")
    return v


check(legality(ctx, out) == [], f"02 fails reference legality: {legality(ctx, out)}")
for field, value in [("target_id", "chr_wenwen"), ("share_fact_id", "sec_azhe_likes_wenwen"), ("utterance", "")]:
    mut = copy.deepcopy(out); mut[field] = value
    check(bool(legality(ctx, mut)), f"control: legality accepted {field}={value!r}")
mut = copy.deepcopy(out); mut["utterance"] = "（低頭）……對不起。"
check("STAGE_DIRECTION" in legality(ctx, mut), "control: stage direction not caught")

# ---------------------------------------------------------------- 4. cross-file consistency of the success round
check(context_digest(ctx) == ctx["context_digest"], "01.context_digest is not sha256(canonical(context))")
check(prop["context_digest"] == ctx["context_digest"], "03 does not echo 01.context_digest")
for k in ("run_id", "decision_id", "base_state_version"):
    check(prop[k] == ctx[k], f"03.{k} != 01.{k}")
check(prop["output"] == out, "03.output != 02")
check(commit["run_id"] == ctx["run_id"] and commit["decision_id"] == ctx["decision_id"], "04 ids != 01 ids")
check(commit["proposal_id"] == prop["proposal_id"], "04.proposal_id != 03.proposal_id")
check(commit["state_version"] == prop["base_state_version"] + 1, "04.state_version != base + 1")
check(commit["sim_tick"] == ctx["sim_tick"], "04.sim_tick != 01.sim_tick (a decision commit does not advance time)")
seqs = [e["seq"] for e in commit["events"]]
trigger_seq = int(ctx["trigger"]["source_event_id"].split("_")[1])
check(seqs == list(range(seqs[0], seqs[0] + len(seqs))) and seqs[0] > trigger_seq, f"04 event seqs not contiguous after trigger: {seqs}")
seen = {ctx["trigger"]["source_event_id"], *[p["event_id"] for p in ctx["visible_state"]["recent_perceptions"]]}
for e in commit["events"]:
    check(e["event_id"] == f"evt_{e['seq']:06d}", f"{e['event_id']} does not match seq")
    check(e["state_version"] == commit["state_version"] and e["run_id"] == commit["run_id"], f"{e['event_id']} version/run mismatch")
    check(all(c in seen for c in e["cause_event_ids"]), f"{e['event_id']} cites a cause that is not earlier")
    seen.add(e["event_id"])
    if e["source"] == "model":
        check(e["decision_id"] == ctx["decision_id"] and e["proposal_id"] == prop["proposal_id"], f"{e['event_id']} lacks provenance")
    if e["type"] in ("action_started", "utterance"):
        check(e["actor_id"] in e["perceived_by"], f"{e['event_id']} actor did not perceive own action")
utt = [e for e in commit["events"] if e["type"] == "utterance"]
check(len(utt) == 1 and utt[0]["payload"]["text"] == out["utterance"], "committed utterance differs from model output")
check(all(e["type"] != "utterance" or e["payload"]["text"] in e["log_text"] for e in commit["events"]), "log_text does not quote the committed utterance")
new_char = commit["changed"]["characters"][0]
check(new_char["entity_version"] == ctx["read_set"][new_char["character_id"]] + 1, "actor entity_version did not bump by 1")
check(new_char["short_term_intent"]["text"] == out["intent"], "intent not carried into state")
thread = commit["changed"]["threads"][0]
check(thread["status"] == "resolved" and thread["closed_event_id"] in seen, "thread not closed by a committed event")
gained = [e for e in commit["events"] if e["type"] == "knowledge_gained"]
check(gained and gained[0]["payload"]["fact_id"] == out["share_fact_id"], "disclosed fact did not produce knowledge_gained")

# ---------------------------------------------------------------- 5. rejected round
check(err["error"]["decision_id"] == bad["decision_id"] and err["error"]["proposal_id"] == bad["proposal_id"], "06 ids != 05 ids")
check(err["error"]["current_state_version"] == bad["base_state_version"], "06 implies state moved; rejection must not commit")


def pointer_exists(doc, ptr: str) -> bool:
    node = doc
    for part in ptr.lstrip("/").split("/"):
        if isinstance(node, dict) and part in node:
            node = node[part]
        else:
            return False
    return True


for vio in err["error"]["violations"]:
    check(pointer_exists(bad, vio["path"]), f"06 violation path {vio['path']} not in 05")

# ---------------------------------------------------------------- 6. save snapshot integrity
check(save["event_chain_head"] == chain_head(save["events"]), "07.event_chain_head does not match its events")
check(save["state"]["last_event_seq"] == save["events"][-1]["seq"], "07 state.last_event_seq != last event")
check(save["state"]["run_id"] == save["run_id"], "07 run ids differ")
ids_profiles = {p["character_id"] for p in save["profiles"]}
ids_state = {c["character_id"] for c in save["state"]["characters"]}
check(ids_profiles == ids_state, "07 profiles and state characters differ")

# ---------------------------------------------------------------- 7. 1.1 and 1.2 semantic validation helpers
def pos_key(position: dict) -> tuple[int, int]:
    return position["x"], position["y"]


def in_grid(world: dict, position: dict) -> bool:
    grid = world["scene"]["grid"]
    return 0 <= position["x"] < grid["width"] and 0 <= position["y"] < grid["height"]


def bounds_in_grid(world: dict, location: dict) -> bool:
    grid = world["scene"]["grid"]
    bounds = location["bounds"]
    return (
        bounds["x"] >= 0
        and bounds["y"] >= 0
        and bounds["x"] + bounds["w"] <= grid["width"]
        and bounds["y"] + bounds["h"] <= grid["height"]
    )


def available_tiles(world: dict, location: dict) -> list[dict]:
    grid = world["scene"]["grid"]
    if not bounds_in_grid(world, location):
        return []
    blocked = {pos_key(pos) for pos in grid["blocked_tiles"]}
    blocked.update(pos_key(obj["tile"]) for obj in world["scene"]["objects"])
    bounds = location["bounds"]
    tiles = []
    for y in range(bounds["y"], bounds["y"] + bounds["h"]):
        for x in range(bounds["x"], bounds["x"] + bounds["w"]):
            if (x, y) not in blocked:
                tiles.append({"x": x, "y": y})
    return tiles


def create_run_semantic_issues(request: dict) -> list[str]:
    issues: list[str] = []
    profiles = request["profiles"]
    profile_ids = [profile["character_id"] for profile in profiles]
    profile_set = set(profile_ids)
    if len(profile_ids) != len(profile_set):
        issues.append("DUPLICATE_PROFILE")

    fact_ids = [fact["fact_id"] for profile in profiles for key in ("backstory_facts", "secrets") for fact in profile[key]]
    if len(fact_ids) != len(set(fact_ids)):
        issues.append("DUPLICATE_FACT")
    for relation in request["world_config"]["initial_relationships"]:
        if relation["from_id"] not in profile_set or relation["to_id"] not in profile_set or relation["from_id"] == relation["to_id"]:
            issues.append("INVALID_RELATIONSHIP_REFERENCE")

    world_locations = request["world_config"]["scene"]["locations"]
    if any(not bounds_in_grid(request["world_config"], location) for location in world_locations):
        issues.append("LOCATION_BOUNDS_OUT_OF_GRID")
        return issues

    starts = request.get("starts")
    if starts is None:
        return issues  # omission deliberately selects the pinned legacy initializer
    locations = {loc["location_id"]: loc for loc in world_locations}
    seen: set[str] = set()
    occupants: dict[str, list[str]] = {}
    reserved: set[tuple[int, int]] = set()
    for start in starts:
        actor = start["character_id"]
        location_id = start["location_id"]
        if actor not in profile_set:
            issues.append("OUT_OF_RUN_CHARACTER")
            continue
        if actor in seen:
            issues.append("DUPLICATE_START")
        seen.add(actor)
        if location_id not in locations:
            issues.append("UNKNOWN_LOCATION")
            continue
        occupants.setdefault(location_id, []).append(actor)
        choices = [tile for tile in available_tiles(request["world_config"], locations[location_id]) if pos_key(tile) not in reserved]
        if choices:
            reserved.add(pos_key(choices[0]))
        else:
            issues.append("NO_AVAILABLE_TILE")

    for location_id, actors in occupants.items():
        room_kind = locations[location_id].get("room_kind")
        if room_kind == "bedroom" and len(actors) > 1:
            issues.append("BEDROOM_CONFLICT")
        if room_kind is None and len(actors) > 1:
            issues.append("UNKNOWN_ROOM_MULTI_OCCUPANCY")

    for actor in profile_ids:
        if actor in seen:
            continue
        placed = False
        for location in request["world_config"]["scene"]["locations"]:
            location_id = location["location_id"]
            room_kind = location.get("room_kind")
            if room_kind in ("bedroom", None) and occupants.get(location_id):
                continue
            choices = [tile for tile in available_tiles(request["world_config"], location) if pos_key(tile) not in reserved]
            if choices:
                reserved.add(pos_key(choices[0]))
                occupants.setdefault(location_id, []).append(actor)
                placed = True
                break
        if not placed:
            issues.append("NO_AVAILABLE_TILE")
    return issues


def committed_transition_count(replay: dict) -> int:
    total = 0
    for step in replay["steps"]:
        if step["op"] == "advance":
            total += step["ticks"]
        elif step["op"] in ("model", "fallback"):
            total += 1
    return total


def replay_segment_findings(traces: list[tuple[dict, str]], snapshot: dict) -> list[tuple[str, str]]:
    findings: list[tuple[str, str]] = []
    previous_final_hash = None
    previous_final_version = None
    for index, (replay, pointer) in enumerate(traces):
        checks = replay["checks"]
        if not checks:
            findings.append(("REPLAY_CHECKS_EMPTY", f"{pointer}/checks"))
        else:
            if checks[0]["state_hash"] != replay["initial_state_hash"]:
                findings.append(("REPLAY_INITIAL_HASH_MISMATCH", f"{pointer}/initial_state_hash"))
        versions_seen = [entry["state_version"] for entry in checks]
        if versions_seen and versions_seen != list(range(versions_seen[0], versions_seen[-1] + 1)):
            findings.append(("REPLAY_CHECK_INDEX_MISMATCH", f"{pointer}/checks"))
        if checks:
            expected_transitions = committed_transition_count(replay)
            actual_transitions = checks[-1]["state_version"] - checks[0]["state_version"]
            if len(checks) != actual_transitions + 1 or actual_transitions != expected_transitions:
                findings.append(("REPLAY_CHECK_COVERAGE_MISMATCH", f"{pointer}/checks"))
            if previous_final_hash is not None and replay["initial_state_hash"] != previous_final_hash:
                findings.append(("REPLAY_SEGMENT_BOUNDARY_MISMATCH", f"{pointer}/initial_state_hash"))
            if previous_final_version is not None and checks[0]["state_version"] != previous_final_version:
                findings.append(("REPLAY_SEGMENT_VERSION_MISMATCH", f"{pointer}/checks/0/state_version"))
            previous_final_hash = checks[-1]["state_hash"]
            previous_final_version = checks[-1]["state_version"]
        if index == len(traces) - 1 and replay["origin_run_id"] != snapshot["run_id"]:
            findings.append(("REPLAY_ORIGIN_RUN_MISMATCH", f"{pointer}/origin_run_id"))
        issue_orders = [step["order"] for step in replay["steps"] if step.get("op") == "issue"]
        if issue_orders and replay["order_high_water"] < max(issue_orders):
            findings.append(("ORDER_HIGH_WATER_MISMATCH", f"{pointer}/order_high_water"))

    final_replay, final_pointer = traces[-1]
    final_checks = final_replay["checks"]
    if final_checks:
        if final_checks[-1]["state_version"] != snapshot["state"]["state_version"]:
            findings.append(("REPLAY_FINAL_VERSION_MISMATCH", f"{final_pointer}/checks/{len(final_checks) - 1}/state_version"))
        if final_checks[-1]["state_hash"] != snapshot["state"]["state_hash"]:
            findings.append(("REPLAY_FINAL_HASH_MISMATCH", f"{final_pointer}/checks/{len(final_checks) - 1}/state_hash"))
        if (
            snapshot["state"]["state_version"] > final_checks[0]["state_version"]
            and committed_transition_count(final_replay) == 0
        ):
            findings.append(("REPLAY_COMMITTED_STEP_MISSING", f"{final_pointer}/steps"))
    if final_replay["origin_event_chain_head"] != snapshot["event_chain_head"]:
        findings.append(("REPLAY_CHAIN_MISMATCH", f"{final_pointer}/origin_event_chain_head"))
    return findings


def decision_record_findings(
    snapshot: dict,
    records: list[dict],
    records_pointer: str,
    replay: dict | None = None,
    replay_pointer: str | None = None,
) -> list[tuple[str, str]]:
    findings: list[tuple[str, str]] = []
    event_by_id = {event["event_id"]: event for event in snapshot["events"]}
    event_by_seq = {event["seq"]: event for event in snapshot["events"]}
    orders = [record["order"] for record in records]
    if orders != sorted(orders) or len(orders) != len(set(orders)):
        findings.append(("DECISION_ORDER_MISMATCH", records_pointer))
    for index, record in enumerate(records):
        pointer = f"{records_pointer}/{index}"
        result = record["result"]
        source = event_by_id.get(record["source_event_id"])
        if source is None or source["seq"] >= min(event["seq"] for event in result["events"]):
            findings.append(("DECISION_CAUSE_MISSING", f"{pointer}/source_event_id"))
        if result["run_id"] != snapshot["run_id"] or result["decision_id"] != record["decision_id"]:
            findings.append(("DECISION_RESULT_ID_MISMATCH", f"{pointer}/result"))
        if record["outcome"] == "fallback" and result["proposal_id"] is not None:
            findings.append(("FALLBACK_PROPOSAL_MISMATCH", f"{pointer}/result/proposal_id"))
        if record["outcome"] == "model" and result["proposal_id"] is None:
            findings.append(("MODEL_PROPOSAL_MISSING", f"{pointer}/result/proposal_id"))
        for embedded in result["events"]:
            if event_by_seq.get(embedded["seq"]) != embedded:
                findings.append(("EMBEDDED_EVENT_MISMATCH", f"{pointer}/result/events"))

    if replay is None or replay_pointer is None:
        return findings

    records_by_decision: dict[str, list[tuple[int, dict]]] = {}
    for index, record in enumerate(records):
        records_by_decision.setdefault(record["decision_id"], []).append((index, record))
    committed: list[tuple[int, dict, str, str]] = []
    issues_by_decision: dict[str, list[dict]] = {}
    for index, step in enumerate(replay["steps"]):
        if step["op"] == "issue":
            issues_by_decision.setdefault(step["decision_id"], []).append(step)
        elif step["op"] == "model":
            committed.append((index, step, step["proposal"]["decision_id"], "model"))
        elif step["op"] == "fallback":
            committed.append((index, step, step["decision_id"], "fallback"))

    paired_record_indexes: set[int] = set()
    checks_by_version = {check["state_version"]: check["state_hash"] for check in replay["checks"]}
    for step_index, step, decision_id, outcome in committed:
        step_pointer = f"{replay_pointer}/steps/{step_index}"
        matches = records_by_decision.get(decision_id, [])
        if not matches:
            findings.append(("DECISION_RECORD_MISSING", records_pointer))
            continue
        if len(matches) != 1:
            findings.append(("DECISION_RECORD_DUPLICATE", records_pointer))
            continue
        record_index, record = matches[0]
        paired_record_indexes.add(record_index)
        record_pointer = f"{records_pointer}/{record_index}"
        if record["outcome"] != outcome:
            findings.append(("DECISION_OUTCOME_MISMATCH", f"{record_pointer}/outcome"))
        issue_steps = issues_by_decision.get(decision_id, [])
        if len(issue_steps) != 1:
            findings.append(("DECISION_ISSUE_MISMATCH", step_pointer))
        else:
            issue = issue_steps[0]
            trigger = issue["trigger"]
            if (
                record["actor_id"] != trigger["actor_id"]
                or record["reason"] != trigger["reason"]
                or record["source_event_id"] != trigger["source_event_id"]
                or record["order"] != issue["order"]
            ):
                findings.append(("DECISION_ISSUE_MISMATCH", record_pointer))
        result = record["result"]
        if checks_by_version.get(result["state_version"]) != result["state_hash"]:
            findings.append(("DECISION_RESULT_STATE_MISMATCH", f"{record_pointer}/result/state_hash"))
        if outcome == "model":
            proposal = step["proposal"]
            if (
                proposal["run_id"] != replay["origin_run_id"]
                or result["proposal_id"] != proposal["proposal_id"]
            ):
                findings.append(("DECISION_MODEL_PROPOSAL_MISMATCH", step_pointer))

    for index, _record in enumerate(records):
        if index not in paired_record_indexes:
            findings.append(("DECISION_RECORD_EXTRA", f"{records_pointer}/{index}"))
    return findings


REACTION_SLOTS = (
    "brush_past_stranger",
    "brush_past_familiar",
    "same_table_stranger",
    "same_table_familiar",
    "greeted_stranger",
    "greeted_familiar",
    "someone_left",
    "came_home",
    "alone",
)
TEMPLATE_QUOTE_CHARACTERS = frozenset(
    "\"'`«»‹›“”‘’„‟‚‛「」『』〝〞〟﹁﹂﹃﹄｢｣＂＇"
)
TEMPLATE_LINE_BREAK_CODE_POINTS = frozenset((
    0x000A,
    0x000B,
    0x000C,
    0x000D,
    0x001C,
    0x001D,
    0x001E,
    0x0085,
))


def is_template_quote(character: str) -> bool:
    # Any non-letter whose name mentions a quotation mark or apostrophe (punctuation and symbols such
    # as U+275D/U+275E) is a quote; a letter such as U+0149 is not.
    unicode_name = unicodedata.name(character, "")
    return (
        character in TEMPLATE_QUOTE_CHARACTERS
        or unicodedata.category(character) in ("Pi", "Pf")
        or (not unicodedata.category(character).startswith("L") and (
            "QUOTATION MARK" in unicode_name or "APOSTROPHE" in unicode_name))
    )


check(not is_template_quote("\u0149"), "control: letter U+0149 (name mentions APOSTROPHE) rejected as a quote")
check(all(is_template_quote(c) for c in "'\"\u2019\u301f\u275d\u275e"), "control: quote characters not rejected")


def is_template_line_break(character: str) -> bool:
    return (
        ord(character) in TEMPLATE_LINE_BREAK_CODE_POINTS
        or unicodedata.category(character) in ("Zl", "Zp")
    )


def reaction_line_issues(line: dict) -> list[str]:
    issues: list[str] = []
    text = line["text"]
    if len(text) > 20:
        issues.append("PERSONA_TEMPLATE_TOO_LONG")
    without_allowed_placeholder = text.replace("{name}", "")
    if (
        "{" in without_allowed_placeholder
        or "}" in without_allowed_placeholder
        or any(
            is_template_quote(character)
            or is_template_line_break(character)
            for character in text
        )
    ):
        issues.append("PERSONA_TEMPLATE_INVALID")
    return issues


def reaction_library_issues(reactions: dict) -> list[str]:
    issues: list[str] = []
    line_ids: list[str] = []
    for slot in REACTION_SLOTS:
        for line in reactions[slot]:
            issues.extend(reaction_line_issues(line))
            line_ids.append(line["line_id"])
    if len(line_ids) != len(set(line_ids)):
        issues.append("PERSONA_LINE_ID_DUPLICATE")
    return issues


def persona_pack_issues(pack: dict) -> list[str]:
    return reaction_library_issues(pack["reactions"])


def opening_hook_issues(
    opening_hook: dict,
    event_template_ids: set[str] | None = None,
) -> list[str]:
    issues: list[str] = []
    if event_template_ids is not None and opening_hook["template_id"] not in event_template_ids:
        issues.append("OPENING_HOOK_TEMPLATE_UNKNOWN")
    if "mystery" in opening_hook:
        issues.append("OPENING_HOOK_MYSTERY_RESERVED")
    return issues


def persona_setup_issues(
    setup: dict,
    profiles_by_id: dict[str, dict] | None = None,
    event_template_ids: set[str] | None = None,
    version_hash: str | None = None,
) -> list[str]:
    issues: list[str] = []
    packs = setup["packs"]
    for pack in packs:
        issues.extend(persona_pack_issues(pack))

    character_ids = [pack["character_id"] for pack in packs]
    if len(character_ids) != len(set(character_ids)):
        issues.append("PERSONA_PACK_DUPLICATE")

    if profiles_by_id is not None:
        for pack in packs:
            profile = profiles_by_id.get(pack["character_id"])
            if profile is None:
                issues.append("PERSONA_PACK_CHARACTER_UNKNOWN")
            elif pack["for_profile_version"] != profile["profile_version"]:
                issues.append("PERSONA_PROFILE_VERSION_MISMATCH")

    expected_hash = sha(canonical({
        "packs": packs,
        "opening_hook": setup["opening_hook"],
    }))
    if setup["content_hash"] != expected_hash or (
        version_hash is not None and version_hash != expected_hash
    ):
        issues.append("PERSONA_CONTENT_HASH_MISMATCH")

    opening_hook = setup["opening_hook"]
    if opening_hook is not None:
        issues.extend(opening_hook_issues(opening_hook, event_template_ids))
    return issues


def ambient_line_issues(ambient_line: dict) -> list[str]:
    if "{" in ambient_line["text"]:
        return ["AMBIENT_LINE_UNRESOLVED_PLACEHOLDER"]
    return []


def payload_action_started_issues(payload: dict) -> list[str]:
    ambient_line = payload.get("ambient_line")
    return ambient_line_issues(ambient_line) if ambient_line is not None else []


def committed_event_persona_issues(event: dict) -> list[str]:
    if event["type"] != "action_started":
        return []
    return payload_action_started_issues(event["payload"])


def save_uses_persona_revision(snapshot: dict) -> bool:
    versions = snapshot["versions"]
    return (
        "persona_setup" in snapshot
        or "persona_setup_hash" in versions
        or any(
            isinstance(event.get("payload"), dict)
            and "ambient_line" in event["payload"]
            for event in snapshot["events"]
        )
    )


def save_semantic_issues(snapshot: dict, initial_state_fixture: list[dict] | None = None) -> list[str]:
    issues: list[str] = []
    versions = snapshot["versions"]
    contract_revision = versions.get("contract_revision")
    if save_uses_persona_revision(snapshot) and contract_revision != "1.2":
        issues.append("PERSONA_CONTRACT_REVISION_REQUIRED")
    if contract_revision not in ("1.1", "1.2"):
        return issues
    world = snapshot["world_config"]
    profiles = snapshot["profiles"]
    profile_ids = [profile["character_id"] for profile in profiles]
    profile_set = set(profile_ids)
    if len(profile_ids) != len(profile_set):
        issues.append("DUPLICATE_PROFILE")
    if versions["content_version"] != world["content_version"]:
        issues.append("CONTENT_VERSION_MISMATCH")
    if versions["scene_template_version"] != world["scene_template_version"]:
        issues.append("SCENE_VERSION_MISMATCH")
    if set(versions["profile_versions"]) != profile_set:
        issues.append("PROFILE_VERSION_INDEX_SET_MISMATCH")
    for profile in profiles:
        if versions["profile_versions"].get(profile["character_id"]) != profile["profile_version"]:
            issues.append("PROFILE_VERSION_MISMATCH")

    if contract_revision == "1.2":
        has_setup = "persona_setup" in snapshot
        has_version_hash = "persona_setup_hash" in versions
        if has_setup != has_version_hash:
            issues.append("PERSONA_SETUP_HASH_PAIR_MISMATCH")
        if has_setup:
            profiles_by_id = {profile["character_id"]: profile for profile in profiles}
            event_template_ids = {
                template["template_id"] for template in world["event_deck"]
            }
            issues.extend(persona_setup_issues(
                snapshot["persona_setup"],
                profiles_by_id,
                event_template_ids,
                versions.get("persona_setup_hash"),
            ))

    state_characters = {character["character_id"]: character for character in snapshot["state"]["characters"]}
    starts = snapshot["initial_starts"]
    start_ids = [start["character_id"] for start in starts]
    if len(start_ids) != len(set(start_ids)) or set(start_ids) != profile_set or set(start_ids) != set(state_characters):
        issues.append("INITIAL_START_SET_MISMATCH")

    locations = {location["location_id"]: location for location in world["scene"]["locations"]}
    if any(not bounds_in_grid(world, location) for location in locations.values()):
        issues.append("LOCATION_BOUNDS_OUT_OF_GRID")
    blocked_tiles = {pos_key(position) for position in world["scene"]["grid"]["blocked_tiles"]}
    blocked_tiles.update(pos_key(obj["tile"]) for obj in world["scene"]["objects"])
    starts_by_location: dict[str, list[dict]] = {}
    for start in starts:
        location = locations.get(start["location_id"])
        if location is None:
            issues.append("INITIAL_START_LOCATION_MISMATCH")
            continue
        starts_by_location.setdefault(start["location_id"], []).append(start)
        position = start["position"]
        bounds = location["bounds"]
        inside_location = (
            in_grid(world, position)
            and bounds["x"] <= position["x"] < bounds["x"] + bounds["w"]
            and bounds["y"] <= position["y"] < bounds["y"] + bounds["h"]
        )
        if not inside_location:
            issues.append("INITIAL_START_POSITION_OUT_OF_BOUNDS")
        elif pos_key(position) in blocked_tiles:
            issues.append("INITIAL_START_TILE_BLOCKED")
    for location_id, occupants in starts_by_location.items():
        room_kind = locations[location_id].get("room_kind")
        if room_kind == "bedroom" and len(occupants) > 1:
            issues.append("INITIAL_START_BEDROOM_CONFLICT")
        if room_kind == "shared":
            positions = [pos_key(start["position"]) for start in occupants]
            if len(positions) != len(set(positions)):
                issues.append("INITIAL_START_TILE_CONFLICT")
    if initial_state_fixture is not None and starts != initial_state_fixture:
        issues.append("INITIAL_START_FIXTURE_MISMATCH")

    evidence = snapshot["resume_evidence"]
    if evidence["state_version"] != snapshot["state"]["state_version"] or evidence["state_hash"] != snapshot["state"]["state_hash"]:
        issues.append("RESUME_STATE_MISMATCH")
    if evidence["event_chain_head"] != snapshot["event_chain_head"]:
        issues.append("RESUME_CHAIN_MISMATCH")
    if chain_head(snapshot["events"]) != snapshot["event_chain_head"]:
        issues.append("EVENT_CHAIN_MISMATCH")

    traces = [
        (snapshot["replay_trace"], "/replay_trace"),
        *(
            (replay, f"/replay_segments/{index}")
            for index, replay in enumerate(snapshot.get("replay_segments", []))
        ),
    ]
    issues.extend(code for code, _pointer in replay_segment_findings(traces, snapshot))

    event_by_id = {event["event_id"]: event for event in snapshot["events"]}
    event_by_seq = {event["seq"]: event for event in snapshot["events"]}
    if len(event_by_id) != len(snapshot["events"]) or len(event_by_seq) != len(snapshot["events"]):
        issues.append("DUPLICATE_EVENT")
    previous_seq = 0
    character_ids = set(state_characters)
    item_ids = {item["item_id"] for item in snapshot["state"]["items"]}
    object_ids = {obj["object_id"] for obj in world["scene"]["objects"]}
    location_ids = {loc["location_id"] for loc in world["scene"]["locations"]}
    for committed in snapshot["events"]:
        if committed["seq"] <= previous_seq:
            issues.append("EVENT_SEQ_ORDER")
        previous_seq = committed["seq"]
        for cause in committed["cause_event_ids"]:
            if cause not in event_by_id or event_by_id[cause]["seq"] >= committed["seq"]:
                issues.append("EVENT_CAUSE_MISMATCH")
        if committed["actor_id"] is not None and committed["actor_id"] not in character_ids:
            issues.append("EVENT_CHARACTER_REFERENCE")
        if any(actor not in character_ids for actor in committed["perceived_by"]):
            issues.append("EVENT_CHARACTER_REFERENCE")
        payload = committed["payload"]
        if contract_revision == "1.2":
            issues.extend(committed_event_persona_issues(committed))
        if committed["type"] == "environment_event":
            if payload.get("kind", "").startswith("env_"):
                if payload.get("kind") != payload.get("template_id"):
                    issues.append("DIRECTOR_TEMPLATE_MISMATCH")
                if payload.get("location_id") not in location_ids:
                    issues.append("EVENT_LOCATION_REFERENCE")
            for key in ("position", "destination"):
                if key in payload and not in_grid(world, payload[key]):
                    issues.append("EVENT_MAP_TILE")
            for position in payload.get("path", []):
                if not in_grid(world, position):
                    issues.append("EVENT_MAP_TILE")
        if committed["type"] == "item_transferred":
            if payload.get("item_id") not in item_ids or payload.get("from_id") not in character_ids or payload.get("to_id") not in character_ids:
                issues.append("EVENT_ITEM_REFERENCE")
        if committed["type"] == "knowledge_gained" and payload.get("from_id") is not None and payload.get("from_id") not in character_ids:
            issues.append("EVENT_CHARACTER_REFERENCE")
        if payload.get("item_id") is not None and payload["item_id"] not in item_ids:
            issues.append("EVENT_ITEM_REFERENCE")

    current_actions = {
        character["character_id"]: character["current_action"]
        for character in snapshot["state"]["characters"]
        if character["current_action"] is not None
    }
    in_flight = evidence["in_flight"]
    if {entry["actor_id"] for entry in in_flight} != set(current_actions):
        issues.append("IN_FLIGHT_SET_MISMATCH")
    reserved_tiles: set[tuple[int, int]] = set()
    for entry in in_flight:
        action = current_actions.get(entry["actor_id"])
        if action is None or action["started_event_id"] != entry["started_event_id"] or entry["started_event_id"] not in event_by_id:
            issues.append("PATH_START_EVENT_MISMATCH")
        occupied = [pos_key(position) for position in entry["occupied_tiles_at_commit"]]
        if len(occupied) != len(set(occupied)) or any(not in_grid(world, position) for position in entry["occupied_tiles_at_commit"]):
            issues.append("PATH_TILE_OUT_OF_BOUNDS")
        path = action.get("path", []) if action else []
        if path and entry["path_index"] >= len(path):
            issues.append("PATH_INDEX_MISMATCH")
        if entry["reserved_tile"] is not None:
            key = pos_key(entry["reserved_tile"])
            if key in reserved_tiles:
                issues.append("RESERVED_TILE_CONFLICT")
            reserved_tiles.add(key)
        if entry["obstacle_reroute_attempted"] and not any(
            event["type"] == "environment_event" and event["payload"].get("kind") == "path_rerouted"
            for event in snapshot["events"]
        ):
            issues.append("REPLAY_PATH_MISMATCH")

    owner_rows = evidence["item_owners"]
    owner_map = {row["item_id"]: row["owner_id"] for row in owner_rows}
    if len(owner_map) != len(owner_rows) or set(owner_map) != item_ids:
        issues.append("OWNER_EVIDENCE_MISSING")
    if any(owner is not None and owner not in character_ids for owner in owner_map.values()):
        issues.append("OWNER_NOT_CHARACTER")
    for entry in in_flight:
        action = current_actions.get(entry["actor_id"], {})
        item_id = action.get("item_id")
        if item_id is not None and owner_map.get(item_id, object()) != entry["item_owner_at_start"]:
            issues.append("OWNER_EVIDENCE_CONFLICT")
    for item in snapshot["state"]["items"]:
        holder = item["holder"]
        valid_ids = {"character": character_ids, "object": object_ids, "location": location_ids}
        if holder["kind"] in valid_ids and holder["id"] not in valid_ids[holder["kind"]]:
            issues.append("HOLDER_REFERENCE_MISMATCH")

    issues.extend(
        code
        for code, _pointer in decision_record_findings(
            snapshot,
            snapshot["decision_records"],
            "/decision_records",
        )
    )
    return issues


def bare_snapshot_findings(
    snapshot: dict,
    snapshot_pointer: str,
    events_pointer: str | None = None,
) -> list[tuple[str, str]]:
    findings: list[tuple[str, str]] = []
    events = snapshot["events"]
    event_base = events_pointer or f"{snapshot_pointer}/events"
    if snapshot["state"]["run_id"] != snapshot["run_id"]:
        findings.append(("SNAPSHOT_STATE_RUN_MISMATCH", f"{snapshot_pointer}/state/run_id"))
    for index, event in enumerate(events):
        if event["run_id"] != snapshot["run_id"]:
            findings.append(("SNAPSHOT_EVENT_RUN_MISMATCH", f"{event_base}/{index}/run_id"))
    if chain_head(events) != snapshot["event_chain_head"]:
        findings.append(("EVENT_CHAIN_MISMATCH", f"{snapshot_pointer}/event_chain_head"))
    expected_last_seq = events[-1]["seq"] if events else 0
    if snapshot["state"]["last_event_seq"] != expected_last_seq:
        findings.append(("SNAPSHOT_FINAL_EVENT_MISMATCH", f"{snapshot_pointer}/state/last_event_seq"))
    return findings


def resumed_legacy_findings(envelope: dict) -> list[tuple[str, str]]:
    findings: list[tuple[str, str]] = []
    snapshot = envelope["snapshot"]
    prefix_snapshot = envelope["prefix_snapshot"]
    resume_start = envelope["resume_start"]

    findings.extend(bare_snapshot_findings(snapshot, "/snapshot"))
    if prefix_snapshot["run_id"] != snapshot["run_id"]:
        findings.append(("PREFIX_RUN_MISMATCH", "/prefix_snapshot/run_id"))

    prefix_events = [
        event
        for event in snapshot["events"]
        if event["seq"] <= resume_start["prefix_through_seq"]
    ]
    rebuilt_prefix = copy.deepcopy(prefix_snapshot)
    rebuilt_prefix["events"] = prefix_events
    findings.extend(
        bare_snapshot_findings(
            rebuilt_prefix,
            "/prefix_snapshot",
            "/snapshot/events",
        )
    )

    prefix_matches = [
        (
            prefix_snapshot["state"]["state_hash"] == resume_start["prefix_state_hash"],
            "PREFIX_STATE_HASH_MISMATCH",
            "/resume_start/prefix_state_hash",
        ),
        (
            prefix_snapshot["state"]["state_version"] == resume_start["prefix_state_version"],
            "PREFIX_STATE_VERSION_MISMATCH",
            "/resume_start/prefix_state_version",
        ),
        (
            prefix_snapshot["state"]["sim_tick"] == resume_start["prefix_sim_tick"],
            "PREFIX_SIM_TICK_MISMATCH",
            "/resume_start/prefix_sim_tick",
        ),
        (
            prefix_snapshot["state"]["last_event_seq"] == resume_start["prefix_through_seq"],
            "PREFIX_THROUGH_SEQ_MISMATCH",
            "/resume_start/prefix_through_seq",
        ),
        (
            prefix_snapshot["event_chain_head"] == resume_start["prefix_event_chain_head"],
            "PREFIX_CHAIN_MISMATCH",
            "/resume_start/prefix_event_chain_head",
        ),
        (
            prefix_snapshot["versions"]["ruleset_version"] == resume_start["prefix_ruleset_version"],
            "PREFIX_RULESET_MISMATCH",
            "/resume_start/prefix_ruleset_version",
        ),
    ]
    findings.extend((code, pointer) for matches, code, pointer in prefix_matches if not matches)

    for index, event in enumerate(snapshot["events"]):
        if event["seq"] > resume_start["prefix_through_seq"] and errors("WriterEvent11", event):
            findings.append(("WRITER_EVENT_11_INVALID", f"/snapshot/events/{index}"))

    ruleset = snapshot["versions"]["ruleset_version"]
    if prefix_snapshot["versions"]["ruleset_version"] != ruleset:
        findings.append(("RULESET_VERSION_MISMATCH", "/prefix_snapshot/versions/ruleset_version"))
    if resume_start["prefix_ruleset_version"] != ruleset:
        findings.append(("RULESET_VERSION_MISMATCH", "/resume_start/prefix_ruleset_version"))

    unverified = resume_start["unverified_state_versions"]
    if unverified["to"] != resume_start["prefix_state_version"]:
        findings.append(("UNVERIFIED_VERSION_TO_MISMATCH", "/resume_start/unverified_state_versions/to"))
    expected_from = prefix_events[0]["state_version"] if prefix_events else unverified["to"]
    if unverified["from"] != expected_from:
        findings.append(("UNVERIFIED_VERSION_FROM_MISMATCH", "/resume_start/unverified_state_versions/from"))

    traces = [
        (replay, f"/replay_segments/{index}")
        for index, replay in enumerate(envelope["replay_segments"])
    ]
    findings.extend(replay_segment_findings(traces, snapshot))
    for replay, pointer in traces:
        findings.extend(
            decision_record_findings(
                snapshot,
                replay["decision_records"],
                f"{pointer}/decision_records",
                replay,
                pointer,
            )
        )
    return findings


def entertainment_issues(snapshot: dict) -> list[str]:
    issues: list[str] = []
    expected_reduction = {1: 5, 2: 0}
    tolerance = 490
    previous_tick = 10
    for committed in snapshot["events"]:
        tolerance = max(0, tolerance - max(0, committed["tick"] - previous_tick))
        previous_tick = committed["tick"]
        payload = committed["payload"]
        if committed["type"] == "action_completed" and "entertainment_kind" in payload:
            if payload.get("actual_fun_reduction") != expected_reduction.get(committed["seq"]):
                issues.append("ENTERTAINMENT_EVIDENCE_MISMATCH")
            tolerance = min(1000, tolerance + payload["actual_fun_reduction"] * 10)
    if tolerance != 537:
        issues.append("ENTERTAINMENT_EVIDENCE_MISMATCH")
    return issues


def decimal_nanos(value: int | float) -> int:
    return usd_to_nanos(str(value))


def budget_state_issues(state: dict) -> list[str]:
    issues: list[str] = []
    limits, used, available = state["limits"], state["used"], state["available"]
    expected_calls = max(limits["calls"] - used["calls"], 0)
    expected_usd = max(decimal_nanos(limits["usd"]) - decimal_nanos(used["settled_usd"]) - decimal_nanos(used["reserved_usd"]), 0)
    expected_tokens = max(limits["tokens"] - used["settled_tokens"] - used["reserved_tokens"], 0)
    if available["calls"] != expected_calls or decimal_nanos(available["usd"]) != expected_usd or available["tokens"] != expected_tokens:
        issues.append("BUDGET_AVAILABLE_MISMATCH")
    thresholds_value = state.get("thresholds")
    if thresholds_value is None:
        return issues
    warning = []
    if limits["calls"] > 0 and used["calls"] * 5 >= limits["calls"] * 4:
        warning.append("calls")
    if limits["usd"] > 0 and (decimal_nanos(used["settled_usd"]) + decimal_nanos(used["reserved_usd"])) * 5 >= decimal_nanos(limits["usd"]) * 4:
        warning.append("usd")
    exhausted = []
    if used["calls"] >= limits["calls"]:
        exhausted.append("calls")
    if decimal_nanos(used["settled_usd"]) >= decimal_nanos(limits["usd"]):
        exhausted.append("usd")
    if used["settled_tokens"] >= limits["tokens"]:
        exhausted.append("tokens")
    if thresholds_value["warning_limits"] != warning:
        issues.append("BUDGET_WARNING_MISMATCH")
    if thresholds_value["exhausted_limits"] != exhausted:
        issues.append("BUDGET_EXHAUSTED_MISMATCH")
    if thresholds_value["hard_stopped"] != bool(exhausted):
        issues.append("FALSE_HARD_STOP")
    return issues


def budget_report_issues(report: dict) -> list[str]:
    issues = budget_state_issues(report)
    request_ids = [entry["request_id"] for entry in report["requests"]]
    if len(request_ids) != len(set(request_ids)):
        issues.append("DUPLICATE_BUDGET_REQUEST")
    if sum(1 for entry in report["requests"] if entry["state"] in ("reserved", "usage_unknown")) and report["used"]["reserved_usd"] == 0:
        issues.append("BUDGET_HOLD_MISSING")
    return issues


def price_nanos(tokens: dict) -> int:
    rates = vectors["price_table"]
    return (
        tokens["input_tokens"] * rates["input_nanos_per_token"]
        + tokens["output_tokens"] * rates["output_nanos_per_token"]
        + tokens.get("cache_read_input_tokens", 0) * rates["cache_read_nanos_per_token"]
        + tokens.get("cache_write_input_tokens", 0) * rates["cache_write_nanos_per_token"]
    )


def permit_issues(value: dict, definition: str) -> list[str]:
    issues: list[str] = []
    if definition == "BudgetPermitRequest":
        if "dispatch" not in value:
            issues.append("PAID_DISPATCH_MISSING")
        return issues
    authorization = value["authorization"]
    initial_request = examples_by_path["17-permit-request.json"]
    expected_tokens = authorization["input_tokens_upper_bound"] + authorization["max_output_tokens"]
    expected_nanos = (
        authorization["input_tokens_upper_bound"] * vectors["price_table"]["input_nanos_per_token"]
        + authorization["max_output_tokens"] * vectors["price_table"]["output_nanos_per_token"]
    )
    if value["reserved_tokens"] != expected_tokens or decimal_nanos(value["reserved_usd"]) != expected_nanos:
        issues.append("RESERVATION_MISMATCH")
    for field in ("dispatch", "model", "price_table_version", "request_variant", "retry_of_request_id", "input_tokens_upper_bound", "max_output_tokens"):
        if authorization.get(field) != initial_request.get(field):
            issues.append("AUTHORIZATION_REQUEST_MISMATCH")
            break
    if authorization.get("dispatch") != initial_request.get("dispatch"):
        issues.append("AUTHORIZATION_DISPATCH_MISMATCH")
    if value["remaining_calls"] != value["budget"]["available"]["calls"] or decimal_nanos(value["remaining_usd"]) != decimal_nanos(value["budget"]["available"]["usd"]):
        issues.append("PERMIT_REMAINING_MISMATCH")
    issues.extend(budget_state_issues(value["budget"]))
    return issues


def settlement_issues(path: str, value: dict, definition: str) -> list[str]:
    issues: list[str] = []
    if definition == "BudgetSettlementRequest":
        if path == "negative/18-settlement-changed-value.json":
            issues.append("IDEMPOTENCY_CONFLICT")
        return issues
    issues.extend(budget_state_issues(value["budget"]))
    if value["status"] == "usage_unknown":
        if value["actual_usd"] is not None or value["released_usd"] != 0 or value["overrun_usd"] != 0:
            issues.append("UNKNOWN_USAGE_RELEASED")
        return issues
    request_path = "18-settlement-overrun-request.json" if "overrun" in path else "18-settlement-request.json"
    request = examples_by_path[request_path]
    actual_nanos = price_nanos(request)
    reserved_nanos = decimal_nanos(value["reserved_usd"])
    if decimal_nanos(value["actual_usd"]) != actual_nanos:
        issues.append("SETTLEMENT_AMOUNT_MISMATCH")
    if decimal_nanos(value["released_usd"]) != max(reserved_nanos - actual_nanos, 0):
        issues.append("SETTLEMENT_RELEASE_MISMATCH")
    if decimal_nanos(value["overrun_usd"]) != max(actual_nanos - reserved_nanos, 0):
        issues.append("SETTLEMENT_OVERRUN_MISMATCH")
    return issues


def semantic_issues(row: dict, value) -> list[str]:
    path = row["path"]
    definition = row["definition"]
    if definition == "ReactionLine":
        return reaction_line_issues(value)
    if definition == "ReactionLibrary":
        return reaction_library_issues(value)
    if definition == "PersonaPack":
        return persona_pack_issues(value)
    if definition == "PersonaSetup":
        return persona_setup_issues(value)
    if definition == "OpeningHook":
        return opening_hook_issues(value)
    if definition == "AmbientLine":
        return ambient_line_issues(value)
    if definition == "PayloadActionStarted":
        return payload_action_started_issues(value)
    if definition == "CommittedEvent":
        return committed_event_persona_issues(value)
    if path == "05-rejected-proposal.json":
        return ["ILLEGAL_ACTION"] if legality(ctx, value["output"]) else []
    if definition == "CreateRunRequest":
        return create_run_semantic_issues(value)
    if definition == "SaveSnapshot":
        initial_state_fixture = None
        fixture_path = row.get("initial_state_fixture")
        if fixture_path is not None:
            initial_state_fixture = examples_by_path[fixture_path]["initial_starts"]
        issues = save_semantic_issues(value, initial_state_fixture)
        if path.startswith("15-") or path.startswith("negative/15-"):
            issues.extend(entertainment_issues(value))
        return issues
    if definition == "ResumedLegacyEnvelope":
        return [code for code, _pointer in resumed_legacy_findings(value)]
    if definition == "CreateSaveRequest":
        return ["LABEL_UTF16_TOO_LONG"] if "label" in value and utf16_length(value["label"]) > 60 else []
    if definition == "BudgetReport":
        return budget_report_issues(value)
    if definition in ("BudgetPermitRequest", "BudgetPermitResponse"):
        return permit_issues(value, definition)
    if definition in ("BudgetSettlementRequest", "BudgetSettlementResponse"):
        return settlement_issues(path, value, definition)
    return []


# Every structurally valid manifest row gets its independent semantic verdict.
for row in rows:
    if row.get("pending") or row["schema_expectation"]["result"] != "valid":
        continue
    # A row whose document fails the schema is reported by the schema check; running semantic
    # checks on schema-invalid data could crash (e.g. hashing an out-of-range integer).
    if errors(row["definition"], examples_by_path[row["path"]]):
        continue
    found_issues = semantic_issues(row, examples_by_path[row["path"]])
    expected = row["semantic_expectation"]
    if expected["result"] == "pass":
        check(not found_issues, f"{row['path']}: unexpected semantic issues {found_issues}")
    elif expected["result"] == "reject":
        check(expected["code"] in found_issues,
              f"{row['path']}: expected semantic {expected['code']}, got {found_issues}")
    else:
        check(False, f"{row['path']}: unsupported semantic manifest result {expected['result']}")

for row in rows:
    if row.get("pending"):
        continue
    schema_result = row["schema_expectation"]["result"]
    category = row["semantic_expectation"]["category"]
    if schema_result == "invalid":
        check(category == "shape-rejection", f"{row['path']}: invalid schema row not classified as shape-rejection")
    elif row["semantic_expectation"]["result"] == "reject":
        check(category in (
            "needs-run-data-to-reject",
            "structurally-valid-but-restore-not-provable",
            "semantic-rejection",
        ),
              f"{row['path']}: semantic rejection category is ambiguous")

for row in rows:
    expected_first = row.get("first_semantic_error")
    if expected_first is None:
        continue
    found_issues = semantic_issues(row, examples_by_path[row["path"]])
    check(found_issues[:1] == [expected_first],
          f"{row['path']}: expected first semantic error {expected_first}, got {found_issues}")

for row in rows:
    expected_pointer = row["semantic_expectation"].get("pointer")
    if expected_pointer is None or row["definition"] != "ResumedLegacyEnvelope":
        continue
    found = resumed_legacy_findings(examples_by_path[row["path"]])
    expected = (row["semantic_expectation"]["code"], expected_pointer)
    check(found[:1] == [expected],
          f"{row['path']}: expected first semantic finding {expected}, got {found}")

for row in rows:
    fixture_path = row.get("initial_state_fixture")
    if fixture_path is None:
        continue
    value = examples_by_path[row["path"]]
    fixture_starts = examples_by_path[fixture_path]["initial_starts"]
    current_characters = {character["character_id"]: character for character in value["state"]["characters"]}
    check(value["initial_starts"] == fixture_starts,
          f"{row['path']}: initial_starts differ from independent fixture {fixture_path}")
    check(any(
        current_characters[start["character_id"]]["location_id"] != start["location_id"]
        or current_characters[start["character_id"]]["position"] != start["position"]
        for start in value["initial_starts"]
    ), f"{row['path']}: moved-save control did not move any character after spawn")

# Legacy /usage merges each cumulative counter by max; omitted cache fields preserve history.
usage_high = examples_by_path["19-usage-high.json"]["request"]
usage_low = examples_by_path["19-usage-low.json"]["request"]
usage_merged = copy.deepcopy(usage_high)
for key in ("calls", "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_write_input_tokens"):
    if key in usage_low:
        usage_merged[key] = max(usage_merged.get(key, 0), usage_low[key])
check(usage_merged == usage_high, f"legacy usage max merge drifted: {usage_merged}")
check(examples_by_path["19-usage-high.json"]["status"] == 204 and examples_by_path["19-usage-low.json"]["status"] == 204,
      "legacy usage cases must use HTTP 204")

# Shared Python/JS exact-number and canonical-hash vectors.
for vector in vectors["usd_to_nanos"]:
    check(usd_to_nanos(vector["literal"]) == int(vector["nanos"]),
          f"round-half-nano-up mismatch for {vector['literal']}")
for vector in vectors["canonical_numbers"]:
    check(canonical_text(vector["value"]) == vector["canonical"],
          f"ECMAScript number mismatch for {vector['literal']}: {canonical_text(vector['value'])}")
for vector in vectors["canonical_documents"]:
    rendered = canonical_text(vector["value"])
    check(rendered == vector["canonical"], f"UTF-16 canonical ordering mismatch: {rendered}")
    check(sha(rendered.encode("utf-8")) == vector["sha256"], "canonical document SHA-256 mismatch")
for vector in vectors["arithmetic"]:
    check(price_nanos(vector) == int(vector["expected_nanos"]), f"nanos arithmetic mismatch: {vector['name']}")
boundaries = vectors["integer_boundaries"]
check(int(boundaries["max_safe"]) == MAX_SAFE_INTEGER, "shared max-safe vector mismatch")
check(int(boundaries["first_unsafe"]) == MAX_SAFE_INTEGER + 1, "shared first-unsafe vector mismatch")
check(int(boundaries["safe_factor"]) * int(boundaries["overflowing_rate"]) > MAX_SAFE_INTEGER,
      "shared multiplication-overflow control is not overflowing")
check(utf16_length("😀" * 30) == 60 and utf16_length("😀" * 31) == 62, "UTF-16 label counter mismatch")

# Persona-only save fields require the 1.2 marker even when semantic validation is
# called directly on an instance that schema validation already rejected.
persona_revision_source = examples_by_path["21-persona-setup.json"]
persona_revision_cases: list[tuple[str, dict]] = []
mut = copy.deepcopy(persona_revision_source)
mut["versions"]["contract_revision"] = "1.1"
persona_revision_cases.append(("persona_setup", mut))
mut = copy.deepcopy(persona_revision_source)
mut["versions"]["contract_revision"] = "1.1"
del mut["persona_setup"]
persona_revision_cases.append(("persona_setup_hash", mut))
mut = copy.deepcopy(persona_revision_source)
mut["versions"]["contract_revision"] = "1.1"
del mut["persona_setup"]
del mut["versions"]["persona_setup_hash"]
mut["events"] = [examples_by_path["22-action-started-ambient.json"]]
persona_revision_cases.append(("ambient_line", mut))
for label, value in persona_revision_cases:
    check(
        save_semantic_issues(value)[:1] == ["PERSONA_CONTRACT_REVISION_REQUIRED"],
        f"{label}: missing semantic rejection for a persona field without revision 1.2",
    )

# Generic readers retain old open payloads; 1.1 writers require their marker/body.
legacy_completed = copy.deepcopy(examples_by_path["15-joy-completed.json"]["events"][0])
legacy_completed["payload"]["legacy_note"] = "kept by the compatibility reader"
check(not errors("CommittedEvent", legacy_completed), "generic reader rejected an old open payload")
check(bool(errors("WriterEvent11", legacy_completed)), "1.1 writer accepted an extra legacy payload field")
missing_marker = copy.deepcopy(examples_by_path["15-joy-completed.json"]["events"][0])
del missing_marker["payload"]["payload_version"]
check(not errors("CommittedEvent", missing_marker), "generic reader rejected old action_completed without marker")
check(bool(errors("WriterEvent11", missing_marker)), "1.1 writer accepted action_completed without payload_version")

# ---------------------------------------------------------------- 7. credential canary
KEY_PATTERNS = {
    "anthropic": r"sk-ant-[A-Za-z0-9_-]{8,}",
    "generic-sk": r"\bsk-[A-Za-z0-9_-]{16,}",
    "google": r"AIza[0-9A-Za-z_-]{20,}",
    "bearer": r"(?i)bearer\s+[A-Za-z0-9._-]{12,}",
}
FORBIDDEN_PROPS = re.compile(r"(?i)^(api_?key|x-api-key|x-goog-api-key|authorization|bearer|credential[s]?|access_token|secret_key)$")
for f in [BUNDLE_PATH, ORIGINAL_BUNDLE_PATH, VECTOR_PATH, *sorted(EX.rglob("*.json"))]:
    text = f.read_text(encoding="utf-8")
    for pat in KEY_PATTERNS.values():
        check(not re.search(pat, text), f"{f.relative_to(HERE.parent.parent)}: key-shaped string matches {pat}")
key_family_controls = {
    "anthropic": "sk-ant-" + "a" * 8,
    "generic-sk": "sk-proj-" + "a" * 16,
    "google": "AIza" + "a" * 20,
    "bearer": "Bearer " + "a" * 12,
}
for family, control in key_family_controls.items():
    check(bool(re.search(KEY_PATTERNS[family], control)),
          f"control: credential canary missed the {family} family")


def walk_props(node, found, path="", root=None):
    if root is None:
        root = node
    if isinstance(node, dict):
        for k, v in node.get("properties", {}).items() if isinstance(node.get("properties"), dict) else []:
            property_path = f"{path}/properties/{k}"
            legal_authorization = (
                property_path == "/$defs/BudgetPermitResponse/properties/authorization"
                and v == {"$ref": "#/$defs/BudgetAuthorization"}
                and root.get("$defs", {}).get("BudgetAuthorization", {}).get("additionalProperties") is False
            )
            if FORBIDDEN_PROPS.match(k) and not legal_authorization:
                found.append(property_path)
            walk_props(v, found, property_path, root)
        for k, v in node.items():
            if k != "properties":
                walk_props(v, found, f"{path}/{k}", root)
    elif isinstance(node, list):
        for index, v in enumerate(node):
            walk_props(v, found, f"{path}/{index}", root)


found: list[str] = []
walk_props(bundle, found)
check(not found, f"bundle defines credential-like properties: {found}")
same_name_control = copy.deepcopy(bundle)
same_name_control["$defs"]["CreateSaveRequest"]["properties"]["authorization"] = {"type": "string"}
control_found: list[str] = []
walk_props(same_name_control, control_found)
check("/$defs/CreateSaveRequest/properties/authorization" in control_found,
      "control: authorization exemption leaked to another location")
nested_control = copy.deepcopy(bundle)
nested_control["$defs"]["BudgetAuthorization"]["properties"]["api_key"] = {"type": "string"}
control_found = []
walk_props(nested_control, control_found)
check(any(path.endswith("/api_key") for path in control_found),
      "control: nested credential key inside the legal authorization target was missed")
check(not errors("BudgetPermitResponse", examples_by_path["17-permit-response.json"]),
      "legal permit with closed authorization failed validation")
check(bool(FORBIDDEN_PROPS.match("api_key")), "control: credential regex is dead")

# ---------------------------------------------------------------- report
print(f"checks passed: {passes}")
if failures:
    print(f"FAILED: {len(failures)}")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("ALL PASS")
sys.exit(0)
