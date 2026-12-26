import {api, projectPath, t, esc, title, btn, link, hashLink, errorBox, empty, field, input, select, val, num, humanBytes, localTime, modal, toast, external} from './live-base.js';

import {openHistory} from './live-history.js';
import {renderNode} from './live-workbench.js';
import {pageIcon} from './live-navigation.js';
import {projectPhoto} from './live-project-covers.js';
import {deviceOptions,preferredDevice,preferenceLabel} from './live-project.js';

const terminalNames={
  COMPLETED:['已完成','Completed'],FAILED:['失败','Failed'],CANCELLED:['已取消','Cancelled'],TIMEOUT:['已超时','Timed out'],
  OUT_OF_MEMORY:['内存不足','Out of memory'],NODE_FAIL:['节点故障','Node failure'],PREEMPTED:['已被抢占','Preempted'],
  BOOT_FAIL:['节点启动失败','Node boot failed'],DEADLINE:['超过截止时间','Deadline missed'],REVOKED:['已撤销','Revoked'],
  SPECIAL_EXIT:['特殊退出','Special exit'],STOPPED:['已停止','Stopped'],REJECTED:['已拒绝','Rejected']
};
const statusNames={...terminalNames,
  PENDING:['排队中','Queued'],CONFIGURING:['准备中','Preparing'],RUNNING:['运行中','Running'],COMPLETING:['正在结束','Finishing'],
  STOPPING:['正在停止','Stopping'],UNKNOWN:['状态未知','Unknown'],SUBMITTING:['正在提交','Submitting'],SUBMITTED:['已提交','Submitted']
};
const terminalState=state=>Object.hasOwn(terminalNames,String(state??'').toUpperCase());
const stateText=v=>{const pair=statusNames[String(v??'').toUpperCase()];return pair?t(...pair):v||'—'};
const sourceLabels={
  workload_state_unavailable:['任务状态暂时无法确认','Workload state unavailable'],ambiguous_workload:['调度编号归属不明确，无法确定实测用量','Ambiguous scheduler ID; measured usage unavailable'],
  nvidia_smi_unavailable:['无法读取 NVIDIA 驱动采样','NVIDIA driver readings unavailable'],gpu_process_sample_unavailable:['GPU 进程采样不可用','GPU process sampling unavailable'],
  gpu_inventory_unavailable:['无法读取 GPU 设备列表','GPU inventory unavailable'],gpu_processes_unavailable:['GPU 进程采样不可用','GPU process sampling unavailable'],
  local_cgroup_unavailable:['此节点无法读取任务的 cgroup','Workload cgroup unavailable on this node'],ambiguous_cgroup:['存在多个候选 cgroup','Ambiguous workload cgroup'],
  memory_sample_unavailable:['内存采样不可用','Memory sample unavailable'],awaiting_second_sample:['等待第二次 CPU 采样','Waiting for second CPU sample'],
  cpu_sample_unavailable:['CPU 采样不可用','CPU sample unavailable'],awaiting_allocation:['等待资源分配','Waiting for allocation'],
  dcgm_sample_unavailable:['DCGM 采样不可用或已过期','DCGM sample unavailable or stale'],jupyter_status_unavailable:['Jupyter 会话状态不可用','Jupyter session status unavailable']
};
const metricMessage=msg=>sourceLabels[msg]?t(...sourceLabels[msg]):msg;
const value=(v,suffix='')=>v==null?'—':esc(v)+suffix;
const fact=(k,v)=>'<div><dt>'+esc(k)+'</dt><dd>'+v+'</dd></div>';
const statePill=v=>'<span class="live-pill '+(String(v).toUpperCase()==='RUNNING'?'good':'')+'">'+esc(stateText(v))+'</span>';
const safeLoad=async (url,signal)=>api(url,{signal});

