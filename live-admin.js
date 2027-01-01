import {pages,pageIcon} from './live-navigation.js';
import {api,endpoint,t,esc,title,btn,empty,field,input,select,val,humanBytes,localTime,modal,toast,external,roleName,hashLink} from './live-base.js';
import {chooseInterface} from './live-performance.js';

const canManage=(actor,row)=>actor.id!==row.id&&(actor.role==='owner'&&row.role!=='owner'||actor.role==='admin'&&row.role==='member');
export async function accountsView({user,signal}){
  const {accounts}=await api('/accounts',{signal});
  const enabled=accounts.filter(row=>row.enabled).length;
  // Older servers do not supply transfer revisions and cannot process a transfer.
  const transfer=user.role==='owner'&&accounts.some(row=>'transfer_revision' in row)
    ?btn('account-transfer',t('转移群主','Transfer ownership')):'';
  return title(t('账号与角色','Accounts & roles'),t('共 '+accounts.length+' 个账号 · '+enabled+' 个启用 · '+(accounts.length-enabled)+' 个停用',accounts.length+' accounts · '+enabled+' enabled · '+(accounts.length-enabled)+' disabled'),transfer+btn('account-new',t('创建成员账号','Create member'),'',true))+
    '<div class="roster-tools"><label class="filterbox">'+pageIcon('search')+'<input data-filter="accounts" type="search" placeholder="'+t('搜索账号或姓名','Search account or name')+'" aria-label="'+t('搜索账号','Find account')+'"></label>'+
    '<select data-roster aria-label="'+t('筛选账号','Filter accounts')+'"><option value="">'+t('全部账号','All accounts')+'</option><option value="member">'+roleName('member')+'</option><option value="admin">'+roleName('admin')+'</option><option value="owner">'+roleName('owner')+'</option><option value="disabled">'+t('已停用','Disabled')+'</option></select>'+
    (user.role==='owner'?'<a href="#invitation">'+t('成员接入','Member access')+' →</a>':'')+'</div><div class="live-list" id="accounts-list"><div class="roster-head" aria-hidden="true"><span>'+t('成员','Account')+'</span><span>'+t('角色','Role')+'</span><span>'+t('状态','Status')+'</span><span>'+t('操作','Actions')+'</span></div>'+accounts.map(row=>{
      const manage=canManage(user,row);
      return '<article class="live-row" data-roster-role="'+esc(row.role)+'" data-disabled="'+(!row.enabled)+'" data-search="'+esc((row.id+' '+row.label).toLowerCase())+'"><span class="live-avatar">'+esc(row.id.slice(0,2).toUpperCase())+'</span><div class="row-major"><strong>'+esc(row.label||row.id)+'</strong><small>'+esc(row.id)+'</small></div><span class="live-pill">'+roleName(row.role)+'</span><span class="live-pill '+(row.enabled?'good':'')+'">'+(row.enabled?t('启用','Enabled'):t('停用','Disabled'))+'</span><div class="actions">'+
        (manage?((user.role==='owner'?btn('account-role',row.role==='admin'?t('撤销管理员','Revoke admin'):t('设为管理员','Make admin'),row.id,'','data-role="'+(row.role==='admin'?'member':'admin')+'"'):'')+
          btn('account-state',row.enabled?t('停用','Disable'):t('启用','Enable'),row.id,false,'data-enable="'+(!row.enabled)+'"')+btn('account-delete',t('销户','Delete account'),row.id)):
          row.id===user.id?'<a class="account-self" href="#profile">'+pageIcon('profile')+t('我的账号','My account')+'</a>':'')+'</div></article>';
    }).join('')+'</div><p data-none="accounts" hidden>'+t('没有匹配的账号','No matching accounts')+'</p>';
}
function driveMap(storage){
  const volumes=(storage?.volumes??[]).filter(v=>!v.mount?.startsWith('/boot')||v.mount===storage.project_mount);
  if(!volumes.length)return '';
  const labels=v=>[v.mount==='/'?t('系统','System'):'',v.mount===storage.project_mount?t('成员项目','Projects'):''].filter(Boolean);
  return '<div class="host-disks">'+volumes
    .sort((a,b)=>Number(b.mount===storage.project_mount)-Number(a.mount===storage.project_mount))
    .map(v=>runtimeCapacity(labels(v).join(' · ')||t('挂载卷','Volume'),{...v.usage,mount:v.mount},false)).join('')+'</div>';
}
const chassisArt='<svg aria-hidden="true" viewBox="0 0 160 86" fill="none" class="chassis-art">'+
  '<path d="M9 28 43 4h100l12 10v35l-26 30L9 63Z" fill="#203e53" stroke="#7299ae"/>'+
  '<path d="m9 28 35-24h99l12 10-28 25Z" fill="#6290a3"/><path d="m27 22 24-14h78l9 6-19 17Z" fill="#487185"/>'+
  '<path d="m126 38 29-24v35l-29 30" fill="#122c40" stroke="#82a5b6"/>'+
  '<g transform="matrix(1 .105 0 1 6 26)">'+[0,20].map(y=>'<g transform="translate(0 '+y+')">'+
  '<rect width="121" height="19" rx="2" fill="#092337" stroke="#9ac1cf"/>'+
  Array.from({length:7},(_,i)=>'<path d="M'+(7+i*13)+' 4h9v11h-9Z" fill="#24475d" stroke="#6690a5"/><path d="M'+(9+i*13)+' 7h5m-5 3h5" stroke="#092337" stroke-width="1.5"/>').join('')+
  '<circle cx="108" cy="9" r="3" stroke="#8ae4d6" stroke-width="1.5"/></g>').join('')+'</g></svg>';
