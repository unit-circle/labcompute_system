import {packageMark} from './package-marks.js';
import {prefs,applyAppearance,appearanceControls,paintControls} from './appearance.js';
import {localize,observeLanguage,translate} from './language.js';
import {prepareImage,storeImage,removeImage,hydrateImages,referencedAssets} from './covers.js';
import {archiveInfo, packageUrl, downloadArchive, checkArchive, visibleArchives, availablePackages, checkDestination, storeArchive, getArchive, deleteArchive} from './package-import.js';
import {jupyterPanel,jupyterAction} from './jupyter-preview.js';
import {sessionActive,endJupyter} from './jupyter-state.js';
import {opsPanel,opsAction,gpuMonitorPanel} from './ops-preview.js';
import {renderEditor,syncEditor} from './project-editor.js';
import {mountArt} from './art.js';
import {roles,kinds,sessionKey,makeId,pathOf,makeProject,canManage,active,readState,saveState,isStateEvent,gpuState,digest} from './model.js';

const shell=document.querySelector('#shell'),dialog=document.querySelector('#dialog'),toastArea=document.querySelector('#toasts');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const literal=v=>'<span translate="no">'+esc(v)+'</span>';
const ic=(n)=>'<i aria-hidden="true" class="icon">'+String.fromCodePoint(icons[n]||0xe946)+'</i>';
const icons={gallery:0xeb9f,home:0xe80f,folder:0xe8b7,chip:0xe950,box:0xe7b8,people:0xe716,settings:0xe713,plus:0xe710,arrow:0xe72a,chev:0xe76c,down:0xe70d,up:0xe70e,clock:0xe823,play:0xe768,stop:0xe71a,check:0xe73e,close:0xe711,search:0xe721,grid:0xe80a,list:0xe8fd,activity:0xe9d9,signout:0xe8ac,menu:0xe700,file:0xe8a5,terminal:0xe756,edit:0xe70f,trash:0xe74d,key:0xe8d7,lock:0xe72e,back:0xe72b,eye:0xe890,scope:0xe81e,history:0xe81c,book:0xe82d,save:0xe74e,open:0xe8da};
let data=readState(),uid=sessionStorage.getItem(sessionKey)??'felix';
let page='home',pid='',tab='files',listView=false,navOpen=false,modal=null,returnFocus=null,folderTrail=[];
let editor=null,jupyterDeadline=Infinity;
let packageFilter='',userFilter='',projectFilter='';
const user=()=>data.users.find(u=>u.id===uid&&u.enabled);
const mine=()=>data.projects.filter(p=>p.owner===uid).sort((a,b)=>b.opened-a.opened);
const ownProject=id=>data.projects.find(p=>p.id===id&&p.owner===uid);
const manager=()=>['owner','admin'].includes(user()?.role);
const titleOf={home:'我的工作区',projects:'我的项目',gpu:'GPU 资源',packages:'软件包',accounts:'账号管理',gallery:'图片库',node:'节点概览',ops:'服务与容器',detail:'项目'};
const initials=u=>u.id==='felix'?'FX':u.id==='owner'?'OW':u.id==='admin'?'AD':u.id.slice(0,2).toUpperCase();
const fmtTime=t=>new Date(t).toLocaleTimeString(prefs.lang==='en'?'en-GB':'zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
function notice(msg){const el=document.createElement('div');el.className='toast';el.innerHTML=ic('check')+esc(msg);toastArea.append(el);setTimeout(()=>el.remove(),3600)}
function err(msg){let el=dialog.querySelector('.error')??shell.querySelector('.error');if(el){el.textContent=msg;el.focus()}else notice(msg)}
const status=(running,label)=>'<span class="status '+(running?'on':'')+'"><b></b>'+esc(label)+'</span>';
const action=(key,label,cl='btn',icon='',id='')=>'<button type="button" class="'+cl+'" data-act="'+key+'" data-id="'+esc(id)+'">'+(icon?ic(icon):'')+esc(label)+'</button>';
const glyph=(key,label,icon,id='',selected=false)=>'<button type="button" class="iconbtn '+(selected?'selected':'')+'" data-act="'+key+'" data-id="'+esc(id)+'" aria-label="'+esc(label)+'" title="'+esc(label)+'">'+ic(icon)+'</button>';
const logo=()=>'<div class="brand"><span class="brandmark" aria-hidden="true"><b></b><b></b><b></b></span><span>Lab<strong>Compute</strong></span></div>';
const art=(kind,feature=false)=>'<canvas aria-hidden="true" data-art="'+esc(kind)+'" '+(feature?'data-feature':'')+'></canvas>';
const rootGo=()=>{window.scrollTo(0,0);render()};
function go(where,id=''){if(['accounts','ops'].includes(where)&&!manager())return;if(where==='detail'&&!ownProject(id))return;
 clearFileHash();editor=null;closeDialog();page=where;pid=id;tab='files';folderTrail=[];navOpen=false;projectFilter='';packageFilter='';userFilter='';
 if(where==='detail'){ownProject(id).opened=Date.now();saveState(data)}rootGo();
}
function nav(where,icon){
 const selected=page===where||(page==='detail'&&where==='projects');
 const current=selected?' aria-current="'+(page===where?'page':'location')+'"':'';
 return '<button class="navlink'+(selected?' current':'')+'"'+current+' data-act="nav" data-id="'+where+'">'+
   ic(icon)+'<span class="nav-label">'+titleOf[where]+'</span></button>';
}
function sidebar(u){
 const workspace='<nav class="navgroup" aria-labelledby="workspace-nav"><span class="navtitle" id="workspace-nav">工作空间</span>'+
   nav('home','home')+nav('projects','folder')+nav('gpu','chip')+nav('packages','box')+nav('gallery','gallery')+'</nav>';
 const admin=manager()?'<nav class="navgroup" aria-labelledby="admin-nav"><span class="navtitle" id="admin-nav">实验室管理</span>'+nav('accounts','people')+nav('ops','settings')+'</nav>':'';
 const machine='<button class="machine" data-act="nav" data-id="node"'+(page==='node'?' aria-current="page"':'')+' title="查看节点概览"><span class="machineicon">'+ic('terminal')+'</span><span><strong>NF5468M6</strong><small><b class="light"></b>模拟节点在线</small></span>'+ic('chev')+'</button>';
 const identity='<button class="identity" data-act="identity"><span class="avatar">'+initials(u)+'</span><span class="identity-info"><strong>'+literal(u.label)+'</strong><small>'+roles[u.role]+'</small></span>'+ic('down')+'</button>';
 return '<aside class="sidebar">'+logo()+workspace+admin+'<div class="sidebottom">'+machine+identity+'</div></aside>';
}
function topbar(){return '<header class="topbar">'+glyph('menu','打开导航','menu')+'<div class="crumb">工作台 '+ic('chev')+' <b>'+(page==='detail'?literal(ownProject(pid)?.name):esc(titleOf[page]))+'</b></div><div class="topright">'+appearanceControls()+'<button class="search-short" data-act="search">'+ic('search')+'<span>搜索</span><kbd>Ctrl K</kbd></button><span class="demochip"><b></b>本地演示</span></div></header>'}
function heading(title,sub,control='',literalTitle=false){return '<div class="pagehead"><div><h1>'+(literalTitle?literal(title):esc(title))+'</h1>'+(sub?'<p>'+sub+'</p>':'')+'</div>'+control+'</div>'}
function coverArt(cover,kind,feature=false){
 if(cover?.asset)return '<img class="cover-img" data-asset="'+esc(cover.asset)+'" alt="">';
 return art(cover?.art??kind,feature);
}
function picture(p){return '<div class="cover">'+coverArt(p.cover,p.kind)+'<span class="cover-tag">'+esc(kinds[p.kind])+'</span></div>'}
function cards(projects){if(!projects.length)return '<div class="empty"><strong>还没有项目</strong><p>创建第一个项目，选择软件环境和 GPU。</p>'+action('newproject','创建项目','btn','plus')+'</div>';
 return '<div class="cards '+(listView?'list-mode':'')+'">'+projects.map(p=>'<button class="project-card" data-act="project" data-id="'+esc(p.id)+'">'+picture(p)+'<div class="cardbody"><div class="cardtitle"><h3>'+literal(p.name)+'</h3>'+ic('chev')+'</div><div class="cardmeta"><span>PyTorch '+esc(p.env.torch)+'</span><span>·</span><span>GPU 0'+p.gpu+'</span></div><div class="cardfoot">'+status(active(p),active(p)?'运行中':'就绪')+'<span>'+ic('folder')+' '+p.files.length+' 项</span></div></div></button>').join('')+'</div>';
}
function changeView(){return '<div class="viewtoggle">'+glyph('gridview','卡片视图','grid','',!listView)+glyph('listview','列表视图','list','',listView)+'</div>'}
function gpuBars(g){return '<div class="meter" style="--used:'+Math.round(g.used/80*100)+'%"><i></i></div>'}
function gpuAvailability(g){return '<span class="availability '+(g.busy?'occupied':'available')+'">'+(g.busy?'使用中':'空闲')+'</span>'}
function gpuLine(i){const g=gpuState(data,i);return '<button class="gpurow" data-act="gpuinfo" data-id="'+i+'"><span class="gpunum">0'+i+'</span><span class="gpu-main"><span><strong>A100</strong>'+gpuAvailability(g)+'</span>'+gpuBars(g)+'</span><span class="gpuram"><b>'+g.used+'</b> / 80<span> GB</span></span></button>'}
function dashboard(){const projects=mine(),p=projects[0],running=projects.filter(active).length;
 let hero=p?'<div class="feature '+(p.cover?.asset?'photo-feature':'')+'">'+coverArt(p.cover,p.kind,true)+'<div class="feature-text"><span class="feature-label">'+ic('history')+' 继续工作</span><h2>'+literal(p.name)+'</h2><p>'+esc(kinds[p.kind])+' <b>·</b> PyTorch '+esc(p.env.torch)+'</p>'+action('project','打开项目','feature-btn','arrow',p.id)+'</div></div>':'<div class="feature">'+art('robot',true)+'<div class="feature-text"><span class="feature-label">'+ic('folder')+' 项目空间</span><h2>创建第一个项目</h2>'+action('newproject','创建项目','feature-btn','plus')+'</div></div>';
 return heading('我的工作区','<span class="path">'+ic('folder')+' '+esc(pathOf(uid))+'</span><span class="sep">/</span>'+projects.length+' 个项目 · '+running+' 项任务运行中',action('newproject','创建项目','btn primary','plus'))+
 '<section class="overview">'+hero+'<div class="gpu-panel"><div class="panel-heading"><h2>'+ic('chip')+' GPU 状态</h2>'+glyph('nav','查看 GPU 资源','open','gpu')+'</div><div class="gpu-sub">NVIDIA A100 <span>·</span> 3 × 80 GB</div>'+[0,1,2].map(gpuLine).join('')+'</div></section>'+
 '<div class="sectionhead"><h2>我的项目 <span class="count">'+projects.length+'</span></h2>'+changeView()+'</div>'+cards(projects);
}
function filterBox(id,value,hint){return '<label class="filterbox">'+ic('search')+'<input type="search" id="'+id+'" value="'+esc(value)+'" placeholder="'+esc(hint)+'" aria-label="'+esc(hint)+'"></label>'}
function projectsPage(){let list=mine().filter(p=>p.name.toLowerCase().includes(projectFilter.toLowerCase()));return heading('我的项目','<span class="path">'+esc(pathOf(uid))+'</span>',action('newproject','创建项目','btn primary','plus'))+'<div class="sectionhead">'+filterBox('project-filter',projectFilter,'搜索我的项目')+changeView()+'</div><div id="projects-result">'+(list.length?cards(list):projectFilter?'<div class="empty">没有匹配的项目</div>':cards(list))+'</div>'}
function gpuPage(){return heading('GPU 资源','浪潮 NF5468M6 · NVIDIA A100 PCIe · 容量和负载均为演示数据')+'<div class="gpu-grid">'+[0,1,2].map(i=>{const g=gpuState(data,i);return '<button class="biggpu" data-act="gpuinfo" data-id="'+i+'"><span class="panel-heading"><span class="device-tag">GPU 0'+i+'</span>'+gpuAvailability(g)+'</span><h2>NVIDIA A100</h2><strong class="bigvalue">'+g.used+' <small>/ 80 GB</small></strong>'+gpuBars(g)+'<div class="kv"><span>计算利用率</span><b>'+g.util+'%</b></div><div class="kv"><span>使用账号</span><b>'+esc(g.user??'—')+'</b></div></button>'}).join('')+'</div>'+gpuMonitorPanel(data)}
const catalog=target=>availablePackages(data,uid,target);
function packCards(){
  const term=packageFilter.trim().toLowerCase();
  const matches=visibleArchives(data,uid).filter(a=>a.filename.toLowerCase().includes(term));
  const ids=new Set(matches.map(a=>a.packageId));
  const list=catalog().filter(p=>ids.has(p.id)||(p.name+p.category+translate(p.category)).toLowerCase().includes(term));
  if(!list.length)return '<div class="empty">没有匹配的软件包</div>';
  return '<div class="packs">'+list.map(p=>'<button class="pack" data-act="'+(p.versions.length?'install':'importpackage')+'" data-id="'+esc(p.id)+'">'+packageMark(p.id)+'<span><strong>'+literal(p.name)+'</strong><small>'+esc(p.versions.length?p.category+' · '+p.versions.length+' 个版本':'尚未入库 · 添加软件包')+'</small></span>'+ic(p.versions.length?'chev':'plus')+'</button>').join('')+'</div>';
}
function fileSize(bytes){return new Intl.NumberFormat(prefs.lang==='en'?'en':'zh-CN',{style:'unit',unit:bytes>=1048576?'megabyte':bytes>=1024?'kilobyte':'byte',maximumFractionDigits:1}).format(bytes/(bytes>=1048576?1048576:bytes>=1024?1024:1))}
function importHistory(){
  const matches=visibleArchives(data,uid).filter(a=>(a.name+' '+a.filename).toLowerCase().includes(packageFilter.trim().toLowerCase())).reverse();
  if(!matches.length)return '';
  return '<section class="archive-history"><h2>已导入的安装包</h2>'+matches.map(a=>'<div class="archive-row"><div><strong>'+literal(a.filename)+'</strong><small><span>'+(a.projectId?'项目':'公共软件库')+'</span> '+(a.projectId?literal(ownProject(a.projectId)?.name)+' · ':' · ')+esc(fileSize(a.bytes))+'</small></div>'+action('savearchive','下载文件','smallbtn','down',a.id)+'</div>').join('')+'</section>';
}
function packagesPage(){
  return heading('软件包','从链接下载或上传新的安装包，也可以选用库中已有的版本。',action('importpackage','添加软件包','btn primary','plus'))+
    '<div class="sectionhead">'+filterBox('package-filter',packageFilter,'搜索包名或分类')+'</div><div id="packs-result">'+packCards()+importHistory()+'</div>';
}
function nodePage(){
 const samples=[['CPU','Xeon Gold 6348 × 2','56 核 / 112 线程','23%'],['物理内存','1 TB DDR4','已用 186 GB','18%'],['存储','41.9 TiB RAID 5','已用 3.8 TiB','9%']];
 return heading('节点概览','浪潮 NF5468M6 · Ubuntu Server 22.04.5 LTS · 负载为模拟采样')+'<div class="gpu-grid">'+samples.map(([k,value,sub,load])=>'<div class="biggpu"><span class="device-tag">'+k+'</span><h2>'+value+'</h2><div class="kv"><span>'+sub+'</span><b>'+load+'</b></div><div class="meter" style="--used:'+load+'"><i></i></div></div>').join('')+'</div><div class="sectionhead"><h2>工作区设置</h2></div><div class="surface"><div class="kv"><span>新项目的默认 PyTorch 版本</span><strong>'+esc(data.defaultTorch??data.library.torch[0])+'</strong></div><div class="kv"><span>公共软件库</span><strong>'+Object.values(data.library).reduce((sum,v)=>sum+v.length,0)+' 个版本</strong></div>'+(manager()?action('nodeprefs','修改默认版本','btn','settings'):'')+'</div>';
}
function accountRows(){const u=user(),users=data.users.filter(x=>(x.id+x.label).toLowerCase().includes(userFilter.toLowerCase()));
 return users.length?'<div class="table-wrap"><table><thead><tr><th>账号</th><th>角色</th><th>账号目录</th><th>状态</th><th>操作</th></tr></thead><tbody>'+users.map(t=>'<tr><td><strong>'+esc(t.id)+'</strong><small>'+literal(t.label)+'</small></td><td>'+roles[t.role]+'</td><td class="code">'+esc(pathOf(t.id))+'</td><td>'+status(t.enabled,t.enabled?'启用':'停用')+'</td><td><div class="rowactions">'+(canManage(u,t)?(u.role==='owner'?action('role',t.role==='admin'?'取消管理员':'设为管理员','smallbtn','',t.id):'')+action('enabled',t.enabled?'停用账号':'启用账号','smallbtn','',t.id)+action('deleteuser','销户','smallbtn danger','',t.id):'<span class="muted">—</span>')+'</div></td></tr>').join('')+'</tbody></table></div>':'<div class="empty">没有匹配的账号</div>'}
function accountsPage(){return heading('账号管理','管理账号、角色与同名目录的创建和回收。',action('newuser','创建账号','btn primary','plus'))+'<div class="sectionhead">'+filterBox('user-filter',userFilter,'搜索账号或显示名称')+'</div><div id="users-result">'+accountRows()+'</div>'}
function filePage(p){let cursor=p.files,crumb=[p.name];for(const id of folderTrail){let f=cursor.find(f=>f.id===id);if(!f)break;crumb.push(f.name);cursor=f.children}
 return '<div class="sectionhead file-head"><div class="filepath">'+(folderTrail.length?glyph('upfolder','返回上级目录','back'):'')+ic('folder')+' '+crumb.map(literal).join(' / ')+'</div><div class="actions">'+action('newfolder','建文件夹','smallbtn','folder')+action('newfile','新建文件','smallbtn','plus')+'</div></div>'+
 (cursor.length?'<div class="files">'+cursor.map(f=>'<button data-act="openfile" data-id="'+esc(f.id)+'">'+ic(f.kind==='folder'?'folder':'file')+'<strong>'+literal(f.name)+'</strong><span>'+ (f.kind==='folder'?'文件夹':'文本文件')+'</span>'+ic('chev')+'</button>').join('')+'</div>':'<div class="empty">这个文件夹是空的</div>');
}
function envPage(p){return '<div class="sectionhead"><div><strong>'+(p.privateEnv?'项目私有环境':'共享只读环境')+'</strong><p class="muted">使用中的软件版本</p></div>'+'<div class="actions">'+action('install','选用已有版本','btn')+action('importpackage','添加软件包','btn primary','plus')+'</div>'+'</div><div class="files package-versions">'+Object.entries(p.env).map(([id,v])=>'<button data-act="install" data-id="'+id+'">'+ic('box')+'<strong>'+literal(catalog(p.id).find(x=>x.id===id)?.name??id)+'</strong><span>'+esc(v)+'</span>'+ic('edit')+'</button>').join('')+'</div>'}
function taskPage(p){const t=p.task;return '<div class="sectionhead"><strong>项目任务</strong>'+(active(p)?action('stop','停止任务','btn','stop',p.id):action('run','运行模拟任务','btn primary','play',p.id))+'</div>'+(t?'<div class="tasklog"><div>'+status(active(p),active(p)?'运行中':'已停止')+' <strong>'+esc(t.name)+'</strong><small>GPU 0'+p.gpu+'</small></div><pre>'+t.log.map((l,i)=>esc(fmtTime(t.start+i*1000)+'  '+l)).join('\n')+'</pre></div>':'<div class="empty">暂无任务记录</div>')}
function detail(){const p=ownProject(pid);if(!p){page='home';return dashboard()}
 return '<button class="backlink" data-act="nav" data-id="projects">'+ic('back')+' 我的项目</button>'+heading(p.name,'<span class="path">'+literal(pathOf(uid)+'/'+p.name)+'</span>',active(p)?action('tasktab','查看任务','btn','activity'):action('run','运行模拟任务','btn primary','play',p.id),true)+
 '<div class="detail-info"><span>'+ic('folder')+' '+kinds[p.kind]+'</span><button data-act="pickgpu">'+ic('chip')+' GPU 0'+p.gpu+' '+ic('edit')+'</button><span>'+ic('box')+' PyTorch '+esc(p.env.torch)+'</span>'+status(active(p),active(p)?'运行中':'就绪')+'<button type="button" class="smallbtn cover-change" data-act="editcover"><span class="detail-thumb">'+coverArt(p.cover,p.kind)+'</span>更换封面</button>'+'</div>'+
 '<div class="tabs" role="tablist" aria-label="项目信息">'+[['files','文件'],['env','环境与软件包'],['task','任务与日志'],['jupyter','JupyterLab']].map(([v,l])=>'<button role="tab" aria-selected="'+(tab===v)+'" class="'+(tab===v?'current':'')+'" data-act="tab" data-id="'+v+'">'+l+'</button>').join('')+'</div><section class="surface" role="tabpanel">'+(tab==='env'?envPage(p):tab==='task'?taskPage(p):tab==='jupyter'?jupyterPanel(data,uid,p):filePage(p))+'</section>';
}
function dock(){let running=mine().filter(active),p=running[0];if(!p)return '';
 return '<div class="dock-area"><button class="dock" data-act="tasks"><span class="wave"><i></i><i></i><i></i><i></i><i></i></span><span class="dock-content"><b>运行中的任务</b><span>'+literal(p.name)+' <i>/</i> '+esc(p.task.name)+'</span></span><span class="dock-gpu">GPU 0'+p.gpu+'</span><span class="runtime" data-start="'+p.task.start+'"></span>'+ic('up')+'</button></div>';
}
function tick(){
 if(Date.now()>=jupyterDeadline){jupyterDeadline=Infinity;if(page!=='editor')render();return}
 document.querySelectorAll('.runtime').forEach(e=>{const n=Math.max(0,Math.floor((Date.now()-Number(e.dataset.start))/1000));e.textContent=[Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,'0')).join(':')})}