const numberOfCores=n=>n==null?'—':Number(n).toFixed(2)+' '+t('核','cores');
const deviceLabel=g=>g?.index==null?t('编号未知','Index unknown'):'GPU '+String(g.index).padStart(2,'0');
const brief=(text,cls='')=>'<span class="usage-tag '+cls+'">'+esc(text)+'</span>';
const noSample=()=>t('暂无采样','No reading');
const clockFormat=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});
function sampleTime(stamp,compact=false){
  if(!Number.isFinite(stamp))return '—';
  const date=new Date(stamp*1000);
  if(Number.isNaN(date.valueOf()))return '—';
  const full=localTime(stamp);
  return '<time datetime="'+date.toISOString()+'" title="'+esc(full)+'">'+esc(compact?clockFormat.format(date):full)+'</time>';
}
function deviceSampleTimes(g){
  const fields=[
    ['memory_used_bytes',t('已用显存','Used VRAM')],['memory_total_bytes',t('总显存','Total VRAM')],
    ['utilization_pct',t('利用率','Utilization')],['temperature_c',t('温度','Temperature')],['power_w',t('功耗','Power')]
  ];
  const groups=new Map();
  function add(label,stamp,source){
    const key=String(stamp)+'/'+source;
    if(!groups.has(key))groups.set(key,{stamp,source,labels:[]});
    groups.get(key).labels.push(label);
  }
  for(const [field,label] of fields){
    if(g[field]!=null)add(label,g.sample_timestamps?.[field],g.sample_sources?.[field]);
  }
  if(g.process_sample_available===true)add(t('计算进程','Compute processes'),g.processes_sampled_at,'nvidia-smi');
  if(!groups.size)return '';
  const items=[...groups.values()].map(({stamp,source,labels})=>{
    const origin=source==='dcgm'?'DCGM':source==='nvidia-smi'?'nvidia-smi':'';
    const observed=Number.isFinite(stamp)?sampleTime(stamp):t('采样时间未知','Sample time unknown');
    return '<li><div class="usage-identity"><strong>'+esc(labels.join(t('、',', ')))+'</strong><small>'+observed+
      (origin?' · '+origin:'')+'</small></div></li>';
  }).join('');
  return '<h4>'+t('指标采样时间','Metric sample times')+'</h4><ul class="usage-list" data-monitor-key="metric-times">'+items+'</ul>';
}
function cpuInterval(w){
  const interval=w.cpu_interval;
  if(w.cpu_cores==null||!interval||!Number.isFinite(interval.start)||!Number.isFinite(interval.end)||
     !Number.isFinite(interval.duration_seconds))return '';
  return '<small>'+t('平均时段','Averaging interval')+' '+sampleTime(interval.start,true)+' – '+sampleTime(interval.end,true)+
    ' ('+interval.duration_seconds.toFixed(2)+' '+t('秒','s')+')</small>';
}
const pending=w=>['PENDING','SUBMITTING'].includes(String(w.state).toUpperCase());
const workName=(p,user,tab='resources')=>{
  const label=esc(p.project_name||p.project_id||t('未归属项目','Unattributed project'));
  return p.project_id&&p.owner===user.id?'<a href="'+esc(hashLink('project',{id:p.project_id,tab}))+'">'+label+'</a>':label;
};
function sampledMemory(processes){
  const observed=processes.filter(p=>p.memory_bytes!=null);
  if(!observed.length)return noSample();
  const total=observed.reduce((sum,p)=>sum+Number(p.memory_bytes),0);
  return (observed.length<processes.length?'≥ ':'')+humanBytes(total);
}
function buildUsage(sample){
  const devices=sample.gpus??[],workloads=sample.workloads??[];
  const byUUID=new Map(devices.map(g=>[g.uuid,g]));
  const processes=devices.flatMap(g=>(g.processes??[]).map(p=>({...p,uuid:g.uuid})));
  const workloadGroups=new Map();
  for(const w of workloads){
    if(!workloadGroups.has(w.project_id))workloadGroups.set(w.project_id,[]);
    workloadGroups.get(w.project_id).push(w);
  }
  return {devices,workloads,byUUID,processes,workloadGroups,
    partial:!devices.length||devices.some(g=>g.process_sample_available!==true),
    missingReceipts:workloads.filter(w=>w.gpus>0&&!pending(w)&&w.allocated_gpu_uuids==null)};
}
function deviceNames(uuids,usage){
  return [...new Set(uuids)].map(uuid=>{
    const g=usage.byUUID.get(uuid);
    return g?.index!=null?'<span title="'+esc(uuid)+'">'+esc(deviceLabel(g))+'</span>':
      '<span class="usage-uuid">'+esc(t('编号未知','Index unknown'))+' · '+esc(uuid)+'</span>';
  }).join('、');
}
function relatedProjects(device,usage){
  const groups=new Map();
  function group(record){
    if(!groups.has(record.project_id))groups.set(record.project_id,{record,requested:false,allocated:false,procs:[]});
    return groups.get(record.project_id);
  }
  for(const w of usage.workloads){
    if(w.requested_gpu_uuid===device.uuid)group(w).requested=true;
    if((w.allocated_gpu_uuids??[]).includes(device.uuid))group(w).allocated=true;
  }
  for(const p of device.processes??[])if(p.project_id)group(p).procs.push(p);
  return [...groups.values()].sort((a,b)=>Number(!!b.procs.length)-Number(!!a.procs.length)||
    Number(b.allocated)-Number(a.allocated)||String(a.record.project_name).localeCompare(String(b.record.project_name)));
}
function gaugeState(g,groups,missingReceipt){
  if((g.processes??[]).length)return brief(t('实测占用','In use'),'observed');
  if(groups.some(x=>x.allocated))return brief(t('已分配','Allocated'),'allocated');
  if(g.process_sample_available!==true)return brief(t('进程采样未知','Process sample unavailable'),'caution');
  if(missingReceipt)return brief(t('分配情况未知','Allocation unknown'),'caution');
  if(g.utilization_pct===0&&g.memory_used_bytes===0)return brief(t('计算空闲','Compute idle'));
  return brief(t('未观测到计算进程','No observed compute processes'));
}
const reading=v=>Number.isFinite(v)&&v>=0?v:null;
function deviceRing(kind,label,amount){
  const valid=reading(amount)!==null&&amount<=100;
  const text=!valid?'—':amount>0&&amount<.1?'&lt;0.1':amount>99.9&&amount<100?'&gt;99.9':String(Math.round(amount*10)/10);
  return '<div class="device-ring '+kind+(valid?'':' unavailable')+'"><svg aria-hidden="true" viewBox="0 0 100 100">'+
    '<circle cx="50" cy="50" r="45"/>'+(valid?'<circle cx="50" cy="50" r="45" pathLength="100" stroke-dasharray="'+amount+' 100"/>':'')+
    '</svg><span>'+label+'</span><strong>'+text+(valid?'<small>%</small>':'')+'</strong></div>';
}
// A sparkline represents only consecutive, time-stamped samples from this
// page. Temperature and power have no device-specific limits in /compute.
function trend(history,g,key,current,unit){
  const stamp=g.sample_timestamps?.[key];
  if(!history)return '';
  if(current===null||!Number.isFinite(stamp)){history.delete(key);return ''}
  let points=history.get(key)??[];
  const previous=points.at(-1);
  if(previous&&(stamp<previous.stamp||stamp-previous.stamp>45))points=[];
  if(previous?.stamp===stamp)points.pop();
  points.push({stamp,v:current});
  if(points.length>16)points.shift();
  history.set(key,points);
  if(points.length<2)return '';
  const values=points.map(p=>p.v),low=Math.min(...values),high=Math.max(...values);
  const span=stamp-points[0].stamp,range=Math.max(high-low,key==='temperature_c'?4:10);
  const xy=points.map(p=>[2+52*(p.stamp-points[0].stamp)/span,13-20*(p.v-(low+high)/2)/range].map(v=>v.toFixed(1)));
  const hint=t('本页最近采样','Recent samples on this page')+' · '+points.length+' · '+low+'–'+high+' '+unit;
  return '<svg class="device-trend" viewBox="0 0 58 26" role="img" aria-label="'+esc(hint)+'"><title>'+esc(hint)+'</title>'+
    '<polyline points="'+xy.join(' ')+'"/><circle cx="54" cy="'+xy.at(-1)[1]+'" r="2.5"/></svg>';
}
function deviceTelemetry(g,history){
  const total=reading(g.memory_total_bytes)||null,used=reading(g.memory_used_bytes);
  const memory=total!==null&&used!==null?100*used/total:null;
  const capacity=memory===null?'':' title="'+used+' B '+t('共 ','of ')+total+' B"';
  const metric=(key,name,unit,path)=>{
    const amount=reading(g[key]);
    return '<div class="device-stat '+key+'"><dt><svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+path+'"/></svg>'+name+'</dt>'+
      '<dd>'+(amount===null?'—':Number(amount.toFixed(2))+' <small>'+unit+'</small>')+trend(history,g,key,amount,unit)+'</dd></div>';
  };
  return '<div class="device-telemetry"><div class="device-rings">'+deviceRing('device-load',t('利用率','GPU load'),g.utilization_pct)+
    deviceRing('device-memory',t('显存占用','VRAM'),memory)+'</div>'+
    '<div class="device-capacity"'+capacity+'><span>'+t('已用显存','VRAM used')+'</span><strong>'+humanBytes(used)+' <small>'+t('共 ','of ')+humanBytes(total)+'</small></strong></div>'+
    '<dl class="device-stats">'+metric('temperature_c',t('温度','Temperature'),'°C','M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0z M12 9v8m6-11h3m-3 4h2')+
      metric('power_w',t('功耗','Power'),'W','M13 2 4 14h7l-1 8 10-13h-8z')+'</dl></div>';
}
function deviceCard(g,user,usage,selected,history){
  const groups=relatedProjects(g,usage),processes=g.processes??[],externalProcs=processes.filter(p=>!p.project_id);
  const missingReceipt=usage.missingReceipts.some(w=>!w.requested_gpu_uuid||w.requested_gpu_uuid===g.uuid);
  const rows=groups.map(({record,requested,allocated,procs})=>
    '<li data-device-project="'+esc(record.project_id)+'"><div class="usage-identity"><strong>'+workName(record,user)+'</strong><small>'+esc(record.owner??'')+'</small></div><div class="usage-states">'+
    (requested?brief(t('已申请','Requested')):'')+(allocated?brief(t('已分配','Allocated'),'allocated'):'')+
    (procs.length?brief(t('实测使用','Observed')+' · '+t('显存','VRAM')+' '+sampledMemory(procs),'observed'):'')+'</div></li>').join('');
  const externalRow=externalProcs.length?'<li data-external-processes><div class="usage-identity"><strong>'+t('外部或未归属进程','External or unattributed processes')+'</strong><small>'+externalProcs.length+' '+t('个计算进程',externalProcs.length===1?'compute process':'compute processes')+'</small></div>'+brief(t('显存','VRAM')+' '+sampledMemory(externalProcs),'caution')+'</li>':'';
  const missingNote=(g.process_sample_available!==true?t('进程采样不可用，项目实际用卡情况未知。','Process sampling unavailable. Actual project use is unknown.'):'')+
    (missingReceipt?' '+t('有任务正在等待分配回执。','Some workloads are awaiting their allocation receipt.'):'');
  return '<article class="live-card gpu-card" data-device="'+esc(g.uuid)+'"><header class="device-heading"><h3>'+pageIcon('resources')+esc(deviceLabel(g))+'</h3>'+
    gaugeState(g,groups,missingReceipt)+'</header><p class="device-model">'+esc(g.name??'GPU')+'</p>'+deviceTelemetry(g,history)+
    '<div class="device-ownership"><h4>'+t('使用项目与账号','Projects and accounts')+'</h4>'+(rows||externalRow?'<ul class="usage-list">'+rows+externalRow+'</ul>':missingNote?'':'<p class="usage-note">'+t('暂无关联项目','No associated projects')+'</p>')+
    (missingNote.trim()?'<p class="usage-note sample-warning">'+esc(missingNote.trim())+'</p>':'')+'</div>'+
    '<footer class="device-actions">'+(g.uuid?'<button type="button" data-action="gpu-history" data-id="'+esc(g.uuid)+'">'+pageIcon('ops')+t('历史趋势','History')+'</button>':'')+
    '<details class="live-details device-detail" data-monitor-key="processes"'+(g.uuid===selected?' open':'')+'><summary>'+t('设备与进程明细','Device & processes')+'</summary><p class="mono">'+esc(g.uuid??'—')+'</p>'+
    deviceSampleTimes(g)+
    (processes.length?'<ul class="process-list">'+processes.map(p=>'<li data-process="'+esc(p.pid)+'"><strong>PID '+value(p.pid)+'</strong><span>'+esc(p.project_name||t('外部或未归属进程','External or unattributed process'))+'</span><b>'+humanBytes(p.memory_bytes)+'</b>'+
      (g.process_sample_available!==true&&Number.isFinite(p.sampled_at)?'<small>'+sampleTime(p.sampled_at,true)+'</small>':'')+'</li>').join('')+'</ul>':'<p class="usage-note">'+(g.process_sample_available===true?t('没有采样到计算进程。','No compute processes in this sample.'):noSample())+'</p>')+'</details></footer></article>';
}
export function gpuCards(snapshot,user,selectedGpu='',usage=buildUsage(snapshot),history){
  if(history){
    for(const id of history.keys())if(!usage.byUUID.has(id))history.delete(id);
    for(const g of usage.devices)if(g.uuid&&!history.has(g.uuid))history.set(g.uuid,new Map());
  }
  if(!usage.devices.length)return empty(t('当前没有可显示的 GPU 采样。','No GPU readings are available.'));
  return '<div class="live-gpus" data-monitor-key="devices">'+usage.devices.map(g=>deviceCard(g,user,usage,selectedGpu,history?.get(g.uuid))).join('')+'</div>';
}
function resourceLines(workloads,procs,usage){
  const gpuJobs=workloads.filter(w=>w.gpus>0);
  const requested=deviceNames(gpuJobs.map(w=>w.requested_gpu_uuid).filter(Boolean),usage);
  const auto=gpuJobs.filter(w=>!w.requested_gpu_uuid).reduce((n,w)=>n+Number(w.gpus),0);
  const allocation=deviceNames(workloads.flatMap(w=>w.allocated_gpu_uuids??[]),usage);
  const waiting=gpuJobs.some(w=>!pending(w)&&w.allocated_gpu_uuids==null);
  const mismatch=gpuJobs.some(w=>w.requested_gpu_uuid&&w.allocated_gpu_uuids?.length&&!w.allocated_gpu_uuids.includes(w.requested_gpu_uuid));
  const queue=gpuJobs.some(w=>pending(w)&&!(w.allocated_gpu_uuids??[]).length);
  const observed=deviceNames([...procs.map(p=>p.uuid),...workloads.flatMap(w=>w.gpu_uuids??[])],usage);
  const request=[requested,auto?esc(t('自动分配','Automatic'))+' × '+auto:''].filter(Boolean).join(' · ')||t('仅 CPU','CPU only');
  const assigned=[allocation,mismatch?t('回执与指定 GPU 不符','Receipt differs from requested GPU'):'',waiting?t('等待分配回执','Awaiting allocation receipt'):'',queue?t('排队等待分配','Queued for allocation'):''].filter(Boolean).join(' · ')||(gpuJobs.length?t('无已登记分配','No registered allocation'):t('未申请 GPU','No GPU requested'));
  const measuring=[observed,procs.length?t('显存','VRAM')+' '+sampledMemory(procs):'',usage.partial?t('进程采样不完整','Incomplete process sampling'):''].filter(Boolean).join(' · ')||t('未观测到 GPU 进程','No observed GPU processes');
  const line=(label,v,cls)=>'<div class="'+cls+'"><dt>'+label+'</dt><dd>'+v+'</dd></div>';
  return '<dl class="usage-lines">'+line(t('已申请','Requested'),request,'')+line(t('已分配','Allocated'),assigned,'allocation')+line(t('实测使用','Observed'),measuring,'observation')+'</dl>';
}
// Report usage against the requested amount, never against an invented node limit.
function usageMeter(key,label,used,limit,dial=false){
  const cpu=key==='cpu',known=Number.isFinite(used)&&used>=0,valid=Number.isFinite(limit)&&limit>0;
  const ratio=known&&valid?100*used/limit:null,format=cpu?numberOfCores:humanBytes;
  const fill=Math.min(100,ratio??0),percent=Math.round(ratio*10)/10+'%';
  const hint=ratio===null?noSample():t('占申请量 '+percent,percent+' of request');
  const path=dial?'M6 53a44 44 0 0 1 88 0':'M50 8a42 42 0 1 1 0 84a42 42 0 1 1 0-84';
  const chart='<svg viewBox="0 0 100 '+(dial?65:100)+'" role="img" aria-label="'+label+' · '+hint+'"><path d="'+path+'"/>'+
    (ratio===null?'':'<path d="'+path+'" pathLength="100" stroke-dasharray="'+fill+' 100"/>')+'</svg>';
  return '<div class="run-meter '+key+(ratio===null?' unavailable':ratio>100?' exceeded':'')+'" title="'+hint+'"><span>'+label+
    '</span><b>'+(known?format(used):'—')+'</b><small>'+t('申请 ','Requested ')+(valid?format(limit):'—')+'</small>'+chart+'</div>';
}
const isNotebook=w=>w.kind==='jupyter';
const runTab=w=>isNotebook(w)?'jupyter':'jobs';
const runType=w=>isNotebook(w)?'JupyterLab':t('训练任务','Training job');
const runNumber=w=>w.scheduler_id?'#'+esc(w.scheduler_id):esc(w.id);
const runStatus=w=>w.state==='RUNNING'?'running':pending(w)||w.state==='CONFIGURING'?'queued':'other';
function workloadReadings(w,usage){
  const procs=usage.processes.filter(p=>p.workload_id===w.id);
  return '<div class="run-readings">'+resourceLines([w],procs,usage)+
    (w.metrics_reason?'<p>'+esc(metricMessage(w.metrics_reason))+'</p>':'')+
    (Number.isFinite(w.cgroup_sampled_at)?'<small>cgroup · '+sampleTime(w.cgroup_sampled_at)+'</small>':'')+
    cpuInterval(w)+(w.memory_bytes!=null&&Number.isFinite(w.sample_timestamps?.memory_bytes)?
      '<small>'+t('内存读取于','RAM · Read at')+' '+sampleTime(w.sample_timestamps.memory_bytes,true)+'</small>':'')+'</div>';
}
function gpuAssignment(workloads,usage){
  const devices=deviceNames(workloads.flatMap(w=>w.allocated_gpu_uuids??[]),usage);
  const waiting=workloads.some(w=>w.gpus>0&&!pending(w)&&w.allocated_gpu_uuids==null);
  const note=waiting?t('等待分配回执','Awaiting allocation receipt'):workloads.some(w=>w.gpus>0&&pending(w)&&!w.allocated_gpu_uuids?.length)?t('排队等待分配','Queued for allocation'):'';
  return [devices,note].filter(Boolean).join(' · ')||(workloads.some(w=>w.gpus>0)?t('无已登记分配','No registered allocation'):t('仅 CPU','CPU only'));
}
function runMeters(w,dial=false){
  return usageMeter('cpu','CPU',w.cpu_cores,w.cpus,dial)+usageMeter('ram',t('内存','RAM'),w.memory_bytes,w.memory_mb*1048576,dial);
}
function runPanel(w,usage,canAct){
  const notebook=isNotebook(w),available=!['UNKNOWN','STOPPING','COMPLETING'].includes(w.state)&&!terminalState(w.state);
  const waiting=runStatus(w)==='queued'&&w.cpu_cores==null&&w.memory_bytes==null;
  const requested=[value(w.cpus,t(' 核',' cores')),humanBytes(w.memory_mb==null?null:w.memory_mb*1048576),value(w.gpus,' GPU')].join(' · ');
  const control=canAct?'<div class="run-actions">'+(notebook?
    (w.state==='RUNNING'?btn('job-board-connect',t('连接 IDE','Connect IDE'),w.id):''):
    btn('job-board-log',t('查看日志','View logs'),w.id))+
    (available?btn('job-board-stop',notebook?t('停止会话','Stop session'):t('取消任务','Cancel job'),w.id):'')+'</div>':'';
  return '<article class="run-item '+runStatus(w)+'" data-workload="'+esc(w.id)+'" data-kind="'+runTab(w)+'" data-state="'+runStatus(w)+
    '" data-run-search="'+esc([w.id,w.scheduler_id,w.script,w.state,stateText(w.state),runType(w)].join(' ').toLowerCase())+'">'+
    '<header>'+pageIcon(notebook?'notebook':'sessions')+'<b>'+runType(w)+'</b><span class="run-number" title="'+esc(w.id)+'">'+runNumber(w)+'</span>'+statePill(w.state)+'</header>'+
    (waiting?'<div class="run-request">'+t('申请 ','Requested ')+requested+'</div>':
    '<div class="run-meters">'+runMeters(w,true)+'</div><div class="run-device">'+pageIcon('resources')+'<span>'+t('分配设备','Allocation')+'</span><b>'+gpuAssignment([w],usage)+'</b></div>')+
    '<footer>'+control+'<details data-monitor-key="more"><summary>'+t('用量明细','Details')+'</summary>'+workloadReadings(w,usage)+'</details></footer></article>';
}
function projectQueue(p,workloads,usage){
  const canAct=!p.deleting&&!p.unlisted;
  const href=tab=>esc(hashLink('project',{id:p.id,tab}));
  const labels=[p.name,p.id].join(' ').toLowerCase();
  return '<section class="run-project" data-project-usage="'+esc(p.id)+'" data-project-search="'+esc(labels)+'">'+
    '<header class="run-cover">'+projectPhoto(p)+'<h2>'+(canAct?'<a href="'+href('files')+'">'+esc(p.name)+pageIcon('arrow')+'</a>':esc(p.name))+'</h2>'+
    (canAct?'<nav><a href="'+href('jobs')+'">'+pageIcon('audit')+t('任务历史','Job history')+'</a><a href="'+href('jupyter')+'">'+pageIcon('notebook')+'JupyterLab</a></nav>':'')+'</header>'+
    (workloads.length?[...workloads].sort((a,b)=>Number(pending(a))-Number(pending(b))).map(w=>runPanel(w,usage,canAct)).join(''):'<div class="run-idle">'+
      (p.deleting?t('项目清理中','Project cleanup pending'):t('暂无活动任务或会话','No active jobs or sessions'))+'</div>')+'</section>';
}
function schedule(c,sample){
  const usage=buildUsage(sample),mine=c.projects.filter(p=>p.owner===c.user.id);
  const owned=usage.workloads.filter(w=>w.owner===c.user.id);
  const projects=new Map(mine.map(p=>[p.id,p])),groups=new Map();
  for(const w of owned){
    if(!projects.has(w.project_id))projects.set(w.project_id,{id:w.project_id,name:w.project_name||w.project_id,unlisted:true});
    if(!groups.has(w.project_id))groups.set(w.project_id,[]);
    groups.get(w.project_id).push(w);
  }
  c.boardWorkloads=new Map(owned.map(w=>[w.id,w]));
  const controls=btn('refresh',t('刷新','Refresh'))+(mine.some(p=>!p.deleting)?
    btn('job-board-start',t('启动 Jupyter','Start Jupyter'))+btn('job-board-new',t('提交训练任务','Submit job'),'',true):'');
  const heading=title(t('任务与 Jupyter','Jobs & Jupyter'),[sample.node,t('最近采样','Last sample')+' · '+localTime(sample.sampled_at)].filter(Boolean).join(' · '),controls);
  const tab=(key,icon,label,count)=>'<button type="button" data-action="job-board-filter" data-id="'+key+'" aria-pressed="'+(key===c.boardFilter)+'">'+
    pageIcon(icon)+label+'<small>'+count+'</small></button>';
  const bar='<div class="run-toolbar" data-monitor-key="tools"><div class="run-tabs" role="group" aria-label="'+t('按类型筛选','Filter by type')+'">'+
    tab('all','projects',t('全部项目','Projects'),projects.size)+tab('jobs','sessions',t('训练任务','Jobs'),owned.filter(w=>!isNotebook(w)).length)+
    tab('jupyter','notebook','Jupyter',owned.filter(isNotebook).length)+'</div>'+
    select('run-state',[['',t('全部状态','All states')],['running',t('运行中','Running')],['queued',t('排队与准备','Waiting')],['other',t('其他状态','Other')]],c.boardState,'aria-label="'+t('筛选状态','Filter state')+'"')+
    '<label>'+pageIcon('search')+input('run-search',c.boardQuery,'search','autocomplete="off" placeholder="'+t('搜索项目或任务编号','Search project or job ID')+'" aria-label="'+t('搜索项目或任务编号','Search project or job ID')+'"')+'</label></div>';
  const list=[...projects.values()].sort((a,b)=>Number(groups.has(b.id))-Number(groups.has(a.id)));
  return '<section data-resource-monitor data-schedule>'+heading+
    '<div data-monitor-key="poll-error" class="usage-refresh-error" role="status"></div>'+
    (projects.size?bar+'<div class="run-grid" data-monitor-key="queue">'+list.map(p=>projectQueue(p,groups.get(p.id)??[],usage)).join('')+'</div>'+
      '<p class="run-no-results" role="status" hidden>'+t('没有符合筛选条件的项目或任务。','No matching projects or jobs.')+'</p>':
      '<div class="run-no-results">'+t('创建项目后即可提交训练任务或启动 Jupyter。','Create a project to submit a job or start Jupyter.')+' '+link('#projects',t('我的项目','My projects'))+'</div>')+'</section>';
}
function applyBoardFilter(c,root){
  const query=c.boardQuery.trim().toLowerCase();
  let matches=0;
  for(const tab of root.querySelectorAll('.run-tabs button'))tab.setAttribute('aria-pressed',tab.dataset.id===c.boardFilter);
  for(const group of root.querySelectorAll('.run-project')){
    const hit=group.dataset.projectSearch.includes(query);
    const rows=group.querySelectorAll('.run-item');
    let visible=!rows.length&&hit&&!c.boardState&&c.boardFilter==='all';
    for(const row of rows){
      row.hidden=(!hit&&!row.dataset.runSearch.includes(query))||(c.boardFilter!=='all'&&row.dataset.kind!==c.boardFilter)||
        (!!c.boardState&&row.dataset.state!==c.boardState);
      if(!row.hidden)visible=true;
    }
    group.hidden=!visible;
    if(visible)matches++;
  }
  const none=root.querySelector('.run-no-results[role=status]');
  if(none)none.hidden=matches!==0;
}
export async function sessionDirectory(c){
  c.boardFilter='all';c.boardState='';c.boardQuery='';
  try{
    const sample=await api('/compute',{signal:c.signal});
    document.addEventListener('input',e=>{
      const root=e.target.closest('[data-schedule]');
      if(!root)return;
      if(e.target.name==='run-search')c.boardQuery=e.target.value;
      else if(e.target.name==='run-state')c.boardState=e.target.value;
      else return;
      applyBoardFilter(c,root);
    },{signal:c.signal});
    return schedule(c,sample);
  }catch(e){
    if(c.signal.aborted||e.status===401)throw e;
    return title(t('任务与 Jupyter','Jobs & Jupyter'),'',btn('refresh',t('刷新','Refresh')))+errorBox(e.message)+link('#projects',t('我的项目','My projects'));
  }
}
export async function dashboardMetrics(c){
  const panel=document.querySelector('#workspace-devices');if(!panel)return;
  try{
    const s=await api('/compute',{signal:c.signal});
    if(!panel.isConnected||c.signal.aborted)return;
    const own=(s.workloads??[]).filter(w=>w.owner===c.user.id);
    document.querySelector('[data-my-jobs]').textContent=own.filter(w=>w.kind!=='jupyter').length;
    document.querySelector('[data-my-sessions]').textContent=own.filter(w=>w.kind==='jupyter').length;
    renderNode(panel,s,own,stateText);
  }catch(e){if(panel.isConnected&&!c.signal.aborted){
    for(const counter of document.querySelectorAll('[data-my-jobs],[data-my-sessions]'))counter.textContent='—';
    panel.innerHTML=errorBox(e.message)+link('#resources',t('查看资源','View resources'));
    document.querySelector('[data-active-list]').textContent=t('采样失败，任务状态未知。','Read failed. Workload status unknown.');
  }}
}
function projectMeasurement(project,workloads,field,format){
  if(project[field]!=null)return format(project[field]);
  const active=workloads.filter(w=>!pending(w)),sampled=active.filter(w=>w[field]!=null);
  if(!active.length)return '<span class="usage-muted">'+t('等待任务运行','Waiting for workload')+'</span>';
  if(!sampled.length)return '<span class="usage-muted">'+noSample()+'</span>';
  const sum=sampled.reduce((n,w)=>n+Number(w[field]),0);
  return format(sum)+'<small>'+t('部分采样','Partial sample')+' · '+sampled.length+'/'+active.length+'</small>';
}
function projectMetrics(projects,user,usage,workloads){
  if(!workloads.length&&!projects.length)return empty(t('当前没有已登记的工作负载。','No registered workloads.'));
  const rows=new Map(projects.map(p=>[p.project_id,p]));
  for(const w of workloads)if(!rows.has(w.project_id))rows.set(w.project_id,{project_id:w.project_id,project_name:w.project_name,owner:w.owner});
  const headers=[t('项目与账号','Project & account'),t('CPU 实测','CPU in use'),t('内存实测','RAM in use'),t('分配设备','Allocation')];
  return '<div class="allocation-list" data-monitor-key="projects"><div class="allocation-head">'+headers.map(k=>'<span>'+k+'</span>').join('')+'</div>'+
    [...rows.values()].map(p=>{
      const items=usage.workloadGroups.get(p.project_id)??[];
      const active=items.filter(w=>!pending(w));
      const metric=(field,label,request,format,unit=1)=>{
        const actual=p[field],available=active.length&&active.every(w=>Number.isFinite(w[request])&&w[request]>0);
        const total=available?active.reduce((sum,w)=>sum+w[request]*unit,0):null;
        if(!Number.isFinite(actual)||!(total>0))return '<div class="run-meter"><span>'+label+'</span><b>'+projectMeasurement(p,items,field,format)+'</b></div>';
        return usageMeter(request==='cpus'?'cpu':'ram',label,actual,total);
      };
      const device=gpuAssignment(items,usage);
      return '<details class="allocation-project" data-project-usage="'+esc(p.project_id)+'"><summary>'+
        '<span class="allocation-name"><b>'+esc(p.project_name||p.project_id)+'</b><small>'+esc(p.owner)+' · '+items.length+' '+t('项任务',items.length===1?'workload':'workloads')+'</small></span>'+
        metric('cpu_cores','CPU','cpus',numberOfCores)+metric('memory_bytes',t('内存','RAM'),'memory_mb',humanBytes,1048576)+
        '<span class="allocation-device">'+pageIcon('resources')+'<b>'+device+'</b></span></summary>'+
        '<div class="allocation-runs">'+items.map(w=>'<article data-workload="'+esc(w.id)+'"><header><b>'+workName(w,user,runTab(w))+'</b>'+
          '<span>'+runType(w)+' · '+runNumber(w)+'</span>'+statePill(w.state)+'</header><div class="run-meters">'+runMeters(w)+'</div>'+workloadReadings(w,usage)+'</article>').join('')+
        (!items.length?empty(t('暂无任务明细','No workload details')):'')+'</div></details>';
    }).join('')+'</div>';
}
function torchBuildLabel(build){
  if(build?.status==='cuda'&&build.cuda)return 'CUDA '+esc(build.cuda);
  if(build?.status==='cpu')return t('仅 CPU','CPU only');
  if(build?.status==='no_cuda')return t('无 CUDA 支持','Non-CUDA build');
  if(build?.status==='rocm')return 'ROCm';
  return t('未能确认','Unverified');
}
function softwarePanel(context){
  const {nodeSoftware:node,torchBuild:build,softwareProject:project}=context;
  const version=v=>v?esc(v):'<span class="usage-muted">'+t('未检测到','Not detected')+'</span>';
  const picker=!context.project&&context.projects.length?field(t('查看项目环境','Inspect project environment'),select('gpu_project',
    [['',t('选择我的项目','Select my project')],...context.projects.map(p=>[p.id,p.name])],project?.id??'','data-change="gpu-project"')):'';
  return '<section class="gpu-software" data-monitor-key="gpu-software"><div class="sectionhead"><h2>'+pageIcon('workspace')+t('驱动与 CUDA','Driver & CUDA')+'</h2></div>'+
    '<dl class="live-facts driver-facts">'+
    fact(t('NVIDIA 驱动','NVIDIA driver'),version(node?.driver_version))+
    fact(t('驱动支持的最高 CUDA','Driver CUDA limit'),version(node?.cuda_driver_max))+
    fact('CUDA Toolkit (nvcc)',version(node?.cuda_toolkit))+'</dl>'+picker+
    (project?'<div class="project-build"><dl class="live-facts">'+
      fact(t('项目 PyTorch 构建版本','Project PyTorch build'),version(build?.version))+
      fact(t('PyTorch 编译使用的 CUDA','CUDA used to build PyTorch'),torchBuildLabel(build))+
      fact(t('项目 CUDA Toolkit','Project toolkit'),esc(project.cuda_toolkit||t('运行环境默认值','Runtime default')))+'</dl></div>':'')+
    '<p class="live-hint">'+t('使用 PyTorch 时，选支持 GPU 的构建即可，通常可保留默认 Toolkit。','For PyTorch, use a GPU-enabled build. The default toolkit is usually sufficient.')+'</p>'+
    (context.project?projectShortcut(context.project,'env','packages',t('管理项目依赖','Manage packages')):'')+'</section>';
}
async function readSoftware(context){
  const requested=context.route.p.get('target');
  const project=context.project??context.projects.find(p=>p.id===requested);
  const options={signal:context.signal};
  const [node,inventory]=await Promise.all([
    api('/compute/software',options).catch(()=>null),
    project?api(projectPath(project.id)+'/environment',options).catch(()=>null):null
  ]);
  context.signal.throwIfAborted();
  context.softwareProject=project;
  context.nodeSoftware=node;
  context.torchBuild=inventory?.torch_build;
  context.softwareReadAt=Date.now();
}
function projectResources(p,workloads,usage,stamp){
  const count=workloads.length;
  return '<section class="project-usage-live" data-monitor-key="usage">'+
    '<header class="compute-title"><h2>'+pageIcon('ops')+t('活动任务与会话','Active workloads')+'<small>'+count+'</small></h2>'+
    '<span>'+esc(stamp)+'</span><div class="actions">'+btn('refresh',t('刷新','Refresh'))+'</div></header>'+
    (count?'<div class="allocation-runs">'+workloads.map(w=>{
      const session=isNotebook(w);
      return '<article class="'+runStatus(w)+'" data-workload="'+esc(w.id)+'"><header>'+pageIcon(session?'notebook':'sessions')+'<b>'+runType(w)+'</b>'+
        '<span>'+runNumber(w)+'</span>'+statePill(w.state)+'</header>'+
        '<div class="run-meters">'+runMeters(w)+'</div>'+workloadReadings(w,usage)+'</article>';
    }).join('')+'</div>':'<div class="compute-empty">'+projectArt('usage')+'<div><h3>'+t('项目暂无活动任务','No active workloads')+'</h3><p>'+
      t('提交训练或启动 Jupyter 后，可在这里查看 CPU、内存和 GPU 使用情况。','Submit a job or start Jupyter to monitor CPU, memory and GPU usage here.')+'</p></div></div>')+
    '<div class="actions">'+projectShortcut(p,'jobs','sessions',t('训练与日志','Jobs & logs'))+projectShortcut(p,'jupyter','notebook','JupyterLab')+'</div></section>';
}
function renderResources(context,sample){
  const {user,project,route}=context,usage=buildUsage(sample);
  const projects=sample.projects??[],workloads=usage.workloads;
  const stamp=t('最近采样','Last sample')+' · '+localTime(sample.sampled_at);
  const button=btn('refresh',t('刷新','Refresh'));
  const summary=[sample.node,usage.devices.length?'GPU × '+usage.devices.length:'',stamp].filter(Boolean).join('  ·  ');
  const notices='<div data-monitor-key="poll-error" class="usage-refresh-error" role="status"></div>'+
    ((sample.errors??[]).length?'<details class="source-errors" data-monitor-key="sources"><summary>'+t('采集状态','Collection status')+' · '+sample.errors.length+'</summary>'+sample.errors.map(e=>'<p>'+esc(metricMessage(e))+'</p>').join('')+'</details>':'');
  if(project)return '<section data-resource-monitor class="project-compute">'+notices+
    '<div class="allocation-layout" data-monitor-key="overview">'+projectResources(project,usage.workloadGroups.get(project.id)??[],usage,stamp)+softwarePanel(context)+'</div></section>';
  return '<section data-resource-monitor>'+title(t('计算资源','Compute resources'),summary,button)+notices+
    gpuCards(sample,user,route.p.get('gpu'),usage,context.deviceTrends??=new Map())+
    '<div class="allocation-layout" data-monitor-key="overview"><section class="usage-section" data-monitor-key="usage"><div class="sectionhead"><h2>'+pageIcon('ops')+t('项目资源占用','Project resource usage')+'</h2>'+
    '<a href="#sessions">'+t('我的任务与 Jupyter','My jobs & Jupyter')+pageIcon('arrow')+'</a></div>'+
    projectMetrics(projects,user,usage,workloads)+'</section>'+softwarePanel(context)+'</div></section>';
}
export async function resourceView(c){
  try{
    const [sample]=await Promise.all([api('/compute',{signal:c.signal}),readSoftware(c)]);
    return renderResources(c,sample);
  }catch(e){
    if(!c.project||c.signal.aborted||e.status===401)throw e;
    return projectNotice(c.project,'usage',e.message);
  }
}
function resourceKey(node){
  if(node.nodeType!==1)return '';
  if(node.hasAttribute('data-action'))return node.dataset.action+'='+node.dataset.id;
  for(const key of ['data-device','data-monitor-key','data-project-usage','data-workload','data-device-project','data-external-processes','data-process','href']){
    if(node.hasAttribute(key))return key+'='+node.getAttribute(key);
  }
  return '';
}
function reconcile(parent,next){
  if(parent.nodeType!==1){
    if(parent.nodeValue!==next.nodeValue)parent.nodeValue=next.nodeValue;
    return;
  }
  const keepOpen=parent.tagName==='DETAILS';
  for(const {name} of Array.from(parent.attributes)){
    if(!(keepOpen&&name==='open')&&!next.hasAttribute(name))parent.removeAttribute(name);
  }
  for(const {name,value} of next.attributes){
    if(!(keepOpen&&name==='open')&&parent.getAttribute(name)!==value)parent.setAttribute(name,value);
  }
  const previous=[...parent.childNodes],keyed=new Map(previous.map(n=>[resourceKey(n),n]).filter(([k])=>k));
  let cursor=parent.firstChild;
  for(const child of [...next.childNodes]){
    const key=resourceKey(child);
    const match=key?keyed.get(key):cursor&&!resourceKey(cursor)&&cursor.nodeName===child.nodeName?cursor:null;
    if(match&&match.nodeName===child.nodeName){
      if(match!==cursor)parent.insertBefore(match,cursor);
      reconcile(match,child);
      cursor=match.nextSibling;
    }else{
      parent.insertBefore(child,cursor);
    }
  }
  while(cursor){const after=cursor.nextSibling;cursor.remove();cursor=after}
}
const refreshes=new WeakMap();
export async function refreshResources(c){
  const root=document.querySelector('[data-resource-monitor]');
  if(!root||!root.isConnected||c.signal.aborted)return;
  if(refreshes.has(root))return refreshes.get(root);
  const task=(async ()=>{
    try{
      const board=c.route.view==='sessions';
      const [sample]=await Promise.all([api('/compute',{signal:c.signal}),
        !board&&Date.now()-c.softwareReadAt>=60000?readSoftware(c):null]);
      if(!root.isConnected||c.signal.aborted)return;
      const view=document.createElement('template');view.innerHTML=board?schedule(c,sample):renderResources(c,sample);
      const focused=document.activeElement,hadFocus=root.contains(focused),x=window.scrollX,y=window.scrollY;
      const scrollers=[...root.querySelectorAll('.table-wrap')].map(el=>[el,el.scrollLeft,el.scrollTop]);
      reconcile(root,view.content.firstElementChild);
      if(board)applyBoardFilter(c,root);
      if(hadFocus&&document.activeElement!==focused){
        (focused.isConnected?focused:root.querySelector('[data-action=refresh]'))?.focus({preventScroll:true});
      }
      for(const [el,left,top] of scrollers)if(el.isConnected){el.scrollLeft=left;el.scrollTop=top}
      if(window.scrollX!==x||window.scrollY!==y)window.scrollTo(x,y);
    }catch(e){
      if(root.isConnected&&!c.signal.aborted)root.querySelector('.usage-refresh-error').textContent=t('刷新失败，上次采样仍显示。','Refresh failed. Showing the previous sample.')+' '+e.message;
    }finally{refreshes.delete(root)}
  })();
  refreshes.set(root,task);return task;
}
function notebookCpuField(capacity){
  const logical=capacity?.logical,physical=capacity?.physical;
  const hasLimit=Number.isSafeInteger(logical)&&logical>0;
  let hint=hasLimit?t('可申请 1–'+logical+' 个逻辑 CPU。','Request 1–'+logical+' logical CPUs.'):
    t('服务器尚未提供可申请的 CPU 上限。','The server has not reported a CPU limit.');
  if(Number.isSafeInteger(physical)&&physical>0)
    hint+=' '+t('可用物理核数为 '+physical+'。','Available physical cores: '+physical+'.');
  const attrs='min="1" step="1" required aria-describedby="jupyter-cpu-capacity"'+(hasLimit?' max="'+logical+'"':'');
  return field(t('逻辑 CPU 数','Logical CPUs'),input('cpus',1,'number',attrs)+
    '<small id="jupyter-cpu-capacity" class="live-hint">'+esc(hint)+'</small>');
}
async function resourceFields(project,notebook=false){
  const [snapshot,session]=await Promise.all([api('/compute').catch(()=>({})),
    notebook?api(projectPath(project.id)+'/jupyter'):null]);
  const devices=deviceOptions(snapshot),preference=preferredDevice(project);
  const selected=devices.some(([id])=>id===preference)?preference:'';
  if(!selected)devices.unshift(['',preferenceLabel(project)+' · '+t('请明确选择本次设备','Choose a device for this launch')]);
  return '<div class="live-form-grid">'+(notebook?notebookCpuField(session.cpu_limits):
    field(t('CPU 核数','CPU cores'),input('cpus',1,'number','min="1" required')))+
    (notebook?field(t('内存分配','Memory allocation'),select('memory_mode',[['auto',t('智能分配','Automatic')],['manual',t('手动指定','Manual')]],'auto'))+
    field(t('内存上限（GiB）','Memory limit (GiB)'),input('memory_gib',2,'number','min="0.0625" step="0.0625" required')):field(t('内存（MiB）','Memory (MiB)'),input('memory_mb',1024,'number','min="64" required')))+
    field(t('计算设备','Compute device'),select('device',devices,selected,'required'))+
    field(t('自动分配 GPU 数量','Automatic GPU count'),input('gpu_count',1,'number','min="1" max="256" required'))+
    (notebook?'':field(t('时限（分钟）','Time limit (minutes)'),input('time_minutes',60,'number','min="1" required')))+'</div>'+
    (notebook?'<p class="live-hint">'+t('会话持续运行，使用完毕后请点击「停止并释放资源」。','The session stays running. Choose “Stop and release” when you finish.')+'</p>':'');
}
function toggleGpu(f){if(f.elements.memory_gib){const hide=val(f,'memory_mode')==='auto';f.elements.memory_gib.disabled=hide;f.elements.memory_gib.closest('label').hidden=hide}const auto=val(f,'device')==='auto';f.elements.gpu_count.disabled=!auto;f.elements.gpu_count.closest('label').hidden=!auto}
function resourceRequest(f){
  const device=val(f,'device');
  const limits={cpus:num(f,'cpus'),gpus:device==='cpu'?0:device==='auto'?num(f,'gpu_count'):1,
    gpu_uuid:['cpu','auto'].includes(device)?null:device};
  if(f.elements.memory_mode){
    limits.memory_mode=val(f,'memory_mode');
    if(limits.memory_mode==='manual')limits.memory_mb=Number(val(f,'memory_gib'))*1024;
  }else{
    limits.memory_mb=num(f,'memory_mb');
    limits.time_minutes=num(f,'time_minutes');
  }
  return limits;
}
// Project tabs share environment details, but only a running session has actual resource readings.
function projectArt(kind){
  const art={
    terminal:'<rect x="11" y="12" width="76" height="54" rx="8" fill="#153d51"/><path d="M11 25h76" stroke="#43677a"/><circle cx="20" cy="19" r="2" fill="#ffb665"/><circle cx="27" cy="19" r="2" fill="#63daba"/><circle cx="34" cy="19" r="2" fill="#6398de"/><path d="m24 36 8 7-8 7m15 0h13" stroke="#87f4d4" stroke-width="3" stroke-linecap="round" fill="none"/><path d="M63 40h13m-13 7h8" stroke="#568196" stroke-width="2" stroke-linecap="round"/>',
    notebook:'<rect x="22" y="13" width="51" height="57" rx="6" fill="#e08939"/><rect x="26" y="8" width="49" height="57" rx="6" fill="#fbfcff" stroke="#f2bd79" stroke-width="2"/><path d="M20 19h11m-11 12h11M20 43h11M20 55h11" stroke="#326071" stroke-width="3.5" stroke-linecap="round"/><ellipse cx="53" cy="36" rx="14" ry="13" fill="none" stroke="#ee8a27" stroke-width="4" stroke-dasharray="31 11" stroke-dashoffset="15"/><circle cx="44" cy="20" r="2.5" fill="#455d72"/><circle cx="63" cy="52" r="3.5" fill="#455d72"/><path d="m50 30 9 6-9 6z" fill="#2b5369"/>',
    queue:'<rect x="23" y="7" width="60" height="48" rx="6" fill="#98c9ef"/><rect x="16" y="14" width="60" height="48" rx="6" fill="#6e9bce"/><rect x="10" y="21" width="60" height="48" rx="6" fill="#153e55"/><path d="M22 34h31M22 43h19M22 52h23" stroke="#a2e3fe" stroke-width="3" stroke-linecap="round"/><circle cx="69" cy="55" r="16" fill="#14ab89" stroke="#e0fff3" stroke-width="2"/><path fill="white" d="m65 48 11 7-11 7z"/>',
    usage:'<path d="M47 10 83 29 47 48 11 29z" fill="#6dcfbe"/><path d="M11 30v21l36 19V49Z" fill="#128e7b"/><path d="M83 30v21L47 70V49Z" fill="#205374"/><path d="m27 29 20 11 20-11-20-11z" fill="#dbf6ed"/><path d="m56 53 15-8" stroke="#84d7ef" stroke-width="3" stroke-linecap="round"/><circle cx="18" cy="44" r="2.3" fill="#d6fff5"/>'
  };
  return '<svg class="compute-art" viewBox="0 0 96 78" aria-hidden="true">'+art[kind]+'</svg>';
}
function projectShortcut(p,tab,icon,label){
  return '<a class="compute-link" href="'+esc(hashLink('project',{id:p.id,tab}))+'">'+pageIcon(icon)+label+pageIcon('arrow')+'</a>';
}
function projectNotice(project,kind,text){
  const again=btn('refresh',t('重试','Retry'));
  return '<section class="project-compute"><div class="compute-panel compute-notice">'+projectArt(kind)+'<div><h2>'+
    t('暂时无法读取项目状态','Unable to read project status')+'</h2><p role="alert">'+esc(text)+'</p></div><div class="actions">'+again+
    projectShortcut(project,'files','projects',t('项目文件','Project files'))+'</div></div></section>';
}
function jobEntry(project,j){
  const state=terminalState(j.state)?(j.state==='COMPLETED'?'completed':['CANCELLED','STOPPED'].includes(j.state)?'ended':'failed'):runStatus(j);
  const script=j.script?'<a href="'+esc(hashLink('editor',{id:project.id,path:j.script}))+'">'+esc(j.script)+'</a>':t('训练任务','Training job');
  return '<article class="project-job '+state+'" data-job="'+esc(j.id)+'"><div class="job-script">'+pageIcon('code')+
    '<div><strong>'+script+'</strong><small>'+runNumber(j)+'</small></div></div>'+
    '<div class="job-date">'+esc(localTime(j.created_at))+(j.time_minutes?'<small>'+t('时限 ','Limit ')+value(j.time_minutes,t(' 分钟',' min'))+'</small>':'')+'</div>'+
    '<div class="job-request">'+value(j.cpus)+' CPU · '+value(j.gpus)+' GPU<small>'+t('内存 ','RAM ')+humanBytes(j.memory_mb==null?null:j.memory_mb*1048576)+'</small></div>'+
    statePill(j.state)+'<div class="actions">'+btn('job-logs',t('日志','Logs'),j.id)+
    (!terminalState(j.state)?btn('job-cancel',t('取消任务','Cancel job'),j.id):'')+'</div>'+
    (j.reason?'<p class="job-reason">'+esc(j.reason)+'</p>':'')+'</article>';
}
export async function jobsView(project,signal){
  let data;
  try{data=await Promise.all([safeLoad(projectPath(project.id)+'/jobs',signal),api('/integrations',{signal}).catch(()=>({}))])}
  catch(e){signal.throwIfAborted();if(e.status===401)throw e;return projectNotice(project,'queue',e.message)}
  const [{jobs=[],errors=[]},integrations]=data;
  const scopes=[['all',t('全部','All'),jobs],['active',t('活动中','Active'),jobs.filter(j=>!terminalState(j.state))],
    ['finished',t('已结束','Finished'),jobs.filter(j=>terminalState(j.state))]];
  const selection=new URLSearchParams(location.hash.split('?')[1]).get('state');
  const [selected,,rows]=scopes.find(([k])=>k===selection)??scopes[0];
  const nav='<nav class="job-scopes" aria-label="'+t('按任务状态筛选','Filter jobs by state')+'">'+scopes.map(([key,label,items])=>
    '<a href="'+esc(hashLink('project',{id:project.id,tab:'jobs',state:key}))+'"'+(key===selected?' aria-current="page"':'')+'>'+label+' <b>'+items.length+'</b></a>').join('')+'</nav>';
  const emptyText=!project.runtime_user?t('项目尚未分配 Linux 运行身份，请联系管理员配置项目隔离和 Slurm。','Ask an administrator to configure the project Linux identity and Slurm.'):
    t('先在项目中创建或上传 Python 脚本，再提交到队列。运行后可在这里查看日志。','Create or upload a Python script, then submit it to the queue. Logs will appear here.');
  const blank='<div class="compute-empty">'+projectArt('queue')+'<div><h3>'+t('这个项目暂无训练任务','No training jobs yet')+'</h3><p>'+emptyText+
    '</p><div class="actions">'+projectShortcut(project,'files','projects',t('项目文件','Project files'))+projectShortcut(project,'env','packages',t('检查依赖','Check packages'))+'</div></div></div>';
  return '<section class="project-compute"><section class="compute-panel job-history"><header class="compute-title"><h2>'+
    pageIcon('sessions')+t('训练任务','Training jobs')+'</h2>'+(jobs.length?nav:'')+'<div class="actions">'+
    (integrations.ondemand?external(integrations.ondemand,'Open OnDemand'):'')+btn('refresh',t('刷新','Refresh'))+
    btn('job-new',t('提交到队列','Submit to queue'),'',true)+'</div></header>'+errors.map(errorBox).join('')+
    (!jobs.length?blank:!rows.length?'<p class="job-none">'+t('此状态下暂无任务。','No jobs with this status.')+'</p>':
      '<div class="job-columns">'+[t('脚本与编号','Script & ID'),t('提交时间','Submitted'),t('申请资源','Requested'),t('状态','State'),t('操作','Actions')].map(v=>'<span>'+v+'</span>').join('')+
      '</div>'+rows.map(j=>jobEntry(project,j)).join(''))+'</section></section>';
}
function sessionContext(p,s,running){
  const requested=!terminalState(s.state)&&s.cpus!=null;
  const cpu=s.cpu_limits?.logical;
  return '<aside class="compute-panel session-context"><h3>'+pageIcon('settings')+t('运行环境','Runtime')+'</h3><dl>'+
    fact(t('账号','Account'),esc(p.owner))+fact(t('项目解释器','Project interpreter'),esc(p.runtime_label||(p.runtime_python?'Python '+p.runtime_python:t('默认 Python','Default Python'))))+
    (requested?fact(t('资源申请','Requested'),value(s.cpus)+' CPU · '+value(s.gpus)+' GPU')+
      fact(t('内存申请','RAM limit'),humanBytes(s.memory_mb==null?null:s.memory_mb*1048576)):
      (Number.isSafeInteger(cpu)&&cpu>0?fact(t('可申请逻辑 CPU','Logical CPU limit'),cpu):'')+
      fact(t('项目首选设备','Preferred device'),esc(preferenceLabel(p))))+
    (running?fact(t('当前内存','RAM in use'),humanBytes(s.memory_bytes)):'')+
    fact(t('项目目录','Project directory'),esc(p.display_path??p.path??p.name))+'</dl>'+
    projectShortcut(p,'env','packages',t('管理项目依赖','Manage packages'))+'</aside>';
}
function sessionGuide(s,terminal,running){
  if(terminal){
    const checks=[['pwd',t('查看工作目录','Working directory')],['python -V',t('确认 Python 版本','Python version')],
      ['python -m pip list',t('查看已安装包','Installed packages')]];
    return '<div class="terminal-examples"><h3>'+t('常用命令','Useful commands')+'</h3>'+checks.map(([cmd,description])=>
      '<div><code>'+cmd+'</code><span>'+description+'</span></div>').join('')+'</div>';
  }
  if(running&&s.command)return '<div class="session-command"><h3>'+t('账号连接命令','Account connection command')+'</h3>'+
    '<pre id="jupyter-command">'+esc(s.command)+'</pre>'+btn('jupyter-copy',t('复制命令','Copy command'))+'</div>';
  return '<div class="session-path">'+pageIcon('notebook')+'<div><h3>'+t('在 IDE 中使用 Notebook','Notebooks in your IDE')+'</h3><p>'+
    t('会话运行后，复制连接地址。在 VS Code 中选择已有 Jupyter 服务器，或在 PyCharm 中添加外部服务器。','Once running, copy the connection URL. Select an existing Jupyter server in VS Code or add an external server in PyCharm.')+'</p></div></div>';
}
function sessionDescription(terminal,available,status){
  if(!available)return terminal?
    t('此节点未启用 SSH 隔离终端。可在项目环境中管理依赖，或请管理员检查终端服务。','The isolated SSH terminal is unavailable. Manage packages in the project environment or contact an administrator.'):
    t('项目会话暂不可用，请管理员核对项目运行身份和 Jupyter 服务。','Ask an administrator to check the project identity and Jupyter service.');
  if(status==='UNKNOWN')return t('暂时无法确认会话状态。请先刷新，避免重复申请资源。','Refresh the session status before requesting more resources.');
  if(['STOPPING','COMPLETING'].includes(status))return t('正在释放会话资源，稍后可重新启动。','Releasing resources. A new session can be started afterwards.');
  if(status==='RUNNING')return terminal?
    t('终端将复用当前 JupyterLab 会话，工作目录为 /workspace。结束共享会话会同时停止 Notebook 内核。','The terminal uses the current JupyterLab session in /workspace. Stopping the shared session also stops its notebook kernels.'):
    t('会话持续占用分配的资源。使用完毕后，请停止会话并释放资源。','This session holds its allocation until stopped. Stop it when you finish.');
  if(!terminalState(status))return t('正在准备会话。就绪后即可连接。','The session is being prepared. Connect once it is ready.');
  return terminal?
    t('打开时将启动 1 核 CPU 会话，内存自动分配。默认工作目录为 /workspace。需要 GPU 时，先在 JupyterLab 里选择设备并启动。','Opening a terminal starts a one-CPU session with automatic memory in /workspace. To use a GPU, start a JupyterLab session with your device first.'):
    t('选择 CPU、内存和计算设备后启动会话，即可在 VS Code 或 PyCharm 中运行项目 Notebook。','Choose your CPU, RAM and device, then start a session to run notebooks from VS Code or PyCharm.');
}
export async function jupyterView(project,signal,terminal=false){
  const art=terminal?'terminal':'notebook';
  let s;
  try{s=await safeLoad(projectPath(project.id)+'/jupyter',signal)}
  catch(e){signal.throwIfAborted();if(e.status===401)throw e;return projectNotice(project,art,e.message)}
  const status=String(s.state??'UNKNOWN').toUpperCase(),running=status==='RUNNING',stopped=terminalState(status),ssh=s.transport==='ssh';
  const available=s.available&&(!terminal||ssh),description=sessionDescription(terminal,available,status);
  const action=terminal?
    (available&&(running||stopped)?btn('jupyter-terminal',t('打开项目终端','Open project terminal'),'',true)+
      (running?btn('jupyter-stop',t('结束共享会话','Stop shared session'),s.id??''):''):''):
    (running&&s.url?external(s.url,t('打开 JupyterLab','Open JupyterLab')):'')+
    (running&&s.available?btn('jupyter-ide',t('连接 VS Code / PyCharm','Connect VS Code / PyCharm'),'',true):'')+
    (stopped&&s.available?btn('jupyter-start',t('启动会话','Start session'),'',true):'')+
    (!stopped&&s.available&&!['UNKNOWN','STOPPING'].includes(status)?btn('jupyter-stop',t('停止并释放资源','Stop and release'),s.id??''):'');
  return '<section class="project-compute"><div class="session-layout"><article class="compute-panel session-body">'+
    '<header class="compute-title"><h2>'+projectArt(art)+(terminal?t('项目终端','Project terminal'):'JupyterLab')+'</h2>'+
    (available?statePill(status):brief(t('未启用','Unavailable'),'caution'))+'<div class="actions">'+btn('refresh',t('刷新状态','Refresh status'))+'</div></header>'+
    '<p>'+description+'</p>'+(s.reason?'<p class="session-reason" role="status">'+esc(s.reason)+'</p>':'')+
    '<div class="actions">'+action+(terminal?projectShortcut(project,'jupyter','notebook','JupyterLab'):
      available&&ssh?projectShortcut(project,'terminal','runtimes',t('项目终端','Terminal')):projectShortcut(project,'files','projects',t('项目文件','Project files')))+'</div>'+
    (available?sessionGuide(s,terminal,running):'')+'</article>'+sessionContext(project,s,running)+'</div></section>';
}
function tunnelSummary(c){
  if(!c.mode)return '';
  const names={direct:t('普通连接','Direct'),reverse:t('反向代理','Reverse proxy'),local:t('本地转发','Local forwarding'),both:t('双向转发','Bidirectional forwarding')};
  const url=Number.isInteger(c.browserPort)&&c.browserPort>0&&c.browserPort<65536?'http://127.0.0.1:'+c.browserPort+'/':'';
  return '<p>'+esc(names[c.mode]??'')+(url?' · '+external(url,t('打开项目网页','Open project service')+' · '+url):'')+'</p>';
}
async function notebookAddress(connection){
  if(connection.transport!=='ssh')return new URL(connection.url);
  const bridge=window.chrome?.webview;
  if(!bridge)throw Error(t('请从已连接 SSH 的桌面工作台获取 IDE 地址。','Open the SSH desktop workspace to get the IDE address.'));
  const id=crypto.randomUUID();
  const port=await new Promise((resolve,reject)=>{
    const finish=(value,error)=>{
      clearTimeout(timer);bridge.removeEventListener('message',receive);
      if(Number.isInteger(value)&&value>0&&value<=65535)resolve(value);
      else reject(Error(error||t('Notebook 隧道连接失败，请检查 SSH 连接并重试。','Notebook tunnel failed. Check SSH and retry.')));
    };
    const receive=e=>{if(e.data?.type==='notebook-port'&&e.data.id===id){connection.browserPort=e.data.browserPort;connection.mode=e.data.mode;finish(e.data.port,e.data.error)}};
    const timer=setTimeout(()=>finish(0),18000);
    bridge.addEventListener('message',receive);bridge.postMessage({type:'notebook-forward',id,socket:connection.socket,token:connection.token});
  });
  return new URL('http://localhost:'+port+'/');
}
export async function ensureProjectSession(project, signal, cpuOnly=false){
  const url=projectPath(project.id)+'/jupyter';
  let state=await api(url,{signal});
  if(!state.available||state.transport!=='ssh')throw Error(t('当前服务器未启用项目隔离会话。','The project isolation service is unavailable.'));
  if(state.state==='STOPPED'){
    const limits={cpus:1,memory_mode:'auto'};
    if(cpuOnly)Object.assign(limits,{gpus:0,gpu_uuid:null});
    state=await api(url,{method:'POST',signal,idempotencyKey:crypto.randomUUID(),body:limits});
  }
  for(let i=0;i<90&&state.state==='PENDING';i++){
    await new Promise(resolve=>setTimeout(resolve,500));state=await api(url,{signal});
  }
  if(state.state!=='RUNNING')throw Error(state.reason||t('项目会话尚未就绪，请稍后重试。','Project session is not ready yet.'));
  if(project.runtime_id&&state.runtime_id&&state.runtime_id!==project.runtime_id)
    throw Error(t('当前会话使用旧解释器。请在 JupyterLab 页停止该会话，再重试。','Stop the existing Jupyter session to use the newly selected interpreter.'));
  if(!cpuOnly&&state.gpus!=null){
    const target=preferredDevice(project);
    if((target==='cpu'&&state.gpus>0)||(target!=='cpu'&&state.gpus===0)||
       (target.startsWith('GPU-')&&state.gpu_uuids&&!state.gpu_uuids.includes(target)))
      throw Error(t('当前会话的计算设备与项目设置不同。请停止该项目的 Jupyter 会话后重新运行。','Stop the current project session to use the selected compute device.'));
  }
  return state;
}
async function boardAction(action,id,c){
  const root=document.querySelector('[data-schedule]');
  if(!root||c.signal.aborted)return;
  if(action==='job-board-filter'){
    c.boardFilter=id;applyBoardFilter(c,root);return;
  }
  const projects=c.projects.filter(p=>p.owner===c.user.id&&!p.deleting);
  if(action==='job-board-new'||action==='job-board-start'){
    const job=action==='job-board-new';
    modal({name:job?t('提交训练任务','Submit job'):t('启动 Jupyter','Start Jupyter'),
      fields:field(t('选择项目','Select project'),select('target',projects.map(p=>[p.id,p.name]),projects[0]?.id,'required')),
      submit:t('下一步','Next'),onSave:async f=>{
        const project=projects.find(p=>p.id===val(f,'target'));
        if(!project||c.signal.aborted)return;
        if(!job){
          const state=await api(projectPath(project.id)+'/jupyter',{signal:c.signal});
          if(!state.available||!terminalState(state.state)){c.navigate('project',{id:project.id,tab:'jupyter'});return}
        }
        await computeAction(job?'job-new':'jupyter-start','',{...c,project,refresh:()=>refreshResources(c)});
      }});
    return;
  }
  const w=c.boardWorkloads?.get(id),project=projects.find(p=>p.id===w?.project_id);
  if(!w||!project||w.owner!==c.user.id)throw Error(t('任务已变化，请刷新。','Workload changed. Refresh the page.'));
  const command=action==='job-board-log'&&!isNotebook(w)?'job-logs':
    action==='job-board-connect'&&isNotebook(w)&&w.state==='RUNNING'?'jupyter-ide':
    action==='job-board-stop'?(isNotebook(w)?'jupyter-stop':'job-cancel'):null;
  if(command)await computeAction(command,w.id,{...c,project,refresh:()=>refreshResources(c)});
}
function showJobLog(project,id,signal){
  const path=projectPath(project.id)+'/jobs/'+encodeURIComponent(id)+'/logs';
  modal({name:t('任务日志','Job log'),fields:'<div class="project-log"><header>'+pageIcon('runtimes')+'<span>'+
    esc(project.name)+' · '+esc(id)+'</span><button type="button" class="btn" data-log-refresh>'+t('刷新日志','Refresh log')+'</button></header>'+
    '<pre tabindex="0" hidden></pre><p role="status"></p></div>',init:dialog=>{
      const pre=dialog.querySelector('pre'),note=dialog.querySelector('[role=status]'),refresh=dialog.querySelector('[data-log-refresh]');
      async function load(){
        refresh.disabled=true;note.textContent=t('正在读取日志…','Reading log…');
        try{
          const data=await api(path,{signal});
          if(!pre.isConnected)return;
          const bottom=pre.scrollHeight-pre.scrollTop-pre.clientHeight<5,top=pre.scrollTop;
          pre.textContent=data.text||'';pre.hidden=!data.text;
          pre.scrollTop=bottom?pre.scrollHeight:top;
          note.textContent=!data.text?t('尚无输出。任务开始后可刷新日志。','No output yet. Refresh after the job starts.'):
            data.truncated?t('仅显示最近的日志。','Only the latest output is shown.'):'';
        }catch(e){if(!signal?.aborted)note.textContent=e.message}
        finally{refresh.disabled=false}
      }
      refresh.onclick=load;void load();
    }});
}
export async function computeAction(action,id,ctx){
  if(action.startsWith('job-board-'))return boardAction(action,id,ctx);
  const {project,refresh,navigate,route}=ctx;
  if(action==='gpu-history'){openHistory(id);return}
  const url=projectPath(project.id);
  if(action==='job-new'){
    if(!project.runtime_user){modal({name:t('任务调度尚未就绪','Scheduler not ready'),fields:'<p>'+t('这个项目尚未分配 Linux 运行身份。请在 Ubuntu 节点启用项目隔离和 Slurm 后重试。','This project does not yet have a Linux runtime identity. Configure project isolation and Slurm on the Ubuntu node, then retry.')+'</p>'});return}
    const resources=await resourceFields(project),idempotencyKey=crypto.randomUUID();
    modal({name:t('提交训练任务','Submit training job'),fields:field(t('项目中的脚本路径','Script path in project'),input('script',id||'','text','placeholder="train.py" required'))+
      field(t('脚本参数 · 每行一个','Script arguments · one per line'),'<textarea name="args" rows="2" placeholder="--epochs&#10;10"></textarea>')+resources,init:(_d,f)=>toggleGpu(f),onChange:toggleGpu,
      submit:t('提交到队列','Submit to queue'),onSave:async f=>{const args=val(f,'args').split(/\r?\n/).filter(Boolean);
        await api(url+'/jobs',{method:'POST',idempotencyKey,body:{script:val(f,'script').trim(),args,...resourceRequest(f)}});if(route.p.get('tab')==='jobs'||route.view==='sessions')await refresh();else navigate('project',{id:project.id,tab:'jobs'})}});
    return;
  }
  if(action==='job-cancel'||action==='jupyter-stop'){
    const job=action==='job-cancel',label=job?t('取消任务','Cancel job'):t('停止 Jupyter 会话','Stop Jupyter session');
    const warning=job?'':'<p class="live-hint">'+t('共用此会话的项目终端和 Notebook 内核也会停止，请先保存工作。','Save your work first. This also stops any project terminals and notebook kernels sharing the session.')+'</p>';
    modal({name:label,fields:'<p>'+esc(project.name)+(job?' · '+esc(id):'')+'</p>'+warning,submit:label,onSave:async()=>{
      if(!job&&id){
        const current=await api(url+'/jupyter',{signal:ctx.signal});
        if(current.id!==id)throw Error(t('会话已变化，请刷新后重试。','Session changed. Refresh and try again.'));
      }
      await api(job?url+'/jobs/'+encodeURIComponent(id)+'/cancel':url+'/jupyter',{method:job?'POST':'DELETE'});await refresh()}});
    return;
  }
  if(action==='job-logs'){
    showJobLog(project,id,ctx.signal);return;
  }
  if(action==='jupyter-start'){
    const fields=await resourceFields(project,true),idempotencyKey=crypto.randomUUID();
    modal({name:t('启动 JupyterLab','Start JupyterLab'),fields,init:(_d,f)=>toggleGpu(f),onChange:toggleGpu,submit:t('启动会话','Start session'),onSave:async f=>{
      await api(url+'/jupyter',{method:'POST',idempotencyKey,body:resourceRequest(f)});await refresh()}});return;
  }
  if(action==='jupyter-terminal'){
    const name=t('项目终端','Project terminal');
    let pending;
    modal({name,fields:'<p role="status">'+t('正在准备项目会话和终端连接…','Preparing the session and terminal connection…')+
      '</p><p class="live-hint">'+t('关闭此提示不会停止已提交的会话。','Closing this message will not stop a submitted session.')+'</p>',
      init:dialog=>{pending=dialog.querySelector('[role=status]')}});
    try{
      const state=await ensureProjectSession(project,ctx.signal,true);
      if(!pending.isConnected)return;
      const connection=await api(url+'/jupyter/ide',{method:'POST',signal:ctx.signal});
      if(!pending.isConnected)return;
      const address=await notebookAddress(connection);
      if(!pending.isConnected||ctx.signal?.aborted)return;
      address.pathname='/static/terminal/index.html';
      address.searchParams.set('token',connection.token);address.searchParams.set('lang',t('zh','en'));
      address.searchParams.set('project',project.name);address.searchParams.set('runtime',state.project_python||project.runtime_label||project.runtime_python||'Python');
      modal({name,fields:tunnelSummary(connection)+external(address.href,t('进入终端窗口','Enter terminal window'))});
    }catch(e){
      if(pending.isConnected){pending.setAttribute('role','alert');pending.textContent=e.message}
    }
    return;
  }
  if(action==='jupyter-ide'){
    const connection=await api(url+'/jupyter/ide',{method:'POST',signal:ctx.signal});
    const address=await notebookAddress(connection);address.searchParams.set('token',connection.token);
    if(ctx.signal?.aborted)return;
    modal({name:t('连接项目 Notebook','Connect project notebook'),fields:
      '<p><strong>VS Code</strong> · '+t('打开 .ipynb → 选择内核 → 选择其他内核 → 现有 Jupyter 服务器。','Open an .ipynb → Select Kernel → Select Another Kernel → Existing Jupyter Server.')+'</p>'+
      '<p><strong>PyCharm</strong> · '+t('打开 .ipynb → 配置 Jupyter 服务器 → 添加外部服务器。','Open an .ipynb → Configure Jupyter Server → Add External Server.')+'</p>'+
      '<p>'+t('在 IDE 中粘贴下面的地址。停止会话后，连接地址失效。','Paste this address in your IDE. The connection ends when you stop the session.')+
      (connection.expires_in>0?' '+t('此连接凭据的有效期为','This connection credential is valid for ')+Math.ceil(connection.expires_in/60)+t(' 分钟，到期后可重新获取。',' minutes. Request a new one when it expires.'):'')+'</p>'+
      '<label>'+t('项目连接地址','Project connection URL')+'<input type="password" readonly autocomplete="off" spellcheck="false"></label>'+
      tunnelSummary(connection)+(connection.transport==='ssh'?external(address.href,t('打开 JupyterLab','Open JupyterLab')):'')+
      '<button type="button" class="btn primary" data-copy-url>'+t('复制连接地址','Copy connection URL')+'</button><p role="status"></p>',
      init:dialog=>{
        const input=dialog.querySelector('input');input.value=address.href;
        dialog.querySelector('[data-copy-url]').onclick=async()=>{
          try{await navigator.clipboard.writeText(input.value);dialog.querySelector('[role=status]').textContent=t('地址已复制','Address copied')}
          catch{input.type='text';input.select();dialog.querySelector('[role=status]').textContent=t('请按 Ctrl+C 复制','Press Ctrl+C to copy')}
        };
      }});return;
  }
  if(action==='jupyter-copy'){
    const command=document.querySelector('#jupyter-command')?.textContent;if(!command)return;
    if(navigator.clipboard){await navigator.clipboard.writeText(command);toast(t('命令已复制','Command copied'))}
    else toast(t('请选中命令后复制。','Select the command to copy it.'));
  }
}
