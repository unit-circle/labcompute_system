import {t,esc,hashLink,btn,title,canManageLab} from './live-base.js';
import {prefs} from './appearance.js';

export const pages={
 home:['仪表盘','Dashboard','◈'],projects:['我的项目','My projects','▱'],sessions:['任务与 Jupyter','Jobs & Jupyter','▷'],resources:['计算资源','Compute resources','▦'],gallery:['项目图片库','Project images','▧'],
 packages:['公共软件库','Package library','⬡'],runtimes:['解释器与已安装包','Interpreters & packages','⌘'],downloads:['我的下载','My downloads','↓'],
 host:['主机概况','Host overview','▣'],ops:['性能监控','Performance','⌁'],storage:['磁盘与存储','Storage','▤'],network:['主机网络','Host network','⇄'],power:['电源','Power','ϟ'],services:['服务与容器','Services & containers','▦'],
 accounts:['账号与角色','Accounts & roles','◎'],invitation:['实验室连接文件','Lab invitation','◇'],audit:['管理记录','Administration log','≡'],
 settings:['连接与代理','Connection & proxy','⇄'],personalai:['个人 AI 补全','Personal AI completion','✧'],appearance:['界面与语言','Appearance & language','◐']
};
const groups=[
 ['work','我的工作区','My workspace',['projects','sessions','resources','gallery']],
 ['library','软件包','Packages',['packages','runtimes','downloads']],
 ['server','服务器管理','Server management',['host','ops','storage','network','power','services']],
 ['lab','实验室管理','Lab management',['accounts','invitation','audit']],
 ['preferences','设置','Settings',['settings','personalai','appearance']]
];
export function allowed(view,user){
 if(view==='invitation')return user.role==='owner';
 return !groups.slice(2,4).some(g=>g[3].includes(view))||canManageLab(user);
}
export const isOps=view=>groups[2][3].includes(view)||['invitation','audit'].includes(view);
export function groupName(view){
 const g=groups.find(group=>group[3].includes(view));return g?t(g[1],g[2]):'';
}
const nav=(view,active)=>{
 const [zh,en,icon]=pages[view];
 return '<a class="navlink '+(active===view?'current':'')+'" href="'+hashLink(view)+'" '+(active===view?'aria-current="page"':'')+'><span class="live-icon" aria-hidden="true">'+icon+'</span><span class="nav-label">'+esc(t(zh,en))+'</span></a>';
};
function treeGroup(group,active,user){
 const [key,zh,en,children]=group,items=children.filter(v=>allowed(v,user));if(!items.length)return '';
 let open=items.includes(active);
 try{const saved=sessionStorage.getItem('labcompute.tree.'+user.id+'.'+key);if(!open)open=saved===null?key==='work':saved==='open'}catch{}
 return '<details data-tree-group="'+key+'" '+(open?'open':'')+'><summary>'+esc(t(zh,en))+'</summary><div>'+items.map(v=>nav(v,active)).join('')+'</div></details>';
}
export function navigation(active,user,settings=false){
 if(settings)return treeGroup(groups[4],active,user);
 return '<nav class="workspace-tree" aria-label="'+t('工作区导航','Workspace navigation')+'">'+nav('home',active)+groups.slice(0,4).map(g=>treeGroup(g,active,user)).join('')+'</nav>';
}
export function desktopClient(){return Boolean(window.chrome?.webview&&navigator.userAgent.includes('LabComputeDesktop'))}
export function settingsView(view){
 const desktop=desktopClient();
 const row=(label,value,button)=>'<div class="setting-row"><div><strong>'+label+'</strong>'+(value?'<p>'+value+'</p>':'')+'</div>'+button+'</div>';
 const action=(kind,label)=>btn('desktop-'+kind,label);
 let body='';
 if(view==='appearance'){
   body=row(t('外观','Appearance'),prefs.theme==='dark'?t('深色','Dark'):t('浅色','Light'),btn('theme',t('切换外观','Switch theme')))+row(t('显示语言','Language'),prefs.lang==='zh'?'中文':'English',btn('language',t('切换语言','Switch language')));
   if(desktop)body+=row(t('全屏显示','Fullscreen'),'F11',action('fullscreen',t('切换全屏','Toggle fullscreen')));
 }else if(!desktop){body='<p>'+t('在 Windows 桌面工作台中打开此设置。','Open these settings in the Windows desktop workspace.')+'</p>'}
 else if(view==='personalai'){body=row(t('个人 AI 补全','Personal AI completion'),t('配置此账号的厂商、模型、API Key 和连接测试。','Configure the provider, model, API key and connection test for this account.'),action('ai',t('配置 AI','Configure AI')))}
 else{
   body=row(t('SSH 连接模式','SSH connection mode'),t('选择本地转发、反向代理及端口。','Choose local forwarding, reverse proxy and ports.'),action('mode',t('配置连接','Configure connection')))+
     row(t('实验室连接文件','Lab connection file'),'.labconnect',action('import',t('导入文件','Import file')))+
     row(t('当前工作区','Current workspace'),'',action('connection',t('连接设置','Connection settings'))+action('switch',t('切换服务器','Switch server')))+
     row(t('桌面应用','Desktop application'),'',btn('refresh-app',t('重新加载','Reload'))+action('exit',t('退出应用','Quit application')));
 }
 return title(t(...pages[view]),groupName(view))+'<section class="live-card settings-panel">'+body+'</section>';
}