function loginPage(){return '<main id="main" class="loginbox"><div class="login-controls">'+appearanceControls()+'</div><div class="login-art">'+art('robot',true)+'</div><div class="login-card">'+logo()+'<h1>登录工作区</h1><p class="muted">本地 UI 演示</p><form data-form="login">'+field('账号','<input name="account" required autocomplete="username">')+field('密码','<input name="password" type="password" required autocomplete="current-password">')+'<p class="error" role="alert"></p><button class="btn primary wide">登录</button></form><div class="demo-users"><p>体验预置账号</p>'+demoButtons()+'</div></div></main>'}
function demoButtons(){return ['felix','admin','owner'].map(id=>data.users.find(u=>u.id===id&&u.enabled)).filter(Boolean).map(u=>action('demo',roles[u.role]+' · '+u.id,'smallbtn','',u.id)).join('')}
function render(){
 const now=Date.now();
 jupyterDeadline=data.projects.reduce((next,p)=>sessionActive(p,now)?Math.min(next,p.jupyter.expiresAt):next,Infinity);
 let u=user();document.body.classList.toggle('menu-open',navOpen);document.body.classList.toggle('logged-out',!u);
 if(page==='editor'&&u&&editor){
   const project=ownProject(pid),folder=project&&resolveFolder(project,folderTrail);
   if(folder){
     shell.innerHTML=renderEditor({projectName:project.name,path:[pathOf(uid),project.name,...folder.names].join('/'),name:editor.name,content:editor.content,isNew:!editor.id,appearance:appearanceControls()});
     syncEditor(shell.querySelector('.editor-page'));switchTitle();paintControls();showEditorStatus();return;
   }
 }
 if(page==='editor'){editor=null;clearFileHash();page='home'}
 if(!u)shell.innerHTML=loginPage();else{if(['accounts','ops'].includes(page)&&!manager())page='home';
 const content={home:dashboard,projects:projectsPage,detail,gpu:gpuPage,packages:packagesPage,accounts:accountsPage,node:nodePage,gallery:galleryPage,ops:()=>heading('服务与容器','')+opsPanel(data,uid)}[page]();
 shell.innerHTML=sidebar(u)+'<button class="scrim" data-act="menu" aria-label="收起导航"></button><div class="stage">'+topbar()+'<main id="main" tabindex="-1">'+content+'</main>'+dock()+'</div>'}
 switchTitle();hydrateImages();mountArt(document);paintControls();tick();
}
function field(label,control){return '<label class="field"><span>'+label+'</span>'+control+'</label>'}
function options(list,selected,userLabels=false){return list.map(([v,l])=>'<option '+(userLabels?'translate="no" ':'')+'value="'+esc(v)+'" '+(String(v)===String(selected)?'selected':'')+'>'+esc(l)+'</option>').join('')}
function form(key,body,submit='保存'){return '<form data-form="'+key+'">'+body+'<p class="error" role="alert" tabindex="-1"></p><div class="formfoot">'+action('close','取消','btn')+'<button type="submit" class="btn '+(key==='deleteuser'?'destructive':'primary')+'">'+submit+'</button></div></form>'}
function openDialog(title,body,meta={}){
 const fresh=!dialog.open;discardDraft();if(fresh){returnFocus=document.activeElement;dialog.showModal()}modal=meta;dialog.dataset.kind=meta.type??'';dialog.setAttribute('aria-labelledby','dlg-title');
 dialog.innerHTML='<div class="modalhead"><h2 id="dlg-title">'+esc(title)+'</h2>'+appearanceControls()+glyph('close','关闭','close')+'</div>'+body;
 paintControls();
 (dialog.querySelector('input:not([type=radio]):not([type=file]),select,textarea')??dialog.querySelector('button'))?.focus();
 if(fresh&&meta.type==='gpu'&&!reducedMotion()&&returnFocus instanceof HTMLElement){
   const from=returnFocus.getBoundingClientRect(),to=dialog.getBoundingClientRect();
   const dx=from.left+from.width/2-to.left-to.width/2,dy=from.top+from.height/2-to.top-to.height/2;
   dialog.animate([{transform:'translate('+dx+'px,'+dy+'px) scale(.40)',opacity:.12,borderRadius:'28px'},{transform:'none',opacity:1,borderRadius:'15px'}],{duration:285,easing:'cubic-bezier(.2,.8,.2,1)'});
 }
}
function closeDialog(){discardDraft();if(dialog.open)dialog.close();modal=null}
dialog.addEventListener('close',()=>{if(!dialog.open){discardDraft();if(dialog.dataset.kind==='importpackage')dialog.replaceChildren();modal=null;returnFocus?.focus();returnFocus=null}});
dialog.addEventListener('click',e=>{if(e.target===dialog){let b=dialog.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)closeDialog()}});
function identity(id){uid=id;sessionStorage.setItem(sessionKey,uid);go('home')}
let coverDraft=null;
function discardDraft(){
  modal?.controller?.abort();
  if(coverDraft?.url)URL.revokeObjectURL(coverDraft.url);
  coverDraft=null;
}
function switchTitle(){document.title=page==='editor'&&editor?(editor.name||translate('新建文件'))+' · LabCompute':prefs.lang==='en'?'LabCompute · Research workspace':'LabCompute · 实验室算力工作台'}
function changeAppearance(key){
  if(key==='language')prefs.lang=prefs.lang==='zh'?'en':'zh';
  else prefs.theme=prefs.theme==='dark'?'light':'dark';
  applyAppearance();switchTitle();paintControls();localize(document.body);
  document.querySelectorAll('input,textarea').forEach(input=>input.setCustomValidity(''));
  if(key==='language'&&page==='detail'&&tab==='jupyter'){render()}
  if(key==='theme'){
    mountArt(document);
    if(modal?.type==='gpu'){const graph=dialog.querySelector('.spark');if(graph)drawHistory(graph,gpuState(data,modal.gpu))}
  }
}
function galleryLabel(item){return item.builtinLabel?esc(item.label):literal(item.label)}
function galleryPage(){
 const manage=manager();
 const tiles=data.gallery.map(item=>'<article class="gallery-tile"><div class="gallery-image">'+coverArt(item.cover,'robot')+'</div><div class="gallery-caption"><strong>'+galleryLabel(item)+'</strong>'+(manage?'<div class="actions">'+glyph('galleryrename','重命名','edit',item.id)+glyph('galleryremove','移出图库','trash',item.id)+'</div>':'')+'</div></article>').join('');
 return heading('图片库','公共图片可供所有成员选为项目封面。',manage?action('galleryadd','添加公共图片','btn primary','plus'):'')+(tiles?'<div class="gallery-grid">'+tiles+'</div>':'<div class="empty">公共图库为空</div>');
}
function startPicker(project=null){
 coverDraft={mode:project?.cover?'keep':'auto',current:project?.cover??null,id:'',url:'',blob:null,serial:0,busy:false};
 paintPicker();
}
function uploadZone(){
 const d=coverDraft;
 return '<div class="upload-box">'+(d.url?'<img class="upload-thumb" src="'+esc(d.url)+'" alt="图片预览">':'')+
 '<label class="upload-label">'+ic('gallery')+'<span>'+(d.url?'更换图片':'选择本地图片')+'</span><input type="file" data-cover-upload accept="image/jpeg,image/png,image/webp" aria-label="选择本地图片"></label>'+
 '<small>支持 JPG、PNG、WebP，最大 16 MB。</small>'+(d.fileName?literal(d.fileName):'')+'</div>';
}
function paintPicker(){
 const host=dialog.querySelector('#cover-picker'),d=coverDraft;if(!host||!d)return;
 if(modal.type==='galleryadd'){host.innerHTML=uploadZone();return}
 const modes=[...(d.current?[['keep','沿用当前封面']]:[]),['auto','使用项目默认图'],['library','公共图库'],['upload','自定义上传']];
 const tabs=modes.map(([k,label])=>'<button type="button" class="choice" aria-pressed="'+(d.mode===k)+'" data-act="covermode" data-id="'+k+'">'+label+'</button>').join('');
 let panel='';
 if(d.mode==='library'){
  panel=data.gallery.length?'<div class="image-options">'+data.gallery.map(item=>'<button class="image-choice" type="button" aria-pressed="'+(d.id===item.id)+'" data-act="choosecover" data-id="'+esc(item.id)+'"><span class="tile-image">'+coverArt(item.cover,'robot')+'</span><span>'+galleryLabel(item)+'</span></button>').join('')+'</div>':'<p class="hint">公共图库为空</p>';
 }else if(d.mode==='upload'){panel=uploadZone()+'<p class="hint">自定义图片仅用于当前项目。</p>'}
 else {const kind=dialog.querySelector('[name=kind]')?.value??ownProject(pid)?.kind??'robot';panel='<div class="cover-mini">'+coverArt(d.mode==='keep'?d.current:null,kind)+'</div>'}
 host.innerHTML='<fieldset class="cover-field"><legend>项目封面</legend><div class="cover-modes">'+tabs+'</div>'+panel+'</fieldset>';
 hydrateImages();mountArt(document);
}
async function loadUpload(input){
 const d=coverDraft,file=input.files[0];if(!d||!file)return;
 const serial=++d.serial,form=input.form;d.busy=true;
 const button=form.querySelector('[type=submit]');button.disabled=true;
 const alert=form.querySelector('.error');alert.textContent='正在处理图片…';
 try{
   const blob=await prepareImage(file);if(coverDraft!==d||serial!==d.serial)return;
   if(d.url)URL.revokeObjectURL(d.url);
   d.blob=blob;d.url=URL.createObjectURL(blob);d.fileName=file.name;
   if(modal?.type==='galleryadd'&&!form.elements.label.value)form.elements.label.value=file.name.replace(/\.[^.]+$/,'').slice(0,64);
   alert.textContent='';paintPicker();
 }catch(ex){if(coverDraft===d&&serial===d.serial){input.value='';alert.textContent=ex.message}}
 finally{if(coverDraft===d&&serial===d.serial){d.busy=false;button.disabled=false}}
}
function handleCoverAction(k,id){
 if(k==='editcover'){
   const p=ownProject(pid);if(!p)return true;
   openDialog('更换封面',form(k,'<p class="cover-project">'+literal(p.name)+'</p><div id="cover-picker"></div>','保存封面'),{type:k,project:pid});startPicker(p);return true;
 }
 if(k==='covermode'||k==='choosecover'){
   const d=coverDraft;if(!d||d.saving)return true;
   if(k==='covermode')d.mode=id;else{d.mode='library';d.id=id}
   if(d.mode==='library'&&!d.id)d.id=data.gallery[0]?.id??'';
   dialog.querySelector('.error').textContent='';paintPicker();
   const selected=[...dialog.querySelectorAll('[data-act="'+k+'"]')].find(b=>b.dataset.id===id);selected?.focus();
   return true;
 }
 if(!['galleryadd','galleryrename','galleryremove'].includes(k))return false;
 if(!manager())return true;
 const entry=data.gallery.find(item=>item.id===id);
 if(k==='galleryadd'){
   openDialog('添加公共图片',form(k,'<div id="cover-picker"></div>'+field('图片名称','<input name="label" required maxlength="64" autocomplete="off">'),'添加'),{type:k});
   coverDraft={mode:'upload',serial:0};paintPicker();
 }else if(entry){
   const title=k==='galleryrename'?'编辑图片名称':'移出图库';
   const content=k==='galleryrename'?field('图片名称','<input name="label" value="'+esc(entry.label)+'" required maxlength="64">'):'<p class="confirmcopy">'+galleryLabel(entry)+'</p><p class="hint">从图库移除后，已使用这张图的项目会保留封面。</p>';
   openDialog(title,form(k,content,k==='galleryrename'?'保存':'移除图片'),{type:k,id});
 }
 return true;
}
function cleanRemoved(before){
 const after=referencedAssets(readState());
 for(const id of before)if(!after.has(id))removeImage(id).catch(()=>{});
}
async function saveWithCover(form,commit,onSuccess){
 const d=coverDraft;if(!d||d.busy||d.saving)return;
 const actor=uid,button=form.querySelector('[type=submit]'),oldLabel=button.textContent;
 d.saving=true;button.disabled=true;button.textContent='正在保存…';
 let newAsset=null,committed=false;
 try{
   let cover=null;
   if(d.mode==='upload'){
     if(!d.blob)throw Error('请选择一张图片。');
     newAsset=makeId();await storeImage(newAsset,d.blob);cover={asset:newAsset};
   }else if(d.mode==='keep')cover=d.current;
   if(coverDraft!==d||!dialog.contains(form)||uid!==actor)return;
   const latest=readState(),before=referencedAssets(latest);
   if(!latest.users.some(u=>u.id===actor&&u.enabled))return;
   if(d.mode==='library'){
     const item=latest.gallery.find(g=>g.id===d.id);if(!item)throw Error('该图片已移出图库，请重新选择。');cover={...item.cover};
   }
   const result=commit(latest,cover);saveState(latest);committed=true;data=latest;cleanRemoved(before);closeDialog();onSuccess(result);
 }catch(ex){if(dialog.contains(form)){button.textContent=oldLabel;button.disabled=false;d.saving=false;err(/^[\u3400-\u9fff]/.test(ex.message)?ex.message:'图片存储失败，请检查可用空间后重试。')}}
 finally{if(newAsset&&!committed)await removeImage(newAsset).catch(()=>{})}
}
async function submitCoverAction(k,f,val,m){
 if(k==='editcover'){
   await saveWithCover(f,(latest,cover)=>{const p=latest.projects.find(p=>p.id===m.project&&p.owner===uid);if(!p)throw Error('没有匹配的项目');p.cover=cover},()=>{render();notice('已更新项目封面')});return;
 }
 if(!manager())return;
 if(k==='galleryadd'){
   if(!val('label')){err('图片名称不能为空。');return}
   const label=val('label');
   await saveWithCover(f,(latest,cover)=>{if(!['owner','admin'].includes(latest.users.find(u=>u.id===uid)?.role))throw Error('无法保存这次操作，请检查浏览器的本地存储后重试。');latest.gallery.push({id:makeId(),label,cover})},()=>{render();notice('图片已加入公共图库')});return;
 }
 const latest=readState(),item=latest.gallery.find(g=>g.id===m.id);if(!item||!['admin','owner'].includes(latest.users.find(u=>u.id===uid&&u.enabled)?.role))return;
 const before=referencedAssets(latest);
 if(k==='galleryrename'){const label=val('label');if(!label){err('图片名称不能为空。');return}item.label=label;item.builtinLabel=false}
 else latest.gallery=latest.gallery.filter(g=>g.id!==item.id);
 saveState(latest);data=latest;cleanRemoved(before);closeDialog();render();notice(k==='galleryrename'?'图片名称已更新':'已移出公共图库');
}