function hostSummary(node,services,links){
  const {hostname,platform,kernel,cpu_count,memory_bytes,memory_available_bytes,storage}=node;
  const volumes=storage?.volumes||[],drives=storage?.raid?.drives||[];
  const alerts=[];
  for(const {mount,usage} of volumes){
    if(!Number.isFinite(usage?.used)||!(usage.total>0))continue;
    const percent=100*usage.used/usage.total;
    if(percent>=85)alerts.push(['storage',mount,t('已用','Used')+' '+percent.toFixed(1)+'% · '+t('可用','Free')+' '+humanBytes(usage.free)]);
  }
  for(const drive of drives){
    const state=String(drive.state||'').trim();
    if(!state||/^(online|ok|optimal|ready|hot spare|healthy)$/i.test(state))continue;
    alerts.push(['storage',drive.slot??drive.model??'RAID',t('物理盘状态','Drive status')+' · '+state]);
  }
  for(const service of services){
    if(/^failed$/i.test(service.state))alerts.push(['services',service.unit,t('服务启动或运行失败','Service failed')]);
  }
  const sample=volumes.some(v=>v.usage?.total>0&&Number.isFinite(v.usage.used))||drives.some(d=>!!d.state)||services.some(unit=>!!unit.state);
  const info=(name,value)=>'<div><dt>'+name+'</dt><dd>'+esc(value??'—')+'</dd></div>';
  const shortcuts=['workspace','ops','resources','network','services','power'];
  const disks=driveMap(storage);
  return '<div class="host-summary"><section class="system-card"><header><div><h2>'+esc(hostname||t('主机','Host'))+'</h2><p>'+esc(platform||'—')+'</p></div>'+chassisArt+'</header><dl>'+
    info(t('逻辑处理器','Logical processors'),cpu_count)+info(t('物理内存','Memory'),humanBytes(memory_bytes))+info(t('可用内存','Available RAM'),humanBytes(memory_available_bytes))+info(t('内核','Kernel'),kernel)+'</dl>'+
    (links.cockpit||links.grafana||links.ondemand?'<div class="actions">'+(links.cockpit?external(links.cockpit,'Cockpit'):'')+(links.grafana?external(links.grafana,'Grafana'):'')+(links.ondemand?external(links.ondemand,'Open OnDemand'):'')+'</div>':'')+'</section>'+
    '<section class="inspection"><header><h2>'+t('主机巡检','Host checks')+'</h2><span class="check-count" data-alert="'+Boolean(alerts.length)+'">'+(alerts.length?t(alerts.length+' 项需关注',alerts.length+(alerts.length===1?' warning':' warnings')):t('当前快照','Snapshot'))+'</span></header>'+
    (alerts.length?'<div class="host-issues">'+alerts.map(([view,subject,reason])=>'<a href="#'+view+'">'+pageIcon(view)+'<span><strong>'+esc(subject)+'</strong><small>'+esc(reason)+'</small></span>'+pageIcon('arrow')+'</a>').join('')+'</div>':
      '<p>'+(!sample?t('未能取得巡检数据。','No inspection data available.'):t('已采样的项目中没有发现异常。','No warnings in sampled items.'))+'</p>')+
    '<small>'+t('检查已上报的卷使用率（≥ 85%）、物理盘状态和服务失败记录。','Checks reported volumes (≥ 85% full), physical disk states and service failures.')+'</small></section></div>'+
    '<nav class="host-tools" aria-label="'+t('主机工具','Host tools')+'">'+shortcuts.map(view=>'<a href="#'+view+'">'+pageIcon(view)+t(...pages[view])+'</a>').join('')+'</nav>'+
    (disks?'<div class="host-volumes"><div class="sectionhead"><h2>'+t('存储容量','Storage capacity')+'</h2><a href="#storage">'+t('磁盘与存储','Storage')+' →</a></div>'+disks+'</div>':'');
}
function runtimeCapacity(name,usage,showSystem=true){
  const {mount,total,used,free}=usage??{};
  const valid=Number.isFinite(used)&&Number.isFinite(total)&&total>0&&used>=0&&used<=total;
  const pct=valid?100*used/total:null;
  const percent=valid?(pct>0&&pct<.1?'&lt;0.1':Number(pct.toFixed(1)))+'%':'—';
  const suffix=mount?' · <code>'+esc(mount)+'</code>'+(showSystem&&mount==='/'?t('（系统盘）',' (system)'):''):'';
  const stat=(k,v)=>'<div><dt>'+k+'</dt><dd>'+humanBytes(v)+'</dd></div>';
  return '<section class="runtime-capacity"><div class="runtime-ring'+(pct>=85?' tight':'')+'">'+
    '<svg viewBox="0 0 96 96" aria-hidden="true"><circle cx="48" cy="48" r="42"/>'+
    (valid?'<circle cx="48" cy="48" r="42" pathLength="100" stroke-dasharray="'+pct+' 100"/>':'')+
    '</svg><b>'+percent+'</b><small>'+t('使用率','Usage')+'</small></div>'+
    '<div><h3>'+name+suffix+'</h3><dl>'+stat(t('已用','Used'),used)+stat(t('可用','Free'),free)+
    stat(t('总容量','Capacity'),total)+'</dl></div></section>';
}

function personalFolders(p){
  const paths={
    projects:[t('项目代码','Projects'),'code'],notebooks:[t('笔记本','Notebooks'),'notebook'],
    datasets:[t('数据集','Datasets'),'storage'],models:[t('模型权重','Weights'),'packages'],
    runs:[t('训练结果','Runs'),'ops'],environments:[t('Python 环境','Environments'),'runtimes'],
    packages:[t('安装包','Packages'),'downloads'],cache:[t('缓存','Cache'),'services']
  };
  const destinations=['projects','notebooks','datasets','models','runs'];
  const items=(p.folders??[]).filter(k=>Object.hasOwn(paths,k)).map(k=>{
    const [name,icon]=paths[k],target=destinations.includes(k)&&p.file_areas?.includes(k);
    const folder='<span class="runtime-folder" data-folder="'+k+'">'+pageIcon(icon)+'</span><span><b>'+name+'</b><code>'+esc(k)+'/</code></span>';
    const full=(p.root?p.root.replace(/\/$/,'')+'/':'')+k;
    if(target)return '<a title="'+esc(full)+'" href="'+esc(hashLink('explorer',{id:'personal:'+k}))+'">'+folder+pageIcon('arrow')+'</a>';
    return '<button type="button" data-action="ops-copy-path" data-id="'+esc(full)+'" title="'+esc(full)+'">'+folder+
      '<small>'+t('复制路径','Copy path')+'</small></button>';
  });
  return '<div class="runtime-folders"><header><h3>'+t('个人目录','Personal folders')+'</h3><code>'+esc(p.root||'—')+'</code></header>'+
    (items.length?'<div>'+items.join('')+'</div>':empty(t('没有找到可用目录，请检查挂载点。','No folders found. Check the mount.')))+'</div>';
}

