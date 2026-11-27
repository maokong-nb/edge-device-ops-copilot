"""Fixed public acceptance cases, including cases in which no conclusion is warranted."""
import json
import time
from edgeops.data import ROOT, instant
from edgeops.engine import Query, diagnose
from edgeops.retrieval import Index


def run(store, provider=None):
    cases = json.loads((ROOT/"bench/cases.json").read_text(encoding="utf-8"))
    index = Index(store.sections)
    records = []
    for case in cases:
        q = Query(device=case["device"], at=case["at"], question=case["question"])
        start = time.perf_counter()
        result = diagnose(store, q, index=index, provider=provider)
        gold = set(case["sections"])
        asset = store.asset(q.device, instant(q.at))
        plain = index.rank(q.question)
        scoped = index.rank(q.question, asset) if asset else []
        rec = {"case": case["id"], "device": q.device, "at": q.at, "expected": case["status"],
               "actual": result["status"], "expected_sections": sorted(gold), "actual_sections": sorted(result["supported_ids"]),
               "bm25_top1": plain[0]["id"], "scoped_top1": scoped[0]["id"] if scoped else None,
               "exact": case["status"] == result["status"] and gold == set(result["supported_ids"])}
        if provider:
            rec["wall_ms"] = round((time.perf_counter()-start)*1000, 1)
            rec["provider_usage"] = result.get("provider_usage", {})
        records.append(rec)
    positive = [r for r in records if r["expected_sections"]]
    abstain = [r for r in records if not r["expected_sections"]]
    return {"mode": "kimi" if provider else "local", "cases": len(records),
            "device_window_pairs": len({(r["device"], r["at"]) for r in records}),
            "positive": len(positive), "bm25_top1_hits": sum(r["bm25_top1"] in r["expected_sections"] for r in positive),
            "scoped_top1_hits": sum(r["scoped_top1"] in r["expected_sections"] for r in positive),
            "positive_exact_sections": sum(r["actual_sections"] == r["expected_sections"] for r in positive),
            "exact_status_and_sections": sum(r["exact"] for r in records), "nonpositive": len(abstain),
            "nonpositive_with_unsupported_claim": sum(bool(r["actual_sections"]) for r in abstain), "records": records}
