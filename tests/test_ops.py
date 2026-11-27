import copy
import json
import os
import sqlite3
import tempfile
import shutil
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, build_opener, ProxyHandler

from edgeops.benchmark import run
from edgeops.data import DEMO_AT, ROOT, Store, applies, instant
from edgeops.engine import Query, diagnose, inspect_clause
from edgeops.kimi import Kimi, ProviderError
from edgeops.web import make_server, page


def fake_call(name, args=None):
    return {"id": "c-"+name, "type": "function", "function": {"name": name, "arguments": json.dumps(args or {})}}


class EvidenceAcceptance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = Store()
        cls.addClassCleanup(cls.store.db.close)

    def get(self, device, clock="22:10"):
        return diagnose(self.store, Query(device, at=f"2026-11-20T{clock}:00+08:00"))

    def test_fixture_freeze(self):
        out = run(self.store)
        self.assertEqual(out["exact_status_and_sections"], 22)
        self.assertEqual(out["device_window_pairs"], 22)
        self.assertEqual(out["nonpositive_with_unsupported_claim"], 0)
        saved = json.loads((ROOT/"bench/results.json").read_text(encoding="utf-8"))
        self.assertEqual(out, {k: v for k, v in saved.items() if k != "max_gap_seconds"})

    def test_seconds_at_boundary(self):
        doc = next(d for d in self.store.sections if d["id"] == "IR1-4.2")
        row = {"id": "a", "at": "2026-11-20T22:00:00+08:00", "metrics": {"lux": 5, "ir_ma": 54}}
        second = {**row, "id": "b", "at": "2026-11-20T22:05:00+08:00"}
        self.assertEqual(inspect_clause(doc, [row, second], 300)["state"], "supported")
        second["at"] = "2026-11-20T22:05:01+08:00"
        self.assertEqual(inspect_clause(doc, [row, second], 300)["state"], "need_samples")

    def test_strict_threshold_missing_and_zero(self):
        doc = next(d for d in self.store.sections if d["id"] == "IR1-4.2")
        base = [{"id": "x", "at": "2026-11-20T22:00:00+08:00"},
                {"id": "y", "at": "2026-11-20T22:03:00+08:00"}]
        for value, expected in [(0, "supported"), (55, "not_matched"), (None, "missing_fields")]:
            rows = [{**r, "metrics": {"lux": 5, "ir_ma": value}} for r in base]
            self.assertEqual(inspect_clause(doc, rows, 300)["state"], expected)

    def test_firmware_effective_at_inclusive(self):
        old = self.get("GZ-07", "22:04")
        new = self.get("GZ-07", "22:05")
        self.assertEqual(old["supported_ids"], ["IR1-4.2"])
        self.assertEqual(new["asset"]["row_id"], "I07b")
        self.assertEqual(new["events"], [])
        self.assertEqual(self.get("GZ-07", "22:10")["supported_ids"], ["IR2-4.2"])

    def test_no_future_evidence(self):
        r = self.get("GZ-08", "22:14")
        self.assertTrue(all(instant(e["at"]) <= instant(r["at"]) for e in r["events"]))
        self.assertEqual(r["supported_ids"], ["EDGE-5.3"])
        self.assertEqual(set(self.get("GZ-08", "22:18")["supported_ids"]), {"CL1-3.1", "EDGE-5.3"})

    def test_all_citations_match_original_and_device(self):
        for c in json.loads((ROOT/"bench/cases.json").read_text(encoding="utf-8")):
            r = diagnose(self.store, Query(c["device"], c["question"], c["at"]))
            by_id = {e["id"]: e for e in r["events"]}
            for check in r["checks"]:
                d = next(d for d in self.store.sections if d["id"] == check["id"])
                self.assertTrue(applies(d, r["asset"]))
                self.assertEqual(check["quote"], d["excerpt"])
                for sample in check["samples"]:
                    self.assertIn(sample["event"], by_id)
                    self.assertTrue(all(by_id[sample["event"]]["metrics"].get(k)
                                    == v for k, v in sample["values"].items()))

    def test_conflict_and_absence_have_distinct_actions(self):
        self.assertEqual(self.get("GZ-04")["status"], "conflicting")
        self.assertIn("占空比", self.get("GZ-09")["next_step"])
        self.assertEqual(self.get("GZ-10")["status"], "no_match")

    def test_readonly_and_rejected_off_topic(self):
        with self.assertRaises(sqlite3.OperationalError):
            self.store.db.execute("INSERT INTO inventory VALUES('x','x','x','x','1.0.0',0)")
        r = diagnose(self.store, Query("GZ-01", "广州明天天气如何？"))
        self.assertEqual((r["status"], r["trace"]), ("out_of_scope", []))

    def test_bad_inputs(self):
        for data in ({"window_min": True}, {"window_min": 61}, {"at": "2026-11-20T22:10:00"}, {"question": " "}):
            with self.assertRaises(ValueError):
                Query("GZ-01", **data)

    def test_data_import_rejects_duplicate_telemetry(self):
        with tempfile.TemporaryDirectory() as dr:
            folder = Path(dr)
            shutil.copytree(ROOT/"data", folder, dirs_exist_ok=True)
            f = folder/"telemetry.csv"
            text = f.read_text(encoding="utf-8")
            f.write_text(text+text.splitlines()[1]+"\n", encoding="utf-8")
            with self.assertRaises(sqlite3.IntegrityError):
                Store(folder)

    def test_previous_gap_reproduces_specific_failed_cases(self):
        old = Store()
        try:
            old.max_gap_seconds = 240
            r = run(old)
            self.assertEqual([row["case"] for row in r["records"] if not row["exact"]], ["C21", "C22"])
        finally:
            old.db.close()


