import {t,esc,hashLink,btn,title,canManageLab,roleName} from './live-base.js';
import {prefs,typefaces} from './appearance.js';
import {updatePanel} from './live-updates.js';

const paths={
 list:'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12',
 key:'M14 12a5 5 0 1 0-3-3l-8 8v4h4v-3h3v-3z M17 7h.1',
 code:'M7 6l-5 6 5 6M17 6l5 6-5 6M14 3l-4 18',
 updates:'M4 10a8 8 0 0 1 14-3l2 2 M20 4v5h-5 M20 14a8 8 0 0 1-14 3l-2-2 M4 20v-5h5',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
 arrow:'M5 12h14m-6-6 6 6-6 6',
 notebook:'M6 3h14v18H6z M3 7h5 M3 12h5 M3 17h5 M11 8h5',
 home:'M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z',
 explorer:'M3 5h7l2 3h9v12H3z M3 11h18 M7 15h5',
 projects:'M3 6a2 2 0 0 1 2-2h5l2 3h8a1 1 0 0 1 1 1v11H3z M3 10h18',
 sessions:'M5 4l13 8-13 8z M21 4v16',resources:'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
 gallery:'M3 4h18v16H3z M3 17l5-5 4 4 4-6 5 6 M9 8h.1',
 packages:'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5',
 runtimes:'M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4',downloads:'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',
 host:'M3 4h18v6H3z M3 14h18v6H3z M7 7h.2 M7 17h.2',
 ops:'M2 13h5l3-9 4 16 3-10 2 3h3',storage:'M3 7l3-4h12l3 4v12H3z M3 12h18 M7 16h.1 M11 16h.1',
 network:'M9 3h6v5H9z M3 16h6v5H3z M15 16h6v5h-6z M12 8v4 M6 16v-4h12v4',
 power:'M12 2v10 M6 5a9 9 0 1 0 12 0',services:'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
 accounts:'M14 21v-2a6 5 0 0 0-12 0v2 M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M16 4a4 4 0 0 1 0 7 M17 14q5 1 5 7',
 invitation:'M10 14a5 5 0 0 1 0-7l3-3a5 5 0 0 1 7 7l-2 2 M14 10a5 5 0 0 1 0 7l-3 3a5 5 0 0 1-7-7l2-2',
 audit:'M3 12a9 9 0 1 0 2-6L3 8 M3 3v5h5 M12 7v6l4 2',
 settings:'M4 7h9m4 0h3 M4 17h3m4 0h9 M13 5h4v4h-4z M7 15h4v4H7z',
 personalai:'M10 3l2.5 7L19 12l-6.5 2L10 21l-2.5-7L1 12l6.5-2z M19 2v6m-3-3h6',
 appearance:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18 M12 3v18 M16 7v10 M19 10v4',
 profile:'M3 20v-1a9 6 0 0 1 18 0v1 M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
 workspace:'M3 4h18v13H3z M8 21h8 M12 17v4 M7 8l3 3-3 3 M13 14h4'
};
export const pageIcon=view=>'<svg class="work-icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[view]+'"/></svg>';