function openNewProject(){const vers=data.library.torch??[];
 openDialog('创建项目',form('newproject',field('项目名称','<input name="name" maxlength="48" placeholder="例如：机器人抓取实验" required>')+field('项目类型','<select name="kind">'+options(Object.entries(kinds),'robot')+'</select>')+'<div class="field-pair">'+field('公共 PyTorch 版本','<select name="version">'+options(vers.map(v=>[v,v]),data.defaultTorch??vers[0])+'</select>')+field('首选 GPU','<select name="gpu">'+gpuOptions()+'</select>')+'</div><div id="cover-picker"></div><p class="hint">项目会保存在 '+esc(pathOf(uid))+'/ 下。运行时检查所选 GPU 是否空闲。</p>','创建项目'),{type:'newproject'});
 startPicker();
}
function gpuOptions(selected){return options([0,1,2].map(i=>[i,'GPU 0'+i+' · '+(gpuState(data,i).busy?'使用中':'空闲')]),selected??[0,1,2].find(i=>!gpuState(data,i).busy)??0)}
function openInstall(id){
  const all=catalog(),projects=mine();
  const pkg=all.find(p=>p.id===id)??all.find(p=>p.versions.length);
  if(!pkg?.versions.length){openImport(id);return}
  const target=page==='detail'?pid:projects.find(p=>catalog(p.id).some(x=>x.id===pkg.id&&x.versions.length))?.id;
  const selectProject=field('目标项目','<select name="project">'+(projects.length?options(projects.map(p=>[p.id,p.name]),target,true):'<option value="">请先创建项目</option>')+'</select>');
  const choose=selectProject+field('软件包','<select name="package"></select>')+field('版本','<select name="version"></select>')+'<p id="install-note" class="hint"></p>'+(projects.length?'':action('newproject','创建项目','btn','plus'));
  openDialog('选用已有版本',form('install',choose,'使用此版本'),{type:'install'});
  updateInstall(true,pkg.id);
}
function updateInstall(rebuild=false,requested){
  const f=dialog.querySelector('[data-form=install]');
  const target=ownProject(f.elements.project.value);
  const available=catalog(target?.id).filter(p=>p.versions.length);
  const select=f.elements.package,previous=requested??select.value;
  if(rebuild)select.innerHTML=options(available.map(p=>[p.id,p.name]),previous,true);
  const pkg=available.find(p=>p.id===select.value);
  if(rebuild)f.elements.version.innerHTML=options((pkg?.versions??[]).map(v=>[v,v]),pkg?.versions[0],true);
  const version=f.elements.version.value,shared=data.library[pkg?.id]?.includes(version);
  const same=!!pkg&&target?.env[pkg.id]===version;
  const submit=f.querySelector('[type=submit]');
  submit.textContent=same?'项目已使用此版本':'使用此版本';submit.disabled=!target||!pkg||!version||same;
  f.querySelector('#install-note').textContent=shared?'该版本可从公共库直接选用，选择仅对当前项目生效。':'此版本保存在当前项目中。';
}

