"""Export Python evidence and pack a self-contained, interactive incident desk."""
import argparse
import json
from pathlib import Path

from edgeops.data import FIELDS, ROOT, Store
from edgeops.engine import Query, diagnose
from edgeops.retrieval import Index

DESK = ROOT / "desk"


def recorded_journey():
    """Reconstruct the commands from the public browser-exported FDE receipt."""
    source = ROOT / "docs/evidence/GZ-08-acceptance.json"
    audit = json.loads(source.read_text(encoding="utf-8"))
    approvals = iter(audit["approvals"])
    attempts = iter(audit["attempts"])
    turns = {row["revision"]: row for row in audit["turns"]}
    steps = []
    for event in audit["audit"]:
        action, rev = event["action"], event["rev"]
        body = {}
        if action == "propose":
            approval = next(approvals)
            body = {k: approval[k] for k in ("plan", "target")}
        elif action in ("approve", "sign"):
            body = {"confirm": True}
        elif action == "retest":
            attempt = next(attempts)
            body = {k: attempt[k] for k in ("device", "firmware", "windows")}
        elif action == "ask":
            body = {"text": turns[rev]["question"]}
        steps.append({"action": action, "body": body, "phase": event["to"], "note": event["note"]})
    return {"source": "docs/evidence/GZ-08-acceptance.json", "ticket": audit["ticket"], "scene": "dual",
            "steps": steps, "attempts": audit["attempts"]}


def evidence_pack():
    catalog = json.loads((DESK / "scenarios.json").read_text(encoding="utf-8"))
    store = Store()
    try:
        index = Index(store.sections)
        for scene in catalog:
            scene["snapshots"] = {}
            for clock in dict.fromkeys([scene["at"], scene["next_at"], scene["previous_at"]]):
                if not clock:
                    continue
                at = f"2026-11-20T{clock}:00+08:00"
                result = diagnose(store, Query(scene["device"], scene["question"], at), index=index)
                scene["snapshots"][clock] = result
        return {"scenes": {s["key"]: s for s in catalog}, "fields": FIELDS, "manuals": store.sections,
                "recording": recorded_journey()}
    finally:
        store.db.close()


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def build(target, pack_path=None):
    pack = compact(evidence_pack())
    template = (DESK / "room.html").read_text(encoding="utf-8")
    core = (DESK / "workflow.mjs").read_text(encoding="utf-8")
    # The browser build uses the same exported functions as the Node service.
    core = core.replace("export ", "")
    app = (DESK / "room.js").read_text(encoding="utf-8")
    style = (DESK / "room.css").read_text(encoding="utf-8")
    for marker, value in (("/*ROOM_STYLE*/", style), ("/*ROOM_CODE*/", core+"\n"+app), ("__ROOM_PACK__", pack)):
        assert template.count(marker) == 1, marker
        template = template.replace(marker, value)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(template, encoding="utf-8")
    if pack_path:
        pack_path.parent.mkdir(parents=True, exist_ok=True)
        pack_path.write_text(pack+"\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "incident-room.html")
    parser.add_argument("--pack", type=Path)
    args = parser.parse_args()
    build(args.out, args.pack)
