import {api,t,esc,hashLink,endpoint,projectPath,humanBytes,localTime,btn,field,input,modal,title,toast} from './live-base.js';
import {childPath,parentPath} from './live-project.js';

const paths={
 server:'M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1',
 chevron:'M9 6l6 6-6 6',
 folderOpen:'M3 16V5h7l2 3h8v3M3 19l3-8h16l-3 8z',
 go:'M4 12h16m-6-6 6 6-6 6',
 icons:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
 details:'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
 lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3M12 14v3',
 copy:'M9 9h11v12H9z M5 15H3V3h11v2',
 download:'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',
 rename:'M4 16 16 4q2-2 4 0t0 4L8 20l-5 1z M14 6l4 4 M13 21h8',
 delete:'M3 6h18 M6 6l1 15h10l1-15 M9 6V3h6v3 M10 10v7m4-7v7',
 upload:'M12 15V3m-5 5 5-5 5 5 M4 16v5h16v-5',
 create:'M12 5v14 M5 12h14',
 folder:'M3 5h7l2 3h9v12H3z M12 11v6m-3-3h6',
 up:'M12 20V4 M5 11l7-7 7 7',
 search:'M17 17l4 4 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0'
};
const icon=key=>'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[key]+'"/></svg>';
function itemAction(op,label,href){
 const attrs=' class="file-action" aria-label="'+label+'" title="'+label+'"';
 const body=icon(op)+'<span>'+label+'</span>';
 return href?'<a download href="'+esc(href)+'"'+attrs+'>'+body+'</a>':'<button type="button" data-op="'+op+'"'+attrs+'>'+body+'</button>';
}
const browse=(id,dir='')=>hashLink('explorer',{id,dir});
const open=(id,params)=>hashLink('editor',{id,from:'explorer',...params});
const places={projects:['代码项目','Code'],notebooks:['笔记本','Notebooks'],datasets:['数据集','Datasets'],models:['模型','Models'],runs:['训练结果','Runs']};
const systemURL=(dir='/')=>hashLink('explorer',{system:dir});
// Keep the empty state in the same pane as the rows, including during a search.
function emptyFolder(query){
 const folder='<svg viewBox="0 0 156 100" class="fs-illustration" aria-hidden="true">'+
   '<defs><linearGradient id="fs-cover" x2="0" y2="1"><stop stop-color="#7bdfc6"/><stop offset="1" stop-color="#2baf99"/></linearGradient></defs>'+
   '<ellipse cx="78" cy="89" rx="54" ry="6" fill="#158878" opacity=".12"/>'+
   '<path fill="#147a74" d="M30 32q0-7 7-7h26l9 9h44q7 0 7 7v38q0 7-8 7H38q-8 0-8-8z"/>'+
   '<g transform="rotate(-9 74 50)"><rect x="47" y="12" width="61" height="61" rx="5" fill="#deeeff" stroke="#9cc8e2"/>'+
   '<path d="M57 23h27m-27 7h38" stroke="#85b2d6" stroke-width="3" stroke-linecap="round"/></g>'+
   '<path fill="#fff" stroke="#addfcf" d="M40 37h75v36H40z"/>'+
   '<path fill="url(#fs-cover)" d="M33 43h91q8 0 6 8l-9 29q-2 7-9 7H40q-7 0-8-7l-5-30q-1-7 6-7z"/>'+
   '<path fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M77 76V55m-8 8 8-8 8 8"/>'+
   '<path d="M13 44h9m-4.5-4.5v9M124 17h12m-6-6v12" stroke="#63b2a8" stroke-width="2.5" stroke-linecap="round"/>'+
   '<circle cx="140" cy="65" r="3" fill="#78add8"/></svg>';
 return '<div class="fs-empty-content">'+(query?icon('search'):folder)+
   '<strong>'+(query?t('未找到匹配的文件。','No matches.'):t('这个文件夹是空的。','This folder is empty.'))+'</strong>'+
   (query?'<button type="button" data-op="clear-filter">'+t('清除搜索','Clear search')+'</button>':
     '<button type="button" data-op="pick-files">'+icon('upload')+t('从本机上传','Upload from computer')+'</button>')+'</div>';
}
const join=(dir,name)=>dir==='/'?'/'+name:childPath(dir,name);
const titleOf=entry=>({folder:t('文件夹','Folder'),file:t('文件','File'),link:t('符号链接','Symbolic link'),special:t('设备或特殊文件','Device or special file')})[entry.kind]||t('不可访问','Unavailable');
const folderArt={
  home:['#498cea','#85bcff','M5 11l7-6 7 6v8h-5v-5h-4v5H5z'],
  data:['#0a988b','#47c6b2','M4 7c0-4 16-4 16 0s-16 4-16 0v10c0 4 16 4 16 0V7M4 12c0 4 16 4 16 0'],
  datasets:['#0a988b','#47c6b2','M4 7c0-4 16-4 16 0s-16 4-16 0v10c0 4 16 4 16 0V7M4 12c0 4 16 4 16 0'],
  usr:['#467fc9','#75ade4','M15 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5 19c0-8 14-8 14 0z'],
  root:['#6659ba','#a29ae9','M6 11h12v9H6z M8 11V8a4 4 0 0 1 8 0v3M12 14v2'],
  etc:['#586e8c','#98aeca','M4 7h6m4 0h6M4 16h9m4 0h3M10 5h4v4h-4zM13 14h4v4h-4z'],
  boot:['#277bb2','#68bbdc','M12 3v9m4-6a8 8 0 1 1-8 0'],
  opt:['#655ac2','#a391ed','M4 8l8-4 8 4v8l-8 4-8-4z M4 8l8 4 8-4m-8 4v8'],
  dev:['#386b8e','#6fa8ca','M6 6h12v12H6z M10 10h4v4h-4z M9 3v3m6-3v3m-6 12v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3'],
  proc:['#148e85','#63c6bf','M2 13h5l3-8 4 14 3-9 2 3h3'],
  var:['#447ba4','#88adcc','M5 5h14v14H5zM9 9h6m-6 4h6m-6 3h3'],
  mnt:['#447ba4','#88adcc','M4 13l3-8h10l3 8v5H4z M4 13h16M7 16h2'],
  projects:['#2e87bc','#71c0e0','M8 7l-5 5 5 5m8-10 5 5-5 5M14 4l-4 16'],
  notebooks:['#cd752a','#f9ad52','M6 4h13v16H6zM10 4v16M4 8h3m-3 4h3m-3 4h3'],
  runs:['#078a80','#54c3ab','M6 5l13 7-13 7z'],
  config:['#5276b9','#8cb5ef','M4 7h6m4 0h6M4 16h9m4 0h3M10 5h4v4h-4zM13 14h4v4h-4z'],
  results:['#6659ba','#b4a8f6','M4 19V5m0 14h16M9 15v-3m5 3V6m5 9V9'],
  models:['#6257b5','#a394ea','M4 8l8-4 8 4v8l-8 4-8-4z M4 8l8 4 8-4m-8 4v8']
};
function art({kind,name},dir){
 const link=kind==='link',shape=Object.hasOwn(folderArt,name)&&(dir==='/'||['projects','notebooks','runs','models','datasets','config','results','data'].includes(name))?folderArt[name]:null;
 const [base,face,glyph]=shape||['#df8e28','#fac051',''];
 const svg='<svg class="fs-art" viewBox="0 0 64 56" aria-hidden="true">';
 if(kind==='folder'||link){
   return svg+'<path fill="'+base+'" d="M4 13a5 5 0 0 1 5-5h16l6 6h23a5 5 0 0 1 5 5v25a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/>'+
     '<path fill="#fff" opacity=".9" d="M8 21v-3h46v6z"/><path fill="'+face+'" d="M4 20h54q4 0 3.5 4.5l-3 20Q58 49 53 49H9a5 5 0 0 1-5-5z"/>'+
     '<path fill="#fff" opacity=".2" d="M4 20h54q4 0 3.5 4.5l-.7 5L4 41z"/>'+
     (glyph?'<path transform="translate(20 22)" fill="none" stroke="#123553" opacity=".76" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.85" d="'+glyph+'"/>':'')+
     (link?'<rect x="1" y="32" width="20" height="19" rx="5" fill="white" stroke="#98adc3"/><path d="M5 47q1-9 11-9m-6-4 6 4-5 5" stroke="#2865b0" stroke-width="2" fill="none"/>':'')+'</svg>';
 }
 const ext=/\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1].toUpperCase();
 return svg+'<path d="M15 5h23l12 12v33H15z" fill="#eef5ff" stroke="#829bb6" stroke-width="1.6"/><path d="M38 5v13h12" stroke="#829bb6" fill="#b2cef2"/><rect x="10" y="25" width="41" height="19" fill="'+(ext==='PY'?'#2c7cb6':ext==='IPYNB'?'#b95c21':'#4c6988')+'" rx="4"/><text x="30.5" y="38.5" fill="white" font-size="11" font-family="Segoe UI,sans-serif" text-anchor="middle" font-weight="700">'+(ext||'···')+'</text></svg>';
}
const smallButton=(op,label,key=op,attrs='')=>'<button type="button" class="fs-icon" data-op="'+op+'" aria-label="'+label+'" title="'+label+'" '+attrs+'>'+icon(key)+'</button>';
const systemList=(path,signal,options={})=>api('/ops/directories',{query:{path,...options},signal});
function failure(e){
 if(![400,403,404,422].includes(e.status))throw e;
 return e.status===403?t('当前身份无权列出此目录。','Access to this directory is restricted.'):
   e.status===404?t('目录不存在或路径含有符号链接。','Directory missing or path contains a symbolic link.'):
   t('无法读取目录，请检查路径。','Cannot list directory. Check the path.');
}
function treeLinks(parent,result,here){
 if(result.error)return '<small>'+esc(result.error)+'</small>';
 return result.entries.filter(x=>x.kind==='folder').map(e=>{
   const path=join(parent,e.name),active=here===path;
   return '<div class="fs-branch"><div>'+smallButton('expand',t('展开或收起','Expand or collapse')+' '+esc(e.name),'chevron','aria-expanded="false" data-dir="'+esc(path)+'"')+
     '<a href="'+esc(systemURL(path))+'" title="'+esc(path)+'"'+(active?' aria-current="location"':'')+'>'+art(e,parent)+'<span>'+esc(e.name)+'</span></a></div><div class="fs-twigs" hidden></div></div>';
 }).join('')+(result.next?'<button class="fs-next" data-op="branches" data-dir="'+esc(parent)+'" data-after="'+esc(result.next)+'">'+t('更多目录','More folders')+'</button>':'');
}
const driveArt='<svg viewBox="0 0 40 34" aria-hidden="true" width="35" height="30"><path d="M3 21 9 6Q10 4 13 4H28Q31 4 32 7L37 21Z" fill="#76a8d4"/><rect x="3" y="18" width="34" height="13" rx="4" fill="#37668f"/><path d="M9 24.5h13" stroke="#d0eeff" stroke-width="2.4" stroke-linecap="round"/><circle r="2" cx="30" cy="24.5" fill="#8bffd1"/><path d="M13 12h14" stroke="#d4edff" stroke-width="2.2" stroke-linecap="round"/></svg>';
function drivesNav(roots,p){
 const drives=roots.filter(r=>r.drive);
 if(!drives.length)return '';
 return '<h3>'+t('我的数据盘','My drives')+'</h3>'+drives.map(d=>{
   const detail=t('整盘可用 ','Volume free ')+humanBytes(d.free);
   return '<a class="fs-drive" href="'+esc(browse(d.id))+'" title="'+esc(d.name+' · '+d.mount+' · '+detail)+'"'+(p?.id===d.id?' aria-current="true"':'')+'>'+driveArt+
     '<span><b>'+esc(d.name)+'</b><small>'+esc(detail)+'</small></span></a>';
 }).join('');
}
function driveSummary(d,dir){
 const used=d.total>0?Math.max(0,Math.min(100,d.used*100/d.total)):0;
 const path=d.runtime_path&&join(d.runtime_path,dir).replace(/\/$/,'');
 return '<section class="fs-capacity"><div class="fs-dial" aria-hidden="true" style="--angle:'+used*3.6+'deg">'+driveArt+'</div>'+
   '<div><strong>'+esc(d.name)+' <code>'+esc(d.mount)+'</code></strong><small>'+t('仅本人读写','Private read and write')+'</small></div>'+
   '<div><strong>'+humanBytes(d.free)+'</strong><small>'+t('整盘可用','Volume free')+'</small></div>'+
   '<div><strong>'+humanBytes(d.total)+'</strong><small>'+t('整盘容量','Volume size')+'</small></div>'+
   (path?'<button class="fs-runtime" type="button" data-op="copy-runtime" title="'+esc(path)+'"><span>'+t('复制 Jupyter 路径','Copy Jupyter path')+'</span><code>'+esc(path)+'</code>'+icon('copy')+'</button>':'')+
   '</section>';
}
function locations(roots,p,here,branch){
 const group=(personal,label)=>{
   const list=roots.filter(r=>!r.drive&&!!r.personal===personal);
   return list.length?'<h3>'+label+'</h3>'+list.map(r=>'<a href="'+esc(browse(r.id))+'" title="'+esc(r.display_path||r.path)+'" '+(p?.id===r.id?'aria-current="true"':'')+'>'+
   art({kind:'folder',name:r.personal?r.id.slice(9):'projects'},'')+'<span>'+esc(r.name)+'</span></a>').join(''):'';
 };
 const label=t('服务器根目录','Server root');
 return '<nav aria-label="'+t('文件位置','Locations')+'">'+(branch?
   '<div class="fs-host"><a href="'+systemURL()+'" '+(here==='/'?'aria-current="location"':'')+'>'+icon('server')+'<span>'+label+'</span><code>/</code></a>'+
   '<div class="fs-roots">'+treeLinks('/',branch,here)+'</div></div>':'')+
   drivesNav(roots,p)+group(false,t('我的项目','My projects'))+group(true,t('个人 Jupyter','Personal Jupyter'))+'</nav>';
}
function fullPath(p,dir){
 if(!p)return dir;
 const base=p.display_path||p.path;
 if(!dir)return base;
 return base.includes('\\')?base+'\\'+dir.replaceAll('/','\\'):join(base,dir);
}
function authorizedFolder(roots,path,includeRuntime=false){
 let best=null;
 for(const r of roots)for(const base of [r.display_path,r.path,includeRuntime&&r.runtime_path]){
   if(base&&(path===base||path.startsWith(base+'/'))&&(!best||base.length>best.base.length)){
     best={base,url:browse(r.id,path.slice(base.length+1))};
   }
 }
 return best?.url;
}
const fileSearch=()=>'<label class="catalog-search">'+icon('search')+'<input type="search" placeholder="'+t('搜索当前目录','Search this folder')+'" aria-label="'+t('搜索文件','Search files')+'"></label>';
function address(p,dir,enabled,system=false){
 const value=fullPath(p,dir),up=p?(dir?browse(p.id,parentPath(dir)):system&&!p.drive?systemURL(parentPath(value)||'/'):''):(dir!=='/'?systemURL(parentPath(dir)||'/'):'');
 const label=t('上一级','Up one level'),placeholder=t('输入绝对路径，按 Enter 打开目录','Enter an absolute path and press Enter');
 const parts=dir.split('/').filter(Boolean);
 const crumbs=parts.length?['',...parts].map((name,i)=>{
   const sub=parts.slice(0,i).join('/');
   return '<a href="'+esc(p?browse(p.id,sub):systemURL('/'+sub))+'"'+(i===parts.length?' aria-current="location"':'')+'>'+esc(i?name:p?p.name:t('根目录','Root'))+'</a>';
 }).join(icon('chevron')):'';
 return '<div class="file-crumbs">'+(up?'<a class="btn" href="'+esc(up)+'" aria-label="'+label+'" title="'+label+'">'+icon('up')+'</a>':'<button class="fs-icon" aria-label="'+label+'" disabled>'+icon('up')+'</button>')+
   '<form class="fs-address">'+icon('folderOpen')+'<input type="text" value="'+esc(value)+'" aria-label="'+t('服务器路径','Server path')+'" title="'+esc(value)+'" spellcheck="false" autocomplete="off" placeholder="'+placeholder+'" '+(enabled?'':'readonly')+'>'+
   (enabled?'<button class="fs-icon" type="submit" title="'+placeholder+'" aria-label="'+t('转到','Go')+'">'+icon('go')+'</button>':'')+'</form>'+
   smallButton('copy-dir',t('复制当前目录路径','Copy folder path'),'copy')+'</div>'+(crumbs?'<div class="fs-parts">'+crumbs+'</div>':'');
}
function bindLocation(panel,ctx){
 const {p,dir,roots}=ctx.files;
 const form=panel.querySelector('.fs-address'),field=form.querySelector('input');
 form.onsubmit=e=>{
   e.preventDefault();
   const raw=field.value;
   if(!raw.startsWith('/')||raw.split('/').includes('..')){toast(t('请输入从 / 开始的完整目录路径。','Enter a full directory path starting with /.'));return}
   const path='/'+raw.split('/').filter(s=>s&&s!=='.').join('/');
   const match=authorizedFolder(roots,path,true);
   if(match){field.value=fullPath(p,dir);location.hash=match;return}
   if(ctx.systemFiles){location.hash=systemURL(path);return}
   toast(t('只能打开已授权的目录。','Only authorized directories are available.'));
 };
 field.onfocus=()=>field.select();
 field.onkeydown=e=>{if(e.key==='Escape'){field.value=fullPath(p,dir);field.blur()}};
 async function expand(button){
   const more=button.dataset.op==='branches',path=button.dataset.dir,box=more?button.parentElement:button.parentElement.nextElementSibling;
   if(!more){
     const show=box.hidden;
     box.hidden=!show;button.setAttribute('aria-expanded',String(show));
     if(!show||box.childElementCount)return;
   }
   button.disabled=true;
   try{
     const data=await systemList(path,ctx.signal,{folders:true,after:button.dataset.after});
     const html=treeLinks(path,data,p?'':dir);
     if(more)button.remove();
     box.insertAdjacentHTML('beforeend',html||'<small>'+t('没有子目录','No folders')+'</small>');
   }catch(e){if(!ctx.signal.aborted)toast(e.message)}
   finally{button.disabled=false}
 }
 panel.querySelector('nav').onclick=e=>{
   const button=e.target.closest('[data-dir]');
   if(button){expand(button);return}
   const link=e.target.closest('.fs-branch a');
   if(link){
     const url=authorizedFolder(roots,link.title);
     if(url){e.preventDefault();location.hash=url}
   }
 };
 if(!p&&dir!=='/'){
   const first=[...panel.querySelectorAll('.fs-roots [data-dir]')].find(e=>e.dataset.dir==='/'+dir.split('/')[1]);
   if(first){
     first.parentElement.classList.add('fs-on-path');
     const box=first.closest('.fs-roots');box.scrollTop=Math.max(0,first.offsetTop-box.offsetTop-25);
     if(dir!==first.dataset.dir)expand(first);
     else if(!ctx.files.page.error&&!ctx.files.page.next){first.setAttribute('aria-expanded','true');const branch=first.parentElement.nextElementSibling;branch.hidden=false;branch.innerHTML=treeLinks(dir,ctx.files.page,dir)||'<small>'+t('没有子目录','No folders')+'</small>'}
   }
 }
}