function openImport(suggested=''){
  const projects=mine(),suggestion=catalog().find(p=>p.id===suggested);
  if(!manager()&&!projects.length){
    openDialog('添加软件包','<p class="hint">先创建一个项目，用于保存导入的软件包。</p><div class="formfoot">'+action('newproject','创建项目','btn primary','plus')+'</div>');
    return;
  }
  const source='<fieldset class="import-source"><legend>安装包来源</legend><label><input type="radio" name="source" value="url" checked>下载链接</label><label><input type="radio" name="source" value="file">本地上传</label></fieldset>';
  const url='<div data-source-panel="url">'+field('安装包直链','<input name="url" type="url" placeholder="https://…/package-1.0.0-py3-none-any.whl" autocomplete="off" required>')+'</div>';
  const file='<div data-source-panel="file" hidden>'+field('安装包文件','<span class="archive-upload">'+ic('folder')+'<span>选择安装包文件</span><input name="archive" type="file" aria-label="选择安装包文件" accept=".whl,.zip,.tar.gz,.gz" disabled></span><small class="archive-filename" translate="no"></small>')+'</div>';
  const destination=manager()?field('保存位置','<select name="location">'+options([['project','我的当前项目'],['shared','整机公共软件库']],projects.length?'project':'shared')+'</select>'):'';
  const target='<div data-import-target>'+field('目标项目','<select name="project">'+(projects.length?options(projects.map(p=>[p.id,p.name]),page==='detail'?pid:projects[0]?.id,true):'<option value="">请先创建项目</option>')+'</select>')+(projects.length?'':action('newproject','创建项目','btn','plus'))+'</div>';
  const intro=suggestion?'<p class="hint">导入安装包</p><strong>'+literal(suggestion.name)+'</strong>':'';
  const body=intro+'<fieldset class="import-inputs">'+source+url+file+'<p class="hint">支持 .whl、.tar.gz、.zip，包名和版本从文件名识别。</p><output class="archive-preview" aria-live="polite"></output>'+destination+target+'</fieldset><p class="hint import-local">预览版将安装包文件保存在当前浏览器。</p><p class="import-status" role="status"></p>';
  openDialog('添加软件包',form('importpackage',body,'下载并添加'),{type:'importpackage',controller:new AbortController()});
  updateImport(dialog.querySelector('form'));
}