function runtimePanel(data,owner){
  const {isolated,slurm,ssh_notebooks:ssh,hub,project_volume:volume}=data;
  const p=owner?data.personal:null;
  const same=Boolean(volume?.mount&&p?.capacity?.mount===volume.mount);
  const service=(icon,label,ok,description)=>'<div class="runtime-service" data-ready="'+Boolean(ok)+'">'+
    pageIcon(icon)+'<div><strong>'+label+'</strong><span>'+description+'</span></div></div>';
  const jobs='<section class="live-card runtime-services"><header><h2>'+t('项目运行服务','Project services')+'</h2>'+
    '<a href="#sessions">'+t('任务与会话','Jobs & sessions')+pageIcon('arrow')+'</a></header><div>'+
    service('accounts',t('Linux 运行身份','Linux identity'),isolated,isolated?t('项目隔离已配置','Isolation configured'):t('共用服务账号','Shared service account'))+
    service('notebook','Jupyter',ssh||hub,ssh?t('SSH 项目会话','SSH project sessions'):hub?'JupyterHub':t('未配置','Not configured'))+
    service('runtimes',t('Slurm 批处理','Slurm batch jobs'),slurm,slurm?t('已配置','Configured'):t('未启用','Disabled'))+'</div>'+
    (!isolated?'<p class="runtime-note">'+t('当前项目共用 Linux 服务账号。开放多人运行代码前，请先配置独立运行身份和资源限额。','Projects share a Linux service account. Configure isolated identities and limits before multi-user execution.')+'</p>':'')+'</section>';
  const disks='<section class="live-card runtime-disks"><header><h2>'+t('存储位置','Storage locations')+'</h2>'+
    '<a href="#storage">'+t('磁盘与存储','Storage')+pageIcon('arrow')+'</a></header>'+
    runtimeCapacity(same?t('成员项目与个人目录','Projects & personal folders'):t('项目所在卷','Project volume'),volume)+
    (p&&!same?runtimeCapacity(t('个人目录所在卷','Personal workspace volume'),p.capacity):'')+'</section>';
  if(!p)return '<div class="runtime-grid hardware-runtime">'+jobs+disks+'</div>';
  const statuses={active:t('运行中','Running'),inactive:t('已停止','Stopped'),activating:t('启动中','Starting'),failed:t('启动失败','Failed')};
  const status=Object.hasOwn(statuses,p.state)?statuses[p.state]:t('状态未知','Unknown');
  const startup=p.startup==='enabled'?t('已启用','Enabled'):p.startup==='disabled'?t('已关闭','Disabled'):'—';
  const personal='<section class="live-card runtime-personal" data-personal-runtime><header><h2>'+t('个人 Jupyter','Personal Jupyter')+
    '</h2><small>'+pageIcon('profile')+t('仅群主可见','Owner only')+'</small></header>'+
    '<div class="runtime-channel"><div><strong data-ready="'+(p.state==='active')+'">'+status+'</strong>'+
    '<span>'+t('开机自启','Start at boot')+' · '+startup+'</span></div>'+
    (p.local_port?'<div class="runtime-endpoint"><code>http://127.0.0.1:'+esc(p.local_port)+'</code>'+
      btn('ops-copy-url',t('复制本机地址','Copy local URL'))+'</div>':'')+'</div>'+
    personalFolders(p)+'<p>'+t('个人环境独立于成员项目。请在维护电脑上通过 SSH 隧道和个人令牌连接。','Separate from member projects. Connect with an SSH tunnel and a personal token on your maintenance computer.')+'</p></section>';
  return '<div class="runtime-grid hardware-runtime">'+jobs+disks+personal+'</div>';
}
const mountIcon='<svg viewBox="0 0 38 30" class="mount-icon" aria-hidden="true">'+
  '<path d="M2 17 7 5q.7-2 3-2h18q2 0 3 2l5 12z" fill="#93b2c6" stroke="#55768f"/>'+
  '<path d="M6 15 10 6h18l4 9" fill="#bcd3e0"/><path d="M9 13h20" stroke="#e2edf4" stroke-width="1.6"/>'+
  '<rect x="1" y="16" width="36" height="11" rx="3" fill="#284860" stroke="#53758e"/>'+
  '<rect x="5" y="20" width="15" height="3" rx="1" fill="#9dbccc"/><circle cx="30" cy="21.5" r="2.1" fill="#65eed1"/></svg>';

const driveFace='<svg viewBox="0 0 210 48" aria-hidden="true">'+
  '<rect x=".7" y=".7" width="208.6" height="46.6" rx="5" fill="#081622" stroke="#617789"/>'+
  '<path d="M5 6h200v36H5z" fill="#1a3042" stroke="#0a1720"/>'+
  '<rect x="9" y="9" width="138" height="30" rx="3" fill="#273f52"/>'+
  '<path stroke="#091824" stroke-width="4" stroke-linecap="round" d="'+
  Array.from({length:20},(_,i)=>'M'+(15+6.6*i)+' 15v6m0 6v6').join(' ')+'"/>'+
  '<path d="M151 6h30v36h-30z" fill="#3f5769"/><rect x="155" y="9" width="22" height="30" rx="3" fill="#172d3f"/>'+
  '<path d="M159 20h14m-14 4h14m-14 4h14" stroke="#7892a5" stroke-width="1.6"/>'+
  '<rect x="184" y="8" width="17" height="32" rx="3" fill="#0c1d2a"/>'+
  '<circle cx="192.5" cy="17" r="6.5" fill="var(--led)" opacity=".22"/>'+
  '<circle cx="192.5" cy="17" r="3.8" fill="var(--led)"/><path d="M189 30h7" stroke="#647b8c" stroke-width="3"/>'+
  '<path d="M5 4h200" stroke="#99b3cb" opacity=".42"/></svg>';

