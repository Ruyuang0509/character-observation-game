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
import re
import sys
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


def canonical(obj) -> bytes:
    # Matches RFC 8785 (JCS) for this data: ASCII keys, integers and strings only.
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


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


def validator_for(defname: str) -> Draft202012Validator:
    return Draft202012Validator(
        {"$ref": f"{bundle['$id']}#/$defs/{defname}"},
        registry=registry,
        format_checker=Draft202012Validator.FORMAT_CHECKER,
    )


def errors(defname: str, instance) -> list[str]:
    return [f"{'/'.join(map(str, e.absolute_path))}: {e.message}" for e in validator_for(defname).iter_errors(instance)]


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

# ---------------------------------------------------------------- 7. credential canary
KEY_PATTERNS = [r"sk-ant-[A-Za-z0-9_-]{8,}", r"\bsk-[A-Za-z0-9]{16,}", r"AIza[0-9A-Za-z_-]{20,}", r"(?i)bearer\s+[A-Za-z0-9._-]{12,}"]
FORBIDDEN_PROPS = re.compile(r"(?i)^(api_?key|x-api-key|x-goog-api-key|authorization|bearer|credential[s]?|access_token|secret_key)$")
for f in [BUNDLE_PATH, *sorted(EX.glob("*.json"))]:
    text = f.read_text(encoding="utf-8")
    for pat in KEY_PATTERNS:
        check(not re.search(pat, text), f"{f.name}: key-shaped string matches {pat}")


def walk_props(node, found):
    if isinstance(node, dict):
        for k, v in node.get("properties", {}).items() if isinstance(node.get("properties"), dict) else []:
            if FORBIDDEN_PROPS.match(k):
                found.append(k)
        for v in node.values():
            walk_props(v, found)
    elif isinstance(node, list):
        for v in node:
            walk_props(v, found)


found: list[str] = []
walk_props(bundle, found)
check(not found, f"bundle defines credential-like properties: {found}")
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