function updateImport(f){
  const local=f.elements.source.value==='file';
  for(const panel of f.querySelectorAll('[data-source-panel]')){
    const enabled=panel.dataset.sourcePanel===(local?'file':'url');
    panel.hidden=!enabled;const input=panel.querySelector('input');input.disabled=!enabled;input.required=enabled;
  }
  const shared=f.elements.location?.value==='shared';
  f.querySelector('[data-import-target]').hidden=shared;f.elements.project.disabled=shared;
  const submit=f.querySelector('[type=submit]');
  submit.textContent=local?'上传并添加':'下载并添加';submit.disabled=!shared&&!f.elements.project.value;
  f.querySelector('.error').textContent='';
  const output=f.querySelector('output');output.textContent='';
  const file=f.elements.archive.files[0];
  f.querySelector('.archive-filename').textContent=file?.name??'';
  try{
    const name=local?file?.name:decodeURIComponent(packageUrl(f.elements.url.value).pathname.split('/').pop());
    if(name){const info=archiveInfo(name);output.textContent=info.name+' · '+info.version+(local?' · '+fileSize(file.size):'')}
  }catch{ /* The download response may supply a filename. */ }
}
async function submitImport(f){
  const actor=uid,controller=modal.controller,{signal}=controller;
  const shared=f.elements.location?.value==='shared';
  const target=shared?null:f.elements.project.value;
  const isUrl=f.elements.source.value==='url',input=f.elements.url.value,local=f.elements.archive.files[0];
  const controls=f.querySelector('.import-inputs'),submit=f.querySelector('[type=submit]'),status=f.querySelector('.import-status');
  let stored=null;
  try {
    if(!shared&&!target)throw Error('无法向此位置添加软件包。');
    checkDestination(readState(),actor,target);
    controls.disabled=true;submit.disabled=true;f.querySelector('.error').textContent='';
    status.textContent=isUrl?'正在下载完整安装包…':'正在读取本地安装包…';
    if(!isUrl&&!local)throw Error('请选择安装包文件。');
    const {info,blob}=isUrl?await downloadArchive(packageUrl(input),signal):{info:archiveInfo(local.name),blob:local};
    signal.throwIfAborted();checkDestination(readState(),actor,target,info);
    await checkArchive(blob,info.filename);
    signal.throwIfAborted();status.textContent='正在保存安装包文件…';
    const id=makeId();
    await storeArchive(id,blob);stored=id;
    const commit=()=>{
      signal.throwIfAborted();
      const latest=readState(),project=checkDestination(latest,actor,target,info);
      (latest.packageImports??=[]).push({...info,id,projectId:target,bytes:blob.size});
      if(project){project.env[info.packageId]=info.version;project.privateEnv=true}
      else{const versions=latest.library[info.packageId]??=[];if(!versions.includes(info.version))versions.unshift(info.version)}
      saveState(latest);data=latest;stored=null;
    };
    if(navigator.locks)await navigator.locks.request('labcompute.package-import',commit);else commit();
    if(!signal.aborted){packageFilter='';closeDialog();render();notice(shared?'安装包已加入公共库':'安装包已加入项目')}
  }catch(error){
    if(stored)await deleteArchive(stored).catch(()=>{});
    if(!signal.aborted){
      controls.disabled=false;submit.disabled=false;status.textContent='';
      err(error instanceof DOMException?'无法保存安装包，请检查浏览器存储空间或权限。':error.message);
    }
  }
}
async function saveArchive(id){
  const record=visibleArchives(data,uid).find(a=>a.id===id),actor=uid;
  if(!record)return;
  try{
    const blob=await getArchive(id);
    const latest=readState();
    if(actor!==uid||!latest.users.some(u=>u.id===uid&&u.enabled)||!visibleArchives(latest,uid).some(a=>a.id===id))return;
    if(!blob)throw Error();
    const url=URL.createObjectURL(blob),link=document.createElement('a');
    link.href=url;link.download=record.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }catch{notice('无法读取此安装包文件。')}
}
function drawHistory(canvas,g){
 const ctx=canvas.getContext('2d'),w=canvas.clientWidth,h=canvas.clientHeight,dpr=Math.min(devicePixelRatio||1,2);
 if(!w||!h||!ctx)return;canvas.width=w*dpr;canvas.height=h*dpr;ctx.scale(dpr,dpr);ctx.strokeStyle=prefs.theme==='light'?'#c2d2cb':'#36423b';ctx.lineWidth=.6;
 for(let i=1;i<=3;i++){ctx.beginPath();ctx.moveTo(0,h*i/4);ctx.lineTo(w,h*i/4);ctx.stroke()}
 const pts=Array.from({length:25},(_,i)=>{const s=i===24?0:Math.sin(i*.66+g.id)*8+Math.sin(i*1.9)*5;return [i*w/24,h-3-(g.busy?g.util+s:0)*(h-6)/100]});
 ctx.beginPath();pts.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.strokeStyle=prefs.theme==='light'?'#387753':'#c0df9d';ctx.lineWidth=2;ctx.stroke();
 ctx.lineTo(w,h);ctx.lineTo(0,h);ctx.closePath();const grad=ctx.createLinearGradient(0,0,0,h);grad.addColorStop(0,'#abd69745');grad.addColorStop(1,'#abd69705');ctx.fillStyle=grad;ctx.fill();
}
function openGpu(i){if(![0,1,2].includes(i))return;const g=gpuState(data,i);
 openDialog('GPU 0'+i+' · NVIDIA A100','<div class="gpu-modal">'+gpuAvailability(g)+'<strong class="bigvalue">'+g.used+' <small>/ 80 GB</small></strong>'+gpuBars(g)+'<div class="kv"><span>计算利用率</span><b>'+g.util+'%</b></div><canvas class="spark" aria-label="最近一分钟的模拟利用率曲线"></canvas><small class="chartcaption">最近 60 秒 · 模拟采样</small><div class="kv"><span>使用账号</span><b>'+esc(g.user??'—')+'</b></div></div>'+form('gpuassign',field('设为项目首选 GPU','<select name="project">'+(mine().length?options(mine().filter(p=>!active(p)&&!sessionActive(p)).map(p=>[p.id,p.name]),pid,true):'')+'</select>')+'<p class="hint">切换 GPU 前请停止项目任务和 Jupyter 会话。</p>','保存选择'),{type:'gpu',gpu:i});
 drawHistory(dialog.querySelector('.spark'),g);
 if(!mine().some(p=>!active(p)&&!sessionActive(p)))dialog.querySelector('[type=submit]').disabled=true;
}
function promptAccount(key,id){const t=data.users.find(x=>x.id===id),u=user();if(!canManage(u,t))return;
 if(key==='role'&&u.role!=='owner')return;const enable=!t.enabled;
 const title=key==='deleteuser'?'删除账号和同名文件夹':key==='enabled'?(enable?'启用账号':'停用账号'):t.role==='admin'?'取消管理员身份':'授予管理员身份';
 let body='<p class="confirmcopy"><strong>'+esc(t.id)+'</strong> · '+roles[t.role]+'</p>';
 if(key==='deleteuser')body+='<p class="hint">将移除这个演示账号及 '+esc(pathOf(t.id))+'/ 中的全部项目。输入账号名确认。</p>'+field('确认账号名','<input name="confirm" required autocomplete="off">');
 if(key==='role')body+='<p class="hint">角色变更后保留原账号、同名文件夹和项目。</p>';
 if(key==='enabled'&&!enable)body+='<p class="hint">该账号将退出工作区，项目任务和 Jupyter 会话会同时停止。</p>';
 openDialog(title,form(key,body,key==='deleteuser'?'确认销户':'确认'),{type:key,id});
}
function validName(name){return name&&name.length<=64&&!/[\\/:*?"<>|\u0000-\u001f]/.test(name)&&name!=='.'&&name!=='..'}
function showSearch(){openDialog('搜索工作区','<div class="field"><input id="global-search" type="search" placeholder="搜索项目、软件包…" aria-label="搜索项目、软件包"></div><div class="search-results" id="global-results"></div>',{type:'search'});searchResults('')}
function searchResults(q){const match=s=>s.toLowerCase().includes(q.toLowerCase());dialog.querySelector('#global-results').innerHTML=[...mine().filter(p=>match(p.name)).map(p=>'<button class="search-hit" data-act="project" data-id="'+esc(p.id)+'">'+ic('folder')+literal(p.name)+'</button>'),...catalog().filter(p=>match(p.name)).map(p=>action(p.versions.length?'install':'importpackage',p.name,'search-hit','box',p.id))].join('')||'<p class="hint">没有匹配结果</p>'}
function taskDrawer(id){
 const running=mine().filter(active),p=running.find(p=>p.id===id)??running[0];if(!p)return;
 const switcher=running.length>1?'<div class="task-switch">'+running.map(t=>'<button class="smallbtn" data-act="taskpeek" data-id="'+esc(t.id)+'">'+literal(t.name)+'</button>').join('')+'</div>':'';
 openDialog('运行中的任务',switcher+'<div class="drawer-job">'+status(true,'运行中')+'<strong>'+literal(p.name)+'</strong><small>GPU 0'+p.gpu+'</small></div><div class="tasklog"><pre>'+p.task.log.map((l,i)=>esc(fmtTime(p.task.start+i*1000)+'  '+l)).join('\n')+'</pre></div><div class="drawer-foot"><span>'+ic('terminal')+' '+esc(p.task.name)+'</span>'+action('viewtask','前往项目日志','smallbtn','arrow',p.id)+'</div>',{type:'drawer'});
}
const reducedMotion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function enterProject(b,id){
 const title=b.querySelector('h3')??b.closest('.feature')?.querySelector('h2');
 if(!title||!document.startViewTransition||reducedMotion()){go('detail',id);return}
 title.style.viewTransitionName='project-heading';
 const transition=document.startViewTransition(()=>{go('detail',id);const h=shell.querySelector('main h1');if(h)h.style.viewTransitionName='project-heading'});
 // Resizing can skip the visual transition while project navigation still completes.
 transition.ready.catch(()=>{});
 transition.finished.finally(()=>{const h=shell.querySelector('main h1');if(h)h.style.viewTransitionName=''});
}
document.addEventListener('pointerdown',e=>{
 const b=e.target.closest('.btn.primary,.feature-btn,.smallbtn,.pack,.navlink');if(!b||reducedMotion()||b.disabled)return;
 const box=b.getBoundingClientRect(),wave=document.createElement('span');wave.className='tap-wave';wave.setAttribute('aria-hidden','true');
 wave.style.left=(e.clientX-box.left)+'px';wave.style.top=(e.clientY-box.top)+'px';b.append(wave);setTimeout(()=>wave.remove(),450);
});
function stopTask(p){if(active(p)){p.task.status='stopped';p.task.log.push('模拟任务已停止')}}
function runTask(requested){
 if(!requested)return;
 const actor=uid;
 const start=()=>{
   data=readState();
   const p=ownProject(requested.id);
   if(actor!==uid||!user()||!p||active(p))return;
   if(gpuState(data,p.gpu).busy){
     openDialog('所选 GPU 正在使用',form('pickgpu',field('选择其他 GPU','<select name="gpu">'+gpuOptions()+'</select>'),'保存首选 GPU'),{type:'pickgpu',id:p.id});return;
   }
   p.task={name:p.files.some(f=>f.name==='train.py')?'train.py':'模拟计算',status:'running',start:Date.now(),log:['项目环境已就绪','已绑定 GPU 0'+p.gpu,'模拟任务已开始']};
   saveState(data);tab='task';render();notice('模拟任务已开始');
 };
 if(navigator.locks)navigator.locks.request('labcompute.compute',start).catch(()=>notice('无法保存这次操作，请检查浏览器的本地存储后重试。'));
 else start();
}
function resolveFolder(project,trail){
  let files=project.files;const names=[];
  for(const id of trail){
    const folder=files.find(item=>item.id===id&&item.kind==='folder');
    if(!folder||!Array.isArray(folder.children))return null;
    names.push(folder.name);files=folder.children;
  }
  return {files,names};
}
const fileHash=(kind,project,trail,id)=>'#'+[kind,project,...trail,...(id?[id]:[])].map(encodeURIComponent).join('/');
const filesHash=()=>fileHash('files',pid,folderTrail);
const editorHash=()=>fileHash('editor',pid,folderTrail,editor.id||'new');
function clearFileHash(){if(/^#(?:files|editor)\//.test(location.hash))history.replaceState(null,'',location.pathname+location.search)}
function editorDirty(){return !!editor&&(editor.name!==editor.savedName||editor.content!==editor.savedContent)}
function showEditorStatus(){
  const el=shell.querySelector('[data-editor-status]');
  if(el){const dirty=editorDirty()||!editor.id;el.textContent=dirty?'未保存':'已保存';el.dataset.dirty=String(dirty)}
}
function editorError(message){
  const el=shell.querySelector('[data-editor-error]');
  if(el){el.textContent=message;el.hidden=!message;if(message)el.focus()}
}
function handleFileRoute(){
  let parts;
  try{parts=location.hash.slice(1).split('/').map(decodeURIComponent)}catch{parts=[]}
  const [kind,projectId,...segments]=parts;
  const wasEditor=page==='editor';
  editor=null;closeDialog();
  if(kind!=='editor'&&kind!=='files'){if(wasEditor)page='home';render();return}
  const project=user()&&ownProject(projectId);
  const id=kind==='editor'?segments.pop():'';
  const folder=project&&resolveFolder(project,segments);
  const file=id&&id!=='new'&&folder?.files.find(item=>item.id===id&&item.kind==='file');
  if(!folder||(kind==='editor'&&(!id||id!=='new'&&!file))){
    clearFileHash();pid=project?.id??'';folderTrail=[];tab='files';page=project?'detail':'home';render();
    notice('文件或目录不可用。');return;
  }
  pid=project.id;folderTrail=segments;tab='files';navOpen=false;
  if(kind==='editor'){
    page='editor';
    const name=file?.name??'',content=file?.content??'';
    editor={id:file?.id??'',name,content,savedName:name,savedContent:content};
    render();shell.querySelector(file?'[name=editorcode]':'[name=editorname]')?.focus({preventScroll:true});
  }else{
    page='detail';render();
    shell.querySelector('[data-act=newfile]')?.focus({preventScroll:true});
  }
}
function enterFile(key,id){
  const project=ownProject(pid),folder=project&&resolveFolder(project,folderTrail);
  if(!folder)return;
  const item=key==='openfile'?folder.files.find(entry=>entry.id===id):null;
  if(key==='openfile'&&!item)return;
  if(item?.kind==='folder'){
    folderTrail.push(item.id);history.replaceState(null,'',filesHash());render();return;
  }
  if(key==='newfolder'){
    openDialog('创建文件夹',form('newfolder',field('名称','<input name="name" maxlength="64" required>')),{type:'newfolder',project:pid,trail:[...folderTrail]});return;
  }
  history.replaceState(null,'',filesHash());
  history.pushState({fromFiles:true},'',fileHash('editor',pid,folderTrail,item?.id??'new'));
  handleFileRoute();
}
function leaveEditor(){
  if(editorDirty()&&!confirm(translate('放弃未保存的修改，返回文件列表？')))return;
  editor=null;
  if(history.state?.fromFiles)history.back();
  else{history.replaceState(null,'',filesHash());handleFileRoute()}
}
function saveEditor(){
  if(!editor)return;
  try{
    const latest=readState(),project=latest.projects.find(p=>p.id===pid&&p.owner===uid);
    const folder=project&&resolveFolder(project,folderTrail);
    if(!latest.users.some(u=>u.id===uid&&u.enabled)||!folder){data=latest;handleFileRoute();return}
    const name=editor.name.trim(),file=folder.files.find(f=>f.id===editor.id&&f.kind==='file');
    if(!validName(name)||folder.files.some(f=>f.id!==editor.id&&f.name===name)){
      editorError('名称无效，或当前目录已有同名文件。');shell.querySelector('[name=editorname]').focus();return;
    }
    if(editor.id&&(!file||file.name!==editor.savedName||file.content!==editor.savedContent)){
      editorError('文件已在其他页面更改。请复制当前修改，重新打开文件后合并。');return;
    }
    const target=file??{id:makeId(),kind:'file'};
    target.name=name;target.content=editor.content;
    if(!file)folder.files.push(target);
    saveState(latest);data=latest;editor.id=target.id;editor.name=editor.savedName=name;editor.savedContent=editor.content;
    history.replaceState(history.state,'',editorHash());
    shell.querySelector('[name=editorname]').value=name;editorError('');switchTitle();showEditorStatus();
    notice('已保存到项目目录');
  }catch{editorError('无法保存这次操作，请检查浏览器的本地存储后重试。')}
}
window.addEventListener('hashchange',()=>{
  if(editorDirty()&&!confirm(translate('放弃未保存的修改，离开编辑器？'))){
    history.pushState({fromFiles:location.hash===filesHash()},'',editorHash());return;
  }
  handleFileRoute();
});
window.addEventListener('beforeunload',e=>{if(editorDirty()){e.preventDefault();e.returnValue=''}});
document.addEventListener('click',e=>{const b=e.target.closest('[data-act]');if(!b)return;const k=b.dataset.act,id=b.dataset.id||'';
 if(k==='theme'||k==='language'){changeAppearance(k);return}
 if(k==='close'){closeDialog();return}if(k==='demo'){if(['felix','admin','owner'].includes(id)&&data.users.some(u=>u.id===id&&u.enabled))identity(id);return}if(!user())return;
 if(page==='editor'){
   if(k==='editorback')leaveEditor();
   if(k==='editorsave')saveEditor();
   return;
 }
 const previewContext={uid,projectId:pid,readState,saveState,refresh:latest=>{data=latest;render()},notice};
 if(k.startsWith('jupyter-')&&page==='detail'&&tab==='jupyter'){jupyterAction(k,previewContext);return}
 if(k.startsWith('ops-')&&manager()&&page==='ops'){opsAction(k,id,previewContext);return}
 if(handleCoverAction(k,id))return;
 if(k==='nav'){go(id);return}if(k==='project'){enterProject(b,id);return}
 if(k==='menu'){navOpen=!navOpen;render();return}if(k==='search'){showSearch();return}
 if(k==='identity'){openDialog('当前账号','<p class="confirmcopy">'+literal(user().label)+' · '+roles[user().role]+'</p><div class="demo-users"><p>切换演示身份</p>'+demoButtons()+'</div><div class="formfoot">'+action('logout','退出到登录页','btn','signout')+'</div>',{type:'identity'});return}
 if(k==='logout'){uid='';sessionStorage.setItem(sessionKey,'');closeDialog();navOpen=false;render();return}
 if(k==='newproject'){openNewProject();return}if(k==='gridview'||k==='listview'){listView=k==='listview';render();return}
 if(k==='nodeprefs'&&manager()){const v=data.library.torch;openDialog('工作区默认环境',form('nodeprefs',field('新项目的默认 PyTorch 版本','<select name="version">'+options(v.map(s=>[s,s]),data.defaultTorch??v[0])+'</select>')), {type:'nodeprefs'});return}
 if(k==='importpackage'){openImport(id);return}if(k==='savearchive'){void saveArchive(id);return}
 if(k==='gpuinfo'){openGpu(Number(id));return}if(k==='install'){openInstall(id);return}
 if(k==='tab'||k==='tasktab'){tab=k==='tasktab'?'task':id;render();return}
 if(k==='pickgpu'){const p=ownProject(pid);if(!p)return;if(active(p)||sessionActive(p)){notice('请先停止项目任务和 Jupyter 会话，再切换 GPU');return}
 openDialog('选择 GPU',form('pickgpu',field('项目首选 GPU','<select name="gpu">'+gpuOptions(p.gpu)+'</select>')),{type:'pickgpu',id:p.id});return}
 if(k==='tasks'||k==='taskpeek'){taskDrawer(id);return}
 if(k==='viewtask'){go('detail',id);tab='task';render();return}
 if(k==='run'){runTask(ownProject(id));return}if(k==='stop'){const p=ownProject(id);if(p&&active(p))openDialog('停止模拟任务',form('stop','<p class="confirmcopy">'+literal(p.name)+' · '+esc(p.task.name)+'</p>','停止任务'),{type:'stop',id});return}
 if(k==='upfolder'){folderTrail.pop();history.replaceState(null,'',filesHash());render();return}if(['newfolder','newfile','openfile'].includes(k)){enterFile(k,id);return}
 if(k==='newuser'&&manager()){openDialog('创建账号',form('newuser',field('登录账号','<input name="account" required maxlength="24" pattern="[a-z][a-z0-9_-]{1,23}" placeholder="例如：zhangsan" autocomplete="off">')+field('显示名称','<input name="label" required maxlength="32">')+field('初始密码','<input name="password" type="password" minlength="6" required autocomplete="new-password">')+'<p class="hint" id="folder-preview">创建后自动分配同名工作文件夹。</p>','创建成员账号'),{type:'newuser'});return}
 if(['enabled','role','deleteuser'].includes(k))promptAccount(k,id);
});
document.addEventListener('input',e=>{const v=e.target.value;
 if(page==='editor'&&editor&&['editorname','editorcode'].includes(e.target.name)){
   editor[e.target.name==='editorname'?'name':'content']=v;editorError('');showEditorStatus();return;
 }
 if(modal?.type==='importpackage'&&e.target.name==='url')updateImport(e.target.form);
 if(e.target.id==='global-search')searchResults(v);
 if(e.target.id==='package-filter'){packageFilter=v;document.querySelector('#packs-result').innerHTML=packCards()+importHistory()}
 if(e.target.id==='user-filter'){userFilter=v;document.querySelector('#users-result').innerHTML=accountRows()}
 if(e.target.id==='project-filter'){projectFilter=v;let list=mine().filter(p=>p.name.toLowerCase().includes(v.toLowerCase()));document.querySelector('#projects-result').innerHTML=list.length?cards(list):'<div class="empty">没有匹配的项目</div>';hydrateImages();mountArt(shell)}
 if(modal?.type==='newuser'&&e.target.name==='account')document.querySelector('#folder-preview').textContent='账号目录：'+pathOf(v.trim()||'…')+'/';
});
document.addEventListener('change',e=>{if(e.target.matches('[data-cover-upload]')){loadUpload(e.target);return}if(e.target.name==='kind'&&modal?.type==='newproject'){paintPicker();return}if(modal?.type==='importpackage'&&e.target.form)updateImport(e.target.form);if(modal?.type==='install')updateInstall(e.target.name!=='version')});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&dialog.open){e.preventDefault();closeDialog();return}
 if(page==='editor'){
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();saveEditor()}
   return;
 }
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&user()){e.preventDefault();showSearch()}
 else if(e.key==='Escape'&&navOpen){navOpen=false;render()}
 else if(e.target.matches('[role=tab]')&&['ArrowLeft','ArrowRight'].includes(e.key)){
  e.preventDefault();const tabs=['files','env','task','jupyter'];tab=tabs[(tabs.indexOf(tab)+(e.key==='ArrowRight'?1:tabs.length-1))%tabs.length];render();shell.querySelector('[role=tab][aria-selected=true]')?.focus();
 }
});
document.addEventListener('submit',async e=>{
 const f=e.target;if(!f.dataset.form)return;e.preventDefault();const key=f.dataset.form,F=new FormData(f),val=k=>String(F.get(k)??'').trim(),m=modal?{...modal}:{};
 const button=f.querySelector('[type=submit]')??f.querySelector('button:last-child');if(button?.disabled)return;
 try{
 if(key==='login'){const t=data.users.find(x=>x.id===val('account')&&x.enabled);if(!t?.hash||await digest(String(F.get('password')),t.salt)!==t.hash){err('账号或密码不正确，或账号已停用。');return}identity(t.id);return}
 if(!user())return;
 if(key==='nodeprefs'){if(!manager()||!data.library.torch.includes(val('version')))return;data.defaultTorch=val('version');saveState(data);closeDialog();render();notice('新项目的默认版本已更新');return}
 if(['editcover','galleryadd','galleryrename','galleryremove'].includes(key)){await submitCoverAction(key,f,val,m);return}
 if(key==='newproject'){const name=val('name'),kind=val('kind'),gpu=Number(val('gpu')),v=val('version');
 if(!validName(name)||mine().some(p=>p.name===name)){err('请输入有效且不重复的项目名称。');return}
 if(!Object.hasOwn(kinds,kind)||![0,1,2].includes(gpu)||!data.library.torch.includes(v))return;
 await saveWithCover(f,(latest,cover)=>{
   if(latest.projects.some(p=>p.owner===uid&&p.name===name))throw Error('请输入有效且不重复的项目名称。');
   const p=makeProject(uid,name,kind,gpu,v);p.cover=cover;latest.projects.push(p);return p.id;
 },id=>{go('detail',id);notice('项目已创建')});return}
 if(key==='importpackage'){await submitImport(f);return}
 if(key==='install'){
   const latest=readState(),project=latest.projects.find(p=>p.id===val('project')&&p.owner===uid);
   if(!latest.users.some(u=>u.id===uid&&u.enabled)||!project)return;
   const pkg=availablePackages(latest,uid,project.id).find(p=>p.id===val('package')),version=val('version');
   if(!pkg?.versions.includes(version))return;
   project.env[pkg.id]=version;
   if(!latest.library[pkg.id]?.includes(version))project.privateEnv=true;
   saveState(latest);data=latest;closeDialog();render();notice('已应用到项目「'+project.name+'」');return}
 if(key==='newuser'&&manager()){const id=val('account'),label=val('label'),pw=String(F.get('password')??'');
 if(!/^[a-z][a-z0-9_-]{1,23}$/.test(id)||!label||pw.length<6){err('请检查账号、显示名称和密码。');return}
 if(data.users.some(u=>u.id===id)){err('该账号已存在。');return}button.disabled=true;const salt=makeId(),hash=await digest(pw,salt);
 if(!manager()||!dialog.contains(f))return;if(data.users.some(u=>u.id===id)){button.disabled=false;err('该账号已存在。');return}
 data.users.push({id,label,role:'member',enabled:true,salt,hash});saveState(data);closeDialog();render();notice('账号和同名工作目录已创建');return}
 if(['role','enabled','deleteuser'].includes(key)){const t=data.users.find(u=>u.id===m.id);if(!canManage(user(),t))return;
 if(key==='role'){if(user().role!=='owner')return;t.role=t.role==='member'?'admin':'member'}
 if(key==='enabled'){t.enabled=!t.enabled;if(!t.enabled)data.projects.filter(p=>p.owner===t.id).forEach(p=>{stopTask(p);endJupyter(p,'disabled')})}
 const oldAssets=key==='deleteuser'?referencedAssets(data):null;
  const removedImports=oldAssets?visibleArchives(data,t.id).filter(a=>a.projectId):[];
 if(key==='deleteuser'){if(val('confirm')!==t.id){err('账号名不匹配。');return}data.users=data.users.filter(u=>u.id!==t.id);data.projects=data.projects.filter(p=>p.owner!==t.id);const ids=new Set(removedImports.map(a=>a.id));data.packageImports=data.packageImports?.filter(a=>!ids.has(a.id))}
 saveState(data);if(oldAssets){cleanRemoved(oldAssets);await Promise.all(removedImports.map(a=>deleteArchive(a.id)))}closeDialog();render();notice(key==='deleteuser'?'账号和同名目录已删除':'账号设置已更新');return}
 if(key==='newfolder'){
   const latest=readState(),project=latest.projects.find(p=>p.owner===uid&&p.id===m.project);
   const folder=project&&resolveFolder(project,m.trail),name=val('name');
   if(!latest.users.some(u=>u.id===uid&&u.enabled)||!folder)return;
   if(!validName(name)||folder.files.some(f=>f.name===name)){err('名称无效，或当前目录已有同名文件。');return}
   folder.files.push({id:makeId(),kind:'folder',name,children:[]});
   saveState(latest);data=latest;closeDialog();render();notice('已保存到项目目录');return}
 if(key==='stop'){const p=ownProject(m.id);if(p)stopTask(p)}
 if(key==='pickgpu'||key==='gpuassign'){const p=ownProject(key==='pickgpu'?m.id:val('project')),gpu=key==='pickgpu'?Number(val('gpu')):m.gpu;
 if(!p||active(p)||sessionActive(p)||![0,1,2].includes(gpu)){err('该项目现在无法切换 GPU。');return}p.gpu=gpu}
 saveState(data);closeDialog();render();notice(key==='stop'?'模拟任务已停止，GPU 已释放':'项目首选 GPU 已保存');
 }catch(error){if(button)button.disabled=false;err('无法保存这次操作，请检查浏览器的本地存储后重试。');console.error(error)}
});
window.addEventListener('storage',e=>{
  if(!isStateEvent(e))return;
  data=readState();
  if(page==='editor'&&editor){
    const p=user()&&ownProject(pid),folder=p&&resolveFolder(p,folderTrail);
    if(!folder){handleFileRoute();return}
    if(!editor.id)return;
    const file=folder.files.find(f=>f.id===editor.id&&f.kind==='file');
    if(file&&file.name===editor.savedName&&file.content===editor.savedContent)return;
    if(editorDirty())editorError('文件已在其他页面更改。请复制当前修改，重新打开文件后合并。');
    else handleFileRoute();
    return;
  }
  closeDialog();render();
});
switchTitle();observeLanguage();
document.addEventListener('invalid',e=>{
 const input=e.target;if(!input.validity)return;
 input.setCustomValidity('');
 const msg=input.validity.valueMissing?'请填写此字段。':input.validity.tooShort?'此内容太短。':input.validity.valid?'':'输入格式不正确。';
 if(msg)input.setCustomValidity(translate(msg));
},true);
document.addEventListener('input',e=>e.target.setCustomValidity?.(''));
handleFileRoute();setInterval(tick,1000);
