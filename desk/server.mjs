/* Run with Node 22.13+ and Python 3.11+: node desk/server.mjs */
import {createServer} from "node:http";
import {DatabaseSync} from "node:sqlite";
import {randomUUID} from "node:crypto";
import {readFileSync, mkdirSync} from "node:fs";
import {resolve, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {execFile, execFileSync} from "node:child_process";
import {promisify} from "node:util";
import {DeskError, newTicket, transition, receipt, replayTo} from "./workflow.mjs";

const root=fileURLToPath(new URL("../",import.meta.url));
const python=process.env.EDGEOPS_PYTHON || (process.platform==="win32"?"python":"python3");
const py=promisify(execFile), kimi=process.argv.includes("--kimi");
const pack=JSON.parse(execFileSync(python,["-c","import json; from edgeops.room_build import evidence_pack; print(json.dumps(evidence_pack()))"],{cwd:root,encoding:"utf8"}));
const html=readFileSync(resolve(root,"incident-room.html"),"utf8").replace('name="desk-mode" content="portable"','name="desk-mode" content="server"');
const file=resolve(process.env.EDGEOPS_DB || resolve(root,"local-data/desk.sqlite"));
mkdirSync(dirname(file),{recursive:true});const db=new DatabaseSync(file);
db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS workorders(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL)");
const find=db.prepare("SELECT state FROM workorders WHERE id=?"),insert=db.prepare("INSERT INTO workorders VALUES(?,?,?)");
const replace=db.prepare("UPDATE workorders SET revision=?,state=? WHERE id=? AND revision=?");
function get(id){const row=find.get(id);if(!row)throw new DeskError("工单不存在。",404);return JSON.parse(row.state);}
async function body(req){
 if(!(req.headers["content-type"]||"").startsWith("application/json"))throw new DeskError("需要 JSON 请求。",415);
 let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>12000)throw new DeskError("请求过大。",413);chunks.push(chunk);}
 try{const item=JSON.parse(Buffer.concat(chunks).toString("utf8"));if(!item||Array.isArray(item)||typeof item!=="object")throw Error();return item;}catch{throw new DeskError("请求不是有效的 JSON 对象。",400);}
}
const queues=new Map();
function serial(id,fn){
 const prior=queues.get(id)||Promise.resolve();const task=prior.catch(()=>{}).then(fn);
 queues.set(id,task);task.finally(()=>{if(queues.get(id)===task)queues.delete(id);}).catch(()=>{});return task;
}
async function command(id,cmd){
 const curr=get(id),scene=pack.scenes[curr.scene];
 let next=transition(curr,cmd,scene);
 if(next===curr)return curr;
 if(kimi && ["investigate","collect"].includes(cmd.action)){
   const at=scene.snapshots[next.clock].at;
   const result=await py(python,["-m","edgeops","diagnose",curr.device,"--at",at,"--question",scene.question,"--provider","kimi"],
     {cwd:root,encoding:"utf8",timeout:120000,maxBuffer:512000}).catch(()=>{throw new DeskError("Kimi 未完成调查，请核对本地服务配置后用相同请求重试。",502);});
   const evidence=JSON.parse(result.stdout);
   if(!evidence.asset||evidence.status==="incomplete")throw new DeskError("模型未取齐证据，本次操作未登记。",502);
   next=transition(curr,cmd,scene,evidence);
 }
 if(kimi && cmd.action==="ask"){
   const call=py(python,["-m","edgeops.desk_route"],{cwd:root,encoding:"utf8",timeout:60000,maxBuffer:16000});
   call.child.stdin.end(JSON.stringify({device:curr.device,phase:curr.phase,question:cmd.body.text,
     previous:curr.turns.slice(-3).map(t=>({question:t.question,answer:t.answer})),target:curr.target}));
   const {stdout}=await call.catch(()=>{throw new DeskError("模型未返回受支持的只读工具，本次追问未登记。",502);});
   next=transition(curr,cmd,scene,JSON.parse(stdout));
 }
 const changed=replace.run(next.revision,JSON.stringify(next),id,curr.revision);
 if(!changed.changes){
   const latest=get(id);if(latest.requests.some(r=>r.id===cmd.id))return transition(latest,cmd,scene);
   throw new DeskError("工单已更新，请刷新。",409);
 }
 return next;
}
const server=createServer(async(req,res)=>{
 const send=(code,data,type="application/json; charset=utf-8")=>{res.writeHead(code,{"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(typeof data==="string"?data:JSON.stringify(data));};
 try{
   const path=new URL(req.url,"http://localhost").pathname;
   if(req.method==="GET"&&path==="/")return send(200,html,"text/html; charset=utf-8");
   if(req.method==="GET"&&path==="/api/health")return send(200,{storage:"sqlite",provider:kimi?"kimi":"local"});
   if(req.method==="POST"&&path==="/api/workorders"){
     const input=await body(req);
     if(typeof input.scene!=="string"||!Object.hasOwn(pack.scenes,input.scene))throw new DeskError("没有这类工单。");
     const scene=pack.scenes[input.scene], id=randomUUID();
     const t=Object.hasOwn(input,"checkpoint")?replayTo(scene,pack.recording,input.checkpoint,id):newTicket(scene,id);
     insert.run(t.id,t.revision,JSON.stringify(t));return send(201,t);
   }
   const m=path.match(/^\/api\/workorders\/([a-z0-9-]{36})(?:\/(commands|receipt))?$/);
   if(!m)throw new DeskError("找不到接口。",404);
   if(req.method==="GET"&&!m[2])return send(200,get(m[1]));
   if(req.method==="GET"&&m[2]==="receipt"){const t=get(m[1]);return send(200,receipt(t,pack.scenes[t.scene]));}
   if(req.method==="POST"&&m[2]==="commands"){const cmd=await body(req);return send(200,await serial(m[1],()=>command(m[1],cmd)));}
   throw new DeskError("请求方法不匹配。",405);
 }catch(e){send(e.status||500,{error:e instanceof DeskError?e.message:"工单服务发生错误。"});}
});
server.listen(Number(process.env.EDGEOPS_PORT??8766),"127.0.0.1",()=>console.log("http://127.0.0.1:"+server.address().port));
process.on("SIGTERM",()=>server.close(()=>{db.close();process.exit(0);}));
