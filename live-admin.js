import {pages,groupName} from './live-navigation.js';
import {api,endpoint,t,esc,title,btn,empty,field,input,select,val,humanBytes,localTime,modal,toast,external,roleName} from './live-base.js';

const canManage=(actor,row)=>actor.id!==row.id&&(actor.role==='owner'&&row.role!=='owner'||actor.role==='admin'&&row.role==='member');
export async function accountsView({user,signal}){
  const {accounts}=await api('/accounts',{signal});
  const enabled=accounts.filter(row=>row.enabled).length;
  return title(t('账号与角色','Accounts & roles'),t('共 '+accounts.length+' 个账号 · '+enabled+' 个启用 · '+(accounts.length-enabled)+' 个停用',accounts.length+' accounts · '+enabled+' enabled · '+(accounts.length-enabled)+' disabled'),btn('account-new',t('创建成员账号','Create member'),'',true))+
    '<div class="roster-tools"><label class="filterbox"><input data-filter="accounts" type="search" placeholder="'+t('搜索账号或姓名','Search account or name')+'" aria-label="'+t('搜索账号','Find account')+'"></label>'+
    '<select data-roster aria-label="'+t('筛选账号','Filter accounts')+'"><option value="">'+t('全部账号','All accounts')+'</option><option value="member">'+roleName('member')+'</option><option value="admin">'+roleName('admin')+'</option><option value="disabled">'+t('已停用','Disabled')+'</option></select>'+
    (user.role==='owner'?'<a href="#invitation">'+t('成员接入','Member access')+' →</a>':'')+'</div><div class="live-list" id="accounts-list">'+accounts.map(row=>{
      const manage=canManage(user,row);
      return '<article class="live-row" data-roster-role="'+esc(row.role)+'" data-disabled="'+(!row.enabled)+'" data-search="'+esc((row.id+' '+row.label).toLowerCase())+'"><span class="live-avatar">'+esc(row.id.slice(0,2).toUpperCase())+'</span><div class="row-major"><strong>'+esc(row.label||row.id)+'</strong><small>'+esc(row.id)+'</small></div><span class="live-pill">'+roleName(row.role)+'</span><span class="live-pill '+(row.enabled?'good':'')+'">'+(row.enabled?t('启用','Enabled'):t('停用','Disabled'))+'</span><div class="actions">'+
        (manage?((user.role==='owner'?btn('account-role',row.role==='admin'?t('撤销管理员','Revoke admin'):t('设为管理员','Make admin'),row.id,'','data-role="'+(row.role==='admin'?'member':'admin')+'"'):'')+
          btn('account-state',row.enabled?t('停用','Disable'):t('启用','Enable'),row.id,false,'data-enable="'+(!row.enabled)+'"')+btn('account-delete',t('销户','Delete account'),row.id)):'')+'</div></article>';
    }).join('')+'</div><p data-none="accounts" hidden>'+t('没有匹配的账号','No matching accounts')+'</p>';
}
const textState=v=>v===true?t('已连接','Available'):v===false?t('未配置或不可用','Unavailable'):esc(v?.reason??v?.state??v??'—');
function capacityBar(usage){
  const u=usage??{};
  if(!Number.isFinite(u.total)||!Number.isFinite(u.used)||u.total<=0)
    return '<span class="live-hint">'+t('容量暂不可用','Capacity unavailable')+'</span>';
  const pct=Math.min(100,Math.max(0,100*u.used/u.total));
  return '<div class="volume-readout"><span>'+t('已用','Used')+' <b>'+humanBytes(u.used)+'</b> / '+humanBytes(u.total)+'</span><span>'+t('可用','Available')+' <b>'+humanBytes(u.free)+'</b></span></div>'+
    '<div class="drive-bar"><meter min="0" max="100" high="85" optimum="0" value="'+pct+'" aria-label="'+t('已用空间','Space used')+'"></meter><b>'+(pct>0&&pct<0.1?'&lt;0.1':pct.toFixed(1))+'%</b></div>';
}
function driveMap(storage){
  const volumes=storage?.volumes??[];
  if(!volumes.length)return '';
  const labels=v=>[v.mount==='/'?t('系统','System'):'',v.mount===storage.project_mount?t('成员项目','Projects'):''].filter(Boolean);
  return '<div class="drive-map">'+volumes.filter(v=>!v.mount?.startsWith('/boot')||v.mount===storage.project_mount)
    .sort((a,b)=>Number(b.mount===storage.project_mount)-Number(a.mount===storage.project_mount))
    .map(v=>'<section><h3><code>'+esc(v.mount)+'</code> <small>'+esc(labels(v).join(' · ')||t('挂载卷','Volume'))+'</small></h3>'+capacityBar(v.usage)+'</section>').join('')+'</div>';
}
function runtimeRow(label,value,ok){
  return '<div class="runtime-row"><dt>'+label+'</dt><dd class="'+(ok===true?'is-ready':ok===false?'is-caution':'')+'">'+esc(value)+'</dd></div>';
}
function runtimePanel(data,owner){
  const {isolated,slurm,ssh_notebooks:ssh,hub,personal:p}=data;
  const state=flag=>flag?t('已配置','Configured'):t('未就绪','Not ready');
  const volumeTitle=(label,usage)=>'<h3>'+label+(usage?.mount?' · <code>'+esc(usage.mount)+'</code>'+(usage.mount==='/'?t('（系统盘）',' (system)'):''):'')+'</h3>';
  const project='<section class="live-card runtime-summary"><div class="sectionhead"><h2>'+t('成员项目','Member projects')+'</h2><a href="#sessions">'+t('我的任务与会话','My jobs & sessions')+' →</a></div>'+
    '<dl>'+runtimeRow(t('Linux 运行身份','Linux identity'),isolated?t('已配置隔离助手','Isolation helper configured'):t('共用服务账号','Shared service account'),isolated)+
    runtimeRow('Jupyter',ssh?t('SSH 项目会话','SSH project sessions'):hub?'JupyterHub':state(false),ssh||hub)+
    runtimeRow(t('Slurm 批处理','Slurm batch jobs'),state(slurm),slurm)+'</dl>'+
    (!isolated?'<p class="runtime-note">'+t('当前项目共用 Linux 服务账号。开放多人运行代码前，请先配置独立运行身份和资源限额。','Projects share a Linux service account. Set up isolated identities and resource limits before allowing multiple users to run code.')+'</p>':'')+
    volumeTitle(t('项目所在卷','Project volume'),data.project_volume)+capacityBar(data.project_volume)+'<a href="#storage">'+t('查看挂载点与磁盘','View mounts and disks')+' →</a></section>';
  let personal='';
  if(owner&&p){
    const active=p.state==='active';
    const statuses={active:t('运行中','Running'),inactive:t('已停止','Stopped'),activating:t('启动中','Starting'),failed:t('启动失败','Failed')};
    const endpoint=p.local_port?'http://127.0.0.1:'+p.local_port:'';
    const paths={projects:t('项目代码','Code'),notebooks:'Notebook',datasets:t('数据集','Datasets'),models:t('模型权重','Weights'),runs:t('训练结果','Runs'),environments:t('Python 环境','Environments'),packages:t('安装包','Packages'),cache:t('缓存','Cache')};
    personal='<section class="live-card runtime-summary" data-personal-runtime><div class="sectionhead"><h2>'+t('个人 Jupyter','Personal Jupyter')+'</h2><span class="live-pill">'+t('仅群主可见','Owner only')+'</span></div>'+
      '<dl>'+runtimeRow(t('服务器进程','Server process'),statuses[p.state]??t('状态未知','Unknown'),active)+
      runtimeRow(t('开机自启','Start at boot'),p.startup==='enabled'?t('已开启','Enabled'):p.startup==='disabled'?t('已关闭','Disabled'):'—',p.startup==='enabled')+
      runtimeRow(t('工作目录','Working directory'),p.root)+'</dl>'+
      '<p class="live-hint">'+t('个人环境独立于成员项目。只在维护电脑上使用 SSH 隧道和个人令牌。','Separate from member projects. Use the SSH tunnel and a personal token on your maintenance computer.')+'</p>'+
      (endpoint?'<div class="runtime-endpoint"><code>'+esc(endpoint)+'</code>'+btn('ops-copy-url',t('复制本机地址','Copy local URL'))+'</div>':'')+
      volumeTitle(t('个人目录所在卷','Personal workspace volume'),p.capacity)+capacityBar(p.capacity)+'</section>'+
      '<section class="live-card folder-guide"><div class="sectionhead"><h2>'+t('个人目录','Personal folders')+'</h2><code>'+esc(p.root)+'</code></div><div>'+
      p.folders.filter(name=>Object.hasOwn(paths,name)).map(name=>'<div><code>'+esc(name)+'/</code><span>'+paths[name]+'</span></div>').join('')+
      '</div>'+(!p.folders.length?empty(t('没有找到可用目录，请检查挂载点。','No folders found. Check the mount.')):'')+'</section>';
  }
  return '<div class="runtime-grid">'+project+personal+'</div>';
}