export const pages={
 updates:['应用更新','App updates'],
 home:['仪表盘','Dashboard'],explorer:['文件资源管理器','File explorer'],projects:['我的项目','My projects'],sessions:['任务与 Jupyter','Jobs & Jupyter'],resources:['计算资源','Compute resources'],gallery:['项目图片库','Project images'],
 packages:['公共软件库','Package library'],runtimes:['解释器与依赖','Interpreters'],downloads:['我的下载','My downloads'],
 workspace:['运行环境','Runtime overview'],host:['主机概况','Host overview'],ops:['性能监控','Performance'],storage:['磁盘与存储','Storage'],network:['主机网络','Host network'],power:['电源','Power'],services:['服务与容器','Services & containers'],
 accounts:['账号与角色','Accounts & roles'],invitation:['成员接入','Member access'],audit:['管理记录','Administration log'],
 profile:['我的账号','My account'],settings:['连接与代理','Connection & proxy'],personalai:['个人 AI 补全','Personal AI completion'],appearance:['界面与语言','Appearance & language']
};
const groups=[
 ['work','我的工作区','My workspace',['projects','explorer','sessions','resources','gallery']],
 ['library','软件与环境','Software',['packages','runtimes','downloads']],
 ['server','服务器管理','Server management',['host','workspace','ops','storage','network','services','power']],
 ['lab','实验室管理','Lab management',['accounts','invitation','audit']],
 ['preferences','个人设置','Preferences',['profile','settings','personalai','appearance','updates']]
];
const groupKey=view=>groups.find(group=>group[3].includes(view))?.[0];
export function inMenu(view,user){
 return allowed(view,user)&&(!['personalai','settings','updates'].includes(view)||desktopClient());
}
export function allowed(view,user){
 if(view==='updates')return desktopClient();
 if(view==='invitation')return user.role==='owner';
 return !['server','lab'].includes(groupKey(view))||canManageLab(user);
}
export const isOps=view=>groupKey(view)==='server'||['invitation','audit'].includes(view);
export function groupName(view){
 const g=groups.find(group=>group[3].includes(view));return g?t(g[1],g[2]):'';
}
const nav=(view,active)=>{
 const [zh,en]=pages[view];
 return '<a class="navlink '+(active===view?'current':'')+'" href="'+hashLink(view)+'" '+(active===view?'aria-current="page"':'')+'>' +pageIcon(view)+'<span class="nav-label">'+esc(t(zh,en))+'</span></a>';
};
function treeGroup(group,active,user){
 const [key,zh,en,children]=group,items=children.filter(v=>inMenu(v,user)||(v===active&&allowed(v,user)));if(!items.length)return '';
 let open=items.includes(active);
 try{const saved=sessionStorage.getItem('labcompute.tree.'+user.id+'.'+key);if(!open)open=saved===null?(key==='work'||key==='server'):saved==='open'}catch{}
 return '<details data-tree-group="'+key+'" '+(open?'open':'')+'><summary>'+esc(t(zh,en))+'</summary><div>'+items.map(v=>nav(v,active)).join('')+'</div></details>';
}
export function navigation(active,user){
 return '<nav class="workspace-tree" aria-label="'+t('工作区导航','Workspace navigation')+'">'+nav('home',active)+groups.map(g=>treeGroup(g,active,user)).join('')+'</nav>';
}
export function desktopClient(){return Boolean(window.chrome?.webview&&navigator.userAgent.includes('LabComputeDesktop'))}
function fontChooser(){
 const choices=Object.entries(typefaces).map(([id,label])=>
   '<label data-typeface="'+id+'"><input type="radio" name="typeface" data-change="typeface" value="'+id+'"'+
   (prefs.typeface===id?' checked':'')+'><span>'+t(...label)+'</span>'+
   '<b aria-hidden="true">'+t('项目概览','Projects')+'</b>'+
   '<small aria-hidden="true">GPU 01 · 32 GiB</small></label>').join('');
 return '<fieldset class="font-chooser"><legend>'+t('界面字体','Interface font')+'</legend>'+
   '<div>'+choices+'</div><p>'+t('选择后立即生效，仅保存在本机。缺少字体时使用系统替代字体。','Applies immediately on this device. Missing fonts use a local fallback.')+'</p></fieldset>';
}
export function settingsView(view,user){
 const desktop=desktopClient();
 const row=(label,value,button,icon)=>'<div class="setting-row">'+(icon?pageIcon(icon):'')+'<div><strong>'+label+'</strong>'+(value?'<p>'+value+'</p>':'')+'</div>'+button+'</div>';
 const action=(kind,label)=>btn('desktop-'+kind,label);
 let body='';
 if(view==='updates'){
   body=updatePanel();
 }else if(view==='profile'){
   const initials=Array.from(user.label||user.id).slice(0,2).join('').toUpperCase();
   body='<div class="profile-summary"><span aria-hidden="true">'+esc(initials)+'</span><div><h2>'+esc(user.label||user.id)+'</h2><p>'+t('登录账号','Username')+' · '+esc(user.id)+'</p></div><b>'+roleName(user.role)+'</b></div>'+
     row(t('登录密码','Password'),t('修改后需要重新登录。','Sign in again after changing your password.'),btn('password',t('修改密码','Change password')),'key')+
     row(t('当前会话','Current session'),desktop?t('Windows 桌面端','Windows desktop'):t('浏览器','Web browser'),btn('logout',t('退出登录','Sign out')),'workspace');
 }else if(view==='appearance'){
   const choice=(key,items)=>items.map(([value,label])=>'<button type="button" class="pref-choice" data-action="'+key+'" data-value="'+value+'" aria-pressed="'+(prefs[key==='theme'?'theme':'lang']===value)+'">'+
     (key==='theme'?'<i class="sample-'+value+'" aria-hidden="true"></i>':'')+label+'</button>').join('');
   body='<div class="pref-choices"><fieldset><legend>'+t('外观','Appearance')+'</legend>'+choice('theme',[['light',t('浅色','Light')],['dark',t('深色','Dark')]])+'</fieldset>'+
     '<fieldset><legend>'+t('显示语言','Language')+'</legend>'+choice('language',[['zh','简体中文'],['en','English']])+'</fieldset></div>'+fontChooser();
   if(desktop)body+=row(t('全屏显示','Fullscreen'),'F11',action('fullscreen',t('切换全屏','Toggle fullscreen')),'workspace');
 }else if(!desktop){
   const info=view==='personalai'?t('在 Windows 桌面端打开“个人设置 → 个人 AI 补全”，选择模型并测试连接。','Open Preferences → Personal AI completion in the Windows desktop app to select and test a model.'):t('在 Windows 桌面端打开“个人设置 → 连接与代理”，可以导入连接文件或切换服务器。','Open Preferences → Connection & proxy in the Windows desktop app to import an invitation or change servers.');
   body='<p>'+info+'</p>';
 }else if(view==='personalai'){body='<div data-ai-panel role="region"><span role="status">'+t('正在读取本机设置…','Loading local settings…')+'</span></div>'}
 else{
   body='<div class="net-panel" data-network><span role="status"></span><button type="button" class="btn" hidden>'+t('重试','Retry')+'</button><form hidden novalidate></form></div>'+
     row(t('实验室连接文件','Lab connection file'),'.labconnect',action('import',t('导入文件','Import file')),'invitation')+
     row(t('当前工作区','Current workspace'),'',action('switch',t('切换服务器','Switch server')),'host')+
     row(t('桌面应用','Desktop application'),'','<div class="actions"><a class="btn" href="#updates">'+t('应用更新','App updates')+'</a>'+btn('refresh-app',t('重新加载','Reload'))+action('exit',t('退出应用','Quit application'))+'</div>','workspace');
 }
 const menu=groups.find(g=>g[0]==='preferences')[3].filter(key=>key===view||inMenu(key,user)).map(key=>'<a href="'+hashLink(key)+'" '+(key===view?'class="current" aria-current="page"':'')+'>'+pageIcon(key)+esc(t(...pages[key]))+'</a>').join('');
 return title(groupName(view))+'<nav class="tabs preferences-tabs" aria-label="'+groupName(view)+'">'+menu+'</nav>'+'<section class="live-card settings-panel">'+body+'</section>';
}

