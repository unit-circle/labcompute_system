import {api,endpoint,projectPath,t,esc,hashLink,btn,humanBytes,localTime} from './live-base.js';
import {pageIcon} from './live-navigation.js';
import {childPath,parentPath,kindName,preferenceLabel,cover} from './live-project.js';
import {fileArt,fileIcon,copyPath} from './live-explorer.js';

const tabs=()=>[
  ['files','projects',t('文件','Files')],['env','packages',t('环境与软件包','Environment & packages')],
  ['jobs','sessions',t('训练与日志','Jobs & logs')],['terminal','runtimes',t('项目终端','Terminal')],
  ['jupyter','notebook','JupyterLab'],['resources','ops',t('资源占用','Resource usage')]
];
const glyphs={
  eye:'M2 12q10-16 20 0-10 16-20 0z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  hide:'M6 6l12 12M6 18 18 6',
  panel:'M3 4h18v16H3z M14 4v16 M17 8h1m-1 4h1'
};
const mark=id=>'<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="'+glyphs[id]+'"/></svg>';
const hint=s=>' title="'+esc(s)+'" aria-label="'+esc(s)+'"';
export function projectFrame(p,tab,panel){
  const path=p.display_path??p.path;
  const facts=[['projects',kindName(p.kind)],['profile',p.owner],['code',p.runtime_python?'Python '+p.runtime_python:p.runtime_label],['resources',t('首选 ','Preferred ')+preferenceLabel(p)]];
  const actions=[['project-settings','settings',t('项目设置','Project settings')],['project-cover','gallery',t('更换封面','Change cover')]];
  return '<header class="project-mast">'+cover(p,true)+'<div class="mast-copy"><h1>'+esc(p.name)+'</h1>'+
    (path?'<button type="button" class="mast-path" data-copy-project'+hint(t('复制项目路径','Copy project path'))+'><span class="file-location">'+esc(path)+'</span>'+fileIcon('copy')+'</button>':'')+
    '<div class="mast-facts">'+facts.filter(([,s])=>s).map(([icon,s])=>'<span>'+pageIcon(icon)+esc(s)+'</span>').join('')+'</div></div>'+
    '<div class="mast-actions">'+actions.map(([k,i,s])=>'<button type="button" data-action="'+k+'"'+hint(s)+'>'+pageIcon(i)+'<span>'+s+'</span></button>').join('')+'</div></header>'+
    '<nav class="tabs project-tabs" aria-label="'+t('项目导航','Project navigation')+'">'+tabs().map(([id,icon,label])=>'<a href="'+esc(hashLink('project',{id:p.id,tab:id}))+'"'+(tab===id?' class="current" aria-current="page"':'')+'>'+pageIcon(icon)+label+'</a>').join('')+'</nav>'+
    '<section class="surface project-panel" data-project-tab="'+esc(tab)+'">'+panel+'</section>';
}

const previewable=f=>f.kind==='file'&&Number.isFinite(f.size)&&f.size<=256*1024&&/\.(py|js|ts|txt|md|toml|yaml|yml|json|sh|csv|log|ini|xml|html|css|c|cpp|h|rs|tex)$/i.test(f.name);
const editor=(id,path)=>hashLink('editor',{id,path});
const filesUrl=(id,dir)=>hashLink('project',{id,tab:'files',dir});

