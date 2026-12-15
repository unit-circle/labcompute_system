import {api, projectPath, t, esc, title, btn, link, hashLink, errorBox, empty, field, input, select, val, num, humanBytes, localTime, modal, toast, external} from './live-base.js';

import {openHistory} from './live-history.js';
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
const pct=v=>v==null?'—':Number(v).toFixed(0)+'%';
const value=(v,suffix='')=>v==null?'—':esc(v)+suffix;
const fact=(k,v)=>'<div><dt>'+esc(k)+'</dt><dd>'+v+'</dd></div>';
const statePill=v=>'<span class="live-pill '+(String(v).toUpperCase()==='RUNNING'?'good':'')+'">'+esc(stateText(v))+'</span>';
const safeLoad=async (url,signal)=>api(url,{signal});
const progressBar=p=>p==null?'':'<div class="live-meter" role="presentation"><i style="width:'+Math.max(0,Math.min(100,Number(p)||0))+'%"></i></div>';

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
function deviceCard(g,user,usage,selected){
  const groups=relatedProjects(g,usage),processes=g.processes??[],externalProcs=processes.filter(p=>!p.project_id);
  const missingReceipt=usage.missingReceipts.some(w=>!w.requested_gpu_uuid||w.requested_gpu_uuid===g.uuid);
  const rows=groups.map(({record,requested,allocated,procs})=>
    '<li data-device-project="'+esc(record.project_id)+'"><div class="usage-identity"><strong>'+workName(record,user)+'</strong><small>'+esc(record.owner??'')+'</small></div><div class="usage-states">'+
    (requested?brief(t('已申请','Requested')):'')+(allocated?brief(t('已分配','Allocated'),'allocated'):'')+
    (procs.length?brief(t('实测使用','Observed')+' · '+t('显存','VRAM')+' '+sampledMemory(procs),'observed'):'')+'</div></li>').join('');
  const externalRow=externalProcs.length?'<li data-external-processes><div class="usage-identity"><strong>'+t('外部或未归属进程','External or unattributed processes')+'</strong><small>'+externalProcs.length+' '+t('个计算进程','compute processes')+'</small></div>'+brief(t('显存','VRAM')+' '+sampledMemory(externalProcs),'caution')+'</li>':'';
  const memory=g.memory_total_bytes&&g.memory_used_bytes!=null?100*g.memory_used_bytes/g.memory_total_bytes:null;
  const missingNote=(g.process_sample_available!==true?t('进程采样不可用，项目实际用卡情况未知。','Process sampling unavailable. Actual project use is unknown.'):'')+
    (missingReceipt?' '+t('有任务正在等待分配回执。','Some workloads are awaiting their allocation receipt.'):'');
  return '<article class="live-card gpu-card" data-device="'+esc(g.uuid)+'"><header class="device-head"><div class="live-kicker">'+esc(deviceLabel(g))+'</div>'+gaugeState(g,groups,missingReceipt)+'</header><h3>'+esc(g.name??'GPU')+'</h3>'+
    '<div class="usage-vram-label">'+t('整卡显存','Device VRAM')+'</div><strong class="gpu-major">'+humanBytes(g.memory_used_bytes)+' <small>/ '+humanBytes(g.memory_total_bytes)+'</small></strong>'+progressBar(memory)+
    '<dl class="live-facts compact">'+fact(t('利用率','Utilization'),pct(g.utilization_pct))+fact(t('温度','Temperature'),value(g.temperature_c,' °C'))+fact(t('功耗','Power'),value(g.power_w,' W'))+'</dl>'+
    '<h4>'+t('使用项目与账号','Projects and accounts')+'</h4>'+(rows||externalRow?'<ul class="usage-list">'+rows+externalRow+'</ul>':'<p class="usage-note">'+t('暂无关联项目','No associated projects')+'</p>')+
    (missingNote.trim()?'<p class="usage-note sample-warning">'+esc(missingNote.trim())+'</p>':'')+
    '<div class="device-actions">'+(g.uuid?btn('gpu-history',t('历史趋势','History'),g.uuid):'')+'</div>'+
    '<details class="live-details device-detail" data-monitor-key="processes"'+(g.uuid===selected?' open':'')+'><summary>'+t('设备与进程明细','Device and process details')+'</summary><p class="mono">'+esc(g.uuid??'—')+'</p>'+
    deviceSampleTimes(g)+
    (processes.length?'<ul class="process-list">'+processes.map(p=>'<li data-process="'+esc(p.pid)+'"><strong>PID '+value(p.pid)+'</strong><span>'+esc(p.project_name||t('外部或未归属进程','External or unattributed process'))+'</span><b>'+humanBytes(p.memory_bytes)+'</b>'+
      (g.process_sample_available!==true&&Number.isFinite(p.sampled_at)?'<small>'+sampleTime(p.sampled_at,true)+'</small>':'')+'</li>').join('')+'</ul>':'<p class="usage-note">'+(g.process_sample_available===true?t('没有采样到计算进程。','No compute processes in this sample.'):noSample())+'</p>')+'</details></article>';
}
export function gpuCards(snapshot,user,selectedGpu='',usage=buildUsage(snapshot)){
  if(!usage.devices.length)return empty(t('当前没有可显示的 GPU 采样。','No GPU readings are available.'));
  return '<div class="live-gpus" data-monitor-key="devices">'+usage.devices.map(g=>deviceCard(g,user,usage,selectedGpu)).join('')+'</div>';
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
function workloadsTable(list,user,usage){
  if(!list.length)return empty(t('当前没有已登记的工作负载。','No registered workloads.'));
  const headers=[t('项目 / 账号','Project / account'),t('任务与状态','Workload & state'),t('CPU 实测','Measured CPU'),t('内存实测','Measured RAM'),t('GPU 申请、分配与实测','GPU request, allocation & observation')];
  return '<div class="table-wrap workload-table" data-monitor-key="table"><table><thead><tr>'+headers.map(k=>'<th scope="col">'+k+'</th>').join('')+'</tr></thead><tbody>'+list.map(w=>{
    const procs=usage.processes.filter(p=>p.workload_id===w.id),tab=w.kind==='jupyter'?'jupyter':'jobs';
    const cgroupTime=Number.isFinite(w.cgroup_sampled_at)?'<small>cgroup · '+sampleTime(w.cgroup_sampled_at)+'</small>':'';
    const ramTime=w.memory_bytes!=null&&Number.isFinite(w.sample_timestamps?.memory_bytes)?
      '<small>'+t('读取于','Read at')+' '+sampleTime(w.sample_timestamps.memory_bytes,true)+'</small>':'';
    return '<tr data-workload="'+esc(w.id)+'"><td><strong>'+workName(w,user,tab)+'</strong><small>'+esc(w.owner??'')+'</small></td>'+
      '<td><strong>'+esc(w.kind==='jupyter'?'JupyterLab':t('训练任务','Job'))+'</strong>'+statePill(w.state)+'<small class="mono">'+esc(w.scheduler_id??w.id)+'</small>'+cgroupTime+'</td>'+
      '<td><b>'+numberOfCores(w.cpu_cores)+'</b><small>'+t('申请','Requested')+' '+value(w.cpus)+' '+t('核','cores')+'</small>'+cpuInterval(w)+'</td>'+
      '<td><b>'+humanBytes(w.memory_bytes)+'</b><small>'+t('申请','Requested')+' '+value(w.memory_mb)+' MiB</small>'+ramTime+
      (w.metrics_reason?'<small>'+esc(metricMessage(w.metrics_reason))+'</small>':'')+'</td><td>'+resourceLines([w],procs,usage)+'</td></tr>';
  }).join('')+'</tbody></table></div>';
}
export async function sessionDirectory(c){
  const owned=c.projects.filter(p=>p.owner===c.user.id);
  let active;
  try{
    const sample=await api('/compute',{signal:c.signal}),usage=buildUsage(sample);
    active=workloadsTable(usage.workloads.filter(w=>w.owner===c.user.id),c.user,usage);
  }catch(e){if(c.signal.aborted||e.status===401)throw e;active=errorBox(e.message)}
  return title(t('任务与 Jupyter','Jobs & Jupyter'),t('我的工作区','My workspace'),btn('refresh',t('刷新','Refresh'))) +'<section class="live-card"><h2>'+t('我的活动任务与会话','My active workloads')+'</h2>'+active+'</section><section class="live-card"><h2>'+t('按项目查看','Browse by project')+'</h2>'+ (owned.length?owned.map(p=>'<div class="setting-row"><strong>'+esc(p.name)+'</strong><div class="actions">'+link(hashLink('project',{id:p.id,tab:'jobs'}),t('训练与日志','Jobs & logs'))+link(hashLink('project',{id:p.id,tab:'jupyter'}),'JupyterLab')+'</div></div>').join(''):empty(t('还没有项目。','No projects yet.')))+'</section>';
}
export async function dashboardMetrics(c){
  const panel=document.querySelector('#workspace-devices');if(!panel)return;
  try{
    const s=await api('/compute',{signal:c.signal});
    if(!panel.isConnected||c.signal.aborted)return;
    const own=(s.workloads??[]).filter(w=>w.owner===c.user.id);
    document.querySelector('[data-my-jobs]').textContent=own.filter(w=>w.kind!=='jupyter').length;
    document.querySelector('[data-my-sessions]').textContent=own.filter(w=>w.kind==='jupyter').length;
    const cards=(s.gpus??[]).map(g=>'<a class="live-node-row" href="'+esc(hashLink('resources',{gpu:g.uuid??''}))+'"><span class="gpunum">'+esc(g.index==null?'—':String(g.index).padStart(2,'0'))+'</span><span><strong>'+esc(g.name??'GPU')+'</strong>'+progressBar(g.memory_total_bytes&&g.memory_used_bytes!=null?100*g.memory_used_bytes/g.memory_total_bytes:null)+'</span><b>'+humanBytes(g.memory_used_bytes)+'</b></a>').join('');
    panel.innerHTML='<div class="panel-heading"><h2>'+t('计算节点','Compute node')+'</h2><a href="#resources">'+t('资源详情','Details')+' →</a></div><div class="gpu-sub">'+esc(s.node??'')+' · '+localTime(s.sampled_at)+'</div>'+
      (cards||'<p class="live-hint">'+t('当前没有 GPU 采样。','No GPU readings available.')+'</p>')+
      '<div class="live-node-footer"><span>'+t('登记的工作负载','Registered workloads')+'</span><b>'+esc((s.workloads??[]).length)+'</b></div>';
  }catch(e){if(panel.isConnected&&!c.signal.aborted)panel.innerHTML=errorBox(e.message)+link('#resources',t('查看资源','View resources'))}
}
function projectMeasurement(project,workloads,field,format){
  if(project[field]!=null)return format(project[field]);
  const active=workloads.filter(w=>!pending(w)),sampled=active.filter(w=>w[field]!=null);
  if(!active.length)return '<span class="usage-muted">'+t('等待任务运行','Waiting for workload')+'</span>';
  if(!sampled.length)return '<span class="usage-muted">'+noSample()+'</span>';
  const sum=sampled.reduce((n,w)=>n+Number(w[field]),0);
  return format(sum)+'<small>'+t('部分采样','Partial sample')+' · '+sampled.length+'/'+active.length+'</small>';
}
function projectMetrics(projects,user,usage){
  if(!projects.length)return '';
  return '<div class="live-project-metrics" data-monitor-key="projects">'+projects.map(p=>{
    const workloads=usage.workloadGroups.get(p.project_id)??[];
    const procs=usage.processes.filter(v=>v.project_id===p.project_id);
    const cpuOnly=workloads.length&&workloads.every(w=>Number(w.gpus)===0)&&!procs.length&&workloads.every(w=>!w.gpu_uuids?.length);
    return '<article class="live-card project-usage" data-project-usage="'+esc(p.project_id)+'"><header><div><h3>'+workName(p,user)+'</h3><p>'+esc(p.owner)+' · '+esc(p.workload_count)+' '+t('项工作负载','workloads')+'</p></div>'+
      (cpuOnly?brief(t('仅 CPU','CPU only')):'')+'</header><dl class="live-facts usage-facts">'+
      fact(t('CPU 实测','Measured CPU'),projectMeasurement(p,workloads,'cpu_cores',numberOfCores))+
      fact(t('内存实测','Measured RAM'),projectMeasurement(p,workloads,'memory_bytes',humanBytes))+'</dl>'+
      resourceLines(workloads,procs,usage)+'</article>';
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
  return '<section class="live-card gpu-software" data-monitor-key="gpu-software"><div class="sectionhead"><h2>'+t('驱动与 CUDA','Driver & CUDA')+'</h2></div>'+
    '<dl class="live-facts driver-facts">'+
    fact(t('NVIDIA 驱动','NVIDIA driver'),version(node?.driver_version))+
    fact(t('驱动支持的最高 CUDA 版本','Maximum CUDA supported by driver'),version(node?.cuda_driver_max))+
    fact(t('节点 CUDA Toolkit（nvcc）','Node CUDA Toolkit (nvcc)'),version(node?.cuda_toolkit))+'</dl>'+
    '<p class="live-hint">'+t('日常运行 PyTorch，可在项目中选择适配 GPU 的 PyTorch 构建，并保留默认 Toolkit。上方的 CUDA 版本表示驱动支持能力；项目实际使用的构建见下方。','For PyTorch workloads, choose a GPU-enabled build for the project and keep the default toolkit. The driver CUDA level describes driver support; select a project to inspect its build.')+'</p>'+
    (picker||project?'<div class="project-build">'+picker+(project?'<dl class="live-facts">'+
      fact(t('项目 PyTorch 构建版本','Project PyTorch build'),version(build?.version))+
      fact(t('PyTorch 编译使用的 CUDA','CUDA used to build PyTorch'),torchBuildLabel(build))+
      fact(t('项目 CUDA Toolkit 设置','Project toolkit setting'),esc(project.cuda_toolkit||t('使用运行环境默认设置','Runtime default')))+'</dl>':'')+'</div>':'')+'</section>';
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
function renderResources(context,sample){
  const {user,project,route}=context,usage=buildUsage(sample);
  const projects=(sample.projects??[]).filter(p=>!project||p.project_id===project.id);
  const workloads=usage.workloads.filter(w=>!project||w.project_id===project.id);
  const stamp=t('最近采样','Last sample')+' · '+localTime(sample.sampled_at);
  const button=btn('refresh',t('刷新','Refresh'));
  const header=project?'<div class="sectionhead"><h2>'+t('项目资源','Project resources')+'</h2>'+button+'</div><p class="subtle">'+stamp+'</p>':title(t('计算资源','Compute resources'),stamp,button);
  return '<section data-resource-monitor>'+header+'<div data-monitor-key="poll-error" class="usage-refresh-error" role="status"></div>'+
    ((sample.errors??[]).length?'<details class="source-errors" data-monitor-key="sources"><summary>'+t('采集状态','Collection status')+' · '+sample.errors.length+'</summary>'+sample.errors.map(e=>'<p>'+esc(metricMessage(e))+'</p>').join('')+'</details>':'')+
    (project?'':gpuCards(sample,user,route.p.get('gpu'),usage))+softwarePanel(context)+
    '<section class="live-section usage-section" data-monitor-key="usage"><div class="sectionhead"><h2>'+t('项目资源占用','Project resource usage')+'</h2></div>'+
    projectMetrics(projects,user,usage)+(workloads.length?'<h3>'+t('任务明细','Workload details')+'</h3>':'')+workloadsTable(workloads,user,usage)+'</section></section>';
}
export async function resourceView(c){
  const [sample]=await Promise.all([api('/compute',{signal:c.signal}),readSoftware(c)]);
  return renderResources(c,sample);
}
function resourceKey(node){
  if(node.nodeType!==1)return '';
  for(const key of ['data-device','data-monitor-key','data-project-usage','data-workload','data-device-project','data-external-processes','data-process','data-action','href']){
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
      const [sample]=await Promise.all([api('/compute',{signal:c.signal}),
        Date.now()-c.softwareReadAt>=60000?readSoftware(c):null]);
      if(!root.isConnected||c.signal.aborted)return;
      const view=document.createElement('template');view.innerHTML=renderResources(c,sample);
      const focused=document.activeElement,hadFocus=root.contains(focused),x=window.scrollX,y=window.scrollY;
      const scrollers=[...root.querySelectorAll('.table-wrap')].map(el=>[el,el.scrollLeft,el.scrollTop]);
      reconcile(root,view.content.firstElementChild);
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
export async function jobsView(project,signal){
  const [{jobs,errors=[]},integrations]=await Promise.all([safeLoad(projectPath(project.id)+'/jobs',signal),api('/integrations',{signal}).catch(()=>({}))]);
  return '<div class="sectionhead"><h2>'+t('训练任务','Training jobs')+'</h2><div class="actions">'+(integrations.ondemand?external(integrations.ondemand,'Open OnDemand'):'')+btn('job-new',t('提交到队列','Submit to queue'),'',true)+'</div></div>'+errors.map(errorBox).join('')+
    (jobs?.length?'<div class="live-list">'+jobs.map(j=>{
      const running=!terminalState(j.state);
      return '<article class="live-row"><div class="row-major"><strong>'+esc(j.script??j.id)+'</strong><small>'+esc(j.scheduler_id??j.id)+' · '+localTime(j.created_at)+'</small><small>'+
        value(j.cpus)+' CPU · '+value(j.memory_mb)+' MiB · '+value(j.gpus)+' GPU'+(j.reason?' · '+esc(j.reason):'')+'</small></div>'+statePill(j.state)+
        '<div class="actions">'+btn('job-logs',t('日志','Logs'),j.id)+(running?btn('job-cancel',t('取消任务','Cancel job'),j.id):'')+'</div></article>';
    }).join('')+'</div>':empty(t('这个项目暂无训练任务。','No training jobs in this project.')));
}
export async function jupyterView(project,signal,terminal=false){
  const s=await safeLoad(projectPath(project.id)+'/jupyter',signal);
  const running=String(s.state).toUpperCase()==='RUNNING',stopped=terminalState(s.state);
  if(terminal)return '<div class="sectionhead"><h2>'+t('项目终端','Project terminal')+'</h2>'+statePill(s.state)+'</div>'+
    '<p>'+t('命令在服务器的 /workspace 执行。可用 pip install 安装 PyPI 包或项目里的 wheel，依赖按项目和 Python 环境保存。','Run commands in /workspace on the server. Use pip install with PyPI or local wheels. Dependencies are saved per project and Python environment.')+'</p>'+
    (s.available&&s.transport==='ssh'?btn('jupyter-terminal',t('打开项目终端','Open project terminal'),'',true)+
    (running?btn('jupyter-stop',t('结束共享会话','Stop shared session')):'')+'<p class="live-hint">'+
    t('终端与 JupyterLab 共用项目会话。首次打开申请 1 核并自动分配内存。用完后可在此结束共享会话。','The terminal shares this project’s JupyterLab session. A new session requests one CPU with automatic memory allocation. Stop the shared session here when you finish.')+'</p>':
    empty(t('当前服务器未启用隔离终端。','The project terminal is unavailable on this server.')));
  return '<div class="sectionhead"><h2>JupyterLab</h2>'+statePill(s.state)+'</div>'+
    (s.reason?'<p class="live-hint">'+esc(s.reason)+'</p>':'')+
    '<dl class="live-facts">'+fact(t('账号','Account'),esc(project.owner))+fact(t('项目目录','Project directory'),esc(project.display_path??project.path??project.name))+
    fact(t('项目解释器','Project interpreter'),esc(project.runtime_label||project.runtime_python||t('默认 Python','Default Python')))+fact(t('当前内存','Memory in use'),humanBytes(s.memory_bytes))+fact(t('资源限额','Resource request'),value(s.cpus)+' CPU · '+value(s.memory_mb)+' MiB · '+value(s.gpus)+' GPU')+'</dl>'+
    '<div class="actions">'+(running&&s.url?external(s.url,t('打开 JupyterLab','Open JupyterLab')):'')+
    (running&&s.available?btn('jupyter-ide',t('连接 VS Code / PyCharm','Connect VS Code / PyCharm'),'',true):'')+
    (stopped&&s.available?btn('jupyter-start',t('启动会话','Start session'),'',true):'')+
    (!stopped&&s.available&&s.state!=='UNKNOWN'&&s.state!=='STOPPING'?btn('jupyter-stop',t('停止并释放资源','Stop and release')):'')+btn('refresh',t('刷新状态','Refresh status'))+'</div>'+
    (running&&s.command?'<section class="live-section"><h3>'+t('账号连接命令','Account connection command')+'</h3><pre class="live-code" id="jupyter-command">'+esc(s.command)+'</pre>'+btn('jupyter-copy',t('复制命令','Copy command'))+'</section>':'')+
    (!s.available&&!s.reason?errorBox(t('服务器尚未配置 JupyterHub。','JupyterHub is not configured on this server.')):'');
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
export async function computeAction(action,id,{project,refresh,navigate,route}){
  if(action==='gpu-history'){openHistory(id);return}
  const url=projectPath(project.id);
  if(action==='job-new'){
    if(!project.runtime_user){modal({name:t('任务调度尚未就绪','Scheduler not ready'),fields:'<p>'+t('这个项目尚未分配 Linux 运行身份。请在 Ubuntu 节点启用项目隔离和 Slurm 后重试。','This project does not yet have a Linux runtime identity. Configure project isolation and Slurm on the Ubuntu node, then retry.')+'</p>'});return}
    const resources=await resourceFields(project),idempotencyKey=crypto.randomUUID();
    modal({name:t('提交训练任务','Submit training job'),fields:field(t('项目中的脚本路径','Script path in project'),input('script',id||'','text','placeholder="train.py" required'))+
      field(t('脚本参数 · 每行一个','Script arguments · one per line'),'<textarea name="args" rows="2" placeholder="--epochs&#10;10"></textarea>')+resources,init:(_d,f)=>toggleGpu(f),onChange:toggleGpu,
      submit:t('提交到队列','Submit to queue'),onSave:async f=>{const args=val(f,'args').split(/\r?\n/).filter(Boolean);
        await api(url+'/jobs',{method:'POST',idempotencyKey,body:{script:val(f,'script').trim(),args,...resourceRequest(f)}});if(route.p.get('tab')==='jobs')await refresh();else navigate('project',{id:project.id,tab:'jobs'})}});
    return;
  }
  if(action==='job-cancel'||action==='jupyter-stop'){
    const job=action==='job-cancel',label=job?t('取消任务','Cancel job'):t('停止 Jupyter 会话','Stop Jupyter session');
    modal({name:label,fields:'<p>'+esc(job?id:project.name)+'</p>',submit:label,onSave:async()=>{
      await api(job?url+'/jobs/'+encodeURIComponent(id)+'/cancel':url+'/jupyter',{method:job?'POST':'DELETE'});await refresh()}});
    return;
  }
  if(action==='job-logs'){
    const data=await api(url+'/jobs/'+encodeURIComponent(id)+'/logs');
    modal({name:t('任务日志','Job log'),fields:'<pre class="live-code">'+esc(data.text||t('尚无输出','No output yet'))+'</pre>'+
      (data.truncated?'<p>'+t('只显示最近的日志。','Showing the latest log output.')+'</p>':'')});return;
  }
  if(action==='jupyter-start'){
    const fields=await resourceFields(project,true),idempotencyKey=crypto.randomUUID();
    modal({name:t('启动 JupyterLab','Start JupyterLab'),fields,init:(_d,f)=>toggleGpu(f),onChange:toggleGpu,submit:t('启动会话','Start session'),onSave:async f=>{
      await api(url+'/jupyter',{method:'POST',idempotencyKey,body:resourceRequest(f)});await refresh()}});return;
  }
  if(action==='jupyter-terminal'){
    const state=await ensureProjectSession(project,undefined,true);
    const connection=await api(url+'/jupyter/ide',{method:'POST'});
    const address=await notebookAddress(connection);address.pathname='/static/terminal/index.html';
    address.searchParams.set('token',connection.token);address.searchParams.set('lang',t('zh','en'));
    address.searchParams.set('project',project.name);address.searchParams.set('runtime',state.project_python||project.runtime_label||project.runtime_python||'Python');
    modal({name:t('项目终端','Project terminal'),fields:tunnelSummary(connection)+external(address.href,t('进入终端窗口','Enter terminal window'))});
    return;
  }
  if(action==='jupyter-ide'){
    const connection=await api(url+'/jupyter/ide',{method:'POST'});
    const address=await notebookAddress(connection);address.searchParams.set('token',connection.token);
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
