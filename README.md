# 夜班诊断台 · 设备运维知识助手

**两次复测都检出 19/20，为什么第一次被退回？** 面试演示从一张真实跑完的合成工单开始。第一次队列已恢复，曝光仍为 37、38 ms；第二次曝光回到 12、13 ms，其他条件也通过，现场才签收。点进网页可以拖动九个事件、接手任意检查点、改读数并重新验收。

**[立即体验公开演示](https://edgeops-maokong-incident-room.maokong21.chatgpt.site/)**　·　[打开实际导出的验收报告](docs/evidence/GZ-08-acceptance.md)　·　[查看原始 JSON](docs/evidence/GZ-08-acceptance.json)　·　[90 秒演示与岗位要求](docs/interview.md)

![双故障工单从调查、退回到通过复测的实际操作回放](docs/evidence/incident-walkthrough.gif)

| 面试方向 | 给面试官的操作 | 可以验证的结果 |
| --- | --- | --- |
| Agent 开发 | 打开 GZ-07，问“升级前呢？”，查看工具和返回事件，再补采 | 台账锁定生效固件。22:06 仅一条有效样本；22:10 才能支持新版手册。可选 Kimi 调用只读工具 |
| FDE / AI 解决方案 | 从 GZ-08 的 R4 接手，比较两种回执，试算 100% 验收门槛，再改一个曝光值 | 相同 95% 业务指标会给出不同验收决定。审批目标保留，试算和正式复测有独立记录，最后可下载签收单 |

**可复现结果**　22/22 个固定诊断案例的状态与引用集合匹配；16/16 个复测挑战的状态及失败项匹配，其中 13 个应退回或无效的回执均未获准签收。21 项 Python 测试与 9 项 Node 测试覆盖规则、模型协议、幂等、并发、重启恢复及回放分叉。两套案例使用自编的合成数据。[诊断结果](bench/results.json) · [复测挑战](bench/workflow-results.json)

**运行方式**　公开演示无需账号或 API key。断网可直接打开仓库里的 [incident-room.html](incident-room.html)。本机持久化服务使用 `node desk/server.mjs`（Node.js 22.13+、Python 3.11+），可选 Kimi 模式见[本地复现说明](docs/interview.md)。公开演示使用本地规则路由与 Python 导出的诊断证据，真实模型调用仅在主动配置的本机服务中启用。

## 底层诊断引擎与十个单点案例

这台摄像头为什么夜间漏检？输入设备编号和报修时刻，工作台查台账、读该固件生效后的采样、检索适配手册，输出可复核的线索、手册原文、阈值、事件 ID 和下一步检查。使用 Python 标准库与 SQLite，无需安装第三方 Python 包。

**单点诊断回放**　下载仓库 ZIP 并解压，双击根目录 [demo.html](demo.html)。可切换十个实际运行案例、调出观测曲线并展开引用，完全离线。需要改设备或时间时，启动下方实时查询服务。

![同一设备 GZ-07 在固件升级前后，电流与占空比的真实程序输出，输入来自合成数据](docs/firmware-evidence.png)

| 面试时现场操作 | 可以验证的行为 |
| --- | --- |
| 把 GZ-07 的报修时刻从 22:04 改到 22:06，再到 22:10 | 固件 1.9.1 以电流复核红外补光；升级后先因仅有一条样本而要求补采，第二条到达后改引固件 2.0.0 的占空比条款 |
| 打开 GZ-08 的 22:18 和 GZ-04 的 22:10 | 前者并列给出拖影与队列积压两条线索，后者展示两次红外读数矛盾。每项可下钻到原始记录 |
| 调整采集周期的验收参数 | 240 秒会误拒整五分钟的有效间隔；300 秒时接受两个端点，301 秒的间隔仍不足以印证 |

## 本地运行

已在 Python 3.12 验证。使用 Python 3.11 或以上，在含本 README 的目录运行。Windows 的 `py -3` 可对应替换下列 `python`。

```bash
python -m edgeops serve
python -m edgeops diagnose GZ-07 --at 2026-11-20T22:06:00+08:00
```

第一条启动 [本地工作台](http://127.0.0.1:8765/)。第二条可以在另一终端直接获得 JSON。侧栏是固定样例回放，右侧实时表单使用后端当前配置。

```http
POST /api/diagnose
Content-Type: application/json

{"device":"GZ-07","question":"为什么夜间漏检？","at":"2026-11-20T22:10:00+08:00","window_min":10}
```

`GET /api/health` 返回当前 provider 和手册章节数。诊断结果中的 `status`、`supported_ids`、`checks[].samples` 和 `trace` 可直接供业务系统消费。相同时刻历史回放不会读到未来采样。工作台默认使用合成数据的报修时刻，时间参数必须带时区。

## 三轮迭代与实测

验收集含 **10 台登记设备、另一个未知编号、22 个不同的设备/时刻组合**。样例只有 4 个教学手册章节，结果适用于此小型合成数据集。检索实验只统计 9 个确有支持线索的案例，多线索样例首条命中任一标注章节即算命中。

| 实验 | 指标 | 结果 |
| --- | --- | --- |
| 第一轮：全库 BM25 | 9 个有线索案例的首条章节命中 | 7/9 |
| 第二轮：相同 BM25 加型号及固件范围 | 同一组案例、同一指标 | 8/9 |
| 第二轮：证据判定，相邻采样上限 240 秒 | 22 例状态和支持章节集合均完全匹配 | 20/22 |
| 第三轮：按站点五分钟采样周期修正边界 | 相同 22 例、相同端到端指标 | **22/22** |

13 个预期证据不足、冲突、无适配手册、无命中或无台账的样例中，系统给出支持线索的次数为 **0/13**。其余 9 个样例中系统给出的完整支持章节集合均匹配标注。本表来自确定性本地模式，云模型的开放问法、时延和费用需另行测量。[逐例回包指标](bench/results.json) · [固定问题和标签](bench/cases.json)

```bash
python -m unittest discover -s tests -v
python -m edgeops evaluate
python -m edgeops evaluate --gap-seconds 240
```

最后一条用于重现失败版本，会以状态码 1 退出并列出 C21、C22。18 项自动化测试另外覆盖固件切换、0 值与缺失值、时间边界、多条线索、HTTP 和 Kimi 协议。固定数据和用例均公开，尚无企业工单或独立留出集验证。

## 实现与数据边界

| 组件 | 做了什么 |
| --- | --- |
| [SQLite 台账和时序读取](edgeops/data.py) | 带时区的 as-of 查询。按固件生效时间截断回看窗口，与设备绑定的 SQL 参数化读取 |
| [BM25 检索](edgeops/retrieval.py) | 中文双字切词与英文数字词项。产品型号与语义版本限定适用条款，针对小型手册库保留全部适用候选复核 |
| [证据判定与工具](edgeops/engine.py) | 只读的 get_asset、read_telemetry、search_manual。逐条验证条件，分别保留明确线索、缺失、读数冲突和未命中 |
| [Kimi 工具协议](edgeops/kimi.py) | 可选实时模型编排，限定工具、回合和设备上下文；工具结果齐全后由服务端给出有引用的结论 |
| [接入说明](data/README.md) | 两份 CSV、手册 JSON 和采样周期配置；无需连接摄像头或修改设备 |
| [三分钟面试演示](docs/README.md) | 按点击顺序回放固件变更，含 Agent 和 FDE 的两种项目表述 |

这里使用词法检索、结构化元数据和机器可检查的人工条款。增加手册时，需要维护适用区间和判据，跨型号泛化及从 PDF 自动抽取规则均未评估。默认回答根据证据生成固定结构，Kimi 模式可由模型选工具与检索词。两种模式共用同一证据判定。

## 可选 Kimi 模式

选择账户中支持 function calling 的实际模型 ID，设置环境变量 `KIMI_MODEL` 和 `MOONSHOT_API_KEY`。在已配置的终端运行下列命令。密钥仅由后端进程读取，默认离线演示不需要密钥。[Kimi 官方工具调用说明](https://platform.kimi.com/docs/guide/use-kimi-api-to-complete-tool-calls)

```bash
python -m edgeops diagnose GZ-07 --provider kimi
python -m edgeops serve --provider kimi
python -m edgeops evaluate --provider kimi
```

第一条用于验证单个请求。第三条会为 22 项验收分别发出真实模型请求，按所选模型计费。逐例记录请求时延、模型报告的 token 和调用轮数。未取齐工具时返回 incomplete；接口错误会明确报错。此仓库的已发布结果未使用付费 API。

## 需求来源

深圳力维智联的岗位描述涉及设备台账、时序数据、手册检索、诊断依据与现场演示。家得宝深圳 AI & Automation 实习强调对接结构化和非结构化数据、原型、测试和迭代。本项目将这两组要求落实在摄像头运维场景。所有型号、读数、阈值与手册均为自编演示材料，本项目为独立的 AI 辅助开发作品。[力维智联 JD](https://www.shixiseng.com/intern/inn_yvkzbl36eudk?pcm=pc_SearchList) · [家得宝 JD](https://www.shixiseng.com/intern/inn_bkeed6yooyw4?pcm=pc_SearchList)
