"""Load original, public training fixtures into a transactionally built, read-only SQLite snapshot."""
import csv
import json
import math
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEMO_AT = "2026-11-20T22:10:00+08:00"
FIELDS = {
    "lux": ("照度", "lx"), "ir_ma": ("红外电流", "mA"), "ir_duty_pct": ("补光占空比", "%"),
    "exposure_ms": ("曝光", "ms"), "capture_fps": ("采集帧率", "fps"),
    "detect_fps": ("检测帧率", "fps"), "dropped_pct": ("丢弃率", "%"),
}


def instant(value):
    if not isinstance(value, str) or len(value) > 40:
        raise ValueError("时间应为带时区的 ISO 8601 字符串")
    try:
        t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("时间格式示例 2026-11-20T22:10:00+08:00") from exc
    if t.tzinfo is None or t.microsecond:
        raise ValueError("请使用精确到秒、带时区的时间")
    return int(t.timestamp())


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds")


def version(s):
    if not isinstance(s, str) or not re.fullmatch(r"\d+\.\d+\.\d+", s):
        raise ValueError(f"无效三段固件版本 {s!r}")
    return tuple(map(int, s.split(".")))


def applies(s, asset):
    band = s.get("overrides", {}).get(asset["model"], s)
    return (asset["model"] in s["models"] and
            version(band["min_fw"]) <= version(asset["firmware"]) < version(band["before_fw"]))


def csv_rows(path, required):
    with path.open(encoding="utf-8-sig", newline="") as f:
        lines = csv.DictReader(f)
        missing = set(required)-set(lines.fieldnames or [])
        if missing:
            raise ValueError(f"{path.name} 缺列 {sorted(missing)}")
        yield from lines


def read_sections(path):
    docs = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(docs, list) or not docs:
        raise ValueError("需要至少一个手册章节")
    seen = set()
    for s in docs:
        for k in ("id", "title", "models", "min_fw", "before_fw", "section", "conditions", "excerpt", "next", "terms"):
            if not s.get(k):
                raise ValueError(f"手册缺字段 {k}")
        if s["id"] in seen or not re.fullmatch(r"[A-Za-z0-9_.-]+", s["id"]):
            raise ValueError("章节 ID 重复或格式错误")
        seen.add(s["id"])
        for band in [s, *s.get("overrides", {}).values()]:
            if version(band["min_fw"]) >= version(band["before_fw"]):
                raise ValueError("手册版本区间为空")
        if set(s.get("overrides", {}))-set(s["models"]):
            raise ValueError("手册型号覆盖范围错误")
        for c in s["conditions"]:
            if c["field"] not in FIELDS or c["op"] not in ("<", "<=", ">", ">=") or not math.isfinite(float(c["value"])):
                raise ValueError(f"{s['id']} 条件无效")
    return docs


class Store:
    def __init__(self, folder=None):
        directory = Path(folder) if folder else ROOT/"data"
        self.sections = read_sections(directory/"manuals.json")
        self.max_gap_seconds = json.loads(
            (directory/"policy.json").read_text(encoding="utf-8"))["max_gap_seconds"]
        if type(self.max_gap_seconds) is not int or not 1 <= self.max_gap_seconds <= 3600:
            raise ValueError("相邻采样间隔须为 1 至 3600 秒")
        self.db = sqlite3.connect(":memory:", check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        try:
            self.load(directory)
        except Exception:
            self.db.close()
            raise

    def load(self, directory):
        db = self.db
        db.executescript("""
        CREATE TABLE inventory(row_id TEXT PRIMARY KEY,device TEXT,location TEXT,model TEXT,firmware TEXT,
            effective INTEGER NOT NULL,UNIQUE(device,effective));
        CREATE TABLE telemetry(event_id TEXT PRIMARY KEY,device TEXT,observed INTEGER NOT NULL,
            metrics TEXT NOT NULL,UNIQUE(device,observed));
        """)
        asset_fields = ("row_id", "device", "location", "model", "firmware", "effective_at")
        with db:
            for row in csv_rows(directory/"inventory.csv", asset_fields):
                if not all(row[k].strip() for k in asset_fields):
                    raise ValueError("台账字段为空")
                version(row["firmware"])
                db.execute("INSERT INTO inventory VALUES(?,?,?,?,?,?)",
                           (*[row[k].strip() for k in asset_fields[:-1]], instant(row["effective_at"])))
            for row in csv_rows(directory/"telemetry.csv", ["event_id", "device", "observed_at", *FIELDS]):
                ts = instant(row["observed_at"])
                if not row["event_id"].strip() or self.asset(row["device"], ts) is None:
                    raise ValueError("采样缺少设备台账或 ID")
                metrics = {}
                for field in FIELDS:
                    if row[field] is None:
                        raise ValueError("采样列数不足")
                    if not row[field].strip():
                        continue
                    value = float(row[field])
                    if not math.isfinite(value) or value < 0 or (field.endswith("_pct") and value > 100):
                        raise ValueError(f"采样 {row['event_id']} 的 {field} 越界")
                    metrics[field] = value
                db.execute("INSERT INTO telemetry VALUES(?,?,?,?)",
                           (row["event_id"], row["device"], ts, json.dumps(metrics)))
        db.execute("PRAGMA query_only=ON")

    def asset(self, device, ts):
        row = self.db.execute(
            "SELECT * FROM inventory WHERE device=? AND effective<=? ORDER BY effective DESC LIMIT 1", (device, ts)).fetchone()
        if not row:
            return None
        item = dict(row)
        item["effective_at"] = iso(item.pop("effective"))
        return item

    def events(self, asset, ts, window):
        if not asset:
            return []
        start = max(ts-window*60, instant(asset["effective_at"]))
        rows = self.db.execute("SELECT event_id,observed,metrics FROM telemetry WHERE device=? AND observed BETWEEN ? AND ? ORDER BY observed DESC LIMIT 12",
                               (asset["device"], start, ts)).fetchall()
        return [{"id": r["event_id"], "at": iso(r["observed"]), "metrics": json.loads(r["metrics"])} for r in reversed(rows)]
