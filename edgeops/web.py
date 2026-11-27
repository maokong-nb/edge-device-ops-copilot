"""Local HTTP API and a single-file, replayable operator console."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from edgeops.data import FIELDS, ROOT, Store
from edgeops.engine import Query, diagnose
from edgeops.kimi import ProviderError
from edgeops.retrieval import Index

CASES = {
    "C07": "升级前 · 电流读数", "C08": "刚升级 · 证据中断", "C09": "升级后 · 占空比",
    "C03": "彩色摄像头 · 长曝光", "C04": "红外读数相反", "C11": "掉帧与拖影并存",
    "C05": "当班无新采样", "C06": "固件超出手册", "C12": "采样缺少字段", "C13": "条件均未命中",
}


def page(live=False):
    fixed = Store()
    try:
        index = Index(fixed.sections)
        cases = {c["id"]: c for c in json.loads((ROOT / "bench/cases.json").read_text(encoding="utf-8"))}
        examples = []
        for case_id, title in CASES.items():
            sample = cases[case_id]
            query = Query(sample["device"], sample["question"], sample["at"])
            examples.append({"id": case_id, "title": title, "result": diagnose(fixed, query, index=index)})
    finally:
        fixed.db.close()
    pack = json.dumps({"cases": examples, "live": live, "fields": FIELDS},
                      ensure_ascii=False, separators=(",", ":"))
    template = (ROOT / "edgeops/panel.html").read_text(encoding="utf-8")
    return template.replace("__SNAPSHOT__", pack.replace("<", "\\u003c"))


def make_server(store, port=8765, provider=None):
    index = Index(store.sections)
    console = page(live=True).encode("utf-8")

    class Handler(BaseHTTPRequestHandler):
        def send(self, status, payload, mime="application/json; charset=utf-8"):
            body = payload if isinstance(payload, bytes) else json.dumps(
                payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == "/":
                self.send(200, console, "text/html; charset=utf-8")
            elif path == "/api/health":
                self.send(200, {"provider": "kimi" if provider else "local",
                          "manual_sections": len(store.sections)})
            else:
                self.send(404, {"error": "未找到接口"})

        def do_POST(self):
            if urlsplit(self.path).path != "/api/diagnose":
                return self.send(404, {"error": "未找到接口"})
            if self.headers.get_content_type() != "application/json":
                return self.send(415, {"error": "请发送 application/json"})
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if not 0 < n <= 8192:
                    return self.send(413, {"error": "请求体应为 1 至 8192 字节"})
                data = json.loads(self.rfile.read(n))
                if not isinstance(data, dict) or not set(data) <= {"device", "question", "at", "window_min"} or "device" not in data:
                    raise ValueError("请使用 device、question、at、window_min 字段，并至少提供 device")
                result = diagnose(store, Query(**data), index=index, provider=provider)
            except (ValueError, TypeError) as exc:
                return self.send(400, {"error": str(exc)})
            except ProviderError as exc:
                return self.send(502, {"error": str(exc)})
            self.send(200, result)

        def log_message(self, format, *args):
            pass

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)