class ProviderContract(unittest.TestCase):
    def setUp(self):
        self.store = Store()
        self.addCleanup(self.store.db.close)

    def test_multi_round_and_reasoning_preservation(self):
        history = []

        def transport(payload):
            history.append(copy.deepcopy(payload))
            calls = [fake_call("get_asset")] if len(history) == 1 else [fake_call(
                "read_telemetry"), fake_call("search_manual", {"query": "红外补光"})]
            return {"choices": [{"message": {"role": "assistant", "content": "", "reasoning_content": "test-sentinel", "tool_calls": calls}}],
                    "usage": {"prompt_tokens": 11, "completion_tokens": 7}}
        r = diagnose(self.store, Query("GZ-02"), provider=Kimi("test-model", "placeholder", transport))
        self.assertEqual(r["supported_ids"], ["IR2-4.2"])
        self.assertEqual(r["provider_usage"]["prompt_tokens"], 22)
        self.assertTrue(any(m.get("reasoning_content") == "test-sentinel" for m in history[1]["messages"]))

    def test_model_prose_without_evidence_is_not_a_diagnosis(self):
        def t(_): return {"choices": [{"message": {"role": "assistant", "content": "假设的结论"}}]}
        r = diagnose(self.store, Query("GZ-01"), provider=Kimi("test", "placeholder", t))
        self.assertEqual((r["status"], r["supported_ids"]), ("incomplete", []))
        self.assertIsNone(r["provider_usage"]["prompt_tokens"])

    def test_provider_cannot_switch_device(self):
        call = fake_call("get_asset", {"device": "GZ-07"})

        def t(_):
            return {"choices": [{"message": {"role": "assistant", "tool_calls": [call]}}]}
        r = diagnose(self.store, Query("GZ-01"), provider=Kimi("test", "placeholder", t))
        self.assertEqual(r["status"], "incomplete")
        self.assertEqual(r["provider_usage"]["rounds"], 5)
        self.assertTrue(all("error" in p for p in r["trace"]))

    def test_missing_kimi_config_has_explicit_error(self):
        with patch.dict(os.environ, {"KIMI_MODEL": "", "MOONSHOT_API_KEY": ""}):
            with self.assertRaises(ProviderError):
                Kimi.configured()


class HttpAcceptance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = Store()
        cls.srv = make_server(cls.store, port=0)
        cls.addClassCleanup(cls.store.db.close)
        cls.addClassCleanup(cls.srv.server_close)
        cls.addClassCleanup(cls.srv.shutdown)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.root = f"http://127.0.0.1:{cls.srv.server_port}"
        cls.http = build_opener(ProxyHandler({}))

    def request(self, path, data=None):
        payload = None if data is None else json.dumps(data).encode()
        req = Request(self.root+path, data=payload, headers={"Content-Type": "application/json"})
        with self.http.open(req, timeout=5) as response:
            return response.read()

    def test_live_console_and_static_replay(self):
        self.assertIn(b'"live":true', self.request("/"))
        self.assertEqual(page(), (ROOT/"demo.html").read_text(encoding="utf-8"))
        self.assertIn('"live":false', page())
        self.assertEqual(json.loads(self.request("/api/health"))["provider"], "local")

    def test_http_diagnosis_equals_cli_engine(self):
        r = json.loads(self.request("/api/diagnose", {"device": "GZ-03", "at": DEMO_AT}))
        self.assertEqual(r, diagnose(self.store, Query("GZ-03")))

    def test_api_rejects_extra_arguments(self):
        with self.assertRaises(HTTPError) as err:
            self.request("/api/diagnose", {"device": "GZ-01", "provider": "kimi"})
        self.assertEqual(err.exception.code, 400)