function storagePanel(storage,monitor){
  const {volumes=[],devices=[],project_mount,raid}=storage??{};
  const drives=raid?.drives??[];
  const available=n=>Number.isFinite(n)&&n>=0;
  const capacity=n=>available(n)?humanBytes(n):'—';
  const table=(klass,head,rows)=>'<div class="storage-scroll '+klass+'"><table><thead><tr>'+
    head.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(({cells})=>'<tr>'+
      cells.map((cell,i)=>i?'<td data-label="'+head[i]+'">'+cell+'</td>':'<th scope="row">'+cell+'</th>').join('')+
      '</tr>').join('')+'</tbody></table></div>';
  const code=value=>'<code>'+esc(value||'—')+'</code>';
  const rank=v=>v.mount===project_mount?0:v.mount==='/'?1:v.mount?.startsWith('/boot')?3:2;
  const volumesTable=table('drive-map storage-volumes',[
    t('挂载点','Mount'),t('设备','Device'),t('使用率','Usage'),t('已用','Used'),t('可用','Available'),t('总容量','Capacity')
  ],[...volumes].sort((a,b)=>rank(a)-rank(b)).map(v=>{
    const {used,free,total}=v.usage??{};
    const pct=available(used)&&available(total)&&total>0&&used<=total?100*used/total:null;
    const role=[v.mount===project_mount?t('成员项目','Projects'):'',v.mount==='/'?t('系统','System'):''].filter(Boolean).join(' · ');
    const fs=devices.find(d=>d.name===v.device)?.fstype;
    const meter=pct===null?'—':'<div class="storage-level" data-level="'+(pct>=95?'critical':pct>=85?'high':'normal')+'"><meter min="0" max="100" high="85" optimum="0" aria-label="'+esc(v.mount)+' · '+t('使用率','Usage')+'" value="'+pct+'" style="--used:'+pct+'%"></meter><b>'+
      (pct>0&&pct<0.1?'&lt;0.1':pct.toFixed(1))+'%</b></div>';
    return {cells:['<div class="storage-mount">'+mountIcon+code(v.mount)+(role?'<span class="storage-tag">'+role+'</span>':'')+'</div>',
      code(v.device)+(fs?'<small>'+esc(fs)+'</small>':''),meter,capacity(used),capacity(free),capacity(total)]};
  }));
  const blocks=devices.length?'<details class="storage-blocks"><summary>'+t('块设备与分区','Block devices and partitions')+' · '+devices.length+'</summary>'+
    table('storage-devices',[t('设备','Device'),t('上级设备','Parent'),t('类型','Type'),t('型号','Model'),t('容量','Capacity')],devices.map(d=>
      ({cells:[code(d.name),code(d.parent),esc(d.type??'—'),esc(d.model||'—'),capacity(d.size)]})))+'</details>':'';
  const section=(name,total,aside='')=>'<header class="storage-head"><h2>'+name+(total?'<small>'+total+'</small>':'')+'</h2>'+aside+'</header>';
  const shortcut=drives.length?'<button type="button" class="btn jump-drives" data-action="ops-array" aria-controls="storage-drives-list">'+
    pageIcon('storage')+t('查看物理盘阵列','View drive array')+' · '+drives.length+pageIcon('arrow')+'</button>':'';
  const volumesPanel='<section class="live-card storage-mounts">'+section(t('挂载卷','Mounted volumes'),volumes.length,shortcut)+
    (volumes.length?volumesTable:empty(t('未读取到挂载卷容量','Volume capacity unavailable')))+blocks+'</section>';
  const state=drive=>String(drive.state||'').trim().toLowerCase();
  const online=drives.filter(d=>state(d)==='online').length;
  const knownStates={
    online:['在线','Online','online'],offline:['离线','Offline','error'],failed:['故障','Failed','error'],
    rebuilding:['重建中','Rebuilding','busy'],degraded:['降级','Degraded','busy'],
    'hot spare':['热备','Hot spare','online'],ready:['就绪','Ready','online'],optimal:['正常','Optimal','online']
  };
  const filter='<label class="storage-search">'+pageIcon('search')+'<input type="search" data-filter="storage-drives" aria-label="'+t('筛选物理盘','Filter drives')+'" placeholder="'+t('搜索槽位、型号或状态','Slot, model or status')+'"></label>';
  const preferred=drives.find(d=>['failed','offline','degraded','rebuilding'].includes(state(d)))??drives[0];
  const slots=drives.map((d,i)=>{
    const match=/^(?:Direct Attached,\s*)?Slot\s+(\d+)(?:\s*\(([^)]*)\))?$/i.exec(d.slot??'');
    const slot=match?t('槽位 ','Slot ')+match[1]:d.slot||t('未报告槽位','Slot unavailable');
    const status=Object.hasOwn(knownStates,state(d))?knownStates[state(d)]:null;
    const label=status?t(status[0],status[1]):d.state||t('未知','Unknown');
    const search=[d.slot,slot,d.controller,d.model,d.interface,d.state,label].join(' ').toLowerCase();
    const info=(key,value)=>'<div><dt>'+key+'</dt><dd>'+esc(value??'—')+'</dd></div>';
    return '<button class="bay-button" data-action="ops-drive" type="button" data-search="'+esc(search)+
      '" data-state="'+(status?.[2]??'unknown')+'" aria-pressed="'+(d===preferred)+'" aria-controls="bay-'+i+'">'+
      '<span><b>'+esc(slot)+'</b><small>'+esc(label)+'</small></span>'+driveFace+
      '<span><strong>'+esc(d.size||'—')+'</strong><small title="'+t('控制器','Controller')+'">'+
      (d.controller!=null?'C'+esc(d.controller):'')+'</small></span></button>'+
      '<dl class="bay-info" id="bay-'+i+'">'+info(t('控制器','Controller'),d.controller)+info(t('报告位置','Reported location'),d.slot)+
      info(t('型号','Model'),d.model)+info(t('接口','Interface'),d.interface)+info(t('容量','Capacity'),d.size)+
      info(t('状态','State'),label)+'</dl>';
  }).join('');
  const physical=drives.length?'<div class="bay-rack" id="storage-drives-list">'+slots+'</div>'+
    '<p hidden data-none="storage-drives">'+t('没有匹配的物理盘','No matching drives')+'</p>'+
    '<span class="bay-caption">'+t('按控制器上报顺序展示，实际位置以槽位标识为准。','Controller order. Use reported slot labels to locate drives.')+'</span>':
    empty(t('未读取到 RAID 控制器的物理盘清单。','Physical drive inventory is unavailable.'));
  const heading=section(t('RAID 物理盘','RAID physical drives'),drives.length?online+' / '+drives.length+' '+t('在线','online'):'',drives.length?filter:'');
  return '<div class="storage-workbench">'+volumesPanel+monitor+'<section class="live-card storage-array">'+heading+physical+
    (raid?.sampled_at?'<time>'+t('采样于 ','Sampled at ')+esc(localTime(raid.sampled_at))+'</time>':'')+'</section></div>';
}
const nodeFact=(k,v)=>'<div><dt>'+esc(k)+'</dt><dd>'+v+'</dd></div>';
function recordSearch(key,label){
  return '<label class="filterbox">'+pageIcon('search')+'<input type="search" data-filter="'+key+'" aria-label="'+label+'" placeholder="'+label+'"></label>';
}
const statusMark=(text,tone='neutral')=>'<span class="admin-state" data-tone="'+tone+'">'+esc(text)+'</span>';
function journalEvent(action){
  const [kind,verb,last]=String(action??'').split('.');
  const words={
    'account.create':['创建账号','Create account'],'account.disable':['停用账号','Disable account'],
    'account.enable':['启用账号','Enable account'],'account.role':['更改角色','Change role'],
    'account.password':['修改密码','Change password'],'account.delete':['注销账号','Delete account'],
    'account.transfer':['转移群主','Transfer ownership'],'personal.bind':['绑定个人目录','Bind personal directory'],
    'service.start':['启动服务','Start service'],'service.stop':['停止服务','Stop service'],
    'service.restart':['重启服务','Restart service'],'power.reboot':['重启主机','Reboot host'],
    'power.poweroff':['关闭主机','Shut down host'],'container.start':['启动容器','Start container'],
    'container.stop':['停止容器','Stop container'],'container.create':['创建容器','Create container'],
    'container.restart':['重启容器','Restart container'],'driver.select':['选择驱动','Choose driver']
  };
  const done={create:['已创建','Created'],enable:['已启用','Enabled'],disable:['已停用','Disabled'],role:['已更新','Updated'],
    password:['已更新','Updated'],delete:['已删除','Deleted'],transfer:['已转移','Transferred'],bind:['已绑定','Bound'],select:['已保存','Saved']};
  const name=words[kind+'.'+verb],outcome=last==='failed'?[t('失败','Failed'),'bad']:
    last==='requested'?[t('已请求','Requested'),'info']:last==='accepted'?[t('已受理','Accepted'),'good']:
    !last&&name&&Object.hasOwn(done,verb)?[t(...done[verb]),'good']:['—','neutral'];
  const icon=kind==='account'?'accounts':kind==='service'?'services':kind==='container'?'packages':kind==='power'?'power':'workspace';
  return {label:name?t(...name):action,icon,outcome};
}
function auditPanel(items){
  const rows=items.map(r=>{
    const {label,icon,outcome}=journalEvent(r.action),[date,time]=localTime(r.created).split(' ');
    const terms=[label,outcome[0],date,time,r.actor,r.target,r.action].join(' ').toLowerCase();
    return '<tr data-search="'+esc(terms)+'" data-outcome="'+outcome[1]+'"><td><time><b>'+esc(time||'—')+'</b> '+esc(date)+'</time></td>'+
      '<td><span title="'+esc(r.action)+'">'+pageIcon(icon)+esc(label)+'</span></td><td>'+esc(r.actor)+'</td><td>'+esc(r.target)+'</td><td>'+statusMark(...outcome)+'</td></tr>';
  }).join('');
  const failed=items.filter(r=>r.action?.endsWith('.failed')).length;
  return '<section class="console-journal"><header><div><h2>'+t('最近的管理操作','Recent activity')+' <b>'+items.length+'</b></h2>'+
    '<p>'+t('最多显示最近 50 条记录。已受理的请求请在对应页面核对执行结果。','Latest 50 entries. Check accepted requests on the relevant page for the final state.')+'</p></div>'+
    (items.length?'<div class="journal-tools">'+recordSearch('journal',t('搜索操作、账号或对象','Search action, actor or target'))+
    '<label><input type="checkbox" data-journal-failed> '+t('仅失败','Failures only')+' ('+failed+')</label></div>':'')+'</header>'+
    (rows?'<table><thead><tr>'+[t('时间','Time'),t('操作','Action'),t('操作人','Actor'),t('对象','Target'),t('结果','Outcome')].map(k=>'<th scope="col">'+k+'</th>').join('')+
      '</tr></thead><tbody id="journal-list">'+rows+'</tbody></table>':'')+
    '<p class="admin-empty" role="status">'+(rows?t('没有匹配的管理记录。','No matching records.'):t('暂无操作记录。','No administrative operations yet.'))+'</p></section>';
}

