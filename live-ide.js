import {prefs} from './appearance.js';
import {api,endpoint,projectPath,t,esc,toast,modal,field,input} from './live-base.js';
import {preferenceLabel,projectAction} from './live-project.js';
import {assetsAction} from './live-assets.js';
import {computeAction,ensureProjectSession} from './live-compute.js';
import {attachIntelligence} from './live-ide-intelligence.js';
import {attachInlineAI} from './live-ide-ai.js';

let workspace,enginePromise;
export const enabled=()=>navigator.userAgent.includes('LabComputeDesktop')||new URLSearchParams(location.search).get('ide')==='1';
export const contains=d=>!!workspace?.files.includes(d);
export const hasUnsaved=check=>!!workspace?.files.some(check);
const by=(root,key)=>root.querySelector('[data-ide="'+key+'"]');
const symbols={
  back:'M20 12H4m7-7-7 7 7 7',runtime:'m4 6 6 6-6 6m9 0h7',device:'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  save:'M4 3h12l5 5v13H3V3h1m3 0v6h9V3M7 21v-8h10v8',run:'M6 4v16l13-8z',
  new:'M13 3H5v18h14V9l-6-6v6h6M9 15h6m-3-3v6',refresh:'M20 10a8 8 0 1 0-.8 6M20 4v6h-6',
  file:'M14 3H5v18h14V8l-5-5v5h5',code:'m8 7-5 5 5 5m8-10 5 5-5 5m-2-13-4 16',
  folder:'M3 5h7l2 3h9v12H3z',open:'M3 18V5h7l2 3h8v3M2 19l3-8h17l-3 8z',
  caret:'m9 6 6 6-6 6',close:'m6 6 12 12M6 18 18 6',tree:'M3 4h18v16H3zM9 4v16',
  find:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zm-2 5 6 6',wrap:'M3 6h18M3 11h14a4 4 0 0 1 0 8h-4m3-3-3 3 3 3M3 16h5',
  terminal:'M2 4h20v16H2zM6 9l3 3-3 3m6 0h5',logs:'M4 4h16v16H4zM8 9h8m-8 6h6',
  ai:'m10 4 2.3 6.7L19 13l-6.7 2.3L10 22l-2.3-6.7L1 13l6.7-2.3zM19 2v6m-3-3h6',
  download:'M12 3v12l-5-5m5 5 5-5M4 15v5h16v-5',trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  copy:'M9 9h11v12H9zM5 15H3V3h11v2',shrink:'M5 12h14',grow:'M5 12h14M12 5v14',
  undo:'M4 11h10a6 6 0 0 1 6 6v1M9 6l-5 5 5 5',redo:'M20 11H10a6 6 0 0 0-6 6v1M15 6l5 5-5 5',
  collapse:'m7 3 5 5 5-5M7 21l5-5 5 5',keys:'M2 5h20v14H2zM6 9h.5m3.5 0h.5m3.5 0h.5m3.5 0h.5M7 15h10'
};
const icon=key=>'<svg class="ide-icon" width="16" height="16" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="'+symbols[key]+'"/></svg>';
function button(key,title,symbol=key,label='',extra=''){
  return '<button type="button" data-ide="'+key+'" title="'+esc(title)+'" aria-label="'+esc(title)+'" '+extra+'>'+
    (symbol?icon(symbol):'')+(label?'<span>'+esc(label)+'</span>':'')+'</button>';
}
function fileIcon(name){
  const kind=lang(name);
  if(kind==='python')return '<span class="ide-py" aria-hidden="true">Py</span>';
  return icon(kind==='plaintext'?'file':'code');
}
function loadEngine(){
  if(!enginePromise){
    if(!document.getElementById('ide-engine-style')){
      const link=document.createElement('link');link.id='ide-engine-style';link.rel='stylesheet';link.href='/ide-assets/editor.css';document.head.append(link);
    }
    enginePromise=import('/ide-assets/editor.js').then(M=>{
      for(const dark of [true,false]){
        const color=(night,day)=>dark?night:day;
        M.editor.defineTheme(dark?'studio-dark':'studio-light',{base:dark?'vs-dark':'vs',inherit:true,colors:{
          'editor.background':color('#10171C','#FFFFFF'),'editor.foreground':color('#DFE9EF','#1B2B3B'),
          'editor.lineHighlightBackground':color('#19262E','#EFF6F8'),'editor.lineHighlightBorder':'#00000000',
          'editor.selectionBackground':color('#245749','#BEE6D8'),'editorCursor.foreground':color('#83E4BB','#09694E'),
          'editorLineNumber.foreground':color('#8199A8','#677D8C'),'editorLineNumber.activeForeground':color('#AAEFD7','#066049'),
          'editorIndentGuide.background1':color('#293943','#E4ECF0'),'editorIndentGuide.activeBackground1':color('#567781','#97B7AF'),
          'editorWidget.background':color('#182228','#F7FAFC'),'editorWidget.border':color('#3D525E','#CFDBE2'),
          'editorGhostText.foreground':color('#93AAA6','#66817C')
        },rules:[
          {token:'comment',foreground:color('90ACA1','536F64'),fontStyle:'italic'},
          {token:'keyword',foreground:color('DFB4FA','81399A')},{token:'string',foreground:color('A8E5B9','196539')},
          {token:'number',foreground:color('F4C585','92521C')},{token:'predefined',foreground:color('90CBFD','1566A2')},
          {token:'identifier',foreground:color('DCE6EE','203444')},{token:'type.identifier',foreground:color('7DE0D7','176A72')}
        ]});
      }
      return M;
    }).catch(error=>{enginePromise=null;throw error});
  }
  return enginePromise;
}
function disposePane(s){
  s.paneRequest?.abort();
  if(s.editor){
    const file=s.active;
    if(file)s.views.set(file,s.editor.saveViewState());
    s.editor.dispose();s.editor=null;
  }
}
export function closeWorkspace(){
  const s=workspace;if(!s)return;
  workspace=null;s.openRequest?.abort();s.treeOwner.abort();disposePane(s);
  s.intelligence?.dispose();s.ai?.dispose();
  for(const model of s.models.values())model.dispose();
}
export function saved(d){
  const s=workspace;if(s?.active!==d)return;
  s.tree.delete(d.dir);
  if(d.path!==s.shownPath)s.hooks.activate(d);
  else {updateLabels(d,s.hooks.modified);void loadFolder(s,d.dir)}
}
function createWorkspace(project){
  const compact=matchMedia('(max-width: 620px)');
  const s={project,files:[],models:new Map(),views:new Map(),tree:new Map(),expanded:new Set(['']),
    foldersLoading:new Set(),treeErrors:new Map(),treeOwner:new AbortController(),showFiles:!compact.matches,
    width:Math.max(160,Math.min(450,Number(localStorage.getItem('lab.ide.fileWidth'))||235)),
    font:Math.max(12,Math.min(32,Number(localStorage.getItem('lab.ide.font'))||16)),
    wrap:localStorage.getItem('lab.ide.wrap')==='on',treeQuery:'',output:false,selectedJob:'',logSeq:0,level:'',levelDetail:''};
  compact.addEventListener('change',e=>{
    if(e.matches)s.wideTree=s.showFiles;
    setTree(s,!e.matches&&s.wideTree!==false);
  },{signal:s.treeOwner.signal});
  return s;
}
function samePane(s,page){return workspace===s&&s.page===page&&page.isConnected}
function makeUri(s,path){return s.engine.Uri.from({scheme:'labcompute',authority:s.project.id,path:'/'+path})}
function lang(name){
  const ext=name.split('.').at(-1)?.toLowerCase();
  return ({py:'python',pyw:'python',pyi:'python',js:'javascript',mjs:'javascript',ts:'typescript',
    cpp:'cpp',h:'cpp',cu:'cpp',sh:'shell',bash:'shell',md:'markdown',yml:'yaml',yaml:'yaml'})[ext]??'plaintext';
}
export function updateLabels(d,modified){
  const s=workspace;if(!s?.page?.isConnected)return;
  const tab=s.files.indexOf(d),label=s.page.querySelector('[data-file-tab="'+tab+'"]');
  if(label){
    const text=(modified(d)?'● ':'')+(d.name||t('未命名','Untitled'));
    if(label.lastElementChild?.textContent!==text)label.innerHTML=fileIcon(d.name)+'<span>'+esc(text)+'</span>';
    label.title=d.path||d.name;
  }
  if(s.active===d){
    const run=by(s.page,'run');
    const status=s.page.querySelector('[data-editor-status]');
    if(d.preview)status.textContent=t('只读预览','Read only');
    if(run){
      const python=/\.py$/i.test(d.name);
      run.disabled=!python||d.busy||!!d.conflict||s.running||s.launching;
      const text=s.running?t('运行中','Running'):s.launching?t('准备中…','Starting…'):modified(d)||!d.path?t('保存并运行','Save & run'):t('运行','Run');
      run.querySelector('span').textContent=text;
      run.title=d.conflict?t('请先解决保存冲突','Resolve the save conflict first'):python?text+' · Ctrl+F5':t('运行仅支持 .py 文件','Run requires a .py file');
      run.setAttribute('aria-label',run.title);
    }
  }
}
function renderTabs(s){
  const strip=by(s.page,'tabs');
  strip.innerHTML=s.files.map((d,i)=>'<div class="ide-tab '+(d===s.active?'selected':'')+'">'+
    '<button type="button" role="tab" aria-selected="'+(d===s.active)+'" data-file-tab="'+i+'"></button>'+
    '<button class="ide-tab-close" type="button" data-close-tab="'+i+'" aria-label="'+esc(t('关闭 ','Close ')+(d.name||t('新文件','new file')))+'">×</button></div>').join('');
  for(const file of s.files)updateLabels(file,s.hooks.modified);
  strip.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
}
async function openPath(s,path,position,isNew=false){
  if(workspace!==s||s.active?.busy)return;
  s.openRequest?.abort();s.openRequest=new AbortController();
  const signal=s.openRequest.signal;
  let target=!isNew&&s.files.find(file=>file.path===path);
  try{
    if(!target){
      const parent=isNew?path:path.split('/').slice(0,-1).join('/');
      target=await s.hooks.readDraft(s.project,isNew?'':path,isNew,parent,signal);
      if(signal.aborted||s!==workspace)return;
      s.files.push(target);
    }
    s.jump=position;
    s.hooks.activate(target);
  }catch(error){if(!signal.aborted&&s===workspace)toast(error.message)}
}
async function loadFolder(s,folder){
  if(s.foldersLoading.has(folder)||s!==workspace)return;
  s.foldersLoading.add(folder);s.treeErrors.delete(folder);
  try{
    const response=await api(projectPath(s.project.id)+'/files',{query:{path:folder},signal:s.treeOwner.signal});
    s.tree.set(folder,response.entries??[]);
  }catch(e){if(!s.treeOwner.signal.aborted)s.treeErrors.set(folder,e.message)}
  finally{s.foldersLoading.delete(folder);if(workspace===s&&s.page?.isConnected)renderTree(s)}
}
function renderTree(s){
  const tree=by(s.page,'tree');if(!tree)return;
  const term=s.treeQuery.trim().toLowerCase();
  function branch(folder,depth){
    const listing=s.tree.get(folder);
    if(!listing)return '<p class="ide-tree-message">'+esc(s.treeErrors.get(folder)??t('加载中…','Loading…'))+'</p>';
    return listing.map(entry=>{
      const path=folder?folder+'/'+entry.name:entry.name,dir=entry.kind==='folder',open=s.expanded.has(path);
      const children=dir&&open?branch(path,depth+1):'';
      if(term&&!path.toLowerCase().includes(term)&&!children)return '';
      const active=path===s.active.path;
      const sig=dir?icon('caret')+icon(open?'open':'folder'):fileIcon(entry.name);
      return '<button type="button" class="ide-tree-row '+(active?'selected':'')+'" title="'+esc(path)+'" data-file-path="'+esc(path)+
        '" data-folder="'+dir+'" '+(dir?'aria-expanded="'+open+'"':active?'aria-current="true"':'')+' style="--depth:'+depth+'">'+sig+
        '<span>'+esc(entry.name)+'</span></button>'+children;
    }).join('');
  }
  tree.innerHTML=branch('',0)||'<p class="ide-tree-message">'+(term?t('已展开的目录中没有匹配项。','No matches in expanded folders.'):t('此项目暂无文件。','No files in this project.'))+'</p>';
  if(s.revealFile&&tree.querySelector('[aria-current]')){
    tree.querySelector('[aria-current]').scrollIntoView({block:'nearest'});s.revealFile=false;
  }
}
function setTree(s,show){
  s.showFiles=show;s.page.classList.toggle('ide-tree-hidden',!show);
  by(s.page,'toggle-tree').setAttribute('aria-expanded',String(show));
  if(show)by(s.page,'tree').querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
}
function resizeTree(s,width){
  s.width=Math.max(150,Math.min(Math.floor(s.page.clientWidth*.48),width));
  s.page.style.setProperty('--tree-width',s.width+'px');localStorage.setItem('lab.ide.fileWidth',String(s.width));
  by(s.page,'splitter').setAttribute('aria-valuenow',String(s.width));
}
function updateFont(s,step){
  s.font=step===0?16:Math.max(12,Math.min(32,s.font+step));
  s.editor?.updateOptions({fontSize:s.font});s.page.style.setProperty('--code-font',s.font+'px');localStorage.setItem('lab.ide.font',s.font);
  by(s.page,'font').textContent=s.font+' px';
}
async function loadLog(s,page,job,selection){
  const text=by(page,'logtext');if(!text)return;
  const seq=++s.logSeq;
  if(!job){text.textContent='';return}
  text.textContent=t('正在读取日志…','Reading log…');
  try{
    const result=await api(projectPath(s.project.id)+'/jobs/'+encodeURIComponent(job)+'/logs',{signal:s.paneRequest.signal});
    if(samePane(s,page)&&s.logSeq===seq&&selection.value===job)text.textContent=result.text||t('暂无输出。','No output yet.');
  }catch(e){if(samePane(s,page)&&s.logSeq===seq)text.textContent=e.message}
}
function outputMode(s,run){
  s.runView=run;s.output=true;
  const page=s.page;
  by(page,'output').hidden=false;
  by(page,'logs').setAttribute('aria-expanded','true');
  by(page,'last-run').hidden=s.directOutput===undefined;
  by(page,'last-run').setAttribute('aria-pressed',String(run));
  by(page,'history').setAttribute('aria-pressed',String(!run));
  by(page,'refresh-log').hidden=run;
}
function hideOutput(s){
  s.output=false;by(s.page,'output').hidden=true;by(s.page,'logs').setAttribute('aria-expanded','false');
  s.editor?.focus();
}
function paintRun(s){
  if(!s.page?.isConnected||!s.output||!s.runView)return;
  outputMode(s,true);by(s.page,'job').hidden=true;
  const log=by(s.page,'logtext'),atEnd=log.scrollHeight-log.clientHeight-log.scrollTop<16;
  const result=s.directOutput;
  log.textContent=typeof result==='string'?result:[
    result.python+' · /workspace/'+s.runPath,result.truncated?t('仅显示最后 64 KiB 输出','Showing last 64 KiB'):'',
    result.output,result.exit_code==null?t('运行中…','Running…'):t('退出码 ','Exit code ')+result.exit_code
  ].filter(Boolean).join('\n');
  if(atEnd)log.scrollTop=log.scrollHeight;
}
async function runFile(s,d){
  if(s.running)return;
  const path=d.path;
  s.running=true;s.output=true;s.runView=true;s.listSeq=(s.listSeq??0)+1;s.logSeq++;
  s.runPath=path;s.directOutput=t('正在准备项目解释器…','Starting project interpreter…');paintRun(s);s.hooks.update();
  try{
    const signal=s.treeOwner.signal, url=projectPath(s.project.id)+'/run/'+crypto.randomUUID();
    await ensureProjectSession(s.project,signal);
    if(s.active!==d||path!==d.path||s.hooks.modified(d)||d.conflict)throw Error(t('文件已变更，请重新运行。','The file changed. Run it again.'));
    let result=await api(url,{method:'POST',body:{path},signal});
    for(;;){
      s.directOutput=result;paintRun(s);
      if(result.exit_code!=null)break;
      await new Promise(resolve=>setTimeout(resolve,500));result=await api(url,{signal});
    }
  }catch(error){s.directOutput=error.message;paintRun(s)}
  finally{s.running=false;if(workspace===s)s.hooks.update()}
}
async function showOutput(s){
  s.logSeq++;outputMode(s,false);
  const page=s.page;
  const picker=by(page,'job'),text=by(page,'logtext'),seq=s.listSeq=(s.listSeq??0)+1;
  picker.hidden=true;text.textContent=t('正在读取任务…','Loading jobs…');
  try{
    const {jobs=[],errors=[]}=await api(projectPath(s.project.id)+'/jobs',{signal:s.paneRequest.signal});
    if(!samePane(s,page)||s.listSeq!==seq)return;
    picker.replaceChildren(...jobs.map(j=>new Option((j.script??j.id)+' · '+j.state,j.id)));
    if(jobs.some(j=>j.id===s.selectedJob))picker.value=s.selectedJob;
    picker.hidden=!jobs.length;
    if(!jobs.length){text.textContent=errors.map(e=>e.detail??e.message??String(e)).join('\n')||t('这个项目暂无任务。','No jobs in this project.');return}
    s.selectedJob=picker.value;await loadLog(s,page,picker.value,picker);
  }catch(e){if(samePane(s,page)&&s.listSeq===seq)text.textContent=e.message}
}
function closeTab(s,index){
  const f=s.files[index];if(!f||f.busy)return;
  if(s.hooks.modified(f)&&!confirm(t('放弃这个文件未保存的修改？','Discard the unsaved edits in this file?')))return;
  if(s.files.length===1){
    const quit=s.hooks.quit;closeWorkspace();quit();return;
  }
  s.files.splice(index,1);
  const model=s.models.get(f);
  if(f===s.active){disposePane(s);s.hooks.activate(s.files[Math.min(index,s.files.length-1)])}
  else renderTabs(s);
  model?.dispose();s.models.delete(f);s.views.delete(f);
}
async function changeEnvironment(s,action){
  const signal=s.paneRequest.signal,identity=await api('/auth/me',{signal});
  if(signal.aborted)return;
  const ctx={project:s.project,projects:[s.project],user:identity.user,signal,
    route:{p:new URLSearchParams()},detectedGpuPreferences:identity.capabilities?.detected_gpu_preferences===true,
    refresh:async()=>{
      const project=await api(projectPath(s.project.id),{signal});
      if(signal.aborted)return;
      s.project=project;for(const file of s.files)file.project=project;
      s.hooks.activate(s.active);
    }};
  if(action==='runtime')await assetsAction('pkg-runtime',s.project.id,ctx);
  else await projectAction('project-settings',ctx);
}
export function discardDeleted(file){
  const s=workspace;
  if(!s?.files.includes(file)||s.files.length===1)return false;
  const index=s.files.indexOf(file),model=s.models.get(file);
  disposePane(s);s.files.splice(index,1);s.models.delete(file);s.views.delete(file);model?.dispose();
  s.tree.delete(file.dir);s.hooks.activate(s.files[Math.min(index,s.files.length-1)]);
  return true;
}
export async function runActiveFile(){
  const s=workspace,d=s?.active;
  if(!d||d.busy||d.preview||d.conflict||s.running||s.launching||!d.name.toLowerCase().endsWith('.py'))return;
  const ready=()=>workspace===s&&s.active===d&&d.path&&!s.hooks.modified(d)&&!d.conflict;
  s.launching=true;s.hooks.update();
  try{
    if(s.hooks.modified(d)||!d.path)await s.hooks.save();
    if(!ready())return;
    if(!s.project.runtime_user){await runFile(s,d);return}
    const session=await api(projectPath(s.project.id)+'/jupyter',{signal:s.paneRequest.signal});
    if(!ready())return;
    if(session.transport==='ssh'&&session.available)await runFile(s,d);
    else await computeAction('job-new',d.path,{project:s.project,route:{p:new URLSearchParams({tab:'jobs'})},refresh:()=>showOutput(s)});
  }catch(err){if(workspace===s&&err.name!=='AbortError')toast(err.message)}
  finally{s.launching=false;if(workspace===s)s.hooks.update()}
}
function showLastRun(s){
  s.listSeq=(s.listSeq??0)+1;s.logSeq++;s.output=true;s.runView=true;paintRun(s);
}
function toggleOutput(s){
  if(s.output)hideOutput(s);
  else if(s.runView&&s.directOutput!==undefined)showLastRun(s);
  else void showOutput(s);
}
function toggleWrap(s){
  s.wrap=!s.wrap;const mode=s.wrap?'on':'off';
  localStorage.setItem('lab.ide.wrap',mode);
  by(s.page,'wrap')?.setAttribute('aria-pressed',String(s.wrap));
  s.editor?.updateOptions({wordWrap:mode});s.editor?.focus();
}
export function chooseLine(current,max,jump){
  modal({name:t('跳转到行','Go to line'),submit:t('跳转','Go'),
    fields:field(t('行号','Line number')+' (1–'+max+')',input('line',current,'number','required min="1" max="'+max+'"')),
    init:(_,f)=>f.elements.line.select(),onSave:f=>{const line=f.elements.line.valueAsNumber;requestAnimationFrame(()=>jump(line))}});
}
function jumpToLine(s){
  const editor=s.editor;if(!editor)return;
  chooseLine(editor.getPosition().lineNumber,editor.getModel().getLineCount(),lineNumber=>{
    if(s.editor!==editor)return;
    const pos={lineNumber,column:1};
    editor.setPosition(pos);editor.revealPositionInCenter(pos);editor.focus();
  });
}
function shortcutHelp(){
  const rows=[['Ctrl S',t('保存','Save')],['Ctrl F5',t('运行 Python 文件','Run Python file')],['Ctrl F',t('查找','Find')],
    ['Ctrl H',t('替换','Replace')],['Ctrl G',t('跳转到行','Go to line')],['Ctrl /',t('切换注释','Toggle comment')],
    ['F12',t('转到定义','Go to definition')],['Alt Z',t('自动换行','Word wrap')],
    ['Ctrl B',t('切换文件树','Toggle explorer')],['Ctrl J',t('切换输出面板','Toggle output')],
    ['Ctrl PgUp / PgDn',t('切换标签','Switch tab')]];
  if(workspace?.ai)rows.push([t('Alt + 反斜杠键','Alt + Backslash'),t('请求 AI 补全','Request AI completion')]);
  modal({name:t('编辑器快捷键','Editor shortcuts'),fields:'<dl class="ide-help">'+rows.map(([key,label])=>
    '<dt>'+label+'</dt><dd><kbd>'+key+'</kbd></dd>').join('')+'</dl>'});
}
async function openTerminal(s,page){
  if(!window.chrome?.webview)return toast(t('请从 SSH 桌面工作台打开项目终端。','Open the project terminal in the SSH desktop workspace.'));
  const control=by(page,'terminal');
  control.disabled=true;
  try{
    const state=await api(projectPath(s.project.id)+'/jupyter',{signal:s.paneRequest.signal});
    if(!samePane(s,page))return;
    if(!state.available||state.transport!=='ssh')throw Error(t('当前服务器未启用隔离终端。','The project terminal is unavailable on this server.'));
    const open=()=>computeAction('jupyter-terminal','',{project:s.project});
    if(state.state==='RUNNING')await open();
    else modal({name:t('打开项目终端','Open project terminal'),submit:t('继续','Continue'),
      fields:'<p>'+t('终端和 Jupyter 共用项目会话。新会话申请 1 核 CPU，内存自动分配。','The terminal shares the project’s Jupyter session. A new session uses one CPU and automatic memory allocation.')+'</p>',onSave:open});
  }catch(error){if(samePane(s,page))toast(error.message)}
  finally{control.disabled=false}
}
function events(s,page,d){
  page.addEventListener('keydown',e=>{
    if(e.isComposing||e.defaultPrevented)return;
    const ctrl=e.ctrlKey||e.metaKey,key=e.key.toLowerCase();
    if(key==='escape'&&e.target===by(page,'filter')){e.target.value='';s.treeQuery='';renderTree(s);s.editor?.focus();return}
    if(!ctrl&&!(e.altKey&&key==='z'))return;
    if(ctrl&&key==='b')setTree(s,!s.showFiles);
    else if(ctrl&&key==='j')toggleOutput(s);
    else if(ctrl&&key==='f5'){if(!e.repeat)void runActiveFile()}
    else if(ctrl&&key==='g'&&s.editor)jumpToLine(s);
    else if(e.altKey&&key==='z'&&s.editor)toggleWrap(s);
    else if(ctrl&&['pageup','pagedown'].includes(key)){
      if(!d.busy&&s.files.length>1)s.hooks.activate(s.files[(s.files.indexOf(d)+(key==='pageup'?-1:1)+s.files.length)%s.files.length]);
    }else return;
    e.preventDefault();e.stopPropagation();
  },true);
  by(page,'filter').addEventListener('input',e=>{s.treeQuery=e.target.value;renderTree(s)});
  page.addEventListener('click',async e=>{
    const b=e.target.closest('button');if(!b)return;
    if(Object.hasOwn(b.dataset,'fileTab')){if(!d.busy)s.hooks.activate(s.files[Number(b.dataset.fileTab)]);return}
    if(Object.hasOwn(b.dataset,'closeTab')){closeTab(s,Number(b.dataset.closeTab));return}
    if(b.dataset.filePath){
      const path=b.dataset.filePath;
      if(b.dataset.folder==='true'){
        if(s.expanded.has(path))s.expanded.delete(path);
        else{s.expanded.add(path);if(!s.tree.has(path))void loadFolder(s,path)}
        renderTree(s);
      }else{
        if(innerWidth<=620)s.showFiles=false;
        await openPath(s,path);
      }
      return;
    }
    const action=b.dataset.ide;
    if(action==='toggle-tree')setTree(s,!s.showFiles);
    if(action==='new'){if(innerWidth<=620)s.showFiles=false;await openPath(s,d.dir,null,true)}
    if(action==='reload-tree'){for(const folder of s.expanded)void loadFolder(s,folder)}
    if(action==='collapse'){s.expanded=new Set(['']);renderTree(s)}
    if(action==='shrink'||action==='grow')updateFont(s,action==='grow'?1:-1);
    if(action==='font')updateFont(s,0);
    if(action==='help')shortcutHelp();
    if(action==='position')jumpToLine(s);
    if(action==='terminal')await openTerminal(s,page);
    if(action==='wrap')toggleWrap(s);
    if(action==='find'||action==='undo'||action==='redo'){
      s.editor?.focus();s.editor?.trigger('toolbar',action==='find'?'actions.find':action,{});
    }
    if(action==='ai')s.ai?.settings();
    if(action==='ai-trigger')s.ai?.trigger(s.editor);
    if(action==='runtime'||action==='device'){
      try{await changeEnvironment(s,action)}catch(err){if(samePane(s,page))toast(err.message)}
    }
    if(action==='logs')toggleOutput(s);
    if(action==='close-output')hideOutput(s);
    if(action==='last-run')showLastRun(s);
    if(action==='history'||action==='refresh-log')void showOutput(s);
    if(action==='copy-output'){
      const output=by(page,'logtext');
      try{await navigator.clipboard.writeText(output.textContent);toast(t('已复制输出','Output copied'))}
      catch{window.getSelection()?.selectAllChildren(output);toast(t('请按 Ctrl+C 复制','Press Ctrl+C to copy'))}
    }
    if(action==='run')await runActiveFile();
  });
  const picker=by(page,'job');picker.addEventListener('change',()=>{s.selectedJob=picker.value;void loadLog(s,page,picker.value,picker)});
  const split=by(page,'splitter');
  split.addEventListener('pointerdown',e=>{e.preventDefault();split.setPointerCapture(e.pointerId)});
  split.addEventListener('pointermove',e=>{if(split.hasPointerCapture(e.pointerId))resizeTree(s,Math.round(e.clientX-page.getBoundingClientRect().left))});
  split.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();resizeTree(s,s.width+(e.key==='ArrowRight'?12:-12))}});
  const horizontal=by(page,'resize-output');
  function resizeOutput(value){
    s.outputSize=Math.round(Math.max(120,Math.min(value,page.clientHeight*.62)));
    page.style.setProperty('--output-height',s.outputSize+'px');horizontal.setAttribute('aria-valuenow',String(s.outputSize));
  }
  horizontal.addEventListener('pointerdown',e=>{e.preventDefault();horizontal.setPointerCapture(e.pointerId)});
  horizontal.addEventListener('pointermove',e=>{
    if(horizontal.hasPointerCapture(e.pointerId))resizeOutput(by(page,'output').getBoundingClientRect().bottom-e.clientY);
  });
  horizontal.addEventListener('keydown',e=>{
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();resizeOutput(by(page,'output').clientHeight+(e.key==='ArrowUp'?24:-24))}
  });
}
function level(s,message,detail){
  s.level=message;s.levelDetail=detail??'';
  const el=by(s.page,'service');if(el){el.textContent=message;el.title=s.levelDetail}
}
function paintAI(s){
  const control=by(s.page,'ai');
  if(!control||!s.ai)return;
  const label=s.aiLabel||t('AI 补全','AI completion');
  control.hidden=false;control.dataset.state=s.aiState??'checking';
  control.querySelector('span').textContent=label;
  control.title=label+' · '+t('补全设置','Completion settings');control.setAttribute('aria-label',control.title);
  const trigger=by(s.page,'ai-trigger');
  trigger.hidden=false;trigger.disabled=['loading','checking'].includes(s.aiState);
}
async function mountCode(s,d,page){
  const fallback=page.querySelector('[name=editorcode]'),target=by(page,'code');
  try{
    const M=s.engine??await loadEngine();if(!samePane(s,page))return;
    s.engine=M;
    const theme=prefs.theme==='dark'?'studio-dark':'studio-light';
    M.editor.setTheme(theme);
    const uri=makeUri(s,d.path||('.untitled-'+(d.untitled??=crypto.randomUUID())));
    let model=s.models.get(d);
    if(model&&model.uri.toString()!==uri.toString()){model.dispose();s.models.delete(d);model=null}
    if(!model){
      model=M.editor.createModel(d.content,lang(d.name),uri);model.setEOL(M.editor.EndOfLineSequence.LF);s.models.set(d,model);
    }else if(model.getValue()!==d.content)model.setValue(d.content);
    if(!s.intelligence)s.intelligence=attachIntelligence(M,{
      authority:s.project.id,fileFor:model=>{for(const [file,known] of s.models)if(known===model)return file},
      uri:path=>makeUri(s,path),open:(path,pos)=>openPath(s,path,pos),serviceState:(msg,detail)=>level(s,msg,detail)
    });
    if(!s.ai)s.ai=attachInlineAI(M,s.project.owner,()=>s.editor?.getModel(),(label,state)=>{
      s.aiLabel=label;s.aiState=state;paintAI(s);
    });
    else if(s.aiLang!==prefs.lang)s.ai.refresh();
    s.aiLang=prefs.lang;
    target.hidden=false;fallback.hidden=true;
    const editor=s.editor=M.editor.create(target,{model,theme,
      automaticLayout:true,fontSize:s.font,fontFamily:'Cascadia Code, Consolas, Menlo, monospace',fontLigatures:false,
      lineNumbersMinChars:3,glyphMargin:false,minimap:{enabled:false},padding:{top:14,bottom:10},tabSize:4,
      smoothScrolling:true,renderLineHighlight:'all',cursorSmoothCaretAnimation:'off',
      fixedOverflowWidgets:true,scrollBeyondLastLine:false,overviewRulerBorder:false,
      quickSuggestions:{other:'on',strings:'off',comments:'off'},quickSuggestionsDelay:30,
      suggestOnTriggerCharacters:true,tabCompletion:'on',suggestSelection:'first',
      inlineSuggest:{enabled:true,showToolbar:'onHover'},
      'semanticHighlighting.enabled':true,ariaLabel:t('项目代码编辑器','Project code editor'),wordWrap:s.wrap?'on':'off'});
    page.classList.add('monaco-ready');
    if(s.ai){
      paintAI(s);
      editor.addCommand(M.KeyMod.Alt|M.KeyCode.Backslash,()=>s.ai.trigger(editor));
    }
    function suggestPrefix(){
      if(model.getLanguageId()!=='python'||!editor.hasTextFocus())return;
      const pos=editor.getPosition(),word=model.getWordUntilPosition(pos);
      if(word.word!=='pr')return;
      const line=model.getLineContent(pos.lineNumber);
      if(line[word.startColumn-2]==='.')return;
      const tokens=M.editor.tokenize(line,'python')[0];
      const token=tokens.filter(item=>item.offset<=word.startColumn-1).at(-1);
      if(!/string|comment/.test(token?.type||''))editor.trigger('keyboard','editor.action.triggerSuggest',{});
    }
    editor.onDidType(suggestPrefix);editor.onDidCompositionEnd(suggestPrefix);
    editor.onDidChangeModelContent(()=>{
      d.content=model.getValue();fallback.value=d.content;s.hooks.update();s.intelligence.diagnose(model);
    });
    const updatePosition=()=>{
      const pos=editor.getPosition();
      by(page,'position').textContent=t('行 '+pos.lineNumber+'，列 '+pos.column,'Ln '+pos.lineNumber+', Col '+pos.column);
    };
    editor.onDidChangeCursorPosition(updatePosition);updatePosition();
    editor.addAction({id:'lab-save',label:t('保存到项目','Save to project'),keybindings:[M.KeyMod.CtrlCmd|M.KeyCode.KeyS],
      run:()=>s.hooks.save()});
    if(s.views.has(d))editor.restoreViewState(s.views.get(d));
    if(s.jump){
      const pos={lineNumber:s.jump.lineNumber??s.jump.startLineNumber,column:s.jump.column??s.jump.startColumn};
      if(pos.lineNumber){editor.setPosition(pos);editor.revealPositionInCenter(pos)}s.jump=null;
    }
    page.querySelector('[name=editorname]').addEventListener('input',e=>{
      const next=lang(e.target.value);
      if(model.getLanguageId()!==next){
        M.editor.setModelLanguage(model,next);
        if(next==='python'){level(s,'Pyright');s.intelligence.diagnose(model)}
        else level(s,next);
      }
    });
    if(d.path&&s.hooks.focus)editor.focus();
    if(model.getLanguageId()==='python'){level(s,'Pyright');s.intelligence.diagnose(model)}
    else level(s,model.getLanguageId());
  }catch(error){
    if(!samePane(s,page))return;
    page.classList.remove('monaco-ready');
    target.hidden=true;fallback.hidden=false;
    level(s,t('基础文本模式','Plain text mode'),error.message);
    const warning=page.querySelector('[data-editor-error]');
    if(!d.conflict)warning.textContent=t('代码编辑组件未加载，可继续编辑和保存。','The code editor did not load. You can still edit and save.');
  }
}
export function render(shell,d,hooks){
  if(!workspace||workspace.project.id!==d.project.id){closeWorkspace();workspace=createWorkspace(d.project)}
  const s=workspace;disposePane(s);s.hooks=hooks;s.active=d;s.shownPath=d.path;s.paneRequest=new AbortController();
  if(!s.files.includes(d))s.files.push(d);
  const appearance=hooks.controls(),device=preferenceLabel(s.project);
  const runtime=s.project.runtime_label||(s.project.runtime_python?'Python '+s.project.runtime_python:(s.project.runtime_id??'default'));
  const path=(d.dir?d.dir+'/':s.project.name+' /');
  const terminal=button('terminal',t('打开项目终端','Open project terminal'),'terminal',t('终端','Terminal'));
  const fileControls=d.path?'<a download title="'+t('下载文件','Download file')+'" aria-label="'+t('下载文件','Download file')+'" href="'+
    esc(endpoint(projectPath(d.project.id)+'/download',{path:d.path}))+'">'+icon('download')+'</a>'+
    (!d.preview||d.preview.revision?'<button data-action="editor-delete" type="button" title="'+t('删除文件','Delete file')+'" aria-label="'+t('删除文件','Delete file')+'">'+icon('trash')+'</button>':''):'';
  const codeTools=d.preview?'':'<div class="ide-code-tools">'+
    button('undo',t('撤销','Undo')+' · Ctrl+Z')+button('redo',t('重做','Redo')+' · Ctrl+Y')+
    button('find',t('查找','Find')+' · Ctrl+F')+button('wrap',t('自动换行','Word wrap')+' · Alt+Z','wrap','','aria-pressed="'+s.wrap+'"')+'</div>';
  const filename=d.preview?'<strong>'+esc(d.name)+'</strong>':'<input name="editorname" aria-label="'+t('文件名','Filename')+'" value="'+esc(d.name)+
    '" placeholder="'+t('输入文件名','Enter a filename')+'" title="'+t('编辑文件名，保存后生效','Edit filename and save to rename')+'" maxlength="64" spellcheck="false">';
  const ending=d.sourceText?.includes('\r\n')?'CRLF':d.sourceText?.includes('\r')?'CR':'LF';
  shell.innerHTML='<main class="ide-page" id="main" aria-label="'+t('项目代码编辑器','Project code editor')+'">'+
    '<header class="ide-head"><button type="button" class="ide-back" data-act="editorback" title="'+t('返回文件列表','Back to files')+'">'+icon('back')+'<span>'+esc(s.project.name)+'</span></button>'+
    '<div class="ide-environment">'+button('runtime',t('切换项目解释器','Switch project interpreter')+' · '+runtime,'runtime',runtime==='default'?t('默认 Python','Default Python'):runtime)+
      button('device',t('更改首选计算设备','Change preferred compute device')+' · '+device,'device',device)+'</div>'+
    '<div class="ide-tools">'+appearance+terminal+(d.preview?'':'<button type="button" data-act="editorsave" title="'+t('保存','Save')+' · Ctrl+S" aria-label="'+t('保存','Save')+'" aria-keyshortcuts="Control+S Meta+S">'+icon('save')+'<span>'+t('保存','Save')+'</span></button>'+
      button('run',t('运行','Run'),'run',t('运行','Run'),'aria-keyshortcuts="Control+F5"'))+'</div></header>'+
    '<div class="ide-center"><aside class="ide-explorer"><header><strong>'+t('项目文件','Explorer')+'</strong>'+
    button('new',t('新建文件','New file'))+button('reload-tree',t('刷新文件树','Refresh files'),'refresh')+button('collapse',t('折叠文件夹','Collapse folders'))+'</header>'+
    '<label class="ide-filter">'+icon('find')+'<input type="search" data-ide="filter" placeholder="'+t('筛选已展开的文件','Filter expanded files')+'" aria-label="'+t('筛选已展开的文件','Filter expanded files')+'" value="'+esc(s.treeQuery)+'" autocomplete="off"></label>'+
    '<nav data-ide="tree" aria-label="'+t('项目文件','Project files')+'"></nav></aside>'+
    '<div data-ide="splitter" class="ide-splitter" tabindex="0" role="separator" aria-orientation="vertical" aria-valuemin="150" aria-valuenow="'+s.width+'" aria-label="'+t('文件树宽度','Explorer width')+'"></div>'+
    '<section class="ide-work"><div class="ide-tabbar">'+button('toggle-tree',t('切换文件树','Toggle explorer')+' · Ctrl+B','tree')+
    '<div class="ide-tabs" data-ide="tabs" role="tablist" aria-label="'+t('打开的文件','Open files')+'"></div>'+codeTools+'</div>'+
    '<div class="ide-crumb"><span title="'+esc(path)+'">'+esc(path)+'</span>'+filename+'<div class="ide-file-tools">'+fileControls+'</div></div>'+
    '<div data-editor-error class="ide-error" role="alert" tabindex="-1"></div>'+
    '<div class="ide-document">'+(d.preview?'<div data-ide="preview"></div>':
      '<div data-ide="code" class="ide-code" hidden></div><textarea class="ide-fallback" name="editorcode" aria-label="'+t('代码内容','File contents')+'" spellcheck="false" wrap="off"></textarea>')+'</div>'+
    '<section data-ide="output" class="ide-output" hidden><div data-ide="resize-output" tabindex="0" role="separator" aria-orientation="horizontal" aria-label="'+t('输出高度','Output height')+'"></div><div class="ide-output-actions">'+
      button('last-run',t('运行输出','Run output'),'run',t('运行输出','Run output'))+button('history',t('任务日志','Job logs'),'logs',t('任务日志','Job logs'))+
      '<select data-ide="job" aria-label="'+t('选择任务','Select job')+'"></select>'+
      button('refresh-log',t('刷新日志','Refresh log'),'refresh')+button('copy-output',t('复制输出','Copy output'),'copy')+button('close-output',t('关闭输出','Close output'),'close')+'</div>'+
      '<div class="ide-output-path"><span>'+t('运行目录：/workspace（当前项目）','Working directory: /workspace (this project)')+'</span>'+
      '<a href="#project?'+esc(new URLSearchParams({id:s.project.id,tab:'files'}).toString())+'">'+t('查看结果文件','Browse result files')+'</a></div>'+
      '<pre data-ide="logtext" tabindex="0"></pre></section></section></div>'+
    '<footer class="ide-footer"><span data-editor-status role="status"></span>'+button('logs',t('切换输出面板','Toggle output')+' · Ctrl+J','logs',t('输出','Output'),'aria-expanded="false"')+
    (d.preview?'':button('ai',t('AI 补全设置','AI completion settings'),'ai','AI','hidden')+
      button('ai-trigger',t('请求 AI 补全 · Alt + 反斜杠键','Request AI completion · Alt + Backslash'),'ai',t('立即补全','Suggest'),'hidden'))+
    '<span data-ide="service"></span>'+(d.preview?'':'<span class="ide-encoding">UTF-8 · '+ending+'</span>'+
      button('position',t('跳转到行','Go to line')+' · Ctrl+G',null,'Ln 1, Col 1')+
      '<div class="ide-font-tools">'+button('shrink',t('缩小字号','Smaller font'))+button('font',t('重置字号','Reset font size'),null,s.font+' px')+
      button('grow',t('放大字号','Larger font'))+'</div>')+button('help',t('编辑器快捷键','Editor shortcuts'),'keys')+'</footer></main>';
  const page=s.page=shell.firstElementChild;
  if(s.outputSize)page.style.setProperty('--output-height',s.outputSize+'px');
  page.style.setProperty('--tree-width',s.width+'px');page.style.setProperty('--code-font',s.font+'px');
  s.revealFile=!!d.path;setTree(s,s.showFiles);renderTabs(s);
  // Show the opened file's parent even when the user entered by a deep link.
  let prefix='';
  for(const segment of d.dir.split('/').filter(Boolean)){prefix=prefix?prefix+'/'+segment:segment;s.expanded.add(prefix)}
  for(const folder of s.expanded)if(!s.tree.has(folder)&&!s.treeErrors.has(folder))void loadFolder(s,folder);
  renderTree(s);events(s,page,d);
  if(d.preview){
    const host=by(page,'preview'),detached=document.createElement('div');
    hooks.renderPreview(detached,d,false);
    const content=detached.querySelector('.preview-content');
    if(content)host.append(content);
    by(page,'service').textContent=d.preview.mime||d.name.split('.').at(-1).toUpperCase();
  }else{
    const fallback=page.querySelector('[name=editorcode]');fallback.value=d.content;
    if(!d.path&&hooks.focus)page.querySelector('[name=editorname]').focus();
    void mountCode(s,d,page);
  }
  if(s.output){if(s.runView)paintRun(s);else void showOutput(s)}
  document.title=(d.name||t('新文件','New file'))+' · '+s.project.name+' · LabCompute';
}
