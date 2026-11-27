/* The same transition code runs in the portable demo and the SQLite service. */
export class DeskError extends Error {
  constructor(message, status = 422) { super(message); this.status = status; }
}
export const phases = {
  reported: "待调查", waiting: "待补采", diagnosed: "已定位线索", draft: "待人工审批",
  approved: "待现场复测", failed: "复测未通过", ready: "待签收", closed: "已签收"
};
export function newTicket(scene, id) {
  return {schema:1, id, scene:scene.key, device:scene.device, revision:0, phase:"reported",
    clock:scene.at, target:scene.target, minimum:scene.minimum, evidence:null, plan:null,
    approvals:[], attempts:[], turns:[], audit:[], requests:[]};
}
function requireState(condition, text) { if (!condition) throw new DeskError(text); }
function validNumber(value,min,max,integer=false) {
  return typeof value === "number" && Number.isFinite(value) && value>=min && value<=max &&
    (!integer || Number.isInteger(value));
}
function tally(windows) {
  const seen=windows.reduce((sum,w)=>sum+w.seen,0), total=windows.reduce((sum,w)=>sum+w.total,0);
  return {seen,total,rate:total?Math.round(1000*seen/total)/10:null};
}
function ids(result) { return result?.events?.map(e=>e.id) || []; }
function makeTurn(s, question, answer, tools, refs=[]) {
  s.turns.push({revision:s.revision+1,phase:s.phase,question,answer,tools,refs:[...new Set(refs)]});
}
function observe(s,scene,clock,resolved) {
  const r=resolved || scene.snapshots[clock];
  requireState(r?.device===s.device && r.at===scene.snapshots[clock].at,"本次证据的设备或时刻不一致。");
  s.clock=clock; s.evidence=r;
  s.phase=r.supported_ids.length?"diagnosed":"waiting";
  makeTurn(s,scene.question,r.title+"。"+r.next_step,r.trace,[...r.supported_ids,...ids(r)]);
}
const bounds = {
  "IR2-4.2":[["ir_duty_pct",">=",45]],
  "CL1-3.1":[["exposure_ms","<",30]],
  "EDGE-5.3":[["detect_fps",">",4],["dropped_pct","<",25]]
};
const compare={">=":(a,b)=>a>=b,">":(a,b)=>a>b,"<":(a,b)=>a<b};
function clockLabel(time) {
  return new Date(time).toISOString().replace(".000Z","Z");
}
export function presetBatch(s,scene,preset) {
  const record=scene.retests[preset];
  requireState(record,"未知复测样本。");
  const prev=s.attempts.at(-1), anchor=prev ? Date.parse(prev.windows[1].at) :
    Date.parse(s.evidence?.at || scene.snapshots[scene.at].at);
  return {firmware:s.evidence?.asset?.firmware,device:s.device, windows:record.windows.map((w,i)=>({
    ...structuredClone(w), id:s.device+"-R"+(s.attempts.length+1)+(i===0?"A":"B"),
    at:clockLabel(anchor+(i+1)*120000)
  }))};
}
export function assess(s,scene,batch) {
  requireState(batch && typeof batch === "object" && Array.isArray(batch.windows) && batch.windows.length===2,
    "必须提交两个独立复测窗口。");
  const expected=s.evidence, windows=batch.windows;
  const lastTime=s.attempts.length? Date.parse(s.attempts.at(-1).windows[1].at):Date.parse(expected.at);
  const priorIds=new Set([...ids(expected),...s.attempts.flatMap(r=>r.windows.map(w=>w.id))]);
  const used=new Set(), safeFields=new Set(["lux","ir_duty_pct","ir_ma","exposure_ms","capture_fps","detect_fps","dropped_pct"]);
  let last=lastTime;
  for (const w of windows) {
    requireState(w && typeof w.id==="string" && /^[\w.-]{1,64}$/.test(w.id) && !used.has(w.id) && !priorIds.has(w.id),"复测记录 ID 缺失或已使用。");
    used.add(w.id);
    const ts=Date.parse(w.at);
    requireState(typeof w.at==="string" && /(Z|[+-]\d\d:\d\d)$/.test(w.at) && Number.isFinite(ts) && ts>last,"需要按时间递增的全新复测记录。");
    last=ts;
    requireState(validNumber(w.total,1,10000,true) && validNumber(w.seen,0,w.total,true),"检出数与标注数必须是有效整数，检出数不可超过标注数。");
    requireState(w.metrics && typeof w.metrics==="object" && !Array.isArray(w.metrics),"复测指标格式错误。");
    for (const [k,v] of Object.entries(w.metrics))
      requireState(safeFields.has(k) && validNumber(v,0,k.endsWith("_pct")?100:1000000),"未识别的测点或读数越界。");
  }
  requireState(batch.device===s.device && batch.firmware===expected.asset.firmware,"设备及固件必须与审批时一致，请重新建单调查。");
  const baseLux=expected.events.at(-1).metrics.lux;
  const refs=windows.map(w=>w.id);
  const gates=[];
  function gate(key,title,pass,detail){ gates.push({key,title,pass,detail,refs}); }
  const dt=(Date.parse(windows[1].at)-Date.parse(windows[0].at))/1000;
  gate("cadence","站点采样间隔",dt<=expected.max_gap_seconds,dt+" 秒 / 上限 "+expected.max_gap_seconds+" 秒");
  const lux=windows.map(w=>w.metrics.lux);
  gate("conditions","同工况复测",lux.every(v=>Number.isFinite(v)&&Math.abs(v-baseLux)<=1),
    "原始 "+baseLux+" lx，复测 "+lux.map(v=>v??"缺失").join("、")+" lx（允许 ±1 lx）");
  if (expected.supported_ids.some(id=>id==="CL1-3.1"||id==="EDGE-5.3"))
    gate("capture","采集端持续供帧",windows.every(w=>w.metrics.capture_fps>=12),
      windows.map(w=>w.metrics.capture_fps??"缺失").join("、")+" fps / 最低 12 fps");
  for (const id of expected.supported_ids) {
    const rules=bounds[id];
    requireState(rules,"该条款还没有验收规范。");
    const descriptions=rules.map(([key,op,v])=>key+" "+op+" "+v+"（"+windows.map(w=>w.metrics[key]??"缺失").join("、")+"）");
    const pass=windows.every(w=>rules.every(([key,op,v])=>Number.isFinite(w.metrics[key])&&compare[op](w.metrics[key],v)));
    gate(id,"复核 "+id,pass,descriptions.join(" / "));
  }
  const business=tally(windows);
  gate("volume","人工标注量",business.total>=s.minimum,business.total+" / 至少 "+s.minimum+" 次通行");
  gate("recall","现场检出率",business.seen*100>=s.target*business.total,
    business.seen+" / "+business.total+" = "+business.rate+"% · 约定 ≥ "+s.target+"%");
  return {device:batch.device,firmware:batch.firmware,windows:structuredClone(windows),business,gates,
    pass:gates.every(g=>g.pass),approval:s.approvals.at(-1)?.revision??null};
}
export function compareReturns(s,scene) {
  requireState(s.evidence?.supported_ids.length && s.approvals.length,"先审批现场方案，再比较两组复测。");
  return Object.entries(scene.retests).map(([key,item])=>{
    const a=assess(s,scene,presetBatch(s,scene,key));
    return {key,label:item.label,business:a.business,pass:a.pass,gates:a.gates};
  });
}
function localRoute(q) {
  const goal=q.match(/(?:如果|假设|改成|改为|调到|调成|提高到|降到|换成|目标)\D{0,8}(100|[5-9]\d)\s*[%％]/);
  const ref=q.match(/(?:E\d{2}-\d{4}|IR[12]-4\.2|CL1-3\.1|EDGE-5\.3)/i);
  if(goal)return {tool:"simulate_target",args:{target:Number(goal[1])}};
  if(ref)return {tool:"inspect_reference",args:{ref:ref[0].toUpperCase()}};
  for(const [tool,pattern] of [
    ["compare_returns",/只修|两种回执|比较回执|残余/],
    ["read_acceptance",/签收|验收|门槛|复测|关闭|通过|达标/],
    ["compare_as_of",/旧|升级前|对比|之前/],
    ["read_work_order",/工单|做到哪|进度|上一|上次|方案/],
    ["read_evidence",/证据|依据|哪条|手册|样本|采样|为什么|漏检|假设|拖影|掉帧|缺什么/]
  ])if(pattern.test(q))return {tool,args:{}};
  return {tool:"clarify_intent",args:{}};
}
function followup(s,scene,question,choice) {
  requireState(typeof question==="string"&&question.trim()&&question.length<=280,"问题限 1–280 字。");
  const q=question.trim(),e=s.evidence,refs=e?[...e.supported_ids,...ids(e)]:[];
  let answer,tool,found=[];
  const route=choice||localRoute(q);
  if (route.tool==="simulate_target") {
    const goal=route.args.target, a=s.attempts.at(-1);
    requireState(validNumber(goal,50,100,true),"假设目标须在 50–100% 之间。");
    if(a){
      const min=Math.ceil(a.business.total*goal/100),short=Math.max(0,min-a.business.seen);
      const other=a.gates.filter(g=>g.key!=="recall"&&!g.pass);
      answer="保持同一批 "+a.business.total+" 次通行，假设门槛为 "+goal+"%，至少需要 "+min+" 次检出。已检出 "+a.business.seen+" 次，差 "+short+" 次。"+(other.length?"仍未通过："+other.map(g=>g.title).join("、")+"。":"其余复测项均通过。")+"已审批门槛仍为 "+s.target+"%。";
      found=a.windows.map(w=>w.id);
    }else answer="按最低 "+s.minimum+" 次标注、假设门槛 "+goal+"%，至少需 "+Math.ceil(s.minimum*goal/100)+" 次检出。已登记门槛仍为 "+s.target+"%。";
    tool="simulate_target";
  } else if(route.tool==="inspect_reference") {
    const ref=route.args.ref;requireState(typeof ref==="string" && /^[A-Z0-9.-]{1,32}$/.test(ref),"无效的引用编号。");
    const snapshots=e?[e,scene.snapshots[scene.previous_at]]:[];
    const event=snapshots.flatMap(o=>o.events).find(w=>w.id===ref);
    const check=snapshots.flatMap(o=>o.checks).find(c=>c.id===ref);
    answer=event?event.id+"（"+event.at+"）测点："+Object.entries(event.metrics).map(([k,v])=>k+"="+v).join("，")+"。":check?check.id+" 原文：“"+check.quote+"”":"在当前与历史对照时窗中没有查到 "+ref+"。";
    found=event||check?[ref]:[];tool="inspect_reference";
  } else if (route.tool==="compare_returns") {
    if(s.approvals.length){
      const rows=compareReturns(s,scene);
      answer=rows.map(r=>r.label+"，"+r.business.seen+"/"+r.business.total+"，"+(r.pass?"各项通过":"退回："+r.gates.filter(g=>!g.pass).map(g=>g.title).join("、"))).join("。")+"。这是对照试算，正式工单仍为"+phases[s.phase]+"。";
    }else answer="先审批检修方案，然后可以在相同验收口径下比较两组回执。";
    tool="compare_returns";
  } else if (route.tool==="read_acceptance") {
    const a=s.attempts.at(-1);
    const failed=a?.gates.filter(g=>!g.pass).map(g=>g.title+" "+g.detail);
    answer=a ? (failed.length?"当前工单未达标。"+failed.join("；"):"该次复测所有门槛均已通过。")+" 人工签收状态为"+phases[s.phase]+"。"
      :"验收约定要求两条新记录、同设备和固件、同照度、原线索恢复，且至少 "+s.minimum+" 次通行、检出率达到 "+s.target+"%。当前为"+phases[s.phase]+"。";
    tool="read_acceptance";found=a?.windows.map(w=>w.id)||[];
  } else if (route.tool==="compare_as_of") {
    const old=scene.snapshots[scene.previous_at];
    answer=scene.previous_at+" 的固件为 "+old.asset.firmware+"，支持 "+(old.supported_ids.join("、")||"无")+"。当前 "+s.clock+" 的固件为 "+(e?.asset?.firmware||scene.snapshots[s.clock].asset.firmware)+"。每次判断单独使用当时生效的台账与采样。";
    tool="compare_as_of";found=[old.asset.row_id,...old.supported_ids,...ids(old),...refs];
  } else if (route.tool==="read_work_order") {
    answer="工单 "+s.device+" 现为"+phases[s.phase]+"。"+(s.plan?"最近方案为“"+s.plan.label+"”。":"尚未提交方案。")+"已登记 "+s.attempts.length+" 次复测。";
    tool="read_work_order";found=[s.id];
  } else if (route.tool==="read_evidence") {
    answer=e?e.title+"。"+e.next_step+" "+(e.supported_ids.length?"当前得到支持的章节为 "+e.supported_ids.join("、")+"。":"该时窗有 "+e.events.length+" 条采样。"):"请先调查，在工单中取得带时刻的台账、采样和手册。";
    tool="read_evidence";found=refs;
  } else {
    requireState(route.tool==="clarify_intent","只允许查询当前工单，无法执行该工具。");
    answer="可以追问该设备的证据、升级前对照、工单进度或签收门槛。";tool="clarify_intent";
  }
  makeTurn(s,q,answer,[{tool,args:{...route.args,device:s.device},returned:found}],found);
  s.turns.at(-1).router=choice?"kimi":"local";
  if(choice?.usage)s.turns.at(-1).usage=choice.usage;
}
export function transition(current,command,scene,resolved=null) {
  requireState(command && typeof command.id==="string" && /^[A-Za-z0-9_-]{1,80}$/.test(command.id),"命令缺少有效请求标识。");
  const body=command.body??{};
  requireState(typeof body==="object" && !Array.isArray(body),"命令参数须为对象。");
  const fingerprint=JSON.stringify([command.action,body],function(key,value){
    return value && typeof value==="object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(name=>[name,value[name]])) : value;
  });
  const duplicate=current.requests.find(x=>x.id===command.id);
  if (duplicate) {
    if (duplicate.fingerprint!==fingerprint) throw new DeskError("相同请求编号携带不同内容。",409);
    return current;
  }
  if(command.revision!==current.revision) throw new DeskError("工单已由另一个窗口更新，请刷新。",409);
  requireState(current.revision<160,"单个演示工单已到记录上限，请新建工单。");
  const s=structuredClone(current), action=command.action, before=s.phase;
  const atPhase=(...allowed)=>requireState(allowed.includes(s.phase),"当前状态“"+phases[s.phase]+"”不允许这项操作。");
  let note, refs=[];
  switch(action) {
    case "investigate":
      atPhase("reported");observe(s,scene,s.clock,resolved);note="查询台账、时窗采样与手册";refs=s.turns.at(-1).refs;break;
    case "collect":
      atPhase("waiting");requireState(scene.next_at && scene.next_at!==s.clock,"没有更多演示采样。");
      observe(s,scene,scene.next_at,resolved);note="取得后续独立采样，重新判断";refs=s.turns.at(-1).refs;break;
    case "ask":
      followup(s,scene,body.text,resolved);note="回答工单内的追问";refs=s.turns.at(-1).refs;break;
    case "propose": {
      atPhase("diagnosed","draft","failed");const p=scene.plans.find(o=>o.id===body.plan);
      requireState(p,"请选择可用检修方案。");requireState(validNumber(body.target,50,100,true),"验收目标须为 50–100 的整数。");
      requireState(!s.approvals.length || body.target===s.target,"首次审批后验收目标已锁定；假设门槛可在追问中试算。");
      s.plan=structuredClone(p);s.target=body.target;s.phase="draft";note="提交方案 · "+p.label+" · 目标 "+s.target+"%";refs=p.covers;break;
    }
    case "approve":
      atPhase("draft");requireState(body.confirm===true,"请人工确认方案。");
      s.phase="approved";s.approvals.push({revision:s.revision+1,plan:s.plan.id,target:s.target,minimum:s.minimum});
      note="现场负责人确认方案和验收门槛";refs=s.plan.covers;break;
    case "retest": {
      atPhase("approved","failed","ready");const a=assess(s,scene,body);
      s.attempts.push(a);s.phase=a.pass?"ready":"failed";refs=a.windows.map(w=>w.id);
      note=(a.pass?"达标":"退回")+" · "+a.business.seen+"/"+a.business.total+" 次检出";break;
    }
    case "sign":
      atPhase("ready");requireState(body.confirm===true,"需要显式确认签收。");
      s.phase="closed";note="现场验收签收";refs=s.attempts.at(-1).windows.map(w=>w.id);break;
    default: throw new DeskError("未知工单操作。");
  }
  s.revision++;s.audit.push({rev:s.revision,action,from:before,to:s.phase,note,refs});
  s.requests.push({id:command.id,fingerprint});return s;
}
export function replayTo(scene,recording,count,id) {
  requireState(scene.key===recording.scene && validNumber(count,0,recording.steps.length,true),"回放检查点无效。");
  let state=newTicket(scene,id);
  for(let i=0;i<count;i++){
    const event=recording.steps[i];
    state=transition(state,{id:"archive-"+(i+1),revision:i,action:event.action,body:event.body},scene);
    requireState(state.phase===event.phase,"回放与原始回执不一致。");
  }
  state.origin={ticket:recording.ticket,checkpoint:count};return state;
}
export function receipt(s,scene) {
  return {schema:"edgeops.uat.v1",source:"公开合成工单",ticket:s.id,device:s.device,phase:s.phase,
    origin:s.origin||null,baseline:tally(scene.baseline),baseline_windows:scene.baseline,target:s.target,minimum:s.minimum,
    evidence:s.evidence?{at:s.evidence.at,firmware:s.evidence.asset.firmware,sections:s.evidence.supported_ids,
    events:ids(s.evidence)}:null, approvals:s.approvals, attempts:s.attempts, turns:s.turns, audit:s.audit};
}
