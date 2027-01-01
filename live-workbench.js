import {api,t,esc,btn,hashLink,title,modal,humanBytes,localTime,canManageLab} from './live-base.js';
import {pageIcon,pages} from './live-navigation.js';
import {cover,kindName,preferenceLabel} from './live-project.js';

const href=(page,params)=>esc(hashLink(page,params));
const lastFile=(user,project)=>'labcompute.file.'+user.id+'.'+project.id;
export function rememberEditor({user,project,route}){
  const path=route.p.get('path');
  if(!path||project.personal||project.owner!==user.id)return;
  try{
    sessionStorage.setItem(lastFile(user,project),path);
    sessionStorage.setItem('labcompute.last-project.'+user.id,project.id);
  }catch{}
}
function resume(user,project){
  try{return sessionStorage.getItem(lastFile(user,project))}catch{return null}
}
export function dashboard({user,projects},visits){
  let recentId='';
  try{recentId=sessionStorage.getItem('labcompute.last-project.'+user.id)||''}catch{}
  const ranks=[recentId,...visits.map(v=>v.id)];
  const rank=p=>ranks.includes(p.id)?ranks.indexOf(p.id):Infinity;
  const mine=projects.filter(p=>p.owner===user.id).sort((a,b)=>rank(a)-rank(b));
  const first=mine[0],path=first&&resume(user,first);
  const create=btn('project-new',t('创建项目','Create project'),'',true);
  const heading=title(t('仪表盘','Dashboard'),'','<a class="btn" href="#explorer">'+pageIcon('explorer')+t('文件管理','Files')+'</a>'+create);
  const lead=first?'<section class="feature bench-lead">'+cover(first,true)+'<div><div class="lead-kicker">'+pageIcon('projects')+
    (recentId===first.id?t('继续工作','Resume work'):t('我的项目','My projects'))+'</div><h2>'+esc(first.name)+'</h2><p>'+esc(kindName(first.kind))+'<span>·</span>'+esc(preferenceLabel(first))+
    (first.runtime_python?'<span>·</span>Python '+esc(first.runtime_python):'')+'</p><div class="actions">'+
    '<a class="btn primary" href="'+(path?href('editor',{id:first.id,path}):href('project',{id:first.id}))+'">'+(path?t('继续编辑','Resume editing'):t('进入项目','Open project'))+pageIcon('arrow')+'</a>'+
    '<a class="btn" href="'+href('editor',{id:first.id,new:'1'})+'">'+pageIcon('code')+t('新建代码','New file')+'</a></div></div></section>':
    '<section class="feature bench-lead">'+cover({kind:'compute'},true)+'<div><h2>'+t('创建第一个项目','Create your first project')+'</h2><p>'+t('选择解释器和计算设备，开始编写代码。','Choose an interpreter and device to start coding.')+'</p>'+create+'</div></section>';
  const shortcuts=canManageLab(user)?['workspace','storage','power','accounts']:['explorer','resources','packages','downloads'];
  const quick='<nav class="desk-tools bench-links" aria-label="'+t('快捷入口','Shortcuts')+'">'+shortcuts.map(k=>'<a href="#'+k+'">'+pageIcon(k)+'<span>'+esc(t(...pages[k]))+'</span>'+pageIcon('arrow')+'</a>').join('')+'</nav>';
  const table=mine.length?'<section class="bench-projects"><header><h2>'+t('我的项目','My projects')+' <small>'+mine.length+'</small></h2><a href="#projects">'+t('查看全部','View all')+pageIcon('arrow')+'</a></header><div>'+mine.slice(0,3).map(p=>{
    const file=resume(user,p);
    return '<article><a class="bench-photo" aria-label="'+esc(p.name)+'" href="'+href('project',{id:p.id})+'">'+cover(p)+'</a><div><h3><a href="'+href('project',{id:p.id})+'">'+esc(p.name)+'</a></h3><p>'+esc(kindName(p.kind))+'</p></div>'+
      '<a class="open-file" href="'+(file?href('editor',{id:p.id,path:file}):href('explorer',{id:p.id}))+'">'+pageIcon(file?'code':'explorer')+esc(file?file.split('/').pop():t('文件','Files'))+'</a></article>';
  }).join('')+'</div></section>':'';
  return heading+'<div class="bench"><div class="bench-start">'+lead+quick+'</div><div class="bench-monitor"><section id="workspace-devices" class="bench-sheet"><h2>'+t('正在读取计算节点…','Loading compute node…')+'</h2></section>'+
   '<section class="bench-sheet my-activity"><header><h2>'+t('我的任务','My workloads')+'</h2><a href="#sessions">'+t('任务管理','Manage')+pageIcon('arrow')+'</a></header>'+
   '<div class="activity-count"><a href="#sessions"><span>'+pageIcon('sessions')+t('训练任务','Jobs')+'</span><b data-my-jobs>—</b></a><a href="#sessions"><span>'+pageIcon('notebook')+'Jupyter</span><b data-my-sessions>—</b></a></div><div data-active-list></div></section></div>'+table+'</div>';
}
const part=(v,unit)=>Number.isFinite(v)?Math.round(v*10)/10+unit:'—';
function gpuLine(g){
  const known=Number.isFinite(g.utilization_pct)&&g.utilization_pct>=0&&g.utilization_pct<=100;
  const vram=g.memory_total_bytes>0&&Number.isFinite(g.memory_used_bytes)?Math.max(0,Math.min(100,100*g.memory_used_bytes/g.memory_total_bytes)):null;
  return '<a class="device-line" href="'+href('resources',{gpu:g.uuid??''})+'"><span><b>GPU '+esc(g.index==null?'—':String(g.index).padStart(2,'0'))+'</b><small>'+esc(g.name||'—')+'</small></span>'+
    '<span class="engine-load"><svg aria-hidden="true" viewBox="0 0 40 40"><circle cx="20" cy="20" r="16"/>'+(known?'<circle cx="20" cy="20" r="16" pathLength="100" stroke-dasharray="'+g.utilization_pct+' 100"/>':'')+'</svg>'+(known?part(g.utilization_pct,'%'):'—')+'</span>'+
    '<span class="bench-vram"><svg viewBox="0 0 30 30" aria-hidden="true"><circle cx="15" cy="15" r="12" pathLength="100"/>'+
      (vram===null?'':'<circle cx="15" cy="15" r="12" pathLength="100" stroke-dasharray="'+vram+' 100"/>')+'</svg>'+
      '<span>'+humanBytes(g.memory_used_bytes)+' <small>'+t('共 ','of ')+humanBytes(g.memory_total_bytes)+'</small></span></span>'+
    '<span>'+part(g.temperature_c,' °C')+'</span><span>'+part(g.power_w,' W')+'</span></a>';
}
export function renderNode(panel,s,own,stateText){
  const gpus=s.gpus??[];
  panel.innerHTML='<header><h2>'+t('GPU 监控','GPU monitor')+'</h2><a href="#resources">'+t('资源详情','Resources')+pageIcon('arrow')+'</a></header>'+
    (gpus.length?'<div class="device-line device-head"><span>'+t('设备','Device')+'</span><span>'+t('利用率','GPU load')+'</span><span>'+t('显存占用','VRAM')+'</span><span>'+t('温度','Temp')+'</span><span>'+t('功耗','Power')+'</span></div>'+gpus.map(gpuLine).join(''):'<p class="bench-empty">'+t('暂无 GPU 采样','No GPU readings available')+'</p>')+
    '<div class="live-node-footer">'+pageIcon('host')+'<b>'+esc(s.node||'—')+'</b><span>'+t('采样时间','Sampled')+' '+esc(localTime(s.sampled_at))+'</span></div>';
  const list=document.querySelector('[data-active-list]');
  list.innerHTML=own.slice(0,4).map(w=>{
    const notebook=w.kind==='jupyter',to=w.project_id?href('project',{id:w.project_id,tab:notebook?'jupyter':'jobs'}):'#sessions';
    return '<a href="'+to+'"><span><strong>'+esc(w.project_name||w.script||w.id)+'</strong><small>'+esc(notebook?'JupyterLab':w.script||t('训练任务','Job'))+'</small></span>'+
      '<em class="'+(w.state==='RUNNING'?'is-running':'')+'">'+esc(stateText(w.state))+'</em></a>';
  }).join('')||'<p class="bench-empty">'+t('当前没有活动任务或会话。','No active jobs or sessions.')+'</p>';
}

