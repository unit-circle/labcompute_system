import {api, projectPath, t, esc, title, btn, link, hashLink, errorBox, empty, field, input, select, val, num, humanBytes, localTime, modal, toast, external} from './live-base.js';

import {openHistory} from './live-history.js';

const statusNames={
  PENDING:['排队中','Queued'],CONFIGURING:['准备中','Preparing'],RUNNING:['运行中','Running'],COMPLETING:['正在结束','Finishing'],
  COMPLETED:['已完成','Completed'],CANCELLED:['已取消','Cancelled'],FAILED:['失败','Failed'],TIMEOUT:['已超时','Timed out'],
  STOPPED:['已停止','Stopped'],STOPPING:['正在停止','Stopping'],UNKNOWN:['状态未知','Unknown'],SUBMITTED:['已提交','Submitted']
};
const stateText=v=>{const pair=statusNames[String(v??'').toUpperCase()];return pair?t(...pair):v||'—'};
const sourceLabels={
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

export function gpuCards(snapshot,user,selectedGpu=''){
  const gpus=snapshot.gpus??[];
  if(!gpus.length)return empty(t('当前没有可显示的 GPU 采样。','No GPU readings are available.'));
  return '<div class="live-gpus">'+gpus.map(g=>{
    const reserved=(snapshot.workloads??[]).filter(w=>(w.allocated_gpu_uuids??[]).includes(g.uuid));
    const requested=(snapshot.workloads??[]).filter(w=>w.requested_gpu_uuid===g.uuid);
    const measured=g.processes??[];
    const row=p=>(p.owner===user.id&&p.project_id?'<a href="'+esc(hashLink('project',{id:p.project_id,tab:'jobs'}))+'">'+esc(p.project_name??p.project_id)+'</a>':esc(p.project_name??t('未归属','Unattributed')))+' <small>'+esc(p.owner??'')+'</small>';
    const memory=g.memory_total_bytes&&g.memory_used_bytes!=null?100*g.memory_used_bytes/g.memory_total_bytes:null;
    return '<article class="live-card gpu-card"><div class="live-kicker">GPU '+value(g.index)+'</div><h3>'+esc(g.name??g.uuid??'GPU')+'</h3>'+
      '<strong class="gpu-major">'+humanBytes(g.memory_used_bytes)+' <small>/ '+humanBytes(g.memory_total_bytes)+'</small></strong>'+progressBar(memory)+
      '<dl class="live-facts compact">'+fact(t('利用率','Utilization'),pct(g.utilization_pct))+fact(t('温度','Temperature'),value(g.temperature_c,' °C'))+fact(t('功耗','Power'),value(g.power_w,' W'))+'</dl>'+
      (g.uuid?btn('gpu-history',t('历史趋势','History'),g.uuid):'')+'<details class="live-details"'+(selectedGpu===g.uuid?' open':'')+'><summary>'+t('项目与进程','Projects and processes')+'</summary><p class="mono">'+esc(g.uuid??'—')+'</p>'+
      '<h4>'+t('已分配','Allocated')+'</h4>'+(reserved.length?reserved.map(p=>'<div class="metric-line">'+row(p)+'</div>').join(''):'<p class="subtle">'+((snapshot.workloads??[]).some(w=>w.gpus>0&&w.allocated_gpu_uuids==null)?t('部分作业尚无分配回执','Some allocation receipts are unavailable'):t('无已登记的分配','No registered allocations'))+'</p>')+
      '<h4>'+t('申请使用','Requested')+'</h4>'+(requested.length?requested.map(p=>'<div class="metric-line">'+row(p)+'</div>').join(''):'<p class="subtle">—</p>')+
      '<h4>'+t('采样到的进程','Observed processes')+'</h4>'+(measured.length?measured.map(p=>'<div class="metric-line">'+row(p)+' <b>'+humanBytes(p.memory_bytes)+'</b></div>').join(''):'<p class="subtle">'+(g.process_sample_available===false?t('GPU 进程采样不可用','Process sampling unavailable'):t('采样时没有计算进程','No compute processes at this sample'))+'</p>')+'</details></article>';
  }).join('')+'</div>';
}
function workloadsTable(list,user){
  if(!list.length)return empty(t('当前没有已登记的工作负载。','No registered workloads.'));
  const headers=[t('项目 / 账号','Project / account'),t('任务','Workload'),t('状态','State'),t('CPU 实测','CPU used'),t('内存实测','Memory used'),t('GPU 申请 / 分配','GPU request / allocation')];
  return '<div class="table-wrap"><table><thead><tr>'+headers.map(k=>'<th>'+k+'</th>').join('')+'</tr></thead><tbody>'+list.map(w=>{
    const name=w.project_name??w.project_id??'—',url=hashLink('project',{id:w.project_id,tab:w.kind==='jupyter'?'jupyter':'jobs'});
    const project=w.owner===user.id?'<a href="'+esc(url)+'">'+esc(name)+'</a>':esc(name);
    const cpu=w.cpu_cores==null?'—':Number(w.cpu_cores).toFixed(2)+' '+t('核','cores');
    return '<tr><td><strong>'+project+'</strong><small>'+esc(w.owner??'')+'</small></td><td>'+esc(w.kind==='jupyter'?'JupyterLab':t('训练任务','Job'))+'<small>'+esc(w.id)+'</small></td><td>'+statePill(w.state)+'</td><td>'+cpu+'<small>'+t('申请','Requested')+' '+value(w.cpus)+'</small></td><td>'+humanBytes(w.memory_bytes)+(w.metrics_reason?'<small>'+esc(metricMessage(w.metrics_reason))+'</small>':'')+'</td><td>'+(w.gpus?esc(w.requested_gpu_uuid??(w.gpus+' GPU'))+'<small>'+((w.allocated_gpu_uuids??[]).length?w.allocated_gpu_uuids.map(esc).join('<br>'):t('分配明细未知','Allocation details unavailable'))+'</small>':'CPU')+'</td></tr>';
  }).join('')+'</tbody></table></div>';
}
export async function dashboardMetrics(c){
  const panel=document.querySelector('#workspace-devices');if(!panel)return;
  try{
    const s=await api('/compute',{signal:c.signal});
    if(!panel.isConnected||c.signal.aborted)return;
    const cards=(s.gpus??[]).map(g=>'<a class="live-node-row" href="'+esc(hashLink('resources',{gpu:g.uuid??''}))+'"><span class="gpunum">'+esc(g.index==null?'—':String(g.index).padStart(2,'0'))+'</span><span><strong>'+esc(g.name??'GPU')+'</strong>'+progressBar(g.memory_total_bytes&&g.memory_used_bytes!=null?100*g.memory_used_bytes/g.memory_total_bytes:null)+'</span><b>'+humanBytes(g.memory_used_bytes)+'</b></a>').join('');
    panel.innerHTML='<div class="panel-heading"><h2>'+t('计算节点','Compute node')+'</h2><a href="#resources">'+t('资源详情','Details')+' →</a></div><div class="gpu-sub">'+esc(s.node??'')+' · '+localTime(s.sampled_at)+'</div>'+
      (cards||'<p class="live-hint">'+t('当前没有 GPU 采样。','No GPU readings available.')+'</p>')+
      '<div class="live-node-footer"><span>'+t('登记的工作负载','Registered workloads')+'</span><b>'+esc((s.workloads??[]).length)+'</b></div>';
  }catch(e){if(panel.isConnected&&!c.signal.aborted)panel.innerHTML=errorBox(e.message)+link('#resources',t('查看资源','View resources'))}
}
function projectMetrics(s,user){
  const projects=s.projects??[];
  if(!projects.length)return '';
  return '<div class="live-project-metrics">'+projects.map(p=>{
    const gpus=p.allocated_gpu_uuids??[];
    const title=p.owner===user.id?'<a href="'+esc(hashLink('project',{id:p.project_id,tab:'resources'}))+'">'+esc(p.project_name??p.project_id)+'</a>':esc(p.project_name??p.project_id);
    const matched=(s.gpus??[]).flatMap(g=>g.processes??[]).filter(v=>v.project_id===p.project_id);
    const hasGpuRequest=(s.workloads??[]).some(w=>w.project_id===p.project_id&&w.gpus>0);
    const sampled=matched.filter(x=>x.memory_bytes!=null),bytes=sampled.reduce((n,v)=>n+Number(v.memory_bytes),0);
    const memory=sampled.length&&sampled.length===matched.length?humanBytes(bytes):'—';
    return '<article class="live-card"><h3>'+title+'</h3><p>'+esc(p.owner)+' · '+esc(p.workload_count)+' '+t('项工作负载','workloads')+'</p><dl class="live-facts">'+
      fact(t('CPU 实测','CPU used'),p.cpu_cores==null?'—':Number(p.cpu_cores).toFixed(2)+' '+t('核','cores'))+fact(t('内存实测','Memory used'),humanBytes(p.memory_bytes))+
      fact(t('GPU 分配','GPU allocation'),gpus.length?gpus.map(esc).join('<br>'):p.allocation_complete===false?t('分配明细未知','Allocation details unavailable'):'—')+
      fact(t('已观测进程显存','Observed process VRAM'),hasGpuRequest?memory:'—')+'</dl></article>';
  }).join('')+'</div>';
}
export async function resourceView({signal,user,project=null,route}){
  const sample=await safeLoad('/compute',signal);
  const s=project?{...sample,workloads:(sample.workloads??[]).filter(w=>w.project_id===project.id),projects:(sample.projects??[]).filter(p=>p.project_id===project.id)}:sample;
  const header=project?'<div class="sectionhead"><h2>'+t('项目资源','Project resources')+'</h2>'+btn('refresh',t('刷新','Refresh'))+'</div><p class="subtle">'+t('最近采样','Last sample')+' · '+localTime(s.sampled_at)+'</p>':title(t('计算资源','Compute resources'),t('最近采样','Last sample')+' · '+localTime(s.sampled_at),btn('refresh',t('刷新','Refresh')));
  return header+((s.errors??[]).length?'<details class="source-errors" open><summary>'+t('采集状态','Collection status')+'</summary>'+s.errors.map(e=>'<p>'+esc(metricMessage(e))+'</p>').join('')+'</details>':'')+
    (project?'':gpuCards(s,user,route.p.get('gpu')))+'<section class="live-section"><div class="sectionhead"><h2>'+t('项目资源占用','Project resource usage')+'</h2></div>'+projectMetrics(s,user)+workloadsTable(s.workloads??[],user)+'</section>';
}
async function resourceFields(preferred){
  const snapshot=await api('/compute'),choices=snapshot.gpu_choices??[];
  const names=new Map((snapshot.gpus??[]).map(g=>[g.uuid,'GPU '+g.index+' · '+(g.name??g.uuid)]));
  const prefer=(snapshot.gpus??[]).find(g=>g.index===preferred)?.uuid;
  const devices=[['cpu','CPU'],['auto',t('由调度器分配 GPU','Let scheduler assign GPUs')],...choices.map(g=>[g.uuid,names.get(g.uuid)??g.uuid])];
  return '<div class="live-form-grid">'+field(t('CPU 核数','CPU cores'),input('cpus',1,'number','min="1" required'))+
    field(t('内存（MiB）','Memory (MiB)'),input('memory_mb',1024,'number','min="64" required'))+
    field(t('计算设备','Compute device'),select('device',devices,prefer&&choices.some(g=>g.uuid===prefer)?prefer:preferred==null?'cpu':'auto'))+
    field(t('自动分配 GPU 数量','Automatic GPU count'),input('gpu_count',1,'number','min="1" max="256" required'))+
    field(t('时限（分钟）','Time limit (minutes)'),input('time_minutes',60,'number','min="1" required'))+'</div>';
}
function toggleGpu(f){const auto=val(f,'device')==='auto';f.elements.gpu_count.disabled=!auto;f.elements.gpu_count.closest('label').hidden=!auto}
const resourceRequest=f=>{const d=val(f,'device');return {cpus:num(f,'cpus'),memory_mb:num(f,'memory_mb'),gpus:d==='cpu'?0:d==='auto'?num(f,'gpu_count'):1,gpu_uuid:['cpu','auto'].includes(d)?null:d,time_minutes:num(f,'time_minutes')}};
export async function jobsView(project,signal){
  const [{jobs,errors=[]},integrations]=await Promise.all([safeLoad(projectPath(project.id)+'/jobs',signal),api('/integrations',{signal}).catch(()=>({}))]);
  return '<div class="sectionhead"><h2>'+t('训练任务','Training jobs')+'</h2><div class="actions">'+(integrations.ondemand?external(integrations.ondemand,'Open OnDemand'):'')+btn('job-new',t('提交任务','Submit job'),'',true)+'</div></div>'+errors.map(errorBox).join('')+
    (jobs?.length?'<div class="live-list">'+jobs.map(j=>{
      const running=!['COMPLETED','CANCELLED','FAILED','TIMEOUT','STOPPED'].includes(String(j.state).toUpperCase());
      return '<article class="live-row"><div class="row-major"><strong>'+esc(j.script??j.id)+'</strong><small>'+esc(j.scheduler_id??j.id)+' · '+localTime(j.created_at)+'</small><small>'+
        value(j.cpus)+' CPU · '+value(j.memory_mb)+' MiB · '+value(j.gpus)+' GPU'+(j.reason?' · '+esc(j.reason):'')+'</small></div>'+statePill(j.state)+
        '<div class="actions">'+btn('job-logs',t('日志','Logs'),j.id)+(running?btn('job-cancel',t('取消任务','Cancel job'),j.id):'')+'</div></article>';
    }).join('')+'</div>':empty(t('这个项目暂无训练任务。','No training jobs in this project.')));
}
export async function jupyterView(project,signal){
  const s=await safeLoad(projectPath(project.id)+'/jupyter',signal);
  const running=String(s.state).toUpperCase()==='RUNNING',stopped=['STOPPED','COMPLETED','FAILED','CANCELLED','TIMEOUT'].includes(String(s.state).toUpperCase());
  return '<div class="sectionhead"><h2>JupyterLab</h2>'+statePill(s.state)+'</div>'+
    (s.reason?'<p class="live-hint">'+esc(s.reason)+'</p>':'')+
    '<dl class="live-facts">'+fact(t('账号','Account'),esc(project.owner))+fact(t('项目目录','Project directory'),esc(project.path??project.name))+
    fact(t('资源限额','Resource request'),value(s.cpus)+' CPU · '+value(s.memory_mb)+' MiB · '+value(s.gpus)+' GPU')+'</dl>'+
    '<div class="actions">'+(running&&s.url?external(s.url,t('打开 JupyterLab','Open JupyterLab')):'')+
    (stopped&&s.available?btn('jupyter-start',t('启动会话','Start session'),'',true):'')+
    (!stopped&&s.available&&s.state!=='UNKNOWN'&&s.state!=='STOPPING'?btn('jupyter-stop',t('停止并释放资源','Stop and release')):'')+btn('refresh',t('刷新状态','Refresh status'))+'</div>'+
    (running&&s.command?'<section class="live-section"><h3>'+t('账号连接命令','Account connection command')+'</h3><pre class="live-code" id="jupyter-command">'+esc(s.command)+'</pre>'+btn('jupyter-copy',t('复制命令','Copy command'))+'</section>':'')+
    (!s.available&&!s.reason?errorBox(t('服务器尚未配置 JupyterHub。','JupyterHub is not configured on this server.')):'');
}
export async function computeAction(action,id,{project,refresh,navigate,route}){
  if(action==='gpu-history'){openHistory(id);return}
  const url=projectPath(project.id);
  if(action==='job-new'){
    if(!project.runtime_user){modal({name:t('任务调度尚未就绪','Scheduler not ready'),fields:'<p>'+t('这个项目尚未分配 Linux 运行身份。请在 Ubuntu 节点启用项目隔离和 Slurm 后重试。','This project does not yet have a Linux runtime identity. Configure project isolation and Slurm on the Ubuntu node, then retry.')+'</p>'});return}
    const resources=await resourceFields(project.gpu),idempotencyKey=crypto.randomUUID();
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
    const fields=await resourceFields(project.gpu),idempotencyKey=crypto.randomUUID();
    modal({name:t('启动 JupyterLab','Start JupyterLab'),fields,init:(_d,f)=>toggleGpu(f),onChange:toggleGpu,submit:t('启动会话','Start session'),onSave:async f=>{
      await api(url+'/jupyter',{method:'POST',idempotencyKey,body:resourceRequest(f)});await refresh()}});return;
  }
  if(action==='jupyter-copy'){
    const command=document.querySelector('#jupyter-command')?.textContent;if(!command)return;
    if(navigator.clipboard){await navigator.clipboard.writeText(command);toast(t('命令已复制','Command copied'))}
    else toast(t('请选中命令后复制。','Select the command to copy it.'));
  }
}