export {art as fileArt,icon as fileIcon,copyPath};
function copyPath(panel,absolute,success=t('已复制服务器路径','Server path copied')){
     const fallback=()=>{
       const box=panel.querySelector('.file-location');
       if(!box){window.getSelection()?.removeAllRanges();const input=panel.querySelector('.fs-address input');input.focus();input.select();return}
       box.textContent=absolute;
       const selection=window.getSelection();selection.selectAllChildren(box);
       toast(t('路径已选中，按 Ctrl+C 复制。','Path selected. Press Ctrl+C to copy.'));
     };
     if(!navigator.clipboard?.writeText)fallback();
     else navigator.clipboard.writeText(absolute).then(()=>toast(success),fallback);
}
let systemLayout='icons';
function hostPage(roots,dir,branch){
 return '<section class="live-card file-browser fs-system">'+locations(roots,null,dir,branch)+
   '<div class="file-body">'+address(null,dir,true)+
   '<div class="file-commands"><label class="fs-hidden"><input type="checkbox" checked>'+t('显示隐藏项','Show hidden')+'</label>'+
   '<div class="fs-switch">'+smallButton('icons',t('图标','Icons'))+smallButton('details',t('详细信息','Details'))+'</div>'+fileSearch()+'</div>'+
   '<div class="fs-results"></div><footer class="file-status"><p class="file-count" role="status"></p>'+
   '<p class="file-location">'+icon('lock')+t('系统目录只读','Read-only host directories')+'</p></footer></div></section>';
}
function mountHost(panel,ctx){
 const {dir,page,roots}=ctx.files,query=panel.querySelector('[type=search]'),hidden=panel.querySelector('[type=checkbox]');
 const box=panel.querySelector('.fs-results'),count=panel.querySelector('.file-count'),note=panel.querySelector('.file-location');
 let data=page,entries=[],timer=null,sequence=0;
 const item=(e,i)=>{
   const path=join(dir,e.name),isDir=e.kind==='folder';
   const url=authorizedFolder(roots,path)||systemURL(path);
   const name='<span>'+esc(e.name)+'</span>',size=e.size==null?'—':humanBytes(e.size);
   const label=titleOf(e)+' · '+(e.mode||'—')+(e.mtime?' · '+localTime(e.mtime):'')+(e.size==null?'':' · '+size);
   const attrs=' class="fs-item" title="'+esc(path+' · '+label)+'"';
   const body=art(e,dir)+name;
   return '<div class="fs-node" data-idx="'+i+'">'+(isDir?'<a href="'+esc(url)+'"'+attrs+'>'+body+'</a>':'<button data-op="inspect"'+attrs+'>'+body+'</button>')+
   '<span>'+titleOf(e)+'</span><code>'+esc(e.mode||'—')+'</code><time>'+esc(e.mtime?localTime(e.mtime):'—')+'</time><span>'+esc(size)+'</span>'+
   smallButton('copy',t('复制路径','Copy path'))+'</div>';
 };
 function display(){
   for(const b of panel.querySelectorAll('.fs-switch button'))b.setAttribute('aria-pressed',String(b.dataset.op===systemLayout));
   const term=query.value.toLowerCase().trim();
   entries=data.entries.filter(e=>(hidden.checked||!e.name.startsWith('.'))&&e.name.toLowerCase().includes(term))
     .sort((a,b)=>Number(b.kind==='folder')-Number(a.kind==='folder')||a.name.localeCompare(b.name,undefined,{numeric:true}));
   count.textContent=data.error?'':entries.length+(data.next?'+':'')+' '+t('项',entries.length===1?'item':'items');
   note.innerHTML=icon('lock')+t('系统目录只读','Read-only host directories');
   box.dataset.layout=systemLayout;
   box.innerHTML=(entries.length?'<div class="fs-columns"><span>'+t('名称','Name')+'</span><span>'+t('类型','Type')+'</span><span>'+t('权限','Mode')+'</span><span>'+t('修改时间','Modified')+'</span><span>'+t('大小','Size')+'</span></div>'+entries.map(item).join(''):
     '<div class="fs-empty">'+icon(data.error?'lock':'search')+esc(data.error||(term?t('未找到匹配项','No matches'):t('此目录为空','This directory is empty')))+'</div>')+
     (data.next?'<button class="fs-next" data-op="next">'+t('显示更多','Show more')+'</button>':'');
 }
 async function request(more,id){
   try{
     const result=await systemList(dir,ctx.signal,{after:more?data.next:null,q:query.value.trim(),hidden:hidden.checked});
     if(ctx.signal.aborted||id!==sequence)return;
     data=more?{...result,entries:[...data.entries,...result.entries]}:result;
     display();
   }catch(e){if(!ctx.signal.aborted&&id===sequence)toast(e.message)}
 }
 function filter(){
   clearTimeout(timer);sequence++;
   if(page.next)timer=setTimeout(()=>request(false,sequence),210);
   else display();
 }
 ctx.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
 query.oninput=hidden.onchange=filter;
 panel.onclick=e=>{
   const button=e.target.closest('[data-op]'),op=button?.dataset.op;
   if(!op)return;
   if(op==='icons'||op==='details'){systemLayout=op;display();return}
   if(op==='next'){button.disabled=true;request(true,++sequence).finally(()=>button.disabled=false);return}
   const node=button.closest('[data-idx]'),file=entries[node?.dataset.idx];
   if(op==='copy-dir'||op==='copy')copyPath(panel,file?join(dir,file.name):dir);
   if(op==='inspect'&&file){
     box.querySelector('.fs-active')?.classList.remove('fs-active');node.classList.add('fs-active');
     note.textContent=file.name+' · '+titleOf(file)+(file.size==null?'':' · '+humanBytes(file.size))+' · '+(file.mode||'—')+(file.mtime?' · '+localTime(file.mtime):'');
   }
 };
 display();
}

