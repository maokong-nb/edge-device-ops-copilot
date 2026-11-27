import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {scenes} from "../../bench/workflow-eval.mjs";
import {presetBatch} from "../../desk/workflow.mjs";
const server=fileURLToPath(new URL("../../desk/server.mjs",import.meta.url));
async function launch(db){
 const p=spawn(process.execPath,[server],{env:{...process.env,EDGEOPS_DB:db,EDGEOPS_PORT:"0"},stdio:["ignore","pipe","pipe"]});
 const lines=createInterface({input:p.stdout});
 const url=await Promise.race([once(lines,"line").then(([line])=>line),
   once(p,"exit").then(([code])=>{throw Error("server exited "+code);})]);lines.close();
 const request=async (path,data)=>{
   const res=await fetch(url+path,data?{method:"POST",body:JSON.stringify(data),headers:{"Content-Type":"application/json"}}:{});
   return {status:res.status,data:await res.json()};
 };
 return {url,request,stop:async()=>{if(p.exitCode===null&&p.signalCode===null){const end=once(p,"exit");p.kill("SIGTERM");await end;}}};
}
test("HTTP 工单跨重启恢复，重复命令幂等，并发写仅一条成功；复测事件可导出",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"desk-api-")),file=join(dir,"tickets.sqlite");
 let srv=await launch(file);t.after(async()=>{await srv.stop();await rm(dir,{recursive:true,force:true});});
 assert.equal((await srv.request("/api/health")).data.provider,"local");
 const created=await srv.request("/api/workorders",{scene:"dual"});assert.equal(created.status,201);
 let state=created.data;const path="/api/workorders/"+state.id,
 send=cmd=>srv.request(path+"/commands",cmd);
 const cmd=(action,body={},id="k"+state.revision)=>({id,action,revision:state.revision,body});
 const first=cmd("investigate");let both=await Promise.all([send(first),send(first)]);
 assert.deepEqual(both.map(x=>x.data.revision),[1,1]);state=both[0].data;
 const racer=cmd("ask",{text:"升级前呢？"},"x"),other={...racer,id:"y",body:{text:"签收呢？"}};
 both=await Promise.all([send(racer),send(other)]);assert.deepEqual(both.map(x=>x.status).sort(),[200,409]);
 state=(await srv.request(path)).data;
 async function advance(action,body={}){const r=await send(cmd(action,body));assert.equal(r.status,200,JSON.stringify(r.data));state=r.data;}
 await advance("propose",{plan:"queue",target:90});await advance("approve",{confirm:true});
 await advance("retest",presetBatch(state,scenes.dual,"partial"));assert.equal(state.phase,"failed");
 await srv.stop();srv=await launch(file);assert.deepEqual((await srv.request(path)).data,state);
 assert.equal((await send(cmd("sign",{confirm:true}))).status,422);
 await advance("propose",{plan:"both",target:90});await advance("approve",{confirm:true});
 await advance("retest",presetBatch(state,scenes.dual,"recovered"));await advance("sign",{confirm:true});
 const result=(await srv.request(path+"/receipt")).data;assert.equal(result.phase,"closed");
 assert.deepEqual(result.attempts.map(a=>a.business.seen),[19,19]);assert.deepEqual(result.attempts.map(a=>a.pass),[false,true]);
 const fork=await srv.request("/api/workorders",{scene:"dual",checkpoint:4});
 assert.equal(fork.status,201);assert.equal(fork.data.phase,"failed");assert.equal(fork.data.revision,4);
 assert.equal((await srv.request("/api/workorders/"+fork.data.id)).data.origin.checkpoint,4);
 assert.equal((await srv.request("/api/workorders",{scene:"firmware",checkpoint:4})).status,422);
 const separate=(await srv.request("/api/workorders",{scene:"dual"})).data;assert.equal(separate.revision,0);assert.notEqual(separate.id,state.id);
});