function fileRow(p,path,f){
  const next=childPath(path,f.name),folder=f.kind==='folder',url=folder?filesUrl(p.id,next):editor(p.id,next);
  const peek=previewable(f),stamp=localTime(f.mtime);
  return '<div class="proj-row" data-filename="'+esc(f.name)+'" data-modified="'+esc(stamp)+'" data-folder="'+Number(folder)+'">'+
    '<a class="proj-file" href="'+esc(url)+'" title="'+esc(f.name)+'">'+fileArt(f,path)+'<strong>'+esc(f.name)+'</strong></a>'+
    '<time title="'+esc(stamp)+'">'+stamp.slice(0,16)+'</time><span class="proj-size">'+(folder?t('文件夹','Folder'):humanBytes(f.size))+'</span>'+
    '<div class="proj-tools">'+(folder?'<a href="'+esc(url)+'"'+hint(t('打开文件夹','Open folder'))+'>'+fileIcon('chevron')+'</a>':
      (/\.py$/i.test(f.name)?btn('file-run',t('运行','Run'),next):'')+
      (peek?'<button type="button" data-preview-file aria-pressed="false"'+hint(t('预览 ','Preview ')+f.name)+'>'+mark('eye')+'</button>':'')+
      '<a download href="'+esc(endpoint(projectPath(p.id)+'/download',{path:next}))+'"'+hint(t('下载 ','Download ')+f.name)+'>'+fileIcon('download')+'</a>')+'</div></div>';
}
export async function filesView(p,path,signal){
  const {entries}=await api(projectPath(p.id)+'/files',{query:{path},signal});
  const parts=path.split('/').filter(Boolean),browse=dir=>esc(filesUrl(p.id,dir));
  const filter=t('筛选当前目录','Filter this folder'),all=t('文件资源管理器','File explorer');
  const canPeek=entries.some(previewable);
  return '<div class="project-files"><div class="proj-toolbar"><nav aria-label="'+t('当前目录','Current directory')+'">'+
    (path?'<a class="parent-folder" href="'+browse(parentPath(path))+'"'+hint(t('上级目录','Up one level'))+'>'+fileIcon('up')+'</a>':'')+
    '<a href="'+browse('')+'">'+fileIcon('folderOpen')+t('项目根目录','Project root')+'</a>'+
    parts.map((name,i)=>fileIcon('chevron')+'<a href="'+browse(parts.slice(0,i+1).join('/'))+'">'+esc(name)+'</a>').join('')+'</nav>'+
    '<div class="proj-actions">'+btn('file-upload',t('上传文件','Upload file'))+btn('folder-new',t('新建文件夹','New folder'))+btn('file-new',t('新建文件','New file'),'',true)+'</div></div>'+
    '<div class="proj-split"><div class="proj-list"><div class="proj-filter"><label>'+pageIcon('search')+'<input type="search" placeholder="'+filter+'" aria-label="'+filter+'"></label>'+
    '<a href="'+esc(hashLink('explorer',{id:p.id,dir:path}))+'"'+hint(all)+'>'+pageIcon('explorer')+'<span>'+t('管理文件','Manage files')+'</span></a>'+
    (canPeek?'<button type="button" data-toggle-preview aria-pressed="false"'+hint(t('切换预览窗格','Toggle preview pane'))+'>'+mark('panel')+'</button>':'')+'</div>'+
    '<div class="proj-fields"><button type="button" data-sort="filename">'+t('名称','Name')+'</button><button type="button" data-sort="modified">'+t('修改时间','Modified')+'</button><span>'+t('大小','Size')+'</span><span>'+t('操作','Actions')+'</span></div>'+
    '<div class="live-files">'+entries.map(f=>fileRow(p,path,f)).join('')+'</div><p class="proj-null"'+(entries.length?' hidden':'')+'>'+
    (entries.length?t('没有匹配的文件或目录。','No files or folders match.'):t('文件夹为空，可以新建文件或上传代码。','This folder is empty. Create or upload a file.'))+'</p>'+
    '<footer aria-live="polite"></footer></div><aside class="proj-preview" aria-label="'+t('文件预览','File preview')+'" hidden></aside></div></div>';
}