function invitationPanel(available){
  const first=t('为每位成员创建账号','Create a separate account for each member');
  const steps=[
    ['accounts',first,t('将初始密码单独交给本人。已有账号可以直接使用。','Give each person their initial password separately. Existing accounts can be reused.'),
      btn('account-new',t('创建成员账号','Create member'))],
    ['downloads',t('分发实验室连接文件','Share the lab connection file'),t('仅通过实验室内部渠道发送，提醒成员将原文件留在固定位置，方便重连。','Use a private lab channel. Ask members to keep the original file in place for reconnection.')],
    ['workspace',t('导入并登录','Import and sign in'),t('打开 Windows 桌面端，选择「导入实验室连接文件」，用个人账号登录并修改初始密码。','In the Windows app, select Import lab connection file, sign in with the individual account and change the initial password.')]
  ];
  return '<div class="join-workflow"><section class="join-file"><div class="join-art" aria-hidden="true">'+
    '<svg viewBox="0 0 108 114" fill="none"><path d="M22 19 74 6l19 81-52 14Z" fill="#518cba"/><path d="M15 15h52l20 20v64H15z" fill="#d8f5fb"/><path d="M67 15v20h20" fill="#91c5df"/>'+
    '<path d="M29 50h41M29 61h27M29 72h16" stroke="#5b84a1" stroke-width="5" stroke-linecap="round"/><rect x="53" y="61" width="48" height="45" rx="11" fill="#72e1c2"/>'+
    '<path d="m74 81 5-5a6 6 0 0 1 9 9l-6 6m-3-4-5 5a6 6 0 0 1-9-9l6-6m1 12 9-10" stroke="#133d4b" stroke-width="3.5" stroke-linecap="round"/></svg></div>'+
    '<div><h2>LabCompute<wbr>.labconnect</h2>'+statusMark(available?t('可下载','Available'):t('尚未签发','Not issued'),available?'good':'waiting')+
    '<p>'+(available?t('文件提供工作台连接凭据。请妥善保管，切勿公开上传。','This file contains connection credentials. Keep it private.'):
      t('请联系主机维护者在服务器上签发连接文件。签发后刷新本页即可下载。','Ask the host operator to issue a connection file on the server, then refresh this page.'))+'</p></div>'+
    (available?'<a class="btn primary" href="'+esc(endpoint('/ops/invitation'))+'" download="LabCompute.labconnect">'+pageIcon('downloads')+t('下载实验室连接文件','Download workspace invitation')+'</a>':'')+'</section>'+
    '<section class="join-steps"><header><h2>'+t('成员接入流程','Member setup')+'</h2><a href="#accounts">'+t('账号与角色','Accounts & roles')+pageIcon('arrow')+'</a></header>'+
    '<ol>'+steps.map(([key,label,tip,action])=>'<li>'+pageIcon(key)+'<div><h3>'+label+'</h3><p>'+tip+'</p></div>'+(action||'')+'</li>').join('')+'</ol></section></div>';
}