function storagePanel(storage){
  const s=storage??{}, unknown=t('当前未取得读数','Reading unavailable');
  const table=(headers,rows,numeric)=>'<div class="inventory-scroll"><table class="inventory-table"><thead><tr>'+
    headers.map((h,i)=>'<th scope="col" class="'+(numeric.includes(i)?'quantity':'')+'">'+esc(h)+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr><th scope="row">'+esc(row[0]??'—')+'</th>'+row.slice(1).map((cell,i)=>
      '<td class="'+(numeric.includes(i+1)?'quantity':'')+'">'+esc(cell??'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  return '<section class="live-card storage-inventory"><h2>'+t('存储清单','Storage inventory')+'</h2><h3>'+t('文件系统','Filesystems')+'</h3>'+
    (s.volumes?.length?table([t('挂载点','Mount'),t('设备','Device'),t('已用','Used'),t('可用','Available'),t('容量','Capacity')],
    s.volumes.map(v=>[v.mount+(s.project_mount===v.mount?t(' · 项目所在卷',' · Project volume'):''),v.device,humanBytes(v.usage?.used),humanBytes(v.usage?.free),humanBytes(v.usage?.total)]),[2,3,4]):empty(unknown))+
    '<details><summary>'+t('块设备与分区','Block devices and partitions')+'</summary>'+
    table([t('设备','Device'),t('上级设备','Parent'),t('类型','Type'),t('容量','Capacity')],(s.devices??[]).map(d=>[d.name,d.parent,d.type,humanBytes(d.size)]),[3])+'</details><h3>'+
    t('RAID 控制器物理盘','Physical drives behind RAID')+'</h3>'+
    (s.raid?.drives?.length?table([t('槽位','Slot'),t('控制器','Controller'),t('型号','Model'),t('接口','Interface'),t('容量','Capacity'),t('状态','State')],s.raid.drives.map(d=>[d.slot,d.controller,d.model,d.interface,d.size,d.state]),[4]):empty(t('尚未读取到 RAID 控制器的物理盘清单。','Physical drive inventory is unavailable.')))+'</section>';
}
const nodeFact=(k,v)=>'<div><dt>'+esc(k)+'</dt><dd>'+v+'</dd></div>';
function auditPanel(items){
  const actions={create:t('已创建','Created'),enable:t('已启用','Enabled'),disable:t('已停用','Disabled'),role:t('已更新','Updated'),password:t('已更新','Updated'),delete:t('已删除','Deleted'),requested:t('已请求','Requested'),accepted:t('已接受','Accepted'),failed:t('失败','Failed'),created:t('已创建','Created'),deleted:t('已删除','Deleted')};
  const rows=items.map(r=>{
    const parts=String(r.action??'').split(/[. :/]/),last=parts.at(-1);
    return '<tr><td>'+esc(localTime(r.created))+'</td><td>'+esc(r.actor)+'</td><td>'+esc(r.action)+'</td><td>'+esc(r.target)+'</td><td>'+esc(actions[last]??'—')+'</td></tr>';
  }).join('');
  return '<details class="live-card live-audit"><summary>'+t('最近的管理操作','Recent administrative operations')+' · '+items.length+'</summary>'+
    (rows?'<div class="table-wrap"><table><thead><tr>'+[t('时间','Time'),t('账号','Actor'),t('操作','Action'),t('对象','Target'),t('结果','Outcome')].map(l=>'<th>'+l+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>':empty(t('暂无操作记录。','No administrative operations yet.')))+'</details>';
}

function imageInventory(images){
  return '<section class="live-section"><h2>'+t('受管镜像','Managed images')+'</h2>'+
    (images.length?images.map(i=>'<article class="live-entry"><strong>'+esc(i.reference)+'</strong>'+
      (i.containers.length?'<small>'+t('使用此镜像的容器','Containers using this image')+' · '+esc(i.containers.join('、'))+'</small>':'')+
      (i.templates.length?'<small>'+t('引用此镜像的模板','Templates using this image')+' · '+esc(i.templates.join('、'))+'</small>':'')+
      '<div class="actions">'+btn('ops-image-detail',t('镜像详情','Image details'),i.key)+'</div></article>').join(''):
      empty(t('当前没有受管容器或模板引用的镜像。','No images referenced by managed containers or templates.')))+'</section>';
}
function bindingPanel(item){
  const labels={configured:t('已配置','Configured'),partial:t('部分配置可识别','Partially identified'),none:t('未配置 GPU 绑定','No GPU binding configured'),
    unknown:t('GPU 配置缺失或无法确认','GPU configuration unavailable or incomplete'),conditional:t('可见设备已声明，运行时未确认','Visibility declared; runtime unconfirmed')};
  const names={docker:'Docker DeviceRequests',toolkit:'NVIDIA Container Toolkit',cdi:'CDI','device-node':t('设备节点映射','Device node mapping')};
  const values=item.gpu.bindings.map(b=>{
    const selected=b.mode==='devices'?b.devices.join(', '):b.mode==='all'?t('全部 GPU','All GPUs'):
      b.mode==='count'?t('自动选择','Automatic selection')+' · '+b.count+' GPU':b.mode==='none'?t('无','None'):t('无法识别','Unrecognized');
    return '<article class="live-entry"><strong>'+esc(selected)+'</strong><small>'+esc(names[b.source]??'—')+
      (b.conditional?' · '+t('运行时未确认','Runtime unconfirmed'):'')+'</small></article>';
  }).join('');
  return '<h3>'+esc(item.name||item.id)+'</h3><dl class="live-facts">'+nodeFact(t('镜像','Image'),esc(item.image??'—'))+'</dl><h3>'+t('GPU 绑定配置','Configured GPU bindings')+'</h3><p class="live-hint">'+esc(labels[item.gpu.status]??labels.unknown)+'</p>'+values;
}
function inspectPanel(action,id){
  const image=action==='ops-image-detail';
  modal({name:image?t('受管镜像详情','Managed image details'):t('容器 GPU 绑定','Container GPU bindings'),
    fields:'<div data-inspection role="status">'+t('正在读取配置…','Reading configuration…')+'</div>',init:async d=>{
      const slot=d.querySelector('[data-inspection]');
      try{
        const item=await api('/ops/'+(image?'images':'containers')+'/'+encodeURIComponent(id));
        if(!slot.isConnected)return;
        slot.innerHTML=image?'<p class="mono">'+esc(item.reference)+'</p><dl class="live-facts">'+
          nodeFact(t('本地镜像 ID','Local image ID'),esc(item.id??'—'))+
          nodeFact(t('平台','Platform'),esc([item.os,item.architecture].filter(Boolean).join(' / ')||'—'))+
          nodeFact(t('镜像大小','Image size'),humanBytes(item.size))+nodeFact(t('创建时间','Created'),localTime(item.created))+'</dl>':bindingPanel(item);
      }catch(e){if(slot.isConnected){
        const missing=image?t('该受管镜像已移除，或当前节点尚未保存此镜像。','This managed image was removed or is absent from the endpoint.'):t('该容器已移除或不在受管范围内。','This container was removed or is outside the managed scope.');
        slot.className='live-problem';slot.textContent=e.status===404?missing:e.message;
      }}
    }});
}

const netStates={
  up:['已连接','Up'],down:['未连接','Down'],dormant:['休眠','Dormant'],
  lowerlayerdown:['底层链路断开','Lower layer down'],notpresent:['设备未接入','Not present'],
  testing:['测试中','Testing'],unknown:['未知','Unknown']
};
function networkRows(rows){
  const rate=n=>n==null?'—':esc(humanBytes(n))+'/s';
  const hasTraffic=n=>Number(n.received_bytes>0||n.sent_bytes>0);
  const rank=n=>n.kind==='loopback'||n.name==='lo'?4:n.kind==='virtual_nic'?2:n.state==='up'?0:3;
  const kindLabels={physical_nic:t('物理','Physical'),virtual_nic:t('虚拟','Virtual'),loopback:t('回环','Loopback')};
  return [...rows].sort((a,b)=>rank(a)-rank(b)||hasTraffic(b)-hasTraffic(a)||a.name.localeCompare(b.name)).map(n=>{
    const state=netStates[n.state]??netStates.unknown;
    return '<tr><th scope="row">'+esc(n.name)+'</th><td><span class="live-pill '+(n.state==='up'?'good':'')+'">'+t(...state)+'</span>'+(kindLabels[n.kind]?'<small class="nic-type">'+kindLabels[n.kind]+'</small>':'')+'</td>'+
      '<td class="net-rate">'+rate(n.receive_bytes_per_second)+'</td><td class="net-rate">'+rate(n.send_bytes_per_second)+'</td>'+
      '<td>'+esc(humanBytes(n.received_bytes))+'</td><td>'+esc(humanBytes(n.sent_bytes))+'</td></tr>';
  }).join('');
}
function networkTime(stamp,interval){
  if(!stamp)return t('当前服务仅提供网卡清单，更新服务后可读取实时速率。','Update the portal service to see live interface rates.');
  const updated=t('采样于 ','Sampled at ')+localTime(stamp);
  return updated+' · '+(interval==null?t('等待第二次采样以计算速率','Waiting for a second sample to calculate rates'):
    t('采样间隔 ','Sample interval ')+Number(interval).toLocaleString(undefined,{maximumFractionDigits:1})+' s');
}
function networkPanel(node){
  const rows=Array.isArray(node.network)?node.network:[];
  const columns=[t('网卡','Interface'),t('连接状态','Link'),t('↓ 接收速率','↓ Receive rate'),t('↑ 发送速率','↑ Send rate'),t('累计接收','Received total'),t('累计发送','Sent total')];
  return '<section class="live-card live-network" data-network-panel aria-labelledby="network-title">'+
    '<div class="sectionhead"><h2 id="network-title">'+t('网卡统计','Interface statistics')+'</h2>'+
    (node.network_sampled_at?btn('ops-network-refresh',t('刷新网卡','Refresh interfaces')):'')+'</div>'+
    '<p data-net-time>'+esc(networkTime(node.network_sampled_at,node.network_sample_interval_seconds))+'</p>'+
    '<div class="table-wrap net-table" role="region" aria-labelledby="network-title" tabindex="0"><table><thead><tr>'+
    columns.map(col=>'<th scope="col">'+col+'</th>').join('')+'</tr></thead><tbody>'+networkRows(rows)+'</tbody></table></div>'+
    '<p data-net-empty'+(rows.length?' hidden':'')+'>'+t('未读取到网卡。','No interfaces reported.')+'</p>'+
    '<p class="live-problem" data-net-error role="status" hidden></p></section>';
}
const networkRequests=new WeakMap();
export async function refreshNetwork(ctx){
  const panel=document.querySelector('[data-network-panel]');
  if(!panel||ctx.signal.aborted||!panel.querySelector('[data-action="ops-network-refresh"]'))return;
  if(networkRequests.has(panel))return networkRequests.get(panel);
  const task=(async()=>{
    const error=panel.querySelector('[data-net-error]');
    try{
      const sample=await api('/ops/network',{signal:ctx.signal});
      if(ctx.signal.aborted||!panel.isConnected)return;
      panel.querySelector('tbody').innerHTML=networkRows(sample.network);
      panel.querySelector('[data-net-empty]').hidden=Boolean(sample.network.length);
      panel.querySelector('[data-net-time]').textContent=networkTime(sample.sampled_at,sample.sample_interval_seconds);
      error.hidden=true;
    }catch(e){
      if(ctx.signal.aborted||!panel.isConnected)return;
      error.textContent=t('网卡刷新失败，表中保留上次采样。','Refresh failed. Showing the last interface sample.')+' '+e.message;
      error.hidden=false;
    }
  })();
  networkRequests.set(panel,task);
  try{await task}finally{networkRequests.delete(panel)}
}

export async function opsView({signal,user,route}){
  const section=route.view,heading=title(t(...pages[section]),groupName(section),btn('refresh',t('刷新','Refresh')));
  const perf=(groups)=>'<section class="live-card perf-panel" data-performance="'+groups+'"><p>'+t('正在读取设备…','Reading devices…')+'</p></section>';
  if(section==='workspace'){
    try{
      const info=await api('/ops/workspace',{signal});
      return heading+runtimePanel(info,user.role==='owner');
    }catch(e){
      if(e.status!==404)throw e;
      return heading+'<section class="live-card" data-runtime-legacy><p>'+t('当前节点尚未提供运行环境概览，请更新管理台服务端。','Update the portal service to view runtime details on this node.')+'</p><a href="#storage">'+t('查看挂载点与磁盘','View mounts and disks')+' →</a></section>';
    }
  }
  if(section==='ops')return heading+perf('cpu memory gpu');
  const info=await api('/ops',{signal}),node=info.node??{},cap=info.capabilities??{},links=info.links??{};
  const power=info.power_telemetry??{},powerReasons={
    permission:t('采集服务需要读取 IPMI 传感器的权限','IPMI sensor access requires the read-only collector'),
    timeout:t('电源传感器采样超时','Power sensor timed out'),
    unsupported:t('没有可读取的 IPMI 电源数据','No readable IPMI power data'),
    stale:t('采样已过期','Sample expired'),error:Number.isFinite(power.watts)?t('已读取功耗，模块采样未完成','Power sampled, module readings unavailable'):t('传感器读取失败','Sensor read failed')
  };
  const services=info.services??[],containers=info.containers??[],templates=info.templates??[];
  if(section==='audit')return heading+auditPanel(info.audit??[]);
  const invite=user.role==='owner'&&cap.invitation?'<a class="btn primary" href="'+esc(endpoint('/ops/invitation'))+'" download="LabCompute.labconnect">'+t('下载实验室连接文件','Download workspace invitation')+'</a>':empty(t('此节点尚未签发连接文件。','No invitation issued on this node.'));
  if(section==='invitation')return heading+'<section class="live-card"><p>'+t('向成员分发文件后，他们可在桌面设置里导入，再使用自己的账号登录。','Members import the file in desktop settings and sign in with their personal accounts.')+'</p>'+invite+'</section>';
  if(section==='storage')return heading+driveMap(node.storage)+storagePanel(node.storage)+perf('disk');
  if(section==='network')return heading+networkPanel(node)+perf('network');
  if(section==='host')return heading+'<section class="live-card"><div class="sectionhead"><h2>'+t('主机','Host')+'</h2><div class="actions">'+(links.cockpit?external(links.cockpit,'Cockpit'):'')+(links.grafana?external(links.grafana,'Grafana'):'')+(links.ondemand?external(links.ondemand,'Open OnDemand'):'')+'</div></div>'+
    '<dl class="live-facts">'+nodeFact(t('操作系统','Operating system'),esc(node.platform??'—'))+nodeFact(t('内核','Kernel'),esc(node.kernel??'—'))+nodeFact(t('逻辑处理器','Logical processors'),esc(node.cpu_count??'—'))+nodeFact(t('物理内存','Memory'),humanBytes(node.memory_bytes))+
    nodeFact(t('可用内存','Available memory'),humanBytes(node.memory_available_bytes))+
    '</dl><div class="desk-tools"><a href="#workspace">'+t('运行环境','Runtime overview')+' →</a><a href="#ops">'+t('性能监控','Performance')+' →</a><a href="#resources">'+t('GPU 与 CUDA','GPU & CUDA')+' →</a></div></section>'+
    driveMap(node.storage)+'<section class="live-card maintenance-panel"><div class="setting-row"><div><strong>'+t('驱动维护','Driver maintenance')+'</strong><p>'+t('记录维护窗口要使用的驱动版本。保存后不会安装驱动或重启主机。','Save a driver choice for the maintenance window. Saving leaves the running host and driver unchanged.')+'</p></div>'+btn('ops-driver',t('选择驱动','Choose driver'))+'</div></section>';
  if(section==='services')return heading+Object.entries(info.errors??{}).map(([key,msg])=>'<p class="live-problem">'+esc(key)+' · '+esc(msg)+'</p>').join('')+
    '<div class="live-admin-grid"><section class="live-card"><div class="sectionhead"><h2>'+t('系统服务','System services')+'</h2><span class="live-pill">'+textState(cap.systemd)+'</span></div>'+
    (services.length?services.map(s=>'<article class="live-entry"><strong>'+esc(s.unit)+'</strong><small>'+esc(s.state)+'</small><div class="actions">'+(cap.systemd===true?['start','stop','restart'].map((v,i)=>btn('ops-service',[t('启动','Start'),t('停止','Stop'),t('重启','Restart')][i],s.unit,false,'data-operation="'+v+'"')).join(''):'')+'</div></article>').join(''):empty(t('暂无可管理的服务。','No managed services.')))+'</section>'+
    '<section class="live-card"><div class="sectionhead"><h2>'+t('受管容器','Managed containers')+'</h2><span class="live-pill">'+textState(cap.portainer)+'</span></div>'+(cap.portainer&&templates.length?btn('ops-create',t('从模板创建容器','Create from template'),'',true):'')+
    (containers.length?containers.map(c=>'<article class="live-entry"><strong>'+esc(c.name??c.id)+'</strong><small>'+esc(c.image)+' · '+esc(c.state)+'</small><div class="actions">'+(cap.portainer===true?btn('ops-gpu-detail',t('查看 GPU 绑定','View GPU bindings'),c.id)+btn('ops-container',String(c.state).toLowerCase()==='running'?t('停止','Stop'):t('启动','Start'),c.id,false,'data-operation="'+(String(c.state).toLowerCase()==='running'?'stop':'start')+'"'):'')+'</div></article>').join(''):empty(t('暂无受管容器。','No managed containers.')))+'</section></div>'+imageInventory(info.images??[]);
  const powerDesktop=Boolean(window.chrome?.webview&&navigator.userAgent.includes('LabComputePower/1'));
  const wakeSetup=user.role==='owner' && powerDesktop?btn('ops-wake-setup',t('配置远程开机','Configure remote startup')):'';
  const lastPower=(info.audit??[]).find(row=>row.target===node.hostname&&/^power\.(poweroff|reboot)\.(accepted|failed|requested)$/.test(row.action));
  const powerReceipts={accepted:t('已受理','Accepted'),failed:t('失败','Failed'),requested:t('已提交，等待回执','Submitted, awaiting acknowledgment')};
  const receipt=lastPower?'<p>'+esc(localTime(lastPower.created))+' · '+(lastPower.action.includes('.poweroff.')?t('关机','Shutdown'):t('重启','Reboot'))+' · '+powerReceipts[lastPower.action.split('.').at(-1)]+'</p>':'';
  return heading+perf('power')+
    '<section class="live-card"><div class="sectionhead"><h2>'+t('整机电源监测','Chassis power monitoring')+'</h2><span class="live-pill">'+esc(powerReasons[power.status]??(power.status==='ready'?t('已采样','Sampled'):t('未知','Unknown')))+'</span></div>'+
    '<dl class="live-facts">'+nodeFact(t('整机瞬时功耗','Chassis input power'),Number.isFinite(power.watts)?power.watts+' W':'—')+(power.supplies?.length?power.supplies.map(p=>nodeFact(esc(p.name),esc([p.status,p.reading].filter(Boolean).join(' · ')))).join(''):nodeFact(t('电源模块状态','Power supply status'),t('暂无模块读数','No module readings')))+(user.role==='owner'?nodeFact(t('关机和重启','Shutdown and restart'),cap.power?t('已启用','Enabled'):t('服务器未启用电源控制','Host power controls are disabled')):'')+'</dl>'+
    (user.role==='owner'?'<div class="actions">'+btn('ops-power',t('重启服务器','Reboot host'),node.hostname,false,'data-operation="reboot" data-proof="'+(cap.power_password?'1':'0')+'"'+(cap.power===true?'':' disabled'))+btn('ops-power',t('关闭服务器','Shut down server'),node.hostname,false,'data-operation="poweroff" data-proof="'+(cap.power_password?'1':'0')+'"'+(cap.power===true?'':' disabled'))+wakeSetup+'</div>':'')+receipt+'<p class="live-hint" data-power-outcome role="status">'+t('群主可在 Windows 桌面端配置管理控制器（BMC）。服务器离线后，从桌面连接页选择“远程开机”，查询机箱状态并开机。','Owners can configure a management controller (BMC) in the Windows desktop app. When the server is offline, use Remote startup on the connection screen to check chassis power and start the host.')+'</p></section>';
}
let driverCache;
function driverDialog(){
  const loading=t('正在查询 Ubuntu 适配的驱动包…','Checking compatible Ubuntu driver packages…');
  modal({name:t('服务器 NVIDIA 驱动','Server NVIDIA driver'),
    fields:'<dl class="live-facts"><div><dt>'+t('当前运行的驱动','Active driver')+'</dt><dd data-running-driver>…</dd></div></dl>'+
      '<div data-driver-list aria-live="polite"></div><p class="live-hint">'+t('当前项目可以使用 GPU 时，保留现有驱动。需要升级时优先考虑 Ubuntu 推荐包，保存后由维护人员在维护窗口安装。','Keep the active driver if the project can use its GPU. For an upgrade, prefer the Ubuntu recommendation. The operator installs the saved selection during maintenance.')+'</p>',
    submit:t('保存维护版本','Save maintenance selection'),
    init:(dialog,form)=>{
      const slot=form.querySelector('[data-driver-list]'),save=form.querySelector('[type=submit]');
      const current=form.querySelector('[data-running-driver]');
      api('/compute/software').then(data=>current.textContent=data.driver_version||t('未检测到','Not detected'),
        ()=>current.textContent=t('读取失败','Unavailable'));
      async function populate(force){
        save.disabled=true;
        slot.setAttribute('aria-busy','true');
        slot.textContent=loading;
        try{
          let data=driverCache?.data;
          if(force||!data||Date.now()-driverCache.time>60000)data=await api('/ops/drivers');
          if(!slot.isConnected)return;
          driverCache={data,time:Date.now()};
          const recommended=data.recommended||[];
          const choices=data.candidates.map(pkg=>[pkg,pkg+(recommended.includes(pkg)?t(' · Ubuntu 推荐',' · Ubuntu recommended'):'')]);
          const preferred=data.candidates.includes(data.pending)?data.pending:recommended.length===1?recommended[0]:'';
          slot.innerHTML='<p>'+t('已登记的维护版本','Recorded selection')+' · <strong>'+esc(data.pending||t('无','None'))+'</strong></p>'+
            (choices.length?field(t('硬件适配的驱动包','Compatible driver packages'),select('driver',[[ '',t('请选择驱动包','Select a package')],...choices],preferred,'required')):
            empty(data.available===false?t('节点缺少 ubuntu-drivers。','ubuntu-drivers is unavailable on the node.'):t('Ubuntu 未报告匹配的驱动包。','Ubuntu reported no matching packages.')))+
            '<button type="button" class="btn" data-driver-refresh>'+t('重新检测','Check again')+'</button>';
          save.disabled=!choices.length;
        }catch(error){
          if(!slot.isConnected)return;
          slot.innerHTML='<p>'+t('驱动列表读取失败。','Could not load the driver list.')+'</p><button type="button" class="btn" data-driver-refresh>'+t('重试','Retry')+'</button>';
        }finally{slot.removeAttribute('aria-busy')}
      }
      slot.onclick=e=>{if(e.target.closest('[data-driver-refresh]'))void populate(true)};
      void populate(false);
    },
    onSave:async f=>{
      const pkg=val(f,'driver');
      if(!pkg)throw Error(t('请选择驱动包。','Select a driver package.'));
      await api('/ops/drivers',{method:'POST',body:{package:pkg}});
      driverCache=null;
      toast(t('驱动维护版本已保存','Driver selection saved'));
    }
  });
}
export async function adminAction(action,id,el,{refresh}){
  if(action==='ops-copy-url'){
    const value=el.closest('.runtime-endpoint').querySelector('code').textContent;
    try{await navigator.clipboard.writeText(value);toast(t('已复制本机地址','Local URL copied'))}
    catch{toast(t('请选中地址后手动复制','Select and copy the address manually'))}
    return;
  }
  if(action==='account-new'){
    modal({name:t('创建成员账号','Create member account'),fields:field(t('登录账号','Username'),input('id','','text','required autocomplete="off"'))+
      field(t('显示名称','Display name'),input('label','','text','required'))+field(t('初始密码（10–512 个字符）','Initial password (10–512 characters)'),input('password','','password','required autocomplete="new-password" minlength="10" maxlength="512"')),
      onSave:async f=>{await api('/accounts',{method:'POST',body:{id:val(f,'id').trim(),label:val(f,'label').trim(),password:val(f,'password')}});await refresh()}});return;
  }
  if(action==='account-role'||action==='account-state'||action==='account-delete'){
    const remove=action==='account-delete';
    modal({name:el.textContent,fields:'<p><strong>'+esc(id)+'</strong></p>'+
      (remove?'<p class="live-hint">'+t('销户会移除该账号和项目目录。请再次输入账号名。','Deletion removes this account and its project folder. Re-enter the username.')+'</p>'+field(t('确认账号名','Confirm username'),input('confirm','','text','required autocomplete="off"')):'')+(power&&el.dataset.proof==='1'?field(t('群主电源确认密码','Owner power confirmation password'),input('password','','password','required autocomplete="off"')):''),
      submit:el.textContent,onSave:async f=>{
        if(remove&&val(f,'confirm')!==id)throw Error(t('账号名不匹配。','The username does not match.'));
        await api('/accounts/'+encodeURIComponent(id),remove?{method:'DELETE',query:{confirm:id}}:{method:'PATCH',body:action==='account-role'?{role:el.dataset.role}:{enabled:el.dataset.enable==='true'}});
        await refresh()}});return;
  }
  if(action==='ops-image-detail'||action==='ops-gpu-detail'){inspectPanel(action,id);return}
  if(action==='ops-create'){
    const state=await api('/ops'),templates=state.templates??[];
    modal({name:t('从模板创建容器','Create from template'),fields:field(t('受管模板','Managed template'),select('template',templates.map(v=>[v.id,v.id+' · '+v.image]),templates[0]?.id,'required'))+
      field(t('容器名称','Container name'),input('name','','text','required maxlength="63" autocomplete="off"')),onSave:async f=>{
        await api('/ops/containers',{method:'POST',body:{template:val(f,'template'),name:val(f,'name').trim()}});await refresh()}});return;
  }
  if(action==='ops-wake-setup'){
    window.chrome?.webview?.postMessage({type:'power-setup'});return;
  }
  if(action==='ops-driver'){
    driverDialog();
    return;
  }
  if(action.startsWith('ops-')){
    const operation=el.dataset.operation,power=action==='ops-power';
    const needsPassword=power&&el.dataset.proof==='1';
    const path=power?'/ops/power/'+operation:'/ops/'+(action==='ops-service'?'services':'containers')+'/'+encodeURIComponent(id)+'/'+operation;
    const fields=(power?'<p>'+t('此操作会中断整台服务器上的任务、SSH 连接和 Jupyter 会话。','This interrupts jobs, SSH connections, and Jupyter sessions on the entire server.')+'</p>':'')+
      '<p class="mono">'+esc(id)+'</p>'+
      (power?field(t('输入主机名确认','Enter the hostname to confirm'),input('confirm','','text','required autocomplete="off"')):'')+
      (needsPassword?field(t('群主电源确认密码','Owner power confirmation password'),input('password','','password','required maxlength="512" autocomplete="off" aria-describedby="power-password-help"'))+
        '<p id="power-password-help">'+t('请输入启用服务器电源授权时设置的密码。','Enter the password set when host power control was enabled.')+'</p>':'');
    modal({name:el.textContent,fields,submit:el.textContent,
      init:(_dialog,form)=>{if(power)form.noValidate=true},
      onSave:async f=>{
        if(power&&val(f,'confirm')!==id)throw Error(t('主机名不匹配，请输入上方显示的完整主机名。','Enter the exact hostname shown above.'));
        const body=power?{confirm:id}:undefined;
        if(needsPassword){
          body.password=val(f,'password');
          if(!body.password)throw Error(t('请输入群主电源确认密码。','Enter the owner power confirmation password.'));
        }
        if(power){
          const outcome=document.querySelector('[data-power-outcome]');
          let message;
          try{
            await api(path,{method:'POST',body});
            message=(operation==='reboot'?t('重启请求已受理。','Reboot request accepted.'):t('关机请求已受理。','Shutdown request accepted.'))+
              t('连接可能随后断开，机箱状态需通过带外管理确认。','The connection may close. Check chassis state through the management controller.');
          }catch(error){
            if(error.status!==0)throw error;
            message=t('连接中断，未收到服务器回执。请核实机箱状态后再决定是否重试。','Connection interrupted before acknowledgment. Check chassis state before retrying.');
          }
          if(outcome)outcome.textContent=message;
          toast(message);return;
        }
        await api(path,{method:'POST',body});
        toast(t('操作已提交','Operation submitted'));await refresh();
      }});
  }
}