// A small, read-only text preview. Only tokenize escaped, bounded lines; never mount project HTML.
function previewLine(line,python){
  if(!python)return esc(line);
  const tokens=/(#.*)|("[^"]*"|'[^']*')|(\b(?:import|from|return|if|else|class|def|for|in|as|and|not|or|True|False|None|with|lambda|while)\b)|(\b\d+(?:\.\d+)?\b)|(\b\w+(?=\())/g;
  let html='',offset=0;
  for(const match of line.matchAll(tokens)){
    const k=match.slice(1).findIndex(Boolean);
    html+=esc(line.slice(offset,match.index))+'<span class="tok-'+k+'">'+esc(match[0])+'</span>';
    offset=match.index+match[0].length;
  }
  return html+esc(line.slice(offset));
}
function excerpt(content,name){
  const lines=content.replace(/\r\n?/g,'\n').split('\n',121);
  const clipped=lines.length>120||lines.some(l=>l.length>320);
  const code=lines.slice(0,120).map(line=>'<code>'+previewLine(line.slice(0,320),/\.py$/i.test(name))+(line.length>320?'…':'')+'</code>').join('');
  return '<pre tabindex="0" dir="ltr">'+code+'</pre>'+(clipped?'<small>'+t('仅显示部分内容，在编辑器中查看全文。','Partial preview. Open in editor for the full file.')+'</small>':'');
}

export function mountProject(shell,{project:p,route,signal}){
  const copy=shell.querySelector('[data-copy-project]');
  copy?.addEventListener('click',()=>copyPath(copy,p.display_path??p.path));
  const box=shell.querySelector('.project-files');
  if(!box)return;
  const dir=route.p.get('dir')||'',list=box.querySelector('.live-files'),rows=Array.from(list.children);
  const pane=box.querySelector('.proj-preview'),toggle=box.querySelector('[data-toggle-preview]');
  const search=box.querySelector('input[type=search]');
  let current=null,last=null,reading=null;
  function filter(){
    const query=search.value.trim().toLowerCase();
    let folders=0,files=0;
    for(const row of rows){
      row.hidden=!row.dataset.filename.toLowerCase().includes(query);
      if(!row.hidden){if(+row.dataset.folder)folders++;else files++}
    }
    if(current?.closest('.proj-row').hidden)hide();
    if(toggle)toggle.disabled=!list.querySelector('.proj-row:not([hidden]) [data-preview-file]');
    box.querySelector('.proj-null').hidden=!!(files+folders);
    box.querySelector('footer').textContent=t(folders+' 个文件夹 · '+files+' 个文件',folders+' folders · '+files+' files');
  }
  search.addEventListener('input',filter);
  filter();
  function hide(){
    reading?.abort();
    current?.setAttribute('aria-pressed','false');
    current=null;pane.hidden=true;pane.replaceChildren();
    toggle?.setAttribute('aria-pressed','false');
  }
  signal.addEventListener('abort',()=>reading?.abort(),{once:true});
  async function preview(button,focus=false){
    hide();
    if(!button||button.closest('.proj-row').hidden)return;
    last=current=button;
    const name=button.closest('.proj-row').dataset.filename,path=childPath(dir,name);
    const request=reading=new AbortController();
    pane.hidden=false;toggle.setAttribute('aria-pressed','true');button.setAttribute('aria-pressed','true');
    pane.innerHTML='<header>'+fileArt({kind:'file',name},dir)+'<strong title="'+esc(name)+'">'+esc(name)+'</strong>'+
      '<a href="'+esc(editor(p.id,path))+'">'+pageIcon('code')+t('打开编辑器','Open editor')+'</a>'+
      '<button type="button" data-dismiss-preview'+hint(t('关闭预览','Close preview'))+'>'+mark('hide')+'</button></header>'+
      '<div class="proj-source" aria-live="polite">'+t('读取中…','Loading…')+'</div>';
    if(focus&&pane.getBoundingClientRect().top>innerHeight-120)pane.scrollIntoView({block:'start'});
    const source=pane.querySelector('.proj-source');
    try{
      const result=await api(projectPath(p.id)+'/file',{query:{path,preview:true},signal:request.signal});
      if(request.signal.aborted)return;
      if(typeof result.content==='string'&&(!result.mode||result.mode==='text')){
        if(result.content)source.innerHTML=excerpt(result.content,name);
        else source.textContent=t('这是一个空文件。','This file is empty.');
      }else source.textContent=t('请打开编辑器查看此文件。','Open the editor to view this file.');
    }catch(e){if(!request.signal.aborted)source.textContent=e.message}
  }
  const primary=rows.find(row=>/^main\.py$/i.test(row.dataset.filename)&&row.querySelector('[data-preview-file]'))??
    rows.find(row=>/^readme\.md$/i.test(row.dataset.filename)&&row.querySelector('[data-preview-file]'));
  const preferred=primary?.querySelector('[data-preview-file]');
  if(preferred&&box.clientWidth>=940)void preview(preferred);
  box.addEventListener('click',e=>{
    const button=e.target.closest('button');
    if(!button)return;
    if(button===toggle){
      if(pane.hidden){
        const visible=[last,preferred].find(b=>b&&!b.closest('.proj-row').hidden);
        void preview(visible??list.querySelector('.proj-row:not([hidden]) [data-preview-file]'),true);
      }
      else hide();
    }else if(button.hasAttribute('data-dismiss-preview')){hide();toggle.focus()}
    else if(button.hasAttribute('data-preview-file')){
      if(button===current)hide();else void preview(button,true);
    }else if(button.dataset.sort){
      const key=button.dataset.sort,dir=button.dataset.direction==='asc'?-1:1;
      box.querySelectorAll('[data-sort]').forEach(b=>delete b.dataset.direction);
      button.dataset.direction=dir>0?'asc':'desc';
      rows.sort((a,b)=>b.dataset.folder-a.dataset.folder||dir*a.dataset[key].localeCompare(b.dataset[key],undefined,{numeric:true}));
      list.replaceChildren(...rows);
    }
  });
}
