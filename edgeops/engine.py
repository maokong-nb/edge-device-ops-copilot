"""Separate retrieval, timestamped observations and the decision to publish a lead."""
import operator
from dataclasses import dataclass
from edgeops.data import DEMO_AT, FIELDS, instant
from edgeops.retrieval import Index

OPS = {"<": operator.lt, "<=": operator.le, ">": operator.gt, ">=": operator.ge}
TOOLS = ("get_asset", "read_telemetry", "search_manual")
TITLES = {"supported": "找到可复核的异常线索", "multiple": "同时支持多条线索", "conflicting": "相邻采样互相矛盾",
          "insufficient": "需要补充观测", "unsupported": "缺少适配版本的手册", "no_match": "当前观测未命中异常条件",
          "out_of_scope": "此工作台支持只读设备故障复核", "unknown_device": "该时刻没有这台设备的台账", "incomplete": "模型未取齐证据"}


@dataclass(frozen=True)
class Query:
    device: str
    question: str = "这台摄像头为什么夜间漏检？"
    at: str = DEMO_AT
    window_min: int = 10

    def __post_init__(self):
        if not isinstance(self.device, str) or not self.device.strip() or len(self.device) > 80:
            raise ValueError("请填写有效设备编号")
        if not isinstance(self.question, str) or not self.question.strip() or len(self.question) > 500:
            raise ValueError("问题长度为 1 至 500 字")
        if type(self.window_min) is not int or not 1 <= self.window_min <= 60:
            raise ValueError("回看窗口为 1 至 60 分钟")
        instant(self.at)


class Evidence:
    def __init__(self, store, index, query):
        self.store, self.index, self.query = store, index, query
        self.ts = instant(query.at)
        self.asset = None
        self.rows = []
        self.sections = []
        self.collected = set()
        self.trace = []

    def call(self, name, args=None):
        args = {} if args is None else args
        if not isinstance(args, dict) or name not in TOOLS:
            raise ValueError("未知工具或参数类型")
        if set(args)-({"query"} if name == "search_manual" else set()):
            raise ValueError("工具参数不在接口定义中")
        if name != "get_asset" and "get_asset" not in self.collected:
            raise ValueError("请先调用 get_asset 绑定设备及固件")
        if name == "get_asset":
            self.asset = self.store.asset(self.query.device, self.ts)
            result = self.asset
            ids = [self.asset["row_id"]] if self.asset else []
        elif name == "read_telemetry":
            self.rows = self.store.events(self.asset, self.ts, self.query.window_min)
            result = self.rows
            ids = [e["id"] for e in self.rows]
        else:
            text = args.get("query", self.query.question)
            if not isinstance(text, str) or not 1 <= len(text) <= 500:
                raise ValueError("检索词长度错误")
            self.sections = self.index.rank(text, self.asset) if self.asset else []
            result = self.sections
            ids = [s["id"] for s in self.sections]
        self.trace.append({"tool": name, "args": args, "returned": ids})
        self.collected.add(name)
        return result


def inspect_clause(clause, rows, max_gap_seconds):
    recent = rows[-2:]
    observed = []
    for row in recent:
        values = row["metrics"]
        checks = []
        for c in clause["conditions"]:
            val = values.get(c["field"])
            checks.append(None if val is None else OPS[c["op"]](val, c["value"]))
        verdict = False if False in checks else None if None in checks else True
        observed.append({"event": row["id"], "verdict": verdict, "values": {
                        c["field"]: values.get(c["field"]) for c in clause["conditions"]}})
    missing = sorted({k for obs in observed for k, v in obs["values"].items() if v is None})
    if len(recent) < 2 or instant(recent[-1]["at"])-instant(recent[-2]["at"]) > max_gap_seconds:
        state = "need_samples"
    else:
        votes = [o["verdict"] for o in observed]
        if None in votes:
            state = "missing_fields"
        elif all(votes):
            state = "supported"
        elif any(votes):
            state = "conflicting"
        else:
            state = "not_matched"
    return {"id": clause["id"], "title": clause["title"], "section": clause["section"], "quote": clause["excerpt"],
            "conditions": clause["conditions"], "next": clause["next"], "state": state, "samples": observed, "missing": missing}


def finish(e, mode):
    q = e.query
    result = {"device": q.device, "question": q.question, "at": q.at, "window_min": q.window_min, "mode": mode, "max_gap_seconds": e.store.max_gap_seconds,
              "asset": e.asset, "events": e.rows, "checks": [], "supported_ids": [], "trace": e.trace}
    if mode == "scope":
        status = "out_of_scope"
        action = "请提供摄像头现象、设备编号及发生时刻；此接口提供只读的线索复核。"
    elif "get_asset" not in e.collected:
        status = "incomplete"
        action = "缺少台账查询，重新发起工具调用。"
    elif not e.asset:
        status = "unknown_device"
        action = "核对设备编号、登记日期和查询时刻。"
    elif not set(TOOLS) <= e.collected:
        status = "incomplete"
        action = "缺少工具结果："+"、".join(sorted(set(TOOLS)-e.collected))+"。"
    elif not e.sections:
        status = "unsupported"
        action = "补充该型号与固件版本适用的手册条款。"
    else:
        checks = [inspect_clause(s, e.rows, e.store.max_gap_seconds) for s in e.sections]
        result["checks"] = checks
        supported = [c for c in checks if c["state"] == "supported"]
        result["supported_ids"] = [c["id"] for c in supported]
        states = {c["state"] for c in checks}
        if supported:
            status = "multiple" if len(supported) > 1 else "supported"
            action = " ".join(c["next"] for c in supported)
        elif "need_samples" in states:
            status = "insufficient"
            action = f"窗口内有 {len(e.rows)} 条同一固件采样；需要最近两条相隔不超过 {e.store.max_gap_seconds} 秒的独立读数。"
        elif "conflicting" in states:
            status = "conflicting"
            action = "保留相反读数，再采集一组相邻样本验证异常是否持续。"
        elif "missing_fields" in states:
            status = "insufficient"
            missing = sorted({FIELDS[k][0] for c in checks if c["state"]
                             == "missing_fields" for k in c["missing"]})
            action = "补采字段："+"、".join(missing)+"。"
        else:
            status = "no_match"
            action = "复核漏检片段和时间标记，或补充适用的故障条款。"
    result.update(status=status, title=TITLES[status], next_step=action)
    return result


def diagnose(store, query, *, index=None, provider=None):
    evidence = Evidence(store, index or Index(store.sections), query)
    topics = ("摄像", "夜间", "夜里", "漏检", "漏报", "补光", "红外", "拖影", "模糊",
              "曝光", "掉帧", "积压", "采样", "固件", "设备", "识别", "卡顿", "监控", "灯板")
    if not any(t in query.question for t in topics) or query.question.startswith(("帮我修改", "直接修改", "帮我重启", "重启设备", "请重启", "请删除")):
        return finish(evidence, "scope")
    if provider is None:
        for name in TOOLS:
            evidence.call(name)
            if not evidence.asset:
                break
        return finish(evidence, "local")
    usage = provider.collect(evidence)
    result = finish(evidence, "kimi")
    result["provider_usage"] = usage
    return result