let sequence=0;
export function mountChassis(shell,signal){
  const root=shell.querySelector('[data-chassis]');if(!root)return;
  const load=root.querySelector('[data-power-load]');
  if(load){
    const unavailable=t('无法核实任务数量，请先核对资源占用。','Workload count unavailable. Check resource usage first.');
    load.textContent=t('正在核对已登记任务…','Reading registered workloads…');
    api('/compute',{signal}).then(sample=>{
      if(!load.isConnected||signal.aborted)return;
      if(!Array.isArray(sample.workloads)){load.textContent=unavailable;return}
      const jobs=sample.workloads.filter(w=>w.kind!=='jupyter').length;
      load.textContent=t('已登记的训练任务','Registered jobs')+' '+jobs+' · Jupyter '+(sample.workloads.length-jobs)+
        ' · '+t('采样时间','Sampled')+' '+localTime(sample.sampled_at)+(sample.errors?.length?' · '+t('部分数据缺失','Partial data'):'');
    }).catch(()=>{if(!signal.aborted)load.textContent=unavailable});
  }
  const start=root.querySelector('[data-wake-open]'),setup=root.querySelector('[data-action=ops-wake-setup]'),status=root.querySelector('[data-wake-state]');
  const guide=()=>modal({name:t('远程开机','Remote startup'),fields:'<p>'+t('请在 Windows 桌面端登录群主账号，打开「服务器管理 → 电源 → 配置 BMC」。绑定后，即使主机关机，也可以在该电脑的连接页点「远程开机」。','In the Windows app, sign in as owner and go to Server management → Power → Configure BMC. Once paired, choose Remote startup on the connection screen even when the host is off.')+'</p>'});
  if(!setup){start.onclick=guide;return}
  const bridge=window.chrome.webview;
  let pending,timeout,configured=false,quick=false;
  const systemOff=root.querySelector('[data-operation=poweroff]'),reboot=root.querySelector('[data-operation=reboot]');
  const hint=root.querySelector('[data-power-hint]'),split=root.querySelector('.power-stop');
  const stop=split.querySelector('button'),menu=split.querySelector('details');
  const originalOffLabel=systemOff.textContent,originalHint=hint.textContent,allowSystem=!systemOff.disabled;
  const progressText={
    checking:t('正在核对机箱状态…','Checking chassis status…'),
    starting:t('正在请求开机…','Requesting startup…'),
    stopping:t('正在请求正常关机…','Requesting graceful shutdown…'),
    cancelled:t('已取消关机，未发送请求。','Shutdown cancelled. No request sent.'),
    started:t('机箱已受理开机请求，系统启动后即可连接。','Startup accepted. Connect once the OS is ready.'),
    stopped:t('机箱已受理正常关机请求，等待系统退出。','Graceful shutdown accepted. Waiting for the OS to stop.'),
    'waiting-off':t('关机请求已受理，正在通过 BMC 确认机箱状态…','Shutdown accepted. Checking chassis power via the BMC…'),
    'confirmed-off':t('BMC 已确认机箱关机。','The BMC confirmed the chassis is off.'),
    'still-on':t('BMC 仍报告机箱开机。请查看远程控制台，未强制断电。','The BMC still reports power on. Check the remote console. No forced shutdown was issued.'),
    unverified:t('未能从 BMC 确认关机。请检查机箱状态，未再次发送关机请求。','Shutdown could not be confirmed. Check chassis power. No further shutdown request was sent.'),
    'already-on':t('机箱已开机，无需重复操作。','The chassis is already on.'),
    'already-off':t('机箱已关机，无需重复操作。','The chassis is already off.'),
    missing:t('本机没有保存登录信息，请重新配置 BMC。','No saved sign-in on this PC. Configure the BMC again.'),
    invalid:t('登录或机箱绑定已变更，请刷新后重试。','Session or pairing changed. Refresh before retrying.'),
    rejected:t('控制器未接受请求，请核对机箱状态和电源权限。','Request rejected. Check chassis status and power permissions.'),
    failed:t('无法确认权限或读取本机配置，未发送请求。','Cannot verify access or local settings. No request sent.'),
    'no-reply':t('未收到机箱回执，请核对网络、证书和机箱状态。未自动重试。','No reply. Check connectivity, certificate and chassis state. No automatic retry.')
  };
  function progress(phase,left){
    const countdown=phase==='countdown';
    const busy=countdown||['checking','starting','stopping','waiting-off'].includes(phase);
    // Keep the cancel target under the pointer when the menu disappears.
    if(busy&&!split.style.minWidth){
      split.style.minWidth=split.getBoundingClientRect().width+'px';
      hint.style.minHeight=hint.getBoundingClientRect().height+'px';
    }else if(!busy){
      split.style.minWidth=hint.style.minHeight='';
    }
    start.disabled=setup.disabled=busy;
    reboot.disabled=systemOff.disabled=!allowSystem||busy;
    menu.open=false;
    menu.hidden=!allowSystem||busy;
    stop.disabled=busy&&!countdown;
    stop.dataset.quickPower=countdown?'cancel':'shutdown';
    stop.textContent=countdown?t('取消关机','Cancel shutdown')+' '+left+'s':t('一键关机','One-click shutdown');
    hint.textContent=countdown?t(left+' 秒后正常关机，将中断任务和远程连接。','Shutting down in '+left+' s. Jobs and connections will stop.'):
      quick?progressText[phase]||t('重启或关机会中断任务和远程连接。「一键关机」可在 5 秒内取消。','Restart and shutdown end all jobs and sessions. You have 5 seconds to cancel one-click shutdown.'):originalHint;
  }
  function finish(state,enabled=false,phase,left){
    clearTimeout(timeout);pending=null;
    configured=state===true;
    quick=configured&&enabled;
    start.querySelector('span').textContent=quick?t('一键开机','One-click startup'):t('远程开机','Start remotely');
    split.hidden=!quick;
    if(quick){
      start.dataset.quickPower='start';
      menu.append(systemOff);
    }else{
      delete start.dataset.quickPower;
      split.after(systemOff);
    }
    systemOff.textContent=quick?t('通过系统关机…','Shut down via OS…'):originalOffLabel;
    progress(quick?phase:null,left);
    status.textContent=quick?t('已绑定 BMC。主机离线时可从连接页一键开机。','BMC paired. Start offline hosts from the connection screen.'):
      configured?t('已绑定 BMC。在「配置 BMC」中可为此电脑启用一键开关机。','BMC paired. Enable one-click power on this PC in Configure BMC.'):
      state===false?t('尚未配置 BMC。先绑定管理口，主机关机后即可从桌面连接页开机。','BMC not configured. Pair the controller first to start the host from the connection screen.'):
      t('无法确认本机 BMC 配置。请检查桌面端版本和群主登录状态。','Cannot verify local BMC settings. Check your desktop version and owner session.');
  }
  function request(type){
    const id='chassis-'+(++sequence);pending=id;
    setup.disabled=start.disabled=reboot.disabled=systemOff.disabled=stop.disabled=true;
    clearTimeout(timeout);
    if(type==='power-read')timeout=setTimeout(()=>finish(null),6500);
    try{bridge.postMessage({type,id})}catch{finish(null)}
  }
  const receive=({data})=>{
    if(!root.isConnected)return;
    if(data?.type==='power-result'&&data.id===pending)finish(data.configured,data.quick===true,data.phase,data.left);
    if(data?.type==='power-progress'&&quick)progress(data.phase,data.left);
    if(data?.type==='system-shutdown-result'){
      const messages={
        checking:t('正在核对主机和群主权限…','Checking host and owner access…'),
        changed:t('主机、登录状态或授权已变更。请刷新后重试。','Host, session or permissions changed. Refresh and try again.'),
        failed:t('无法完成关机前的检查，未发送请求。','Could not complete the pre-shutdown checks. No request sent.'),
        denied:t('系统拒绝了关机请求。请刷新电源页并核对关机权限。','Shutdown denied. Refresh the power page and check your permissions.'),
        unknown:t('未确认服务器回执。请核对机箱状态，未自动重试。','No confirmed reply. Check chassis power. No automatic retry.'),
        cancelled:t('已取消关机，未发送请求。','Shutdown cancelled. No request sent.'),
        forgotten:t('已移除此电脑上的系统关机密码，关机已取消。','Forgot the OS shutdown password on this PC. Shutdown cancelled.'),
        accepted:t('系统已受理关机请求，尚未确认机箱断电。','OS shutdown accepted. Power off has not been confirmed.'),
        saved:t('系统已受理关机请求，密码已保存在这台电脑上。','OS shutdown accepted. Password saved on this PC.'),
        unsaved:t('系统已受理关机请求，但本机未能保存密码。','OS shutdown accepted. Could not save the password on this PC.')
      };
      if(!Object.hasOwn(messages,data.state))return;
      const busy=data.state==='checking';
      start.disabled=setup.disabled=stop.disabled=busy;
      reboot.disabled=systemOff.disabled=!allowSystem||busy;
      hint.textContent=messages[data.state];
    }
  };
  document.addEventListener('click',e=>{if(!menu.querySelector('summary').contains(e.target))menu.open=false},{signal});
  menu.addEventListener('keydown',e=>{if(e.key==='Escape'){menu.open=false;menu.querySelector('summary').focus()}});
  bridge.addEventListener('message',receive);
  signal.addEventListener('abort',()=>{clearTimeout(timeout);bridge.removeEventListener('message',receive)},{once:true});
  setup.onclick=e=>{e.stopPropagation();request('power-setup')};
  // The desktop observes trusted clicks itself. Never forward a power command from page code.
  start.onclick=()=>{if(!quick)request(configured?'power-open':'power-setup')};
  request('power-read');
}
