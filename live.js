import {explorerView,explorerRoots,selectedRoot,mountExplorer} from './live-explorer.js';
import {mountAiSettings} from './live-ai-settings.js';
import {pages as views,allowed,inMenu,isOps,navigation,pageIcon,groupName,settingsView,mountNetworkSettings,desktopClient} from './live-navigation.js';
import {prefs,applyAppearance} from './appearance.js';
import {mountArt} from './art.js';
import {api,endpoint,projectPath,t,esc,title,btn,link,hashLink,empty,errorBox,field,input,modal,modalActive,closeModal,toast,roleName,controls,paint,canManageLab} from './live-base.js';
import {projectsView,projectCards,filesView,cover,kindName,projectAction,parentPath,preferenceLabel} from './live-project.js';
import {openEditor,renderLiveEditor,runActiveFile,editorInput,editorAction,editorPath,dirty,clearDraft} from './live-editor.js';
import {resourceView,refreshResources,jobsView,jupyterView,computeAction,dashboardMetrics,sessionDirectory} from './live-compute.js';
import {packageView,galleryView,assetsAction,filterCatalog} from './live-assets.js';
import {watchTransfers} from './live-transfers.js';
import {refreshPerformance} from './live-performance.js';
import {opsView,accountsView,adminAction,refreshNetwork} from './live-admin.js';

