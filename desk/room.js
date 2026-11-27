const pack=JSON.parse(document.getElementById("pack").textContent);
const serverMode=document.querySelector('meta[name="desk-mode"]').content==="server";
const params=new URLSearchParams(location.search);
const namespace="edgeops-desk-v1-"+(serverMode?"service":"browser");
const root=document.getElementById("workspace");
let key=Object.hasOwn(pack.scenes,params.get("case"))?params.get("case"):"firmware", scene=pack.scenes[key], ticket;
const requestedTab=location.hash.slice(1);
let tab=["desk","audit","fit","replay"].includes(requestedTab)?requestedTab:(params.has("case")?"desk":"replay");
let checkpoint=pack.recording.steps.findIndex(x=>x.phase==="failed")+1;
if(tab==="replay"&&!params.has("case")){key="dual";scene=pack.scenes.dual;}
let working=false, preset="partial", selectedPlan="", draftBatch=null, noticeTimer, showCompare=false;
const $=id=>document.getElementById(id);
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const btn=(label,action,cls="primary")=>'<button type="button" class="'+cls+'" data-do="'+action+'">'+esc(label)+'</button>';
const pct=(seen,total)=>total?Math.round(1000*seen/total)/10:0;
const stamp=v=>new Intl.DateTimeFormat("zh-CN",{hour:"2-digit",minute:"2-digit",timeZone:"Asia/Shanghai",hourCycle:"h23"}).format(new Date(v));
function note(msg){$("notice").textContent=msg;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>$("notice").textContent="",4200);}
function id(){return crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,"0")).join("");}
const memory=new Map();
function localGet(k){try{return localStorage.getItem(k)??memory.get(k);}catch{return memory.get(k);}}
function localPut(k,v){memory.set(k,v);try{localStorage.setItem(k,v);}catch{note("此浏览器仅在当前标签页保留记录，可导出验收单。");}}
async function api(path,method="GET",body){
 const r=await fetch(path,{method,headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});
 const v=await r.json();if(!r.ok) throw new DeskError(v.error||"工单服务未响应",r.status);return v;
}
function storedId(){return localGet(namespace+"-active-"+key);}
async function loadTicket(fresh=false,point=null){
 const old=storedId();
 if(old&&!fresh){
   if(serverMode){
     try{return await api("/api/workorders/"+old);}catch(e){if(e.status!==404)throw e;}
   }else{
     const text=localGet(namespace+"-"+old);
     if(text){const s=JSON.parse(text);if(s.schema===1&&s.scene===key)return s;}
   }
 }
 const input=point===null?{scene:key}:{scene:key,checkpoint:point};
 const s=serverMode?await api("/api/workorders","POST",input):(point===null?newTicket(scene,id()):replayTo(scene,pack.recording,point,id()));
 localPut(namespace+"-active-"+key,s.id);if(!serverMode)localPut(namespace+"-"+s.id,JSON.stringify(s));return s;
}
async function choose(k,fresh=false,point=null){
 key=k;scene=pack.scenes[k];showCompare=false;preset="partial";selectedPlan="";draftBatch=null;ticket=await loadTicket(fresh,point);render();
}
async function act(action,body={}){
 const cmd={id:id(),revision:ticket.revision,action,body};
 if(serverMode){
   try{ticket=await api("/api/workorders/"+ticket.id+"/commands","POST",cmd);}
   catch(e){if(e.status===409){ticket=await api("/api/workorders/"+ticket.id);draftBatch=null;render();}throw e;}
 }else{
   const run=()=>{const raw=localGet(namespace+"-"+ticket.id),latest=raw?JSON.parse(raw):ticket;
     try{ticket=transition(latest,cmd,scene);}catch(e){ticket=latest;draftBatch=null;render();throw e;}
     localPut(namespace+"-"+ticket.id,JSON.stringify(ticket));};
   if(navigator.locks?.request)await navigator.locks.request(namespace+"-"+ticket.id,run);else run();
 }
 if(action!=="ask"){draftBatch=null;selectedPlan="";}
 render();
}
function caseQueue(){return Object.values(pack.scenes).map(s=>'<button class="ticket" data-scene="'+s.key+'" aria-pressed="'+(key===s.key)+'"><strong>'+esc(s.device)+' · '+esc(s.site)+'</strong><small>'+esc(s.focus)+'</small></button>').join("");}
function render(){
 if(location.protocol!=="file:"){
   const path=new URL(location.href);path.searchParams.set("case",key);path.hash=tab;
   if(path.href!==location.href)history.replaceState(null,"",path);
 }
 $("mode").textContent=serverMode?"本地 API · SQLite":"浏览器演练 · 合成数据";
 $("queue").innerHTML=caseQueue();
 document.querySelectorAll("[data-tab]").forEach(el=>el.setAttribute("aria-current",el.dataset.tab===tab?"page":"false"));
 root.innerHTML=tab==="replay"?replayView():tab==="fit"?roleView():tab==="audit"?auditView():deskView();
 if(tab==="desk"){drawChart();if($("preset"))renderFields();}
}
function replayView(){
 const record=pack.recording,c=pack.scenes[record.scene], s=replayTo(c,record,checkpoint,record.ticket);
 const current=checkpoint?record.steps[checkpoint-1]:null;
 const cards=record.attempts.map((a,i)=>{
   const e=a.windows.map(w=>w.metrics.exposure_ms).join("、");
   return '<article class="outcome '+(a.pass?'yes':'no')+'"><p class="over">第 '+(i+1)+' 次复测 / '+(a.pass?'两项恢复':'仅队列恢复')+'</p><div class="spread"><strong>'+a.business.seen+'<small> / '+a.business.total+'</small></strong><b>'+(a.pass?'可签收':'退回')+'</b></div><p>曝光 '+e+' ms · 验收要求低于 30 ms</p></article>';
 }).join("");
 return '<section class="hero replayhero"><p class="over">GZ-08 / 二层转角 / 现场验收回放</p><h2>同样检出 19/20，为什么第一次被退回？</h2><p class="sub">值班员同时发现拖影和掉帧。两次回执都超过 90% 的业务门槛，曝光读数决定工单能否签收。</p></section><div class="outcomes">'+cards+'</div><section class="card"><div class="spread"><div><p class="over">已验收工单 / '+record.steps.length+' 个事件</p><h3>接手任意一步，试你的判断</h3></div><span class="pill">'+esc(phases[s.phase])+'</span></div><div class="scrub"><label for="checkpoint">回放进度</label><input id="checkpoint" type="range" min="0" max="'+record.steps.length+'" value="'+checkpoint+'"><output>R'+checkpoint+' / '+record.steps.length+'</output></div><p><b>'+esc(current?.note||"现场提交报修")+'</b></p><p class="muteline">'+(s.attempts.length?'本次已登记 '+s.attempts.length+' 份回执。最近一次 '+s.attempts.at(-1).business.rate+'%，'+(s.attempts.at(-1).pass?'全部门槛通过。':'退回项为 '+s.attempts.at(-1).gates.filter(g=>!g.pass).map(g=>esc(g.title)).join("、")+"。"):'本次工单尚未登记现场复测。')+'</p><div class="buttons">'+btn("从这一步接手","fork")+btn("上一步","prev","quiet")+btn("下一步","next","quiet")+'</div></section><div class="card"><div class="spread"><div><h3>Agent 岗可以从问诊开始</h3><p class="sub">换一台刚升级固件的摄像头，问助手为什么只有一条有效采样。</p></div>'+btn("从头调查","fresh-firmware","secondary")+'</div></div>';
}
function hero(){
 const stage=({reported:0,waiting:0,diagnosed:1,draft:1,approved:2,failed:2,ready:3,closed:3})[ticket.phase];
 return '<section class="hero"><div class="headrow"><p class="over">'+esc(scene.device)+' / '+esc(scene.site)+'</p><span class="pill">'+esc(phases[ticket.phase])+'</span></div><h2>'+esc(scene.title)+'</h2><div class="sub">报修 '+esc(scene.at)+' · 当前证据时刻 '+esc(ticket.clock)+' · '+(ticket.evidence?'固件 '+esc(ticket.evidence.asset.firmware):'等待查询台账')+'</div><ol class="route">'+["调查与取证","方案与审批","复测与退回","人工签收"].map((x,i)=>'<li class="'+(i<=stage?"done":"")+'">'+x+'</li>').join("")+'</ol></section>';
}
function deskView(){
 return hero()+'<div class="grid"><div class="col"><section class="card" id="actioncard">'+actionPanel()+'</section>'+chatPanel()+'</div><div class="col">'+scoreCard()+evidenceCard()+'</div></div>';
}
function actionPanel(){
 const s=ticket,p=s.phase;
 if(p==="reported")return '<p class="over">现场报修</p><h3>'+esc(scene.question)+'</h3><p>值班员提交了两组人工标注和设备编号。开始调查，查看报修时刻能用的手册与采样。</p>'+btn("开始调查","investigate");
 if(p==="waiting")return '<p class="over">取证中 / '+esc(s.clock)+'</p><h3>刚升级，只有一条新读数</h3><p>'+esc(s.evidence.next_step)+'</p>'+btn("读取 "+scene.next_at+" 的新采样","collect");
 if(p==="diagnosed"||p==="draft"||p==="failed"&&selectedPlan==="revise"){
  if(p==="draft")return '<p class="over">人工审批</p><h3>'+esc(s.plan.label)+'</h3><p>'+esc(s.plan.task)+'</p><div class="verdict">签收约定 · 至少 '+s.minimum+' 次标注通行，检出率 ≥ '+s.target+'%，每条已定位线索都须复核。</div>'+btn("确认方案并进入复测","approve");
  return '<p class="over">现场处置方案</p><h3>'+esc(s.evidence.title)+'</h3><p>'+esc(s.evidence.supported_ids.join("、"))+'。请选定现场检修范围和业务验收门槛。</p><div class="formline"><label>检修方案<select id="plan">'+scene.plans.map(o=>'<option value="'+o.id+'">'+esc(o.label)+'</option>').join("")+'</select></label><label>最低检出率 %<input id="target" '+(s.approvals.length?'readonly':'')+' type="number" min="50" max="100" value="'+s.target+'"></label></div>'+btn("提交方案","propose");
 }
 if(p==="closed")return '<p class="over">本次工单已签收</p><h3>交付记录已经生成</h3><p>工单保留诊断来源、每次复测的通过与退回原因，以及人工审批顺序。</p><div class="buttons">'+btn("下载验收报告","markdown")+btn("下载完整 JSON","json","secondary")+btn("查看调查记录","audit","quiet")+'</div>';
 if(p==="ready")return '<p class="over">等待现场签收</p><h3>本次复测的全部门槛已通过</h3>'+verdict(s.attempts.at(-1))+btn("确认签收","sign");
 return '<p class="over">现场复测 / 第 '+(s.attempts.length+1)+' 次</p><h3>'+(p==="failed"?"有验收项未通过，工单已退回":"录入两个窗口的复测结果")+'</h3>'+(p==="failed"?verdict(s.attempts.at(-1)):"")+'<label>模拟现场回执 <select id="preset">'+Object.entries(scene.retests).map(([k,v])=>'<option value="'+k+'" '+(k===preset?'selected':'')+'>'+esc(v.label)+'</option>').join("")+'</select></label><div id="fields"></div><div class="buttons">'+btn("核验本次复测","retest")+btn(showCompare?"收起对照":"对比两组回执","compare","secondary")+(p==="failed"?btn("修订方案","revise","quiet"):"")+'</div>'+(showCompare?comparison():'');
}
function comparison(){
 const rows=compareReturns(ticket,scene),a=rows[0],b=rows[1];
 return '<section class="compare"><h4>同一验收口径下的两组回执</h4><p class="muteline">两组都用 '+ticket.target+'% 门槛和两条新采样。试算不会登记为现场复测。</p><div class="tablewrap"><table><thead><tr><th>验收项</th><th>'+esc(a.label)+'</th><th>'+esc(b.label)+'</th></tr></thead><tbody>'+a.gates.map((g,i)=>'<tr><th>'+esc(g.title)+'</th>'+[g,b.gates[i]].map(v=>'<td class="'+(v.pass?'ok':'bad')+'">'+(v.pass?'通过':'退回')+'</td>').join('')+'</tr>').join('')+'<tr><th>检出数</th>'+rows.map(r=>'<td>'+r.business.seen+'/'+r.business.total+'</td>').join('')+'</tr></tbody></table></div></section>';
}
function verdict(a){return '<div class="verdict '+(a.pass?"":"bad")+'"><strong>'+a.business.seen+'/'+a.business.total+' 次检出 · '+a.business.rate+'%</strong><ul class="gates">'+a.gates.map(g=>'<li><span class="'+(g.pass?"ok":"bad")+'">'+(g.pass?"✓ ":"× ")+esc(g.title)+'</span> <small>'+esc(g.detail)+'</small></li>').join("")+'</ul></div>';}
function renderFields(){
 draftBatch=draftBatch||presetBatch(ticket,scene,preset);
 const fields=Object.keys(draftBatch.windows[0].metrics);
 const table=(list)=>'<div class="tablewrap"><table><thead><tr><th>指标</th><th>窗口 A</th><th>窗口 B</th></tr></thead><tbody>'+list.map(([k,label])=>'<tr><th>'+esc(label)+'</th>'+draftBatch.windows.map((w,i)=>'<td><input aria-label="'+esc(label)+' '+(i?"B":"A")+'" class="measure" type="number" min="0" step="'+(k==="seen"||k==="total"?"1":"any")+'" data-w="'+i+'" data-f="'+k+'" value="'+esc(k==="seen"||k==="total"?w[k]:w.metrics[k])+'"></td>').join("")+'</tr>').join("")+'</tbody></table></div>';
 $("fields").innerHTML='<div class="formline">'+table([["seen","检出数"],["total","标注通行数"]])+'</div><details id="telemetryedit"><summary>修改设备读数与工况</summary><div class="formline">'+table(fields.map(k=>[k,pack.fields[k].join(" / ")]))+'</div></details>';
}
function chatPanel(){
 const last=ticket.turns.at(-1);
 return '<section class="card"><h3>追问这张工单</h3><div class="prompts">'+(ticket.attempts.length?["如果门槛改成100%呢？","为什么不能签收？","上次的方案呢？"]:["升级前呢？","还缺什么证据？","为什么不能签收？"]).map(q=>'<button class="prompt" data-q="'+q+'">'+q+'</button>').join("")+'</div><form class="query" id="query"><input id="asktext" maxlength="280" aria-label="工单问题" placeholder="输入关于证据或验收的问题"><button class="quiet">发送</button></form>'+(last?'<div class="answer"><span class="muteline">上次回答 · R'+esc(last.revision??"—")+' · '+esc(phases[last.phase]||"历史状态")+'</span><b>'+esc(last.question)+'</b>'+esc(last.answer)+'<div class="refs">'+esc(last.refs.join(" · "))+'</div></div>':'')+'</section>';
}
function scoreCard(){
 const base=tally(scene.baseline), a=ticket.attempts.at(-1), val=a?.business||base;
 const rows=[["报修",base.rate,"base"],...(a?[["复测",a.business.rate,""]]:[])];
 return '<section class="card"><p class="over">现场验收指标</p><h3>标注通行检出率</h3><div class="spread"><strong class="stat">'+val.rate+'%</strong><span class="pill">目标 ≥ '+ticket.target+'%</span></div>'+rows.map(([l,v,c])=>'<div class="barrow"><span>'+l+'</span><div class="track '+c+'"><i style="width:'+v+'%"></i></div><span class="right">'+v+'%</span></div>').join("")+'<p class="muteline">'+(a?"最近复测":"报修基线")+' · '+val.seen+' / '+val.total+' 次人工标注通行</p></section>';
}
function evidenceCard(){
 const e=ticket.evidence;
 if(!e)return '<section class="card"><p class="over">原始标注</p><h3>报修时的两组记录</h3>'+scene.baseline.map(w=>'<div class="spread proof"><code>'+esc(w.id)+'</code><strong>'+w.seen+'/'+w.total+' 次</strong></div>').join("")+'</section>';
 const checks=e.checks.filter(c=>e.supported_ids.length?e.supported_ids.includes(c.id):c.state==="need_samples");
 return '<section class="card"><p class="over">证据 / '+esc(e.asset.row_id)+'</p><h3>手册与时序读数</h3><canvas id="graph" class="graph" aria-label="最近采样和指标值，明细见下方表格"></canvas>'+
 checks.map(c=>'<details><summary>'+esc(c.id)+' · '+esc(c.title)+'</summary><blockquote>'+esc(c.quote)+'</blockquote>'+c.conditions.map(v=>'<div class="proof">'+esc(pack.fields[v.field][0])+' '+esc(v.op)+' '+v.value+' '+esc(pack.fields[v.field][1])+'</div>').join("")+'</details>').join("")+
 '<details><summary>原始事件与读数（'+e.events.length+'）</summary>'+e.events.map(w=>'<p class="proof"><b>'+esc(w.id)+' · '+stamp(w.at)+'</b><br>'+Object.entries(w.metrics).map(([k,v])=>esc(pack.fields[k][0])+' '+v+esc(pack.fields[k][1])).join(' / ')+'</p>').join("")+'</details></section>';
}
function drawChart(){
 const canvas=$("graph");if(!canvas)return;const e=ticket.evidence, field=key==="firmware"?"ir_duty_pct":"exposure_ms";
 const data=e.events.map(w=>[stamp(w.at),w.metrics[field]]).filter(row=>Number.isFinite(row[1]));
 const box=canvas.getBoundingClientRect(),w=Math.max(160,box.width),h=82,d=window.devicePixelRatio||1;canvas.width=w*d;canvas.height=h*d;
 const ctx=canvas.getContext("2d");if(!ctx)return;ctx.scale(d,d);ctx.fillStyle="#edf4ed";ctx.fillRect(0,0,w,h);ctx.font="12px system-ui";ctx.fillStyle="#254b49";ctx.fillText(pack.fields[field].join(" / "),8,15);
 const max=Math.max(1,...data.map(x=>x[1]))*1.2;
 const pts=data.map(([time,v],i)=>({x:data.length===1?w/2:24+i*(w-54)/(data.length-1),y:59-v/max*30,time,v}));
 ctx.lineWidth=2;ctx.strokeStyle="#237561";ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.stroke();
 pts.forEach(p=>{ctx.fillStyle="#185e4d";ctx.beginPath();ctx.arc(p.x,p.y,3,0,Math.PI*2);ctx.fill();ctx.fillText(String(p.v),p.x+4,p.y-5);ctx.fillText(p.time,Math.max(4,p.x-14),75);});
}
function auditView(){
 return hero()+'<div class="grid"><section class="card"><p class="over">事件记录 / REV '+ticket.revision+'</p><h3>从报修到验收</h3>'+(ticket.audit.length?'<ol class="timeline">'+ticket.audit.map(e=>'<li><strong>R'+e.rev+' · '+esc(e.note)+'</strong><div>'+esc(phases[e.from])+' → '+esc(phases[e.to])+'</div><div class="refs">'+esc(e.refs.join(" · "))+'</div></li>').join("")+'</ol>':'<p>开始调查后，每次工具查询、审批和复测都会留在这里。</p>')+'<div class="buttons">'+btn("导出 JSON","json","secondary")+btn("导出报告","markdown","quiet")+'</div></section><section class="card"><h3>Agent 工具轨迹</h3>'+ticket.turns.flatMap(t=>t.tools).map(o=>'<details><summary><code>'+esc(o.tool)+'</code></summary><p class="proof">参数 '+esc(JSON.stringify(o.args||{}))+'</p><div class="refs">'+esc((o.returned||[]).join(" · ")||"无返回记录")+'</div></details>').join("")+(ticket.turns.length?"":"<p class='sub'>完成调查后可展开调用参数和返回 ID。</p>")+'</section></div>';
}
function roleView(){
 return '<section class="card"><p class="over">面试演示</p><h2>同一张工单，检验两种能力</h2><div class="sourcegrid"><article><h3>Agent 应用开发</h3><p>让助手解释为何不能跨固件借用旧采样。补采后展开工具轨迹，对照台账、采样 ID 和手册章节。</p>'+btn("打开升级工单","show-firmware","secondary")+'</article><article><h3>FDE / 现场交付</h3><p>选择双故障工单，只修队列，提交 19/20 的回执。即使业务指标达标，未恢复的曝光仍会触发退回。</p>'+btn("打开双故障工单","show-dual","secondary")+'</article></div><h3>岗位职责依据</h3><p><a href="https://careers.larksuite.com/campus/position/7644766035905136901/detail" target="_blank" rel="noreferrer">字节跳动 · TikTok Agent 应用开发实习</a>　工具、知识系统与 Agent 评测。</p><p><a href="https://www.shixiseng.com/intern/inn_yvkzbl36eudk" target="_blank" rel="noreferrer">深圳力维智联 · 智能体开发实习</a>　设备、时序、知识与检修工作流。</p><p><a href="https://www.shixiseng.com/intern/inn_lw4y1hilrgh9" target="_blank" rel="noreferrer">安永 · AI FDE/FDR 实习（历史 JD）</a>　人工审核、接口联调、现场演示和用户验收。</p><p class="muteline">公开版使用合成样本、确定性流程和 Python 引擎导出的诊断快照。可选 Kimi 调用在本地服务端运行。检出率表示这张演练工单的标注计数。</p></section>';
}
function download(content,name,type){
 const url=URL.createObjectURL(new Blob([content],{type})),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
function markdown(r){
 const out=["# "+r.device+" 现场验收单","","工单 "+r.ticket+" · "+phases[r.phase]+" · "+r.source,"",
 "报修基线 "+r.baseline.seen+"/"+r.baseline.total+"，验收目标 ≥ "+r.target+"%，最少 "+r.minimum+" 次通行。",""];
 if(r.evidence)out.push("## 诊断证据","",r.evidence.firmware+" · "+r.evidence.sections.join("、")+" · "+r.evidence.events.join("、"),"");
 r.attempts.forEach((a,i)=>{out.push("## 第 "+(i+1)+" 次复测","",a.pass?"通过":"退回",...a.gates.map(g=>"- "+(g.pass?"通过":"未通过")+"　"+g.title+"　"+g.detail),"事件　"+a.windows.map(w=>w.id+" "+w.at).join(" / "),"");});
 out.push("## 审计记录","",...r.audit.map(e=>"- R"+e.rev+"　"+e.note+"　"+e.refs.join("、")));return out.join("\n");
}
async function handle(el){
 if(el.dataset.tab){tab=el.dataset.tab;render();return;}
 if(el.dataset.scene){tab="desk";await choose(el.dataset.scene);return;}
 if(el.dataset.q){await act("ask",{text:el.dataset.q});return;}
 if(el.id==="new"){tab="desk";await choose(key,true);return;}
 const action=el.dataset.do;if(!action)return;
 if(action==="prev"||action==="next"){
   checkpoint=Math.max(0,Math.min(pack.recording.steps.length,checkpoint+(action==="prev"?-1:1)));render();return;
 }
 if(action==="fork"){tab="desk";await choose("dual",true,checkpoint);note("已创建独立演练工单。");return;}
 if(action==="fresh-firmware"){tab="desk";await choose("firmware",true);return;}
 if(action==="compare"){showCompare=!showCompare;render();return;}
 if(action.startsWith("show-")){tab="desk";await choose(action.slice(5));return;}
 if(action==="audit"){tab="audit";render();return;}
 if(action==="json"||action==="markdown"){const r=receipt(ticket,scene);download(action==="json"?JSON.stringify(r,null,2):markdown(r),ticket.device+"-"+ticket.id.slice(0,8)+(action==="json"?".json":".md"),action==="json"?"application/json":"text/markdown;charset=utf-8");return;}
 if(action==="revise"){selectedPlan="revise";render();return;}
 if(action==="propose"){await act(action,{plan:$("plan").value,target:Number($("target").value)});return;}
 if(action==="approve"||action==="sign"){await act(action,{confirm:true});return;}
 if(action==="retest"){await act(action,draftBatch);return;}
 await act(action);
}
async function run(fn){if(working)return;working=true;try{await fn();}catch(e){note(e.message||String(e));}finally{working=false;}}
document.addEventListener("click",e=>{const el=e.target.closest("button");if(el&&!el.closest("form"))run(()=>handle(el));});
document.addEventListener("submit",e=>{if(e.target.id==="query"){e.preventDefault();const q=$("asktext").value.trim();if(q)run(()=>act("ask",{text:q}));}});
document.addEventListener("change",e=>{if(e.target.id==="checkpoint"){checkpoint=Number(e.target.value);render();return;}if(e.target.id==="preset"){preset=e.target.value;draftBatch=presetBatch(ticket,scene,preset);renderFields();}});
document.addEventListener("input",e=>{const el=e.target;if(!el.classList.contains("measure"))return;const w=draftBatch.windows[Number(el.dataset.w)],k=el.dataset.f;
 if(k==="seen"||k==="total")w[k]=el.value===""?null:Number(el.value);else if(el.value==="")delete w.metrics[k];else w.metrics[k]=Number(el.value);});
window.addEventListener("storage",e=>{if(!working&&ticket&&!serverMode&&e.key===namespace+"-"+ticket.id&&e.newValue){ticket=JSON.parse(e.newValue);draftBatch=null;render();}});
run(()=>choose(key));
