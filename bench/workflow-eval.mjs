/* Recompute an independently labelled set of ticket acceptance challenges. */
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {newTicket,transition,presetBatch,DeskError} from "../desk/workflow.mjs";

const html=readFileSync(new URL("../incident-room.html",import.meta.url),"utf8");
export const scenes=JSON.parse(html.match(/<script id="pack" type="application\/json">(.*?)<\/script>/s)[1]).scenes;
export function step(state,scene,action,body={},id="cmd-"+(state.revision+1)){
  return transition(state,{id,revision:state.revision,action,body},scene);
}
export function approved(key,target=90){
 const scene=scenes[key];let s=newTicket(scene,"bench-"+key);
 s=step(s,scene,"investigate");if(s.phase==="waiting")s=step(s,scene,"collect");
 s=step(s,scene,"propose",{plan:scene.plans[0].id,target});return step(s,scene,"approve",{confirm:true});
}
// Expected outcomes and failed gate IDs are labels; the engine never reads them.
const cases=[
 ["W01","firmware","灯板恢复，20 次仅检出 16 次","partial","failed",["recall"]],
 ["W02","dual","检出率 95%，仍有长曝光","partial","failed",["CL1-3.1"]],
 ["W03","dual","两类故障均恢复","recovered","ready",[]],
 ["W04","firmware","恰好达到 90%","recovered","ready",[],b=>{b.windows[1].seen=9;}],
 ["W05","firmware","100% 检出但只有 10 个标签","recovered","failed",["volume"],b=>{for(const w of b.windows)w.seen=w.total=5;}],
 ["W06","firmware","改在更亮的工况复测","recovered","failed",["conditions"],b=>{b.windows[1].metrics.lux=9;}],
 ["W07","firmware","两窗恰好相隔 300 秒","recovered","ready",[],b=>{b.windows[1].at=new Date(Date.parse(b.windows[0].at)+300000).toISOString();}],
 ["W08","firmware","相邻间隔超过一秒","recovered","failed",["cadence"],b=>{b.windows[1].at=new Date(Date.parse(b.windows[0].at)+301000).toISOString();}],
 ["W09","dual","检测帧率恢复，但仍丢弃 25%","recovered","failed",["EDGE-5.3"],b=>{b.windows[0].metrics.dropped_pct=25;}],
 ["W10","dual","缺失曝光数据","recovered","failed",["CL1-3.1"],b=>{delete b.windows[1].metrics.exposure_ms;}],
 ["W11","dual","采集本身掉到 2 fps","recovered","failed",["capture"],b=>{b.windows[1].metrics.capture_fps=2;}],
 ["W12","firmware","复用同一采样 ID","recovered","rejected",[],b=>{b.windows[1].id=b.windows[0].id;}],
 ["W13","firmware","固件与审批时不同","recovered","rejected",[],b=>{b.firmware="1.9.1";}],
 ["W14","dual","另一台设备的回执","recovered","rejected",[],b=>{b.device="GZ-07";}],
 ["W15","firmware","窗口时间倒序","recovered","rejected",[],b=>{b.windows[1].at=b.windows[0].at;}],
 ["W16","firmware","检出数超过标注通行数","recovered","rejected",[],b=>{b.windows[0].seen=11;}]
];
export function evaluate(){
 const records=cases.map(([id,key,description,preset,expected,expectedGates,edit])=>{
   const scene=scenes[key],s=approved(key),batch=presetBatch(s,scene,preset);if(edit)edit(batch);
   let actual,failed=[],reason=null;
   try{const next=step(s,scene,"retest",batch);actual=next.phase;failed=next.attempts.at(-1).gates.filter(g=>!g.pass).map(g=>g.key);}
   catch(e){if(!(e instanceof DeskError))throw e;actual="rejected";reason=e.message;}
   const match=actual===expected&&JSON.stringify([...failed].sort())===JSON.stringify([...expectedGates].sort());
   return {id,device:scene.device,description,expected,actual,expectedGates,failed,reason,match};
 });
 return {dataset:"固定合成工单复测挑战",mode:"deterministic",total:records.length,matched:records.filter(r=>r.match).length,
    false_ready:records.filter(r=>r.actual==="ready"&&r.expected!=="ready").length, records};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const r=evaluate();console.log(JSON.stringify(r,null,2));if(r.matched!==r.total)process.exitCode=1;
}