const shell=document.querySelector('#shell');
let user=null,ctx=null,request=null,menu=false,serial=0,poll=null,sessionEnded=false,loginBusy=false,canSetup=false;
let detectedGpuPreferences=false,pendingRun=null;
function acceptSession(result){
  user=result.user;
  if(navigator.userAgent.includes('LabComputePower/1'))window.chrome?.webview?.postMessage({type:'power-session'});
  detectedGpuPreferences=result.capabilities?.detected_gpu_preferences===true;
  sessionEnded=false;
}
function currentRoute(){
  const [view,query='']=location.hash.slice(1).split('?');
  const p=new URLSearchParams(query);
  return {view:view==='packages'&&p.has('runtime')&&!p.has('target')?'runtimes':view||'home',p};
}
function navigate(view,params={}){
  const next=hashLink(view,params);
  if(location.hash===next){if(!dirty())void refresh()}else location.hash=next;
}
const logo=()=>'<div class="brand"><span class="brandmark" aria-hidden="true"><b></b><b></b><b></b></span><span>Lab<strong>Compute</strong></span></div>';
function shellFrame(route,content,project){
  const active=route.view==='project'?'projects':route.view;
  const who='<span class="avatar">'+esc(user.id.slice(0,2).toUpperCase())+'</span><span class="identity-info"><strong>'+esc(user.label||user.id)+'</strong><small>'+roleName(user.role)+'</small></span>';
  const label=project?.name??(views[active]?t(...views[active]):t('工作区','Workspace'));
  return '<aside class="sidebar">'+logo()+navigation(active,user)+'<div class="sidebottom tree-settings"><a class="prefs-link" href="#profile" aria-label="'+t('个人设置','Preferences')+'">'+pageIcon('settings')+'</a><button type="button" class="identity" data-action="identity">'+who+'</button></div></aside>'+
    '<button type="button" class="scrim" data-action="menu" aria-label="'+t('收起导航','Close navigation')+'"></button><div class="stage"><header class="topbar"><button type="button" class="iconbtn live-mobile" data-action="menu" aria-label="'+t('打开导航','Open navigation')+'">☰</button>'+
    '<div class="crumb">'+(groupName(active)||t('工作台','Workbench'))+' <span aria-hidden="true">›</span> <b>'+esc(label)+'</b></div><div class="topright">'+controls()+
    '<button type="button" class="search-short" data-action="search"><span>'+t('搜索','Search')+'</span><kbd>Ctrl K</kbd></button></div></header><main id="main" tabindex="-1">'+content+'</main></div>';
}
function decorate(){
  document.querySelector('#skip-main').textContent=t('跳至主要内容','Skip to content');paint();mountArt(shell);
}
function login(message='',offline=false){
  if(!offline&&navigator.userAgent.includes('LabComputePower/1'))window.chrome?.webview?.postMessage({type:'power-signout'});
  window.chrome?.webview?.postMessage({type:'project-link-close'});
  clearTimeout(poll);ctx=null;request?.abort();closeModal();clearDraft();menu=false;document.body.classList.remove('menu-open');
  shell.removeAttribute('aria-busy');document.title='LabCompute · '+t('登录','Sign in');
  shell.innerHTML='<main id="main" class="live-login"><div class="login-top">'+logo()+controls()+'</div><div class="live-login-wrap"><figure class="login-photo"><img src="/package-icons/franka-login.jpg" alt="Franka Emika"><figcaption>Franka Emika <small>Ims · CC BY-SA 4.0</small></figcaption></figure><section class="live-card login-form"><h1>'+t('登录工作区','Sign in')+'</h1>'+
    (offline?errorBox(message)+btn('connect-retry',t('重新连接','Reconnect')):'<form id="login-form">'+field(t('账号','Username'),input('username','','text','required autocomplete="username" autofocus'))+
      field(t('密码','Password'),input('password','','password','required autocomplete="current-password"'))+
      '<p class="live-problem" role="alert" '+(message?'':'hidden')+'>'+esc(message)+'</p><button type="submit" class="btn primary">'+t('登录','Sign in')+'</button></form>'+(canSetup?'<div class="setup-entry">'+btn('setup',t('创建首位群主','Create first owner'))+'</div>':''))+
    (desktopClient()?btn('desktop-connection',t('连接设置','Connection settings')):'')+'</section></div></main>';decorate();
}
function mustChange(){
  clearTimeout(poll);closeModal();ctx=null;clearDraft();shell.removeAttribute('aria-busy');
  shell.innerHTML='<main id="main" class="live-login"><div class="login-top">'+logo()+controls()+'</div><section class="live-card password-gate"><h1>'+t('首次登录，更换临时密码','First sign-in · replace temporary password')+'</h1><p>'+t('请为自己的账号设置新密码，再进入项目。','Set your own password to access projects.')+'</p><form id="first-password">'+
    field(t('临时密码','Temporary password'),input('current','','password','required autocomplete="current-password"'))+
    field(t('新密码（10–512 个字符）','New password (10–512 characters)'),input('next','','password','required minlength="10" maxlength="512" autocomplete="new-password"'))+
    field(t('确认新密码','Confirm new password'),input('confirm','','password','required minlength="10" maxlength="512" autocomplete="new-password"'))+
    '<p role="alert" class="live-problem" hidden></p><div class="formfoot">'+btn('gate-signout',t('退出','Sign out'))+'<button class="btn primary" type="submit">'+t('保存新密码','Save password')+'</button></div></form></section></main>';decorate();
}
async function init(){
  try{acceptSession(await api('/auth/me'));await loadRoute()}
  catch(e){user=null;canSetup=false;if(e.status===401)try{canSetup=(await api('/setup')).available===true}catch{}login(e.status===401?'':e.message,e.status!==401)}
}
async function dashboard(c){
  const list=c.projects.filter(p=>p.owner===c.user.id);let recentId='';try{recentId=sessionStorage.getItem('labcompute.last-project.'+user.id)??''}catch{}
  const first=list.find(p=>p.id===recentId)??list[0];
  let recent='';
  if(first){
    recent='<section class="feature photo-feature">'+cover(first,true)+'<div class="feature-text"><span class="feature-label">'+(first.id===recentId?t('继续工作','Resume work'):t('打开项目','Open project'))+'</span><h2>'+esc(first.name)+'</h2><p>'+esc(kindName(first.kind))+' · '+esc(first.owner)+'</p>'+
      link(hashLink('project',{id:first.id}),t('进入项目','Open project'))+'</div></section>';
  }
  const activity=recentVisits().filter(item=>list.some(p=>p.id===item.id)).slice(0,5);
  const stat=(name,value,view,attr='')=>'<a href="'+hashLink(view)+'"><span>'+name+'</span><strong '+attr+'>'+value+'</strong></a>';
  const tools=canManageLab(c.user)?['workspace','storage','accounts','audit']:['sessions','resources','packages','downloads'];
  const quick='<nav class="desk-tools" aria-label="'+t('常用入口','Quick links')+'"><strong>'+t(...(canManageLab(c.user)?['管理快捷入口','Manage']:['快捷入口','Quick links']))+'</strong>'+
    tools.map(k=>'<a href="'+hashLink(k)+'">'+pageIcon(k)+esc(t(...views[k]))+'</a>').join('')+'</nav>';
  return title(t('仪表盘','Dashboard'),'',btn('project-new',t('创建项目','Create project'),'',true))+
    '<div class="dash-stats">'+stat(t('我的项目','My projects'),list.length,'projects')+stat(t('活动训练任务','Active jobs'),'—','sessions','data-my-jobs')+stat(t('Jupyter 会话','Jupyter sessions'),'—','sessions','data-my-sessions')+'</div>'+
    '<div class="overview live-overview">'+(first?recent:'<section class="live-welcome"><div class="welcome-art">'+cover({kind:'turbine'},true)+'</div><div><h2>'+t('创建你的第一个项目','Create your first project')+'</h2><p>'+t('代码、数据、软件环境和任务都归属于项目。','Keep your files, environment and workloads together in a project.')+'</p>'+btn('project-new',t('创建项目','Create project'),'',true)+'</div></section>')+'<section class="gpu-panel" id="workspace-devices"><div class="panel-heading"><h2>'+t('计算节点','Compute node')+'</h2></div><p class="live-loading">'+t('正在读取资源…','Loading resources…')+'</p></section></div>'+
    quick+
    (list.length?'<div class="sectionhead"><h2>'+t('我的项目','My projects')+' <span class="count">'+list.length+'</span></h2>'+link(hashLink('projects'),t('查看全部','View all'))+'</div>'+projectCards(list.slice(0,3)):'')+
    '<section class="live-card recent-history"><div class="sectionhead"><h2>'+t('最近访问','Recently opened')+'</h2></div>'+(activity.length?activity.map(item=>'<a class="setting-row" href="'+esc(hashLink('project',{id:item.id}))+'"><strong>'+esc(list.find(p=>p.id===item.id).name)+'</strong><time>'+esc(new Date(item.time).toLocaleString(prefs.lang==='zh'?'zh-CN':'en'))+'</time></a>').join(''):empty(t('打开项目后，会在这里记录访问时间。','Open a project to see it here.')))+'</section>';
}
function recentVisits(){
  try{const rows=JSON.parse(sessionStorage.getItem('labcompute.visits.'+user.id)||'[]');return Array.isArray(rows)?rows:[]}catch{return []}
}
const tabs=()=>[['files',t('文件','Files')],['env',t('环境与软件包','Environment & packages')],['jobs',t('训练与日志','Jobs & logs')],['terminal',t('项目终端','Terminal')],['jupyter','JupyterLab'],['resources',t('资源占用','Resource usage')]];
async function projectView(c){
  const p=c.project,tab=c.route.p.get('tab')??'files',dir=c.route.p.get('dir')??'';
  if(p.deleting)return '<a class="backlink" href="#projects">← '+t('我的项目','My projects')+'</a>'+title(p.name,t('项目清理尚未完成，可以再次提交删除。','Project cleanup is pending. Retry deletion to finish.'),btn('project-delete',t('重试删除','Retry deletion')));
  const renderTab=()=>tab==='env'?packageView(c,p):tab==='jobs'?jobsView(p,c.signal):tab==='terminal'?jupyterView(p,c.signal,true):tab==='jupyter'?jupyterView(p,c.signal):tab==='resources'?resourceView(c):filesView(p,dir,c.signal);
  let panel;
  try{panel=await renderTab()}catch(e){c.signal.throwIfAborted();panel=errorBox(e.message)+btn('refresh',t('重试','Retry'))}
  return '<a class="backlink" href="#projects">← '+t('我的项目','My projects')+'</a>'+title(p.name,p.display_path??p.path??'',btn('project-settings',t('项目设置','Project settings'))+btn('project-cover',t('更换封面','Change cover')))+
    '<div class="detail-info"><span>'+esc(kindName(p.kind))+'</span><span>'+esc(preferenceLabel(p))+'</span><span>'+esc(p.owner)+'</span></div>'+
    '<nav class="tabs" aria-label="'+t('项目导航','Project navigation')+'">'+tabs().map(([id,label])=>'<a href="'+esc(hashLink('project',{id:p.id,tab:id}))+'" class="'+(tab===id?'current':'')+'" '+(tab===id?'aria-current="page"':'')+'>'+esc(label)+'</a>').join('')+'</nav><section class="surface">'+panel+'</section>';
}
function isResourcePage(c){return c?.route.view==='resources'||c?.route.view==='project'&&c.route.p.get('tab')==='resources'}
function planPoll(c){
  clearTimeout(poll);
  const home=c.route.view==='home';
  const network=isOps(c.route.view)&&Boolean(shell.querySelector('[data-action="ops-network-refresh"]'));
  const performance=isOps(c.route.view)&&Boolean(shell.querySelector('[data-performance]'));
  const watch=performance||network||home||c.route.view==='resources'||c.route.view==='project'&&['jobs','jupyter','resources'].includes(c.route.p.get('tab'));
  if(!watch)return;
  poll=setTimeout(async ()=>{
    if(ctx!==c)return;
    if(document.hidden||modalActive()){planPoll(c);return}
    if(network||performance){
      await Promise.all([performance&&refreshPerformance(c),network&&refreshNetwork(c)]);
      if(ctx===c&&!c.signal.aborted)planPoll(c);
      return;
    }
    if(isResourcePage(c)&&shell.querySelector('[data-resource-monitor]')){
      await refreshResources(c);
      if(ctx===c&&!c.signal.aborted)planPoll(c);
      return;
    }
    if(document.activeElement?.closest('.surface select,.surface input,details[open],.stage a:focus-visible,.stage button:focus-visible')||shell.querySelector('details.ops-config[open]')){planPoll(c);return}
    if(home){
      await dashboardMetrics(c);
      if(ctx===c&&!c.signal.aborted)planPoll(c);
    }else void loadRoute(true);
  },performance?1000:network?5000:15000);
}
async function loadRoute(quiet=false){
  if(!user)return;
  if(user.must_change_password){mustChange();return}
  const hubState=new URLSearchParams(location.search).get('hub_login');
  if(hubState&&/^[A-Za-z0-9_-]{20,128}$/.test(hubState)){
    const back=new URL(location.href);back.searchParams.delete('hub_login');history.replaceState(null,'',back);
    location.assign(endpoint('/compute/hub-login',{state:hubState}));return;
  }
  const run=++serial;clearTimeout(poll);request?.abort();request=new AbortController();
  const signal=request.signal,route=currentRoute(),restoreDetails=quiet?[...shell.querySelectorAll('main details')].map(x=>x.open):null;
  if(!allowed(route.view,user)){
    history.replaceState(null,'',hashLink('home'));return loadRoute();
  }
  const routeHash=location.hash;
  const treeScroll=shell.querySelector('.workspace-tree')?.scrollTop??0;
  const runOnOpen=pendingRun===routeHash;pendingRun=null;
  const c={user,route,signal,navigate,detectedGpuPreferences,projects:[],project:null,
    refresh:()=>{if(!signal.aborted&&location.hash===routeHash)return refresh()}};
  if(!quiet){
    shell.innerHTML=shellFrame(route,'<p role="status" class="live-loading">'+t('正在读取…','Loading…')+'</p>');paint();
    shell.setAttribute('aria-busy','true');
  }
  try{
    const projectId=route.p.get('id');
    if(route.view==='explorer'||(route.view==='editor'&&route.p.get('from')==='explorer')){
      c.projects=(await api('/projects',{signal})).projects;
      if(route.view==='editor')c.project=selectedRoot(await explorerRoots(c),projectId);
    }else if(['project','editor'].includes(route.view)){
      if(!projectId)throw Error(t('缺少项目编号。','Missing project ID.'));
      c.project=await api(projectPath(projectId),{signal});
    }
    if(['home','projects','gallery','packages','sessions','project','resources'].includes(route.view))c.projects=(await api('/projects',{signal})).projects;
    if(run!==serial)return;
    if(route.view==='editor'){
      await openEditor(c.project,route,signal);if(run!==serial)return;
      ctx=c;renderLiveEditor(shell,true,runOnOpen);if(runOnOpen)await runActiveFile();return;
    }
    let content;
    switch(route.view){
      case 'explorer':content=await explorerView(c);break;
      case 'home':content=await dashboard(c);break;
      case 'projects':content=projectsView(c);break;
      case 'resources':content=await resourceView(c);break;
      case 'project':content=await projectView(c);break;
      case 'packages':case 'downloads':case 'runtimes':content=await packageView(c,null);break;
      case 'sessions':content=await sessionDirectory(c);break;
      case 'profile':case 'settings':case 'personalai':case 'appearance':content=settingsView(route.view,user);break;
      case 'gallery':content=await galleryView(c);break;
      case 'accounts':content=await accountsView(c);break;
      case 'workspace':case 'host':case 'storage':case 'network':case 'power':case 'services':case 'invitation':case 'audit':case 'ops':content=await opsView(c);break;
      default:throw Error(t('没有找到这个页面。','Page not found.'));
    }
    if(run!==serial||!user)return;
    ctx=c;shell.innerHTML=shellFrame(route,content,c.project);document.title=(c.project?.name??t(...views[route.view]))+' · LabCompute';decorate();
    const tree=shell.querySelector('.workspace-tree'),selected=tree.querySelector('[aria-current=page]');
    tree.scrollTop=treeScroll;
    if(selected&&tree.clientHeight){
      const bounds=tree.getBoundingClientRect(),item=selected.getBoundingClientRect();
      if(item.top<bounds.top||item.bottom>bounds.bottom)tree.scrollTop+=item.top-bounds.top-0.35*tree.clientHeight;
    }
    const query=c.route.p.get('q');
    const searchBox=shell.querySelector('.catalog-search input');
    if(searchBox&&query)searchBox.value=query;
    for(const key of ['packages','installed'])filterCatalog(key);
    if(restoreDetails)shell.querySelectorAll('main details').forEach((el,i)=>{if(i<restoreDetails.length)el.open=restoreDetails[i]});
    if(route.view==='project'){try{sessionStorage.setItem('labcompute.last-project.'+user.id,c.project.id);sessionStorage.setItem('labcompute.visits.'+user.id,JSON.stringify([{id:c.project.id,time:Date.now()},...recentVisits().filter(v=>v.id!==c.project.id)].slice(0,10)))}catch{}}
    if(route.view==='explorer')mountExplorer(shell,c);
    if(route.view==='personalai')mountAiSettings(shell,signal,user.id);
    if(route.view==='settings')mountNetworkSettings(shell,signal);
    if(route.view==='home')void dashboardMetrics(c);
    if(isOps(route.view))void refreshPerformance(c);
    const transfers=shell.querySelector('[data-transfers]');
    if(transfers)watchTransfers(c,transfers);
    planPoll(c);
  }catch(e){
    if(signal.aborted||run!==serial||!user)return;
    ctx=c;
    const controls=route.view==='editor'&&c.project?link(hashLink(c.project.explorer?'explorer':'project',{id:c.project.id,dir:parentPath(route.p.get('path')??'')}),t('返回文件列表','Back to files'))+' <a class="btn" href="'+esc(endpoint(projectPath(c.project.id)+'/download',{path:route.p.get('path')}))+'" download>'+t('下载原文件','Download original')+'</a>':'';
    shell.innerHTML=shellFrame(route,errorBox(e.message)+'<div class="actions">'+btn('refresh',t('重试','Retry'))+controls+'</div>',c.project);paint();
  }finally{if(run===serial)shell.removeAttribute('aria-busy')}
}
async function refresh(){return loadRoute(true)}
if(desktopClient())window.chrome.webview.addEventListener('message',e=>{
  if(e.data?.type==='open-ai-settings'&&user&&!user.must_change_password)navigate('personalai');
  if(e.data?.type==='open-network-settings'&&user&&!user.must_change_password)navigate('settings');
});
window.addEventListener('hashchange',()=>{
  if(dirty()&&!confirm(t('放弃未保存的修改，离开编辑器？','Discard unsaved changes and leave the editor?'))){
    history.pushState(null,'',editorPath());return;
  }
  clearDraft();menu=false;document.body.classList.remove('menu-open');closeModal();window.scrollTo(0,0);void loadRoute();
});
window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue=''}});
window.addEventListener('lab-session-ended',()=>{
  if(!user)return;sessionEnded=true;
  if(dirty()){
    const el=document.querySelector('[data-editor-error]');if(el){el.textContent=t('登录已过期。请先复制未保存的内容，再重新登录。','Your session expired. Copy unsaved edits before signing in again.');el.focus()}
    return;
  }
  user=null;serial++;login(t('请重新登录。','Please sign in again.'));
});
function searchWorkspace(){
  let projects=ctx?.projects??[];
  const format=query=>{
    const needle=query.trim().toLowerCase(),rows=[...projects.map(p=>[p.name,hashLink('project',{id:p.id})]),
      ...Object.keys(views).filter(k=>inMenu(k,user)).map(k=>[t(...views[k]),hashLink(k)])];
    const results=rows.filter(([name,url])=>name.toLowerCase().includes(needle)||
      (url==='#workspace'&&/^(jupyter|gpu|slurm|环境|内核|数据盘|python|训练)$/.test(needle)));
    if(needle){
      const term=query.trim();
      results.push([t('在公共软件库中查找','Search the shared library for')+' “'+term+'”',hashLink('packages',{q:term})],
        [t('在解释器已安装包中查找','Search installed packages for')+' “'+term+'”',hashLink('runtimes',{q:term})]);
    }
    return results.map(([name,url])=>'<a class="search-hit" href="'+esc(url)+'">'+esc(name)+'</a>').join('')||empty(t('没有匹配结果','No matches'));
  };
  modal({name:t('搜索工作区','Search workspace'),fields:field(t('搜索项目、页面或软件包','Find projects, pages or packages'),input('q','','search','autocomplete="off"'))+'<div class="search-results">'+format('')+'</div>',
    init:async d=>{
      const input=d.querySelector('[name=q]'),results=d.querySelector('.search-results');
      results.addEventListener('click',e=>{if(e.target.closest('a'))closeModal()});
      input.addEventListener('input',()=>{results.innerHTML=format(input.value)});
      try{projects=(await api('/projects')).projects;if(results.isConnected)results.innerHTML=format(input.value)}
      catch(e){if(results.isConnected)results.insertAdjacentHTML('afterend',errorBox(e.message))}
    }});
}
async function dispatch(el){
  const k=el.dataset.action??el.dataset.act,id=el.dataset.id??'';
  if(k==='theme'||k==='language'){
    if(k==='theme')prefs.theme=prefs.theme==='dark'?'light':'dark';else prefs.lang=prefs.lang==='zh'?'en':'zh';
    applyAppearance();if(ctx?.route.view==='editor'&&editorPath()){const editor=document.querySelector('[name=editorcode]'),start=editor?.selectionStart,end=editor?.selectionEnd,top=editor?.scrollTop;
      renderLiveEditor(shell,false);const next=shell.querySelector('[name=editorcode]');if(next&&editor){next.setSelectionRange(start,end);next.scrollTop=top;next.focus({preventScroll:true})}}
    else if(user){if(k==='language')await refresh();else if(ctx?.route.view==='appearance')await refresh();else decorate()}else login();
    return;
  }
  if(k==='catalog-next'||k==='catalog-prev'){filterCatalog(id,k==='catalog-next'?1:-1);return}
  if(k==='refresh-app'){location.reload();return}
  if(k.startsWith('desktop-')&&desktopClient()){window.chrome.webview.postMessage({type:'workspace-settings',action:k.slice(8)});return}
  if(k==='connect-retry'){await init();return}
  if(k==='setup'&&!user&&canSetup){
    modal({name:t('创建首位群主','Create first owner'),fields:field(t('群主账号','Owner username'),input('username','','text','required minlength="2" maxlength="32" autocomplete="username"'))+
      field(t('显示名称','Display name'),input('label','','text','maxlength="64"'))+field(t('密码（10–512 个字符）','Password (10–512 characters)'),input('password','','password','required minlength="10" maxlength="512" autocomplete="new-password"')),
      submit:t('创建并登录','Create and sign in'),onSave:async f=>{const username=f.elements.username.value.trim(),password=f.elements.password.value;
        await api('/setup',{method:'POST',body:{username,password,label:f.elements.label.value.trim()||undefined}});canSetup=false;
        try{acceptSession(await api('/auth/login',{method:'POST',body:{username,password}}));await loadRoute()}
        catch(e){login(e.message)}
      }});return;
  }
  if(k==='editorback'&&sessionEnded){if(dirty()&&!confirm(t('已复制需要保留的修改？','Have you copied all edits you want to keep?')))return;
    user=null;login(t('请重新登录。','Please sign in again.'));return}
  if(k==='gate-signout'&&user){await api('/auth/logout',{method:'POST'});user=null;login();return}
  if(!user||!ctx)return;
  if(k.startsWith('editor')){await editorAction(k,navigate);return}
  if(k==='menu'){menu=!menu;document.body.classList.toggle('menu-open',menu);return}
  if(k==='search'){searchWorkspace();return}
  if(k==='identity'){
    modal({name:t('当前账号','Current account'),fields:'<div class="identity-card"><h3>'+esc(user.label||user.id)+'</h3><p>'+esc(user.id)+' · '+roleName(user.role)+'</p></div><div class="formfoot">'+btn('password',t('修改密码','Change password'))+btn('logout',t('退出登录','Sign out'))+'</div>'});return;
  }
  if(k==='password'){
    modal({name:t('修改密码','Change password'),fields:field(t('当前密码','Current password'),input('current','','password','required autocomplete="current-password"'))+
      field(t('新密码（10–512 个字符）','New password (10–512 characters)'),input('next','','password','required minlength="10" maxlength="512" autocomplete="new-password"')),
      onSave:async f=>{await api('/auth/password',{method:'POST',body:{current_password:f.elements.current.value,new_password:f.elements.next.value}});
        user=null;serial++;login(t('密码已更新，请重新登录。','Password changed. Sign in again.'))}});return;
  }
  if(k==='logout'){await api('/auth/logout',{method:'POST'});user=null;serial++;history.replaceState(null,'',location.pathname+location.search);login();return}
  if(k==='ops-network-refresh'){await refreshNetwork(ctx);return}
  if(k==='refresh'){if(isResourcePage(ctx)&&shell.querySelector('[data-resource-monitor]'))await refreshResources(ctx);else await refresh();return}
  if(k==='project-cover'||k.startsWith('pkg-')||k.startsWith('gallery-')){await assetsAction(k,id,ctx,el.dataset.privateProject);return}
  if(k==='file-run'&&ctx?.project){
    const params={id:ctx.project.id,path:id};pendingRun=hashLink('editor',params);
    navigate('editor',params);return;
  }
  if(k.startsWith('project-')||k.startsWith('file-')||k.startsWith('folder-')){await projectAction(k,ctx);return}
  if(k==='gpu-history'||k.startsWith('job-')||k.startsWith('jupyter-')){await computeAction(k,id,ctx);return}
  if(k.startsWith('ops-')||k.startsWith('account-')){await adminAction(k,id,el,ctx)}
}
document.addEventListener('click',e=>{
  const button=e.target.closest('[data-action],[data-act]');if(!button)return;
  void dispatch(button).catch(err=>toast(err.message));
});
document.addEventListener('click',e=>{
  const details=e.target.closest('summary')?.parentElement;
  if(!details?.dataset.treeGroup||!user)return;
  try{sessionStorage.setItem('labcompute.tree.'+user.id+'.'+details.dataset.treeGroup,details.open?'closed':'open')}catch{}
});
document.addEventListener('input',e=>{
  const el=e.target;
  if(['editorname','editorcode'].includes(el.name)){editorInput(el);return}
  const filter=el.dataset.filter;if(!filter)return;
  if(['packages','installed'].includes(filter)){filterCatalog(filter,0,true);return}
  const roster=filter==='accounts'?shell.querySelector('[data-roster]')?.value:'';
  let matches=0;
  shell.querySelectorAll('#'+filter+'-list [data-search]').forEach(row=>{row.hidden=!row.dataset.search.includes(el.value.trim().toLowerCase())||Boolean(roster&&(roster==='disabled'?row.dataset.disabled!=='true':row.dataset.rosterRole!==roster));if(!row.hidden)matches++});
  const none=shell.querySelector('[data-none="'+filter+'"]');if(none)none.hidden=!!matches;
});
document.addEventListener('change',e=>{
  if(e.target.matches('[data-roster]'))shell.querySelector('[data-filter="accounts"]').dispatchEvent(new Event('input',{bubbles:true}));
  const k=e.target.dataset.change;
  if(k==='archive-version'){
    e.target.closest('article').querySelectorAll('[data-archive]').forEach(row=>row.hidden=row.dataset.archive!==e.target.value);return;
  }
  if(k==='gpu-project')navigate('resources',{gpu:ctx.route.p.get('gpu')||'',target:e.target.value});
  if(k==='catalog-runtime'){const params=new URLSearchParams(location.hash.split('?')[1]);params.set('runtime',e.target.value);navigate('runtimes',Object.fromEntries(params));return}
  if(k==='catalog-target'||k==='gallery-target')navigate(k==='catalog-target'?'packages':'gallery',e.target.value?{target:e.target.value}:{});
});
document.addEventListener('submit',async e=>{
  if(e.target.id==='first-password'){
    e.preventDefault();const f=e.target,button=f.querySelector('[type=submit]'),alert=f.querySelector('[role=alert]');
    button.disabled=true;alert.hidden=true;
    try{
      if(f.elements.next.value!==f.elements.confirm.value)throw Error(t('两次输入的新密码不同。','The new passwords do not match.'));
      if(f.elements.next.value===f.elements.current.value)throw Error(t('请设置与临时密码不同的新密码。','Choose a password different from your temporary password.'));
      await api('/auth/password',{method:'POST',body:{current_password:f.elements.current.value,new_password:f.elements.next.value}});
      user=null;serial++;login(t('密码已更新。请用新密码登录。','Password updated. Sign in with your new password.'));
    }catch(error){alert.textContent=error.message;alert.hidden=false}
    finally{button.disabled=false}
    return;
  }
  if(e.target.id!=='login-form')return;e.preventDefault();
  if(loginBusy)return;
  const f=e.target,button=f.querySelector('[type=submit]'),alert=f.querySelector('[role=alert]');
  loginBusy=true;button.disabled=true;alert.hidden=true;
  try{
    const result=await api('/auth/login',{method:'POST',body:{username:f.elements.username.value.trim(),password:f.elements.password.value}});
    acceptSession(result);f.elements.password.value='';await loadRoute();
  }catch(err){alert.textContent=err.message;alert.hidden=false;f.elements.password.focus()}
  finally{loginBusy=false;button.disabled=false}
});
document.addEventListener('keydown',e=>{
  if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!modalActive()&&!e.target.closest('input,textarea,select,[contenteditable]')){
    const box=[...shell.querySelectorAll('.catalog-search input')].find(input=>input.getClientRects().length);
    if(box){e.preventDefault();box.focus();box.select();return}
  }
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&editorPath()){e.preventDefault();if(!modalActive())void editorAction('editorsave',navigate)}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&user&&ctx&&!modalActive()&&!editorPath()){e.preventDefault();searchWorkspace()}
  if(e.key==='Escape'&&menu){menu=false;document.body.classList.remove('menu-open')}
});
void init();
