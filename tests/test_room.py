import json
import tempfile
import unittest
from pathlib import Path

from edgeops.data import ROOT
from edgeops.desk_route import choose
from edgeops.kimi import ProviderError
from edgeops.room_build import build


class Response:
    model = "contract-test"

    def __init__(self, tool, args):
        self.tool, self.args = tool, args

    def request(self, payload):
        self.payload = payload
        return {"choices": [{"message": {"tool_calls": [{"function": {
            "name": self.tool, "arguments": json.dumps(self.args)}}]}}], "usage": {"prompt_tokens": 3}}


class DeskExportAndRouter(unittest.TestCase):
    def test_offline_build_matches_distributed_bytes(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)/"desk.html"
            build(out)
            self.assertEqual(out.read_bytes(), (ROOT/"incident-room.html").read_bytes())

    def test_uses_bounded_read_tools_and_ticket_context(self):
        client = Response("inspect_reference", {"ref": "e07-2209"})
        context = {"phase": "failed", "question": "刚才那条采样呢？", "previous": [{"answer": "E07-2209"}]}
        result = choose(context, client)
        self.assertEqual(result["args"], {"ref": "E07-2209"})
        self.assertIn("E07-2209", client.payload["messages"][-1]["content"])
        self.assertNotIn("approve", [t["function"]["name"] for t in client.payload["tools"]])

    def test_rejects_invalid_routing_and_device_override(self):
        for name, args in [("approve", {}), ("simulate_target", {"target": True}),
                           ("read_evidence", {"device": "GZ-99"}), ("inspect_reference", {"ref": []})]:
            with self.subTest(name=name), self.assertRaises(ProviderError):
                choose({}, Response(name, args))
