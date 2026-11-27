"""Let a configured model choose a single read-only ticket tool; execution stays in the desk."""
import json
import re
import sys

from edgeops.kimi import Kimi, ProviderError, schema

DESCRIPTIONS = {
    "read_evidence": "查看当前诊断依据、缺失信息与采样。",
    "read_work_order": "查看这张工单目前的阶段、方案和复测次数。",
    "compare_as_of": "比较当前时窗与上一个时窗的台账、手册和引用。",
    "read_acceptance": "说明目前的验收结果或退回原因。",
    "compare_returns": "比较同一验收口径下两组假设回执。",
    "simulate_target": "只读试算给出的最低检出率（整数百分数）。",
    "inspect_reference": "按原始编号查看工单内的手册或事件。",
    "clarify_intent": "所问事项暂不明确或超出查询范围，提示澄清。",
}
ARGUMENTS = {"simulate_target": {"target": {"type": "integer", "minimum": 50, "maximum": 100}},
             "inspect_reference": {"ref": {"type": "string"}}}


def choose(context, client):
    spec = [schema(name, desc, ARGUMENTS.get(name, {})) for name, desc in DESCRIPTIONS.items()]
    for item in spec:
        params = item["function"]["parameters"]
        params["required"] = list(params["properties"])
    messages = [{"role": "system", "content": "你是运维工单的只读查询调度员。根据上下文选择一个查询工具。审批、改配置、签收均由现场人员操作。无法理解时请求澄清。"},
                {"role": "user", "content": json.dumps(context, ensure_ascii=False)}]
    result = client.request({"model": client.model, "messages": messages, "tools": spec})
    try:
        calls = result["choices"][0]["message"]["tool_calls"]
        if len(calls) != 1:
            raise ValueError("need one tool")
        func = calls[0]["function"]
        name = func["name"]
        args = json.loads(func["arguments"] or "{}")
        if name not in DESCRIPTIONS or not isinstance(args, dict) or set(args) != set(ARGUMENTS.get(name, {})):
            raise ValueError("unknown tool or arguments")
        if name == "simulate_target" and (type(args["target"]) is not int or not 50 <= args["target"] <= 100):
            raise ValueError("invalid target")
        if name == "inspect_reference":
            if not isinstance(args["ref"], str) or not re.fullmatch(r"[A-Za-z0-9.-]{1,32}", args["ref"]):
                raise ValueError("invalid reference")
            args["ref"] = args["ref"].upper()
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise ProviderError("模型未选择有效的只读工具。") from exc
    usage = result.get("usage") or {}
    return {"tool": name, "args": args, "usage": {k: usage.get(k) for k in ("prompt_tokens", "completion_tokens")}}


if __name__ == "__main__":
    print(json.dumps(choose(json.load(sys.stdin), Kimi.configured()), ensure_ascii=False))