export async function explorerRoots(ctx){
 const {user,projects,signal}=ctx;
 const roots=projects.filter(p=>p.owner===user.id).map(p=>({...p,explorer:true}));
 const inventory=await api('/file-drives',{signal}).catch(e=>{
   if(signal.aborted)throw e;
   if(e.status!==404)toast(t('暂时无法读取数据盘。','Drive information is currently unavailable.'));
   return {};
 });
 for(const drive of inventory.drives??[]){
   roots.push({...drive,personal:true,drive:true,explorer:true});
 }
 if(user.role==='owner'){
   const {personal,system_files}=await api('/ops/workspace',{signal}).catch(e=>{if(e.status!==404)throw e;return {}});
   ctx.systemFiles=system_files===true;
   for(const key of personal?.file_areas??[]){
     if(!Object.hasOwn(places,key))continue;
     roots.push({id:'personal:'+key,personal:true,explorer:true,name:t(...places[key]),display_path:childPath(personal.root,key)});
   }
 }
 return roots;
}
export function selectedRoot(roots,id){
 const root=id?roots.find(p=>p.id===id):roots[0];
 if(!root)throw Error(t('此位置不可用，请重新选择目录。','Location unavailable. Select another folder.'));
 return root;
}
export async function explorerView(ctx){
 const {route,signal}=ctx,roots=await explorerRoots(ctx);
 const heading=title(t('文件资源管理器','File explorer'),'',btn('refresh',t('刷新','Refresh')));
 let branch=null;
 if(ctx.systemFiles){
   const here=route.p.get('system')||'/';
   const load=path=>systemList(path,signal,path==='/'&&here!=='/'?{folders:true}:{}).catch(e=>({entries:[],error:failure(e)}));
   if(!route.p.get('id')){
     const [page,root]=await Promise.all([load(here),here==='/'?null:load('/')]);
     const dir=page.path||here;
     ctx.files={roots,page,dir,p:null};
     return heading+hostPage(roots,dir,root||page);
   }
   branch=await load('/');
 }
 if(!roots.length)return heading+'<div class="live-empty explorer-start">'+t('创建项目后即可管理项目文件。','Create a project to manage files.')+btn('project-new',t('创建项目','Create project'),'',true)+'</div>';
 const p=selectedRoot(roots,route.p.get('id')),dir=route.p.get('dir')||'',base=projectPath(p.id);
 const listing=await api(base+'/files',{query:{path:dir},signal}).catch(e=>{
   if(!dir||![400,403,404,422].includes(e.status))throw e;
   return {error:e.message,entries:[]};
 });
 const {entries}=listing;
 ctx.files={p,dir,base,entries,roots,error:listing.error};
 const row=(entry,index)=>{
   const {name,kind,mtime,size}=entry,folder=kind==='folder',next=childPath(dir,name);
   const href=folder?browse(p.id,next):open(p.id,{path:next});
   return '<tr data-entry="'+index+'"><td><a href="'+esc(href)+'">'+art(entry,dir)+'<span>'+esc(name)+'</span></a></td><td>'+esc(localTime(mtime))+'</td><td>'+(folder?t('文件夹','Folder'):humanBytes(size))+'</td><td><div role="group" aria-label="'+esc(name)+'">'+
     (folder?'':itemAction('download',t('下载','Download'),endpoint(base+'/download',{path:next})))+
     itemAction('copy',t('复制路径','Copy path'))+
     (entry.revision?itemAction('rename',t('重命名','Rename'))+itemAction('delete',t('删除','Delete')):'')+'</div></td></tr>';
 };
 return heading+'<section class="live-card file-browser">'+locations(roots,p,'',branch)+'<div class="file-body">'+
   (p.drive&&!listing.error?driveSummary(p,dir):'')+address(p,dir,fullPath(p,'').startsWith('/'),ctx.systemFiles)+
   (listing.error?'<div class="fs-empty" role="alert">'+esc(listing.error)+'</div>':'<div class="file-commands"><a class="btn primary" href="'+esc(open(p.id,{dir,new:'1'}))+'">'+icon('create')+t('新建文件','New file')+'</a><button class="btn" data-op="folder">'+icon('folder')+t('新建文件夹','New folder')+'</button>'+
   '<button class="btn" data-op="upload">'+icon('upload')+t('上传文件','Upload files')+'</button>'+fileSearch()+'</div>'+
   '<div class="file-scroll"><table><thead><tr><th aria-sort="ascending"><button data-sort="name">'+t('名称','Name')+' <span>↑</span></button></th><th><button data-sort="mtime">'+t('修改时间','Modified')+' <span></span></button></th><th><button data-sort="size">'+t('大小','Size')+' <span></span></button></th><th>'+t('操作','Actions')+'</th></tr></thead><tbody>'+
   entries.map(row).join('')+'</tbody></table><div data-file-empty hidden></div></div><footer class="file-status"><p class="file-count" role="status"></p>'+
   '<p class="file-location">'+(p.drive?t('各账号目录独立，剩余容量由全盘共享。','Folders are private. Free space is shared across the volume.'):p.personal?t('个人 Jupyter 数据目录，仅群主可见。','Personal Jupyter folder · owner only'):t('项目目录，与个人 Jupyter 分开存放。','Project files are separate from personal Jupyter.'))+'</p></footer>')+'</div></section>';
}

