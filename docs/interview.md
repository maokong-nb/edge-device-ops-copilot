# 夜班诊断台 · 面试演示手册

打开公开工作台。首页可以回放一张已经签收的双故障工单。拖动进度条会按原始回执重跑状态转换；点击「从这一步接手」会创建一张新单。面试官可以自行修改标注数、设备读数和采样字段，再复测并导出结果。[打开工作台](https://edgeops-maokong-incident-room.maokong21.chatgpt.site/)

## 面试时用这一个问题开场

> 这里有两次复测，每次都检出了 20 次通行中的 19 次。你会两次都签收吗？

| 时长 | 现场操作 | 面试官能当场验证什么 |
| --- | --- | --- |
| 0–20 秒 | 在首页看两份 19/20 回执，从 R4 接手 | 此时队列已恢复，曝光仍为 37、38 ms，高于这张工单约定的恢复条件。状态为退回 |
| 20–50 秒 | 选「对比两组回执」，再问「如果门槛改成100%呢？」 | 两份回执的业务指标均为 95%；相同门槛下只有曝光这一项产生不同结果。试算显示还差一次检出，并保留已审批的 90% |
| 50–90 秒 | 点「修订方案」，同时复核曝光和队列，再审批。选择两项均恢复的回执，可手动改一个值重新试 | 把任一曝光改到 30 ms 会再次退回；用 12、13 ms 且其余条件都满足，才能签收并下载报告 |
| 追问时 | 切到「调查记录」，展开具体工具；再打开 GZ-07，点击「开始调查」和「升级前呢？」 | 同一设备在升级前后使用不同条款。22:06 时只能取到一条新采样；补采后证据才足够 |

现场复测模拟了有人工标注的同机位通行窗口。曝光、帧率、丢弃率都能独立编辑。这里衡量的是这批固定标注的检出比例，产品外推需要独立工单和真实设备数据。

## 岗位要求如何落到作品里

| 招聘职责 | 面试时打开什么 | 可检查的实现或交付物 |
| --- | --- | --- |
| TikTok · Agent 应用开发。工具集成、知识系统、Agent 评测 | GZ-07 跨版本追问、原始工具返回与事件 ID | [多轮 Kimi 诊断](../edgeops/kimi.py)、[只读追问工具路由](../edgeops/desk_route.py)、[22 例诊断对照](../bench/results.json) |
| 深圳力维智联 · 智能体开发。设备台账、时序、知识检索与诊断检修串联 | 从设备型号和故障时刻定位手册章节，再取现场采样，查看两条并存的故障 | [Python 证据判定](../edgeops/engine.py)、[合成设备输入](../data/README.md) |
| 安永 · AI FDE/FDR。人审、系统集成、现场演示、用户验收 | 改读数、退回、双方案对照、重新审批、签收下载 | [工单 HTTP API 与 SQLite](../desk/server.mjs)、[浏览器实际导出的签收单](evidence/GZ-08-acceptance.md)、[16 例验收挑战](../bench/workflow-results.json) |

岗位材料用于拆解职责。力维智联的原场景是储能运维，本作品采用摄像头。安永页面已注明下线。[字节跳动校园招聘](https://careers.larksuite.com/campus/position/7644766035905136901/detail) · [力维智联 JD](https://www.shixiseng.com/intern/inn_yvkzbl36eudk?pcm=pc_SearchList) · [安永历史 JD](https://www.shixiseng.com/intern/inn_lw4y1hilrgh9?pcm=pc_SearchList)

## 两个可追到代码的设计决定

**模型可以选择读哪种证据，现场人员决定是否签收。** 本地 Kimi 模式会根据当前设备、阶段及最近三轮问答选择只读工具。服务端校验工具名、参数和可见证据，模型没有审批或签收接口。无密钥的公开版用确定性路由和 Python 实际运行后导出的诊断快照，复测、试算与状态转换在操作时计算。

**保存当时的判断口径。** 首次人工审批锁定目标。每份回执保留两个新事件、固件、同工况条件、标注计数、未通过的具体项目以及所对应的审批版本。更换方案要再次审批；假设目标可单独试算。相同请求重发不会多记一笔，旧版本并发写入会收到 HTTP 409。

## 本地复现交付

在仓库根目录，用 Python 3.11+ 和 Node.js 22.13+。Node 24 和 Python 3.12 已验证。Windows 如需选择特定 Python，可将 EDGEOPS_PYTHON 指向该解释器。

```bash
node desk/server.mjs
```

打开控制台输出的本机地址。公开版每个浏览器独立保存演练进度；本机服务将工单保存到 SQLite，可跨进程重启恢复。原有 Python 时间窗口查询服务仍可通过 `python -m edgeops serve` 独立运行。

| 接口 | 输入与结果 |
| --- | --- |
| POST /api/workorders | scene 为 firmware 或 dual。dual 可附整数 checkpoint（0–9）来接手回放 |
| GET /api/workorders/{id} | 完整工单、当前版本、证据时刻和阶段 |
| POST /api/workorders/{id}/commands | 传 id、revision、action、body。重试使用原 id；旧版本冲突时重新读取 |
| GET /api/workorders/{id}/receipt | 导出包含诊断引用、批准方案、每次复测和事件链的 JSON |

```bash
python -m unittest discover -s tests -v
node --test tests/desk/api.test.mjs tests/desk/workflow.test.mjs
python -m edgeops evaluate
node bench/workflow-eval.mjs
python -m edgeops.room_build
```

若本地已配置 MOONSHOT_API_KEY 和 KIMI_MODEL，可用 `node desk/server.mjs --kimi` 接通真实模型。提交调查和自然语言追问会发起付费请求。公开成绩来自本地确定性路径；模型协议测试使用可控响应，尚未发布云模型效果、时延或费用。

## 可选简历表述

**Agent 方向**　实现摄像头运维工单的时态检索与只读工具调用，将诊断和多轮追问追溯到生效固件、手册章节及采样事件；在 22 个合成诊断案例中逐例验证结论及引用。

**FDE 方向**　把夜间漏检报修转化为具备人工审批、现场复测和签收导出的工单原型；交付可从历史检查点接手的公开演示与 SQLite 工单 API，在 16 个合成挑战中复核退回理由及接受条件。

作品采用 AI 辅助开发。投递时按本人实际完成或亲自复现的工作描述贡献。
