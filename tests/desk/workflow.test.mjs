import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {newTicket,transition,compareReturns,presetBatch,receipt,replayTo} from "../../desk/workflow.mjs";
import {scenes,step,approved,evaluate} from "../../bench/workflow-eval.mjs";

test("所有复测挑战均符合预先标注的状态和具体退回项",()=>{
 const r=evaluate();assert.equal(r.matched,r.total);assert.equal(r.false_ready,0);
 assert.deepEqual(r,JSON.parse(readFileSync(new URL("../../bench/workflow-results.json",import.meta.url))));
});
test("升级时只准补采，追问可取旧手册但正式诊断引用保持隔离",()=>{
 const c=scenes.firmware;let s=step(newTicket(c,"a"),c,"investigate");
 assert.equal(s.phase,"waiting");assert.throws(()=>step(s,c,"propose",{plan:"light",target:90}));
 s=step(s,c,"ask",{text:"升级前呢？"});assert.ok(s.turns.at(-1).refs.includes("IR1-4.2"));assert.deepEqual(s.evidence.supported_ids,[]);
 s=step(s,c,"ask",{text:"E07-2209 的数值"});assert.deepEqual(s.turns.at(-1).refs,[]);
 s=step(s,c,"collect");assert.deepEqual(s.evidence.supported_ids,["IR2-4.2"]);
 s=step(s,c,"ask",{text:"查 E07-2209 的数值"});assert.match(s.turns.at(-1).answer,/ir_duty_pct=28/);
});
test("同为 19/20 的两组回执给出相反决定，试算不会修改工单",()=>{
 const c=scenes.dual,s=approved("dual");const before=structuredClone(s), rows=compareReturns(s,c);
 assert.deepEqual(rows.map(r=>r.business.seen),[19,19]);assert.deepEqual(rows.map(r=>r.pass),[false,true]);assert.deepEqual(s,before);
});
test("退回后不能降门槛或提前签收，新鲜实测可以重新签收",()=>{
 const c=scenes.firmware;let s=approved("firmware");
 s=step(s,c,"retest",presetBatch(s,c,"partial"));
 assert.throws(()=>step(s,c,"sign",{confirm:true}));assert.throws(()=>step(s,c,"propose",{plan:"light",target:80}));
 s=step(s,c,"ask",{text:"如果门槛改成100%呢？"});assert.match(s.turns.at(-1).answer,/差 4 次/);assert.equal(s.target,90);
 const past=s.turns.at(-1);s=step(s,c,"retest",presetBatch(s,c,"recovered"));assert.ok(past.revision<s.revision);assert.equal(past.phase,"failed");
 assert.throws(()=>step(s,c,"sign",{confirm:false}));s=step(s,c,"sign",{confirm:true});
 const r=receipt(s,c);assert.equal(r.phase,"closed");assert.deepEqual(r.attempts.map(x=>x.pass),[false,true]);
});
test("合法修改现场方案需要新审批，保留此前失败验收记录",()=>{
 const c=scenes.dual;let s=approved("dual");s=step(s,c,"retest",presetBatch(s,c,"partial"));
 s=step(s,c,"propose",{plan:"both",target:90});
 assert.throws(()=>step(s,c,"retest",presetBatch(s,c,"recovered")));s=step(s,c,"approve",{confirm:true});
 s=step(s,c,"retest",presetBatch(s,c,"recovered"));assert.deepEqual(s.approvals.map(a=>a.plan),["queue","both"]);assert.equal(s.attempts.length,2);
});
test("同请求只记一次，更换载荷或旧版本会被拒绝",()=>{
 const c=scenes.firmware,a=newTicket(c,"x"),cmd={id:"d1",action:"investigate",revision:0},b=transition(a,cmd,c);
 assert.equal(transition(b,cmd,c),b);assert.throws(()=>transition(b,{...cmd,action:"sign"},c),e=>e.status===409);
 assert.throws(()=>transition(b,{...cmd,id:"other"},c),e=>e.status===409);
});
test("模型可路由未预置的自然语言问法，不能路由至签收/审批",()=>{
 const c=scenes.dual,s=approved("dual");
 const command={action:"ask",id:"query",revision:s.revision,body:{text:"它俩现在差在哪一项？"}};
 const t=transition(s,command,c,{tool:"compare_returns",args:{}});assert.equal(t.phase,s.phase);assert.equal(t.turns.at(-1).router,"kimi");
 assert.match(t.turns.at(-1).answer,/CL1-3.1/);assert.throws(()=>transition(s,command,c,{tool:"sign",args:{}}));
});

test("原始回执的十个检查点均能重放，分叉中的新回执不改原始签收记录",()=>{
 const html=readFileSync(new URL("../../incident-room.html",import.meta.url),"utf8");
 const recording=JSON.parse(html.split('<script id="pack" type="application/json">')[1].split('</script>')[0]).recording;
 const witness=JSON.parse(readFileSync(new URL("../../docs/evidence/GZ-08-acceptance.json",import.meta.url)));
 const c=scenes.dual, archived=replayTo(c,recording,9,witness.ticket);
 assert.deepEqual(archived.attempts,witness.attempts);assert.deepEqual(archived.approvals,witness.approvals);
 for(let i=0;i<=9;i++)assert.equal(replayTo(c,recording,i,"fork-"+i).phase,i?recording.steps[i-1].phase:"reported");
 let fork=replayTo(c,recording,4,"other");assert.equal(fork.phase,"failed");assert.notEqual(fork.id,witness.ticket);
 const batch=presetBatch(fork,c,"recovered");batch.windows[0].metrics.exposure_ms=39;
 fork=step(fork,c,"retest",batch);assert.equal(fork.phase,"failed");assert.equal(archived.phase,"closed");
 assert.deepEqual(receipt(fork,c).origin,{ticket:witness.ticket,checkpoint:4});
 assert.throws(()=>replayTo(c,recording,10,"bad"));
});
