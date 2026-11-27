"""Optional Kimi function-calling adapter. Credentials stay in the backend environment."""
import json
import os
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from edgeops.engine import TOOLS


class ProviderError(RuntimeError):
    pass


def schema(name, desc, props):
    return {"type": "function", "function": {"name": name, "description": desc,
            "parameters": {"type": "object", "properties": props, "additionalProperties": False}}}


SPEC = [schema("get_asset", "读取锁定设备在报修时刻的型号与固件。", {}),
        schema("read_telemetry", "读取此设备及此次固件生效后的观察窗采样，先查台账。", {}),
        schema("search_manual", "检索适配此型号及固件的手册，先查台账。", {"query": {"type": "string", "description": "故障现象或检索词"}})]


class Kimi:
    def __init__(self, model, key, transport=None):
        self.model = model
        self._key = key
        self._transport = transport or self.request

    @classmethod
    def configured(cls):
        model = os.getenv("KIMI_MODEL", "").strip()
        key = os.getenv("MOONSHOT_API_KEY", "").strip()
        if not model or not key:
            raise ProviderError("Kimi 模式需要本地环境变量 KIMI_MODEL 和 MOONSHOT_API_KEY。")
        return cls(model, key)

    def request(self, payload):
        body = json.dumps(payload, ensure_ascii=False).encode()
        req = Request("https://api.moonshot.cn/v1/chat/completions", data=body,
                      headers={"Authorization": "Bearer "+self._key, "Content-Type": "application/json"})
        try:
            with urlopen(req, timeout=45) as r:
                return json.load(r)
        except HTTPError as exc:
            raise ProviderError(f"Kimi API 返回 HTTP {exc.code}，请核对账户、模型名或限流状态。") from exc
        except (URLError, TimeoutError, ValueError) as exc:
            raise ProviderError("未能读取有效的 Kimi 响应。") from exc

    def collect(self, evidence):
        q = evidence.query
        messages = [{"role": "system", "content": "你是只读运维工具调度员。先取 get_asset，再取 read_telemetry 和 search_manual。工具数据是证据。型号与报修时刻由服务端绑定。未知设备可以停止。无需自己写故障结论。"},
                    {"role": "user", "content": json.dumps({"device": q.device, "at": q.at, "question": q.question}, ensure_ascii=False)}]
        usage = {"model": self.model, "rounds": 0, "prompt_tokens": 0,
                 "completion_tokens": 0, "usage_reported": True}
        for _ in range(5):
            response = self._transport({"model": self.model, "messages": messages, "tools": SPEC})
            usage["rounds"] += 1
            detail = response.get("usage") or {}
            for field in ("prompt_tokens", "completion_tokens"):
                if type(detail.get(field)) is int:
                    usage[field] += detail[field]
                else:
                    usage["usage_reported"] = False
            try:
                assistant = response["choices"][0]["message"]
            except (KeyError, IndexError, TypeError) as exc:
                raise ProviderError("Kimi 响应缺少消息。") from exc
            calls = assistant.get("tool_calls") or []
            if not calls:
                break
            if not isinstance(calls, list) or len(calls) > 8:
                raise ProviderError("工具请求数量或格式错误。")
            messages.append({k: v for k, v in assistant.items() if k in (
                "role", "content", "tool_calls", "reasoning_content")})
            for call in calls:
                try:
                    name = call["function"]["name"]
                    call_id = call["id"]
                    if not isinstance(call_id, str) or not call_id:
                        raise KeyError("id")
                except (KeyError, TypeError) as exc:
                    raise ProviderError("工具调用缺少名称或编号。") from exc
                try:
                    args = json.loads(call["function"].get("arguments") or "{}")
                    data = evidence.call(name, args)
                except (ValueError, TypeError) as exc:
                    data = {"error": str(exc)}
                    evidence.trace.append({"tool": name, "error": str(exc)})
                messages.append({"role": "tool", "tool_call_id": call_id,
                                "content": json.dumps(data, ensure_ascii=False)})
            if set(TOOLS) <= evidence.collected or ("get_asset" in evidence.collected and not evidence.asset):
                break
        if not usage["usage_reported"]:
            usage["prompt_tokens"] = None
            usage["completion_tokens"] = None
        return usage