// Settings are local to the active SSH profile, never sent to the portal.
let networkSequence=0;
const networkPorts=['ProxyPort','ProjectPort','BrowserPort','ServicePort'];
function networkForm(){
 const modes=[
   ['direct',t('普通连接','Direct'),t('仅使用工作台和 Jupyter','Workspace and Jupyter only')],
   ['reverse',t('反向代理','Reverse proxy'),t('项目通过本机代理访问外网','Use this PC’s proxy in a project')],
   ['local',t('本地转发','Local forwarding'),t('在本机浏览器打开项目服务','Open project services locally')],
   ['both',t('双向转发','Both directions'),t('同时启用代理和本地转发','Enable proxy and forwarding')]
 ];
 const port=(key,label)=>'<label class="field"><span>'+label+'</span><input name="'+key+'" type="number" min="1" max="65535" step="1" required inputmode="numeric"></label>';
 return '<fieldset class="net-modes"><legend>'+t('SSH 连接模式','SSH connection mode')+'</legend>'+
   modes.map(([id,name,hint])=>'<label><input type="radio" name="Mode" value="'+id+'"><span><strong>'+pageIcon(({direct:'workspace',reverse:'network',local:'host',both:'invitation'})[id])+name+'</strong><small>'+hint+'</small></span></label>').join('')+'</fieldset>'+
   '<div data-net-reverse class="net-fields"><label class="field"><span>'+t('本机代理协议','Local proxy protocol')+'</span><select name="Protocol"><option value="http">HTTP / Mixed</option><option value="socks5h">SOCKS5</option></select></label>'+
   port('ProxyPort',t('本机代理端口','Local proxy port'))+port('ProjectPort',t('项目内代理端口','Project proxy port'))+'</div>'+
   '<div data-net-local class="net-fields">'+port('BrowserPort',t('本机浏览器端口','Local browser port'))+port('ServicePort',t('项目服务端口','Project service port'))+'</div>'+
   '<p class="net-note">'+t('设置保存在本机，按 SSH 工作区生效。更改后请重新连接项目会话，新开终端或重启 Notebook 内核。','Saved on this PC for the current SSH workspace. Reconnect the project session and open a new terminal or restart the notebook kernel after changes.')+'</p>'+
   '<div class="net-footer"><span role="status" aria-live="polite"></span><button type="button" class="btn" data-net-reset>'+t('取消','Cancel')+'</button><button type="submit" class="btn primary">'+t('保存设置','Save settings')+'</button></div>';
}
export function mountNetworkSettings(shell,signal){
 const panel=shell.querySelector('[data-network]');
 if(!panel)return;
 const bridge=window.chrome.webview;
 const form=panel.querySelector('form'),status=panel.querySelector('[role=status]'),retry=panel.querySelector('button');
 const errors={
   'no-ssh':t('当前连接未使用 SSH。切换到 SSH 服务器后即可设置转发。','Switch to an SSH server to configure forwarding.'),
   session:t('无法验证当前工作区，请重新登录。','Unable to verify this workspace. Sign in again.'),
   reserved:t('本机端口已被工作台占用，请更换端口。','A local port is reserved by the workspace. Choose another port.'),
   invalid:t('请检查连接模式、协议和端口。','Check the connection mode, protocol and ports.'),
   io:t('无法读写本机设置，请检查目录权限。','Unable to access local settings. Check folder permissions.'),
   timeout:t('桌面端没有响应，请确认工作台已更新后重试。','No response. Update the desktop workspace and retry.')
 };
 let saved,pending,timer;
 function values(){
   const f=form.elements;
   return {Mode:f.Mode.value,Protocol:f.Protocol.value,...Object.fromEntries(networkPorts.map(k=>[k,f[k].valueAsNumber]))};
 }
 function notify(message,error=false){
   const node=saved?form.querySelector('[role=status]'):status;
   node.textContent=message;node.classList.toggle('net-error',error);
 }
 function refresh(){
   const value=values(),reverse=['reverse','both'].includes(value.Mode),local=['local','both'].includes(value.Mode);
   for(const [selector,enabled] of [['[data-net-reverse]',reverse],['[data-net-local]',local]]){
     const group=form.querySelector(selector);
     group.hidden=!enabled;
     for(const control of group.querySelectorAll('input,select')){
       if(!enabled)control.value=saved[control.name];
       control.disabled=!enabled||!!pending;
     }
   }
   const current=values();
   const changed=Object.keys(current).some(k=>current[k]!==saved[k]);
   const invalid=networkPorts.some(k=>!Number.isInteger(current[k])||current[k]<1||current[k]>65535);
   const conflict=reverse&&local&&(current.ProxyPort===current.BrowserPort||current.ProjectPort===current.ServicePort);
   form.querySelector('[type=submit]').disabled=!!pending||!changed||invalid||conflict;
   form.querySelector('[data-net-reset]').disabled=!!pending||!changed;
   form.querySelector('.net-modes').disabled=!!pending;
   if(invalid)notify(t('端口须为 1 到 65535 的整数。','Enter a whole port number from 1 to 65535.'),true);
   else if(conflict)notify(t('双向转发时，同一端的两个端口不能相同。','Use distinct ports on each side.'),true);
   else notify(changed?t('有未保存的修改','Unsaved changes'):'');
 }
 function restore(){
   for(const key of ['Mode','Protocol',...networkPorts])form.elements[key].value=saved[key];
   refresh();
 }
 function complete(data){
   if(!pending||data?.type!=='network-result'||data.id!==pending||signal.aborted||!panel.isConnected)return;
   clearTimeout(timer);pending=null;
   const wasSave=!!saved;
   if(data.error||!data.options){
     if(wasSave)refresh();else retry.hidden=data.error==='no-ssh';
     notify(errors[data.error]||errors.io,data.error!=='no-ssh');return;
   }
   if(!wasSave){
     form.innerHTML=networkForm();form.hidden=false;status.hidden=true;
     form.addEventListener('input',refresh);
     form.querySelector('[data-net-reset]').onclick=restore;
     form.onsubmit=e=>{e.preventDefault();if(!form.querySelector('[type=submit]').disabled)request(true)};
   }
   saved=data.options;restore();
   if(wasSave)notify(t('设置已保存','Settings saved'));
 }
 function request(save){
   if(pending)return;
   const id='net-'+Date.now()+'-'+(++networkSequence);
   pending=id;retry.hidden=true;
   const msg={type:save?'network-save':'network-read',id};
   if(save){msg.options=values();refresh()}
   notify(save?t('正在保存…','Saving…'):t('正在读取 SSH 设置…','Loading SSH settings…'));
   const fail=()=>complete({type:'network-result',id,error:'timeout'});
   timer=setTimeout(fail,10000);
   try{bridge.postMessage(msg)}catch{fail()}
 }
 const receive=e=>complete(e.data);
 bridge.addEventListener('message',receive);
 signal.addEventListener('abort',()=>{clearTimeout(timer);bridge.removeEventListener('message',receive)},{once:true});
 retry.onclick=()=>request(false);
 request(false);
}