function resourceState(raw){
  const name=String(raw||'unknown').toLowerCase();
  const labels={
    active:['运行中','Active','good'],running:['运行中','Running','good'],inactive:['未运行','Inactive'],exited:['已退出','Exited'],
    failed:['失败','Failed','bad'],dead:['异常终止','Dead','bad'],paused:['已暂停','Paused','waiting'],restarting:['重启中','Restarting','info'],
    created:['已创建','Created','info'],activating:['启动中','Activating','info'],deactivating:['停止中','Deactivating','info'],
    reloading:['重载中','Reloading','info'],unknown:['未知','Unknown']
  };
  const entry=Object.hasOwn(labels,name)?labels[name]:null;
  return entry?statusMark(t(...entry),entry[2]):statusMark(raw);
}
let inventoryTab;
function servicesPanel(info){
  const {services=[],containers=[],images=[],templates=[],capabilities:cap={},errors={}}=info;
  const groups=[
    ['services',t('系统服务','System services'),services,'systemd',cap.systemd],
    ['containers',t('受管容器','Managed containers'),containers,'Portainer',cap.portainer],
    ['images',t('受管镜像','Managed images'),images,'Portainer',cap.portainer]
  ];
  const initial=inventoryTab||groups.find(([,,rows])=>rows.length)?.[0]||'services';
  const symbol={services:'runtimes',containers:'packages',images:'gallery'};
  function row(key,item){
    let name,meta='',state='',actions='';
    if(key==='services'){
      name=item.unit;state=resourceState(item.state);
      if(cap.systemd===true)actions=['start','restart','stop'].map((v,i)=>{
        const redundant=v==='start'&&item.state==='active'||v==='stop'&&item.state==='inactive';
        return btn('ops-service',[t('启动','Start'),t('重启','Restart'),t('停止','Stop')][i],item.unit,false,'data-operation="'+v+'"'+(redundant?' disabled':''));
      }).join('');
    }else if(key==='containers'){
      name=item.name||item.id;state=resourceState(item.state);meta=item.image;
      const running=String(item.state).toLowerCase()==='running';
      if(cap.portainer===true)actions=btn('ops-gpu-detail',t('查看 GPU 绑定','View GPU bindings'),item.id)+
        btn('ops-container',running?t('停止','Stop'):t('启动','Start'),item.id,false,'data-operation="'+(running?'stop':'start')+'"');
    }else{
      name=item.reference;
      meta=[item.containers?.length?t('容器','Containers')+' · '+item.containers.join(', '):'',
        item.templates?.length?t('模板','Templates')+' · '+item.templates.join(', '):''].filter(Boolean).join('  /  ');
      actions=btn('ops-image-detail',t('镜像详情','Image details'),item.key);
    }
    return '<article data-search="'+esc([name,meta,item.state].join(' ').toLowerCase())+'">'+pageIcon(symbol[key])+'<div><strong>'+esc(name)+'</strong>'+
      (meta?'<small>'+esc(meta)+'</small>':'')+'</div>'+state+'<div class="actions">'+actions+'</div></article>';
  }
  const emptyTips={
    services:cap.systemd?t('尚未指定受管系统服务。请由主机维护者核对服务清单。','No managed units. Ask the host operator to check the service list.'):
      t('systemd 不可用，无法读取系统服务。','System services are unavailable without systemd.'),
    containers:cap.portainer?(templates.length?t('暂无受管容器。可以选择已有模板创建容器。','No managed containers yet. Choose a template to create one.'):t('暂无受管容器或可用模板。','No managed containers or templates.')):
      t('未连接 Portainer，请由主机维护者核对接入配置。','Portainer is unavailable. Ask the host operator to check the connection.'),
    images:t('当前没有受管容器或模板引用的镜像。','No images referenced by managed containers or templates.')
  };
  return '<div class="service-hub">'+Object.entries(errors).map(([key,msg])=>'<p class="live-problem">'+esc(key)+' · '+esc(msg)+'</p>').join('')+
    '<div class="service-picks" role="group" aria-label="'+t('按类型查看','View by type')+'">'+
    groups.map(([key,label,rows,provider,ready])=>'<button type="button" data-action="ops-inventory" data-id="'+key+'" aria-controls="'+key+'-list" aria-pressed="'+(key===initial)+'">'+
      pageIcon(symbol[key])+'<span><b>'+label+'</b><small>'+provider+'</small></span><strong>'+(ready||rows.length?rows.length:'—')+'</strong></button>').join('')+'</div>'+
    groups.map(([key,label,rows,,ready])=>'<section class="service-items" id="'+key+'-list"'+(key!==initial?' hidden':'')+'><header>'+
      '<div><h2>'+label+'</h2>'+statusMark(ready?t('已连接','Connected'):t('不可用','Unavailable'),ready?'good':'neutral')+'</div>'+
      (rows.length?recordSearch(key,t('搜索名称','Search by name')):'')+
      (key==='containers'&&ready&&templates.length?btn('ops-create',t('从模板创建容器','Create from template'),'',true):'')+'</header>'+
      rows.map(item=>row(key,item)).join('')+'<p class="admin-empty" data-none="'+key+'" role="status"'+(rows.length?' hidden':'')+'>'+
      (rows.length?t('没有匹配项。','No matches.'):emptyTips[key])+'</p></section>').join('')+
    '<a class="service-history" href="#audit">'+pageIcon('audit')+t('查看管理记录','View administration log')+pageIcon('arrow')+'</a></div>';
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
const portFace='<svg aria-hidden="true" viewBox="0 0 104 74">'+
  '<rect x="2" y="2" width="100" height="70" rx="6" fill="#40566a" stroke="#7992a6" stroke-width="2"/>'+
  '<rect x="6" y="6" width="92" height="62" rx="4" fill="#1d3445" stroke="#0c1d2d"/>'+
  '<path d="M16 16h72v34H72v7h-8v6H40v-6h-8v-7H16z" fill="#08131c" stroke="#8b9da9" stroke-width="2"/>'+
  '<path d="M21 20h62v8H21z" fill="#334250"/>'+
  '<path stroke="#e3b964" stroke-width="3.4" d="M24 20v13m8-13v13m8-13v13m8-13v13m8-13v13m8-13v13m8-13v13m8-13v13"/>'+
  '<path d="M19 41h7m52 0h7" stroke="#708597" stroke-width="3"/>'+
  '<rect x="11" y="56" width="15" height="7" rx="2" fill="var(--led)" />'+
  '<path d="M79 57h13m-13 5h13" stroke="#7992a6" stroke-width="2"/></svg>';
function networkRows(rows,active){
  const rate=n=>Number.isFinite(n)?humanBytes(n)+'/s':'—';
  const rank=n=>n.kind==='loopback'||n.name==='lo'?4:n.kind==='virtual_nic'?2:n.state==='up'?0:3;
  const kindLabels={physical_nic:t('物理网卡','Physical NIC'),virtual_nic:t('虚拟接口','Virtual NIC'),loopback:t('回环','Loopback')};
  const pairs=(label,now,total)=>'<span class="nic-counter"><small>'+label+'</small><b>'+now+'</b>'+
    '<span>'+t('累计 ','Total ')+'<em>'+humanBytes(total)+'</em></span></span>';
  return [...rows].sort((a,b)=>rank(a)-rank(b)||a.name.localeCompare(b.name,undefined,{numeric:true})).map(n=>{
    const state=Object.hasOwn(netStates,n.state)?netStates[n.state]:netStates.unknown;
    const kind=kindLabels[n.kind]??t('网络接口','Interface');
    const face=n.kind==='physical_nic'?portFace:pageIcon('network');
    return '<button type="button" class="nic-card" data-action="ops-interface" data-id="'+esc(n.name)+
      '" aria-pressed="'+(active===n.name)+'" data-state="'+esc(n.state)+'">'+
      '<span class="nic-title">'+face+'<span><strong>'+esc(n.name)+'</strong><small>'+esc(kind)+'</small></span>'+
      '<span class="nic-state">'+t(...state)+'</span></span><span class="nic-data">'+
      pairs(t('↓ 接收','↓ Receive'),rate(n.receive_bytes_per_second),n.received_bytes)+
      pairs(t('↑ 发送','↑ Send'),rate(n.send_bytes_per_second),n.sent_bytes)+'</span></button>';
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
  return '<section class="live-card live-network" data-network-panel aria-labelledby="network-title">'+
    '<div class="sectionhead"><h2 id="network-title">'+t('网卡统计','Interface statistics')+'</h2>'+
    (node.network_sampled_at?btn('ops-network-refresh',t('刷新网卡','Refresh interfaces')):'')+'</div>'+
    '<div class="nic-grid" role="group" aria-labelledby="network-title">'+networkRows(rows)+'</div>'+
    '<p data-net-time>'+esc(networkTime(node.network_sampled_at,node.network_sample_interval_seconds))+'</p>'+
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
      const grid=panel.querySelector('.nic-grid'),root=panel.closest('.hardware-network');
      const focused=grid.contains(document.activeElement)?document.activeElement.dataset.id:null;
      grid.innerHTML=networkRows(sample.network,root.dataset.activeNic);
      if(focused)grid.querySelector('[data-id="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
      panel.querySelector('[data-net-empty]').hidden=Boolean(sample.network.length);
      panel.querySelector('[data-net-time]').textContent=networkTime(sample.sampled_at,sample.sample_interval_seconds);
      error.hidden=true;
    }catch(e){
      if(ctx.signal.aborted||!panel.isConnected)return;
      error.textContent=t('网卡刷新失败，保留上次采样。','Refresh failed. Showing the last interface sample.')+' '+e.message;
      error.hidden=false;
    }
  })();
  networkRequests.set(panel,task);
  try{await task}finally{networkRequests.delete(panel)}
}

export async function opsView({signal,user,route}){
  const section=route.view,heading=title(t(...pages[section]),'',btn('refresh',t('刷新','Refresh')));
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
  const services=info.services??[];
  if(section==='audit')return heading+auditPanel(info.audit??[]);
  if(section==='invitation')return heading+invitationPanel(user.role==='owner'&&cap.invitation===true);
  if(section==='storage')return heading+storagePanel(node.storage,perf('disk'));
  if(section==='network')return heading+'<div class="hardware-network">'+perf('network')+networkPanel(node)+'</div>';
  if(section==='host')return heading+hostSummary(node,services,links)+'<section class="live-card maintenance-panel"><div class="setting-row"><div><strong>'+t('驱动维护','Driver maintenance')+'</strong><p>'+t('记录维护窗口要使用的驱动版本。保存后不会安装驱动或重启主机。','Save a driver choice for the maintenance window. Saving leaves the running host and driver unchanged.')+'</p></div>'+btn('ops-driver',t('选择驱动','Choose driver'))+'</div></section>';
  if(section==='services')return heading+servicesPanel(info);
  const lastPower=(info.audit??[]).find(row=>row.target===node.hostname&&/^power\.(poweroff|reboot)\.(accepted|failed|requested)$/.test(row.action));
  const powerReceipts={accepted:t('已受理','Accepted'),failed:t('失败','Failed'),requested:t('已提交，等待回执','Submitted, awaiting acknowledgment')};
  const receipt=lastPower?'<p class="power-receipt">'+esc(localTime(lastPower.created))+' · '+(lastPower.action.includes('.poweroff.')?t('关机','Shutdown'):t('重启','Reboot'))+' · '+powerReceipts[lastPower.action.split('.').at(-1)]+'</p>':'';
  const powerButton=(operation,label)=>{
    // Reboot keeps its own authorization requirements even when shutdown only needs a click.
    let proof=cap.power_password?'password':'hostname';
    if(operation==='poweroff'){
      if(cap.poweroff_confirm_only===true)proof='confirm';
      else if(cap.power_password===false)proof='legacy-direct';
    }
    return btn('ops-power',label,node.hostname,false,'data-operation="'+operation+'" data-proof="'+proof+'"'+(cap.power===true?'':' disabled'));
  };
  const owner=user.role==='owner',desktop=Boolean(window.chrome?.webview&&navigator.userAgent.includes('LabComputePower/1'));
  const quickOff=desktop?'<div class="power-stop" hidden><button type="button" class="btn" data-quick-power="shutdown">'+t('一键关机','One-click shutdown')+'</button>'+
    '<details><summary aria-label="'+t('其他关机方式','Other shutdown options')+'"></summary></details></div>':'';
  const commands=owner?'<section class="chassis-controls" data-chassis><div class="wake-line"><div class="wake-symbol">'+pageIcon('power')+'</div><div><h2>'+esc(node.hostname||t('主机','Host'))+'</h2><p data-wake-state role="status">'+
    (desktop?t('正在检查本机的 BMC 配置…','Checking local BMC settings…'):t('请在 Windows 桌面端绑定 BMC。','Pair a BMC in the Windows app.'))+'</p></div><div class="actions">'+
    (desktop?btn('ops-wake-setup',t('配置 BMC','Configure BMC')):'')+'<button class="btn primary" type="button" data-wake-open>'+pageIcon('power')+'<span>'+t('远程开机','Start remotely')+'</span></button></div></div>'+
    '<div class="host-switch"><div><a href="#resources"><span data-power-load></span> '+pageIcon('arrow')+'</a><p data-power-hint role="status">'+(cap.power===true?t('重启或关机会中断所有任务和远程连接。','Restarting or shutting down interrupts all jobs and remote connections.'):t('主机尚未启用关机和重启授权。','Host shutdown and restart are not enabled.'))+'</p></div><div class="actions">'+powerButton('reboot',t('重启服务器','Reboot host'))+quickOff+powerButton('poweroff',t('关闭服务器','Shut down server'))+'</div></div>'+receipt+'</section>':'';
  const sensors=power.supplies??[];
  const sensorLabel=powerReasons[power.status]??(power.status==='ready'?t('已采样','Sampled'):t('未知','Unknown'));
  const raw='<details class="sensor-list" '+(!sensors.length||power.status!=='ready'?'open':'')+'><summary>'+
    t('IPMI 传感器快照','IPMI sensor snapshot')+' <b>'+sensors.length+'</b><span>'+esc(sensorLabel)+' · '+esc(localTime(power.sampled_at))+'</span></summary>'+
    '<dl>'+nodeFact(t('整机功耗','Chassis power'),Number.isFinite(power.watts)?power.watts+' W':'—')+
    sensors.map(p=>nodeFact(p.name,esc([p.status,p.reading].filter(Boolean).join(' · ')||'—'))).join('')+'</dl></details>';
  return heading+commands+'<p data-power-outcome role="status">'+(owner?'':t('电源监控为只读。','Read-only power monitoring.'))+'</p>'+
    '<div class="energy-stack">'+perf('power')+raw+'</div>';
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
async function chooseOwner(signal){
  const {accounts}=await api('/accounts',{signal});
  if(signal?.aborted)return;
  const candidates=accounts.filter(row=>row.transfer_revision);
  const name=t('转移群主','Transfer ownership');
  const eligibility=t('只有已启用且已更换初始密码的成员和管理员可以接任。','Only active members and administrators who have changed their initial password are eligible.');
  if(!candidates.length){
    modal({name,fields:empty(t('暂无可接任的账号。','No eligible accounts. ')+eligibility)});
    return;
  }
  const options=candidates.map(row=>[row.id,(row.label===row.id?'':row.label+' · ')+row.id+' · '+roleName(row.role)]);
  modal({name,submit:t('下一步','Continue'),
    fields:field(t('新群主','New owner'),select('recipient',[['',t('请选择账号','Choose an account')],...options],'','required'))+
      '<p class="live-hint">'+eligibility+'</p>',
    onSave:f=>confirmOwner(candidates.find(row=>row.id===val(f,'recipient')))});
}
function confirmOwner(row){
  if(!row)throw Error(t('请选择接任账号。','Select a new owner.'));
  const id=row.id;
  modal({name:t('确认转移群主','Confirm ownership transfer'),submit:t('确认转移并退出','Transfer and sign out'),
    fields:'<div class="identity-card live-row"><div class="row-major"><strong dir="auto">'+esc(row.label)+'</strong><small><code>'+esc(id)+'</code></small></div>'+
      '<span class="live-pill good">'+roleName(row.role)+' → '+roleName('owner')+'</span></div>'+
      '<p class="live-hint">'+t('你将成为管理员，双方均需重新登录。只有新群主能转回权限。项目和任务归属不变。','You will become an administrator. Both accounts must sign in again. Only the new owner can transfer the role back. Projects and jobs keep their owners.')+'</p>'+
      '<p>'+t('个人目录和个人 Jupyter 需由主机维护者另行绑定。电源密码、BMC 和 SSH 凭据不会移交。','The host operator must bind personal folders and Jupyter separately. Power, BMC and SSH credentials are not transferred.')+'</p>'+
      field(t('输入新群主账号确认','Type the new owner’s username'),input('confirm','','text','required maxlength="32" autocomplete="off" spellcheck="false"'))+
      field(t('你的登录密码','Your sign-in password'),input('current_password','','password','required maxlength="512" autocomplete="current-password"')),
    onSave:async f=>{
      const confirm=val(f,'confirm').trim();
      if(confirm!==id)throw Error(t('账号名不匹配。','The username does not match.'));
      const password=f.elements.namedItem('current_password');
      try{
        await api('/accounts/'+encodeURIComponent(id)+'/transfer-ownership',{method:'POST',
          body:{confirm,revision:row.transfer_revision,current_password:password.value}});
      }catch(error){
        if(error.status===409)throw Error(t('接任账号已变更或不可用，请刷新列表后重新选择。','The recipient has changed or is unavailable. Refresh the list and select again.'));
        if(error.status===429)throw Error(t('尝试次数过多，请在 5 分钟后重试。','Too many attempts. Try again in five minutes.'));
        if(error.status===0)throw Error(t('未收到转移结果，请重新登录核对群主。','No confirmation received. Sign in again to check ownership.'));
        throw error;
      }finally{password.value=''}
      window.dispatchEvent(new Event('lab-session-ended'));
      toast(t('群主已转移给 '+id+'，请重新登录。','Ownership transferred to '+id+'. Sign in again.'));
    }});
}
export async function adminAction(action,id,el,{refresh,signal}){
  if(action==='ops-inventory'){
    const hub=el.closest('.service-hub');
    inventoryTab=id;
    for(const pick of hub.querySelectorAll('.service-picks button'))pick.setAttribute('aria-pressed',String(pick===el));
    for(const group of hub.querySelectorAll('.service-items'))group.hidden=group.id!==el.getAttribute('aria-controls');
    return;
  }
  if(action==='ops-array'){
    const panel=el.closest('.storage-workbench').querySelector('.storage-array');
    panel.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    const selected=panel.querySelector('.bay-button[aria-pressed=true]:not([hidden])')||
      panel.querySelector('.bay-button:not([hidden])')||panel.querySelector('input');
    selected?.focus({preventScroll:true});
    return;
  }
  if(action==='ops-drive'){
    for(const bay of el.closest('.bay-rack').querySelectorAll('.bay-button'))bay.setAttribute('aria-pressed',String(bay===el));
    return;
  }
  if(action==='ops-interface'){
    chooseInterface(el.closest('.hardware-network'),id);
    return;
  }
  if(action==='ops-copy-path'){
    try{await navigator.clipboard.writeText(id);toast(t('已复制目录路径','Folder path copied'))}
    catch{toast(t('复制失败，目录路径为 ','Could not copy. Folder path ')+id)}
    return;
  }
  if(action==='account-transfer'){await chooseOwner(signal);return}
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
      (remove?'<p class="live-hint">'+t('销户会移除该账号和项目目录。请再次输入账号名。','Deletion removes this account and its project folder. Re-enter the username.')+'</p>'+field(t('确认账号名','Confirm username'),input('confirm','','text','required autocomplete="off"')):''),
      submit:el.textContent,onSave:async f=>{
        if(remove&&val(f,'confirm')!==id)throw Error(t('账号名不匹配。','The username does not match.'));
        await api('/accounts/'+encodeURIComponent(id),remove?{method:'DELETE',query:{confirm:id}}:{method:'PATCH',body:action==='account-role'?{role:el.dataset.role}:{enabled:el.dataset.enable==='true'}});
        await refresh()}});return;
  }
  if(action==='ops-image-detail'||action==='ops-gpu-detail'){inspectPanel(action,id);return}
  if(action==='ops-create'){
    const state=await api('/ops'),templates=state.templates??[];
    modal({name:t('从模板创建容器','Create from template'),fields:field(t('受管模板','Managed template'),select('template',templates.map(v=>[v.id,v.id+' · '+v.image]),templates[0]?.id,'required'))+
      field(t('容器名称','Container name'),input('name','','text','required minlength="2" maxlength="60" autocomplete="off"'))+
      '<p class="live-hint">'+t('以小写字母开头，可使用小写字母、数字和短横线，共 2–60 个字符。','Start with a lowercase letter. Use 2–60 lowercase letters, digits or hyphens.')+'</p>',onSave:async f=>{
        if(!/^[a-z][a-z0-9-]{1,59}$/.test(val(f,'name').trim()))throw Error(t('请检查容器名称。','Check the container name.'));
        await api('/ops/containers',{method:'POST',body:{template:val(f,'template'),name:val(f,'name').trim()}});await refresh()}});return;
  }

  if(action==='ops-driver'){
    driverDialog();
    return;
  }
  if(action.startsWith('ops-')){
    const {operation,proof}=el.dataset,power=action==='ops-power';
    const confirmOnly=power&&operation==='poweroff'&&['confirm','legacy-direct'].includes(proof);
    const needsPassword=power&&proof==='password';
    const path=power?'/ops/power/'+operation:'/ops/'+(action==='ops-service'?'services':'containers')+'/'+encodeURIComponent(id)+'/'+operation;
    const warning=t('此操作会中断整台服务器上的任务、SSH 连接和 Jupyter 会话。','This interrupts jobs, SSH connections, and Jupyter sessions on the entire server.');
    const workload=power?esc(document.querySelector('[data-power-load]')?.textContent):'';
    const fields=confirmOnly?
      '<p class="destructive-target">'+t('目标主机 ','Host ')+esc(id)+'</p><p>'+workload+'</p><p>'+warning+'</p>':
      (power?'<p>'+warning+'</p><p class="destructive-target">'+workload+'</p>':'')+
      '<p class="mono">'+esc(id)+'</p>'+
      (power?field(t('输入主机名确认','Enter the hostname to confirm'),input('confirm','','text','required autocomplete="off"')):'')+
      (needsPassword?field(t('群主电源确认密码','Owner power confirmation password'),input('password','','password','required maxlength="512" autocomplete="off" aria-describedby="power-password-help"'))+
        '<p id="power-password-help">'+t('请输入启用服务器电源授权时设置的密码。','Enter the password set when host power control was enabled.')+'</p>':'');
    modal({name:el.textContent,fields,submit:confirmOnly?t('确认关机','Confirm shutdown'):el.textContent,
      init:(_dialog,form)=>{
        if(power)form.noValidate=true;
        // The shared modal otherwise focuses Submit when the form has no text fields.
        if(confirmOnly)queueMicrotask(()=>form.querySelector('[data-dialog-close]')?.focus());
      },
      onSave:async f=>{
        if(power&&!confirmOnly&&val(f,'confirm')!==id)throw Error(t('主机名不匹配，请输入上方显示的完整主机名。','Enter the exact hostname shown above.'));
        const body=power?{confirm:id}:undefined;
        if(confirmOnly&&proof==='confirm')body.confirmed=true;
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
