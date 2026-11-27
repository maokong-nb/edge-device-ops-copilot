"""python -m edgeops serve | diagnose | evaluate | export"""
import argparse
import json
import sys
from pathlib import Path

from edgeops.benchmark import run
from edgeops.data import DEMO_AT, Store
from edgeops.engine import Query, diagnose
from edgeops.kimi import Kimi, ProviderError
from edgeops.web import make_server, page


def main():
    cli = argparse.ArgumentParser(description="设备运维知识助手")
    subs = cli.add_subparsers(dest="command", required=True)
    server = subs.add_parser("serve", help="启动本地工作台")
    server.add_argument("--port", type=int, default=8765)
    one = subs.add_parser("diagnose", help="查询当前设备的证据")
    one.add_argument("device")
    one.add_argument("--at", default=DEMO_AT)
    one.add_argument("--window", type=int, default=10)
    one.add_argument("--question", default="这台摄像头为什么夜间漏检？")
    bench = subs.add_parser("evaluate", help="运行公开合成验收集")
    bench.add_argument("--gap-seconds", type=int, help="仅本次实验覆盖最大相邻采样间隔")
    export = subs.add_parser("export", help="导出内置样例的交互式离线回放")
    export.add_argument("output", type=Path)
    for cmd in (server, one):
        cmd.add_argument("--data", type=Path, help="含四个输入文件的演示数据目录")
    for cmd in (server, one, bench):
        cmd.add_argument("--provider", choices=["local", "kimi"], default="local")
    args = cli.parse_args()
    if args.command == "export":
        args.output.write_text(page(), encoding="utf-8")
        print(f"已导出 {args.output}")
        return
    store = Store(getattr(args, "data", None))
    try:
        provider = Kimi.configured() if args.provider == "kimi" else None
        if args.command == "serve":
            with make_server(store, args.port, provider) as httpd:
                print(f"打开 http://127.0.0.1:{httpd.server_port}/", flush=True)
                httpd.serve_forever()
        elif args.command == "diagnose":
            result = diagnose(store, Query(args.device, args.question,
                              args.at, args.window), provider=provider)
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            if args.gap_seconds is not None:
                if not 1 <= args.gap_seconds <= 3600:
                    cli.error("--gap-seconds 需在 1 至 3600 秒之间")
                store.max_gap_seconds = args.gap_seconds
            result = run(store, provider)
            result["max_gap_seconds"] = store.max_gap_seconds
            print(json.dumps(result, ensure_ascii=False, indent=2))
            if result["exact_status_and_sections"] != result["cases"]:
                return 1
    finally:
        store.db.close()
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, ProviderError, OSError) as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)
    except KeyboardInterrupt:
        sys.exit(0)