export function mountExplorer(shell,ctx){
 const panel=shell.querySelector('.file-browser');
 if(!panel)return;
 bindLocation(panel,ctx);
 if(!ctx.files.p)return mountHost(panel,ctx);
 if(ctx.files.error){
   panel.querySelector('[data-op="copy-dir"]').onclick=()=>copyPath(panel,fullPath(ctx.files.p,ctx.files.dir));
   return;
 }
 const {entries,base,dir,p}=ctx.files;
 const list=panel.querySelector('tbody'),rows=[...list.rows],query=panel.querySelector('input[type=search]');
 const refresh=()=>{if(!ctx.signal.aborted)return ctx.refresh()};
 function filter(){
   const q=query.value.toLowerCase().trim();
   let count=0;
   for(const row of rows){
     row.hidden=!entries[row.dataset.entry].name.toLowerCase().includes(q);
     if(!row.hidden)count++;
   }
   const tip=panel.querySelector('[data-file-empty]');
   tip.hidden=count>0;
   if(!count)tip.innerHTML=emptyFolder(q);
   panel.querySelector('.file-count').textContent=(q?count+' / ':'')+t(rows.length+' 项',rows.length+(rows.length===1?' item':' items'));
 }
 query.oninput=filter;filter();
 let key='name',order=1;
 panel.onclick=e=>{
   const sort=e.target.closest('[data-sort]');
   if(sort){
     order=key===sort.dataset.sort?-order:1;key=sort.dataset.sort;
     panel.querySelectorAll('th span').forEach(s=>s.textContent='');
     panel.querySelector('th[aria-sort]')?.removeAttribute('aria-sort');
     sort.closest('th').setAttribute('aria-sort',order===1?'ascending':'descending');
     sort.querySelector('span').textContent=order===1?'↑':'↓';
     rows.sort((x,y)=>{
       const a=entries[x.dataset.entry],b=entries[y.dataset.entry];
       if(a.kind!==b.kind)return a.kind==='folder'?-1:1;
       return order*(key==='name'?a.name.localeCompare(b.name,undefined,{numeric:true}):a[key]-b[key]);
     });
     for(const row of rows)list.append(row);
     return;
   }
   const op=e.target.closest('[data-op]')?.dataset.op;
   if(!op||op==='expand'||op==='branches')return;
   if(op==='clear-filter'){query.value='';filter();query.focus();return}
   if(op==='copy-runtime'&&p.runtime_path){copyPath(panel,dir?join(p.runtime_path,dir):p.runtime_path,t('已复制 Jupyter 路径','Jupyter path copied'));return}
   const entry=entries[e.target.closest('tr')?.dataset.entry];
   const path=entry?childPath(dir,entry.name):dir;
   if(op==='copy'||op==='copy-dir'){
     copyPath(panel,fullPath(p,path));
     return;
   }
   if(op==='upload'||op==='pick-files'){
     modal({name:t('上传文件','Upload files'),fields:field(t('选择本机文件','Choose local files'),'<input type="file" name="upload" multiple required>')+'<p role="status"></p>',
       submit:t('上传','Upload'),onSave:async f=>{
         const files=Array.from(f.elements.upload.files);
         let done=0;
         for(const file of files){
           f.querySelector('[role=status]').textContent=(done+1)+' / '+files.length+' · '+file.name;
           try{
             await api(base+'/upload',{method:'POST',query:{path:childPath(dir,file.name)},raw:file,signal:ctx.signal});
             done++;
           }catch(e){
             if(done)await refresh();
             f.elements.upload.value='';
             throw Error(t('已上传 '+done+' 个文件。','Uploaded '+done+' files. ')+file.name+' · '+e.message);
           }
         }
         await refresh();
       }});return;
   }
   if(op==='delete'){
     const folder=entry.kind==='folder';
     modal({name:folder?t('删除空文件夹','Delete empty folder'):t('删除文件','Delete file'),
       fields:'<p class="destructive-target">'+esc(path)+'</p><p>'+t('将从服务器永久删除，无法撤销。','This permanently removes the item from the server.')+'</p>',
       submit:t('确认删除','Delete'),onSave:async()=>{
         const params=folder?{path,revision:entry.revision}:{path,etag:entry.revision};
         await api(base+(folder?'/folders':'/file'),{method:'DELETE',query:params,signal:ctx.signal});await refresh();
       }});return;
   }
   modal({name:entry?t('重命名','Rename'):t('新建文件夹','New folder'),fields:field(t('名称','Name'),input('name',entry?.name??'','text','required maxlength="240"')),
     onSave:async f=>{
       const name=f.elements.name.value.trim();
       if(!name||/[\\/]/.test(name)||name==='.'||name==='..')throw Error(t('请输入一个有效的名称。','Enter a valid name.'));
       if(entry){
         if(name===entry.name)return;
         await api(base+'/entry',{method:'PATCH',query:{name,path,revision:entry.revision},signal:ctx.signal});
       }else await api(base+'/folders',{method:'POST',body:{path:childPath(dir,name)},signal:ctx.signal});
       await refresh();
     }});
 };
}
