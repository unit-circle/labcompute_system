import {prefs} from './appearance.js';
import {api,endpoint,projectPath,t,esc,toast} from './live-base.js';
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
function button(key,label,title=label){
  return '<button type="button" data-ide="'+key+'" title="'+esc(title)+'" aria-label="'+esc(title)+'">'+esc(label)+'</button>';
}
function loadEngine(){
  if(!enginePromise){
    if(!document.getElementById('ide-engine-style')){
      const link=document.createElement('link');link.id='ide-engine-style';link.rel='stylesheet';link.href='/ide-assets/editor.css';document.head.append(link);
    }
    enginePromise=import('/ide-assets/editor.js').catch(error=>{enginePromise=null;throw error});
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
  const s={project,files:[],models:new Map(),views:new Map(),tree:new Map(),expanded:new Set(['']),
    foldersLoading:new Set(),treeErrors:new Map(),treeOwner:new AbortController(),showFiles:window.innerWidth>=760,
    width:Math.max(160,Math.min(450,Number(localStorage.getItem('lab.ide.fileWidth'))||235)),
    font:Math.max(12,Math.min(32,Number(localStorage.getItem('lab.ide.font'))||17)),
    output:false,selectedJob:'',logSeq:0,level:'',levelDetail:''};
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
    label.textContent=(modified(d)?'● ':'')+(d.name||t('未命名','Untitled'));
    label.title=d.path||d.name;
  }
  if(s.active===d){
    const run=by(s.page,'run');
    if(run){run.disabled=!/\.py$/i.test(d.name)||d.busy||s.running;run.textContent=modified(d)||!d.path?t('▶ 保存并运行','▶ Save & run'):t('▶ 运行','▶ Run')}
  }
}
function renderTabs(s){
  const strip=by(s.page,'tabs');
  strip.innerHTML=s.files.map((d,i)=>'<div class="ide-tab '+(d===s.active?'selected':'')+'">'+
    '<button type="button" role="tab" aria-selected="'+(d===s.active)+'" data-file-tab="'+i+'"></button>'+
    '<button class="ide-tab-close" type="button" data-close-tab="'+i+'" aria-label="'+esc(t('关闭 ','Close ')+(d.name||t('新文件','new file')))+'">×</button></div>').join('');
  for(const file of s.files)updateLabels(file,s.hooks.modified);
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
  function branch(folder,depth){
    const listing=s.tree.get(folder);
    if(!listing)return '<p class="ide-tree-message">'+esc(s.treeErrors.get(folder)??t('加载中…','Loading…'))+'</p>';
    return listing.map(entry=>{
      const path=folder?folder+'/'+entry.name:entry.name,dir=entry.kind==='folder',open=s.expanded.has(path);
      const sig=dir?(open?'▾':'▸'):(lang(entry.name)==='python'?'Py':'·');
      return '<button type="button" class="ide-tree-row '+(path===s.active.path?'selected':'')+'" data-file-path="'+esc(path)+
        '" data-folder="'+dir+'" '+(dir?'aria-expanded="'+open+'"':'')+' style="--depth:'+depth+'"><span aria-hidden="true">'+sig+
        '</span><span>'+esc(entry.name)+'</span></button>'+(dir&&open?branch(path,depth+1):'');
    }).join('');
  }
  tree.innerHTML=branch('',0);
}
function setTree(s,show){
  s.showFiles=show;s.page.classList.toggle('ide-tree-hidden',!show);
  by(s.page,'toggle-tree').setAttribute('aria-expanded',String(show));
}
function resizeTree(s,width){
  s.width=Math.max(150,Math.min(Math.floor(s.page.clientWidth*.48),width));
  s.page.style.setProperty('--tree-width',s.width+'px');localStorage.setItem('lab.ide.fileWidth',String(s.width));
  by(s.page,'splitter').setAttribute('aria-valuenow',String(s.width));
}
function updateFont(s,step){
  s.font=Math.max(12,Math.min(32,s.font+step));
  s.editor?.updateOptions({fontSize:s.font});s.page.style.setProperty('--code-font',s.font+'px');localStorage.setItem('lab.ide.font',s.font);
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
function paintRun(s){
  if(!s.page?.isConnected||!s.output||!s.runView)return;
  by(s.page,'output').hidden=false;by(s.page,'job').hidden=true;
  by(s.page,'logs').setAttribute('aria-expanded','true');
  by(s.page,'logtext').textContent=s.directOutput;
}
async function runFile(s,d){
  if(s.running)return;
  s.running=true;s.output=true;s.runView=true;s.listSeq=(s.listSeq??0)+1;s.logSeq++;
  s.directOutput=t('正在准备项目解释器…','Starting project interpreter…');paintRun(s);s.hooks.update();
  try{
    const signal=s.treeOwner.signal, url=projectPath(s.project.id)+'/run/'+crypto.randomUUID();
    await ensureProjectSession(s.project,signal);
    let result=await api(url,{method:'POST',body:{path:d.path},signal});
    for(;;){
      s.directOutput=[result.python+' · /workspace/'+d.path,result.truncated?t('仅显示最后 64 KiB 输出','Showing last 64 KiB'):'',
        result.output,result.exit_code==null?t('运行中…','Running…'):t('退出码 ','Exit code ')+result.exit_code].filter(Boolean).join('\n');
      paintRun(s);
      if(result.exit_code!=null)break;
      await new Promise(resolve=>setTimeout(resolve,500));result=await api(url,{signal});
    }
  }catch(error){s.directOutput=error.message;paintRun(s)}
  finally{s.running=false;if(workspace===s)s.hooks.update()}
}
async function showOutput(s){
  s.runView=false;
  s.output=true;
  const page=s.page,area=by(page,'output');area.hidden=false;
  by(page,'logs').setAttribute('aria-expanded','true');
  const picker=by(page,'job'),text=by(page,'logtext'),seq=s.listSeq=(s.listSeq??0)+1;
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
  if(!d||d.busy||d.preview||s.running||!d.name.toLowerCase().endsWith('.py'))return;
  if(s.hooks.modified(d)||!d.path)await s.hooks.save();
  if(workspace!==s||s.active!==d||!d.path||s.hooks.modified(d)||d.conflict)return;
  if(!s.project.runtime_user){await runFile(s,d);return}
  try{
    const session=await api(projectPath(s.project.id)+'/jupyter');
    if(session.transport==='ssh'&&session.available)await runFile(s,d);
    else await computeAction('job-new',d.path,{project:s.project,route:{p:new URLSearchParams({tab:'jobs'})},refresh:()=>showOutput(s)});
  }catch(err){toast(err.message)}
}
function events(s,page,d){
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
      }else await openPath(s,path);
      return;
    }
    const action=b.dataset.ide;
    if(action==='toggle-tree')setTree(s,!s.showFiles);
    if(action==='new')await openPath(s,d.dir,null,true);
    if(action==='reload-tree'){for(const folder of s.expanded)void loadFolder(s,folder)}
    if(action==='shrink'||action==='grow')updateFont(s,action==='grow'?1:-1);
    if(action==='ai')s.ai?.settings();
    if(action==='runtime'||action==='device'){
      try{await changeEnvironment(s,action)}catch(err){if(samePane(s,page))toast(err.message)}
    }
    if(action==='logs'){if(s.output){s.output=false;by(page,'output').hidden=true;b.setAttribute('aria-expanded','false')}else void showOutput(s)}
    if(action==='refresh-log'){if(s.runView)paintRun(s);else void showOutput(s)}
    if(action==='run')await runActiveFile();
  });
  const picker=by(page,'job');picker.addEventListener('change',()=>{s.selectedJob=picker.value;void loadLog(s,page,picker.value,picker)});
  const split=by(page,'splitter');
  split.addEventListener('pointerdown',e=>{e.preventDefault();split.setPointerCapture(e.pointerId)});
  split.addEventListener('pointermove',e=>{if(split.hasPointerCapture(e.pointerId))resizeTree(s,Math.round(e.clientX-page.getBoundingClientRect().left))});
  split.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();resizeTree(s,s.width+(e.key==='ArrowRight'?12:-12))}});
}
function level(s,message,detail){
  s.level=message;s.levelDetail=detail??'';
  const el=by(s.page,'service');if(el){el.textContent=message;el.title=s.levelDetail}
}
async function mountCode(s,d,page){
  const fallback=page.querySelector('[name=editorcode]'),target=by(page,'code');
  try{
    const M=s.engine??await loadEngine();if(!samePane(s,page))return;
    s.engine=M;
    M.editor.setTheme(prefs.theme==='dark'?'lab-carbon':'lab-paper');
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
    if(!s.ai)s.ai=attachInlineAI(M,s.project.owner,()=>s.editor?.getModel(),label=>{
      s.aiLabel=label;const indicator=by(s.page,'ai');if(indicator){indicator.hidden=false;indicator.textContent=label}
    });
    const aiButton=by(page,'ai');
    if(s.ai&&aiButton){aiButton.hidden=false;aiButton.textContent=s.aiLabel}
    target.hidden=false;fallback.hidden=true;
    const editor=s.editor=M.editor.create(target,{model,theme:prefs.theme==='dark'?'lab-carbon':'lab-paper',
      automaticLayout:true,fontSize:s.font,fontFamily:'Cascadia Code, Consolas, Menlo, monospace',fontLigatures:false,
      lineNumbersMinChars:3,glyphMargin:false,minimap:{enabled:false},padding:{top:13,bottom:10},tabSize:4,
      fixedOverflowWidgets:true,scrollBeyondLastLine:false,overviewRulerBorder:false,
      quickSuggestions:{other:'on',strings:'off',comments:'off'},quickSuggestionsDelay:30,
      suggestOnTriggerCharacters:true,tabCompletion:'on',suggestSelection:'first',
      inlineSuggest:{enabled:true,showToolbar:'onHover'},
      'semanticHighlighting.enabled':true,ariaLabel:t('项目代码编辑器','Project code editor'),wordWrap:'off'});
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
    editor.onDidChangeCursorPosition(e=>{by(page,'position').textContent='Ln '+e.position.lineNumber+', Col '+e.position.column});
    editor.addAction({id:'lab-save',label:t('保存到项目','Save to project'),keybindings:[M.KeyMod.CtrlCmd|M.KeyCode.KeyS],
      run:()=>s.hooks.save()});
    if(s.views.has(d))editor.restoreViewState(s.views.get(d));
    if(s.jump){
      const pos={lineNumber:s.jump.lineNumber??s.jump.startLineNumber,column:s.jump.column??s.jump.startColumn};
      if(pos.lineNumber){editor.setPosition(pos);editor.revealPositionInCenter(pos)}s.jump=null;
    }
    page.querySelector('[name=editorname]').addEventListener('input',()=>{
      if(model.getLanguageId()!==lang(d.name))M.editor.setModelLanguage(model,lang(d.name));
    });
    if(d.path&&s.hooks.focus)editor.focus();
    if(model.getLanguageId()==='python'){level(s,'Pyright');s.intelligence.diagnose(model)}
    else level(s,model.getLanguageId());
  }catch(error){
    if(!samePane(s,page))return;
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
  shell.innerHTML='<main class="ide-page" id="main" aria-label="'+t('项目代码编辑器','Project code editor')+'">'+
    '<header class="ide-head"><button type="button" data-act="editorback" title="'+t('返回文件列表','Back to files')+'">← '+esc(s.project.name)+'</button>'+
    '<div class="ide-environment">'+button('runtime',runtime==='default'?t('默认 Python','Default Python'):runtime,t('切换项目解释器','Switch project interpreter'))+
      button('device',device,t('更改首选计算设备','Change preferred compute device'))+'</div>'+
    '<div class="ide-tools">'+appearance+(d.preview?'':button('run',t('▶ 运行','▶ Run'))+'<button type="button" data-act="editorsave">'+t('保存','Save')+'</button>')+'</div></header>'+
    '<div class="ide-center"><aside class="ide-explorer"><header><strong>'+t('项目文件','Explorer')+'</strong>'+
    button('new','+',t('新建文件','New file'))+button('reload-tree','↻',t('刷新文件树','Refresh files'))+'</header>'+
    '<nav data-ide="tree" aria-label="'+t('项目文件','Project files')+'"></nav></aside>'+
    '<div data-ide="splitter" class="ide-splitter" tabindex="0" role="separator" aria-orientation="vertical" aria-label="'+t('文件树宽度','Explorer width')+'"></div>'+
    '<section class="ide-work"><div class="ide-tabbar">'+button('toggle-tree','☰',t('切换文件树','Toggle explorer'))+
    '<div class="ide-tabs" data-ide="tabs" role="tablist" aria-label="'+t('打开的文件','Open files')+'"></div></div>'+
    '<div class="ide-crumb"><span>'+esc((d.dir?d.dir+'/':'')||s.project.name+' /')+'</span>'+
    (d.preview?'<strong>'+esc(d.name)+'</strong>':'<input name="editorname" aria-label="'+t('文件名','Filename')+'" value="'+esc(d.name)+'" placeholder="'+t('输入文件名','Enter a filename')+'" maxlength="64" spellcheck="false">')+'</div>'+
    '<div data-editor-error class="ide-error" role="alert" tabindex="-1"></div>'+
    '<div class="ide-document">'+(d.preview?'<div data-ide="preview"></div>':
      '<div data-ide="code" class="ide-code" hidden></div><textarea class="ide-fallback" name="editorcode" aria-label="'+t('代码内容','File contents')+'" spellcheck="false" wrap="off"></textarea>')+'</div>'+
    '<section data-ide="output" class="ide-output" hidden><div><strong>'+t('运行输出','Output')+'</strong><select data-ide="job" aria-label="'+t('选择任务','Select job')+'"></select>'+button('refresh-log','↻',t('刷新日志','Refresh log'))+'</div>'+
      '<div class="ide-output-path"><span>'+t('运行目录：/workspace（当前项目）','Working directory: /workspace (this project)')+'</span>'+
      '<a href="#project?'+esc(new URLSearchParams({id:s.project.id,tab:'files'}).toString())+'">'+t('查看结果文件','Browse result files')+'</a></div>'+
      '<pre data-ide="logtext" tabindex="0"></pre></section></section></div>'+
    '<footer class="ide-footer"><span data-editor-status role="status"></span>'+'<a href="#project?'+esc(new URLSearchParams({id:s.project.id,tab:'terminal'}).toString())+'">'+t('项目终端','Terminal')+'</a>'+button('logs',t('任务日志','Job logs'))+
    (!d.preview&&d.path?'<a download href="'+esc(endpoint(projectPath(d.project.id)+'/download',{path:d.path}))+'">'+t('下载','Download')+'</a><button data-action="editor-delete" type="button">'+t('删除','Delete')+'</button>':'')+
    '<button type="button" data-ide="ai" hidden title="'+t('AI 补全设置','AI completion settings')+'"></button>'+
    '<span data-ide="service"></span><span data-ide="position"></span>'+button('shrink','A−',t('缩小字号','Smaller code font'))+
    button('grow','A+',t('放大字号','Larger code font'))+'</footer></main>';
  const page=s.page=shell.firstElementChild;
  page.style.setProperty('--tree-width',s.width+'px');page.style.setProperty('--code-font',s.font+'px');
  setTree(s,s.showFiles);renderTabs(s);
  // Show the opened file's parent even when the user entered by a deep link.
  let prefix='';
  for(const segment of d.dir.split('/').filter(Boolean)){prefix=prefix?prefix+'/'+segment:segment;s.expanded.add(prefix)}
  for(const folder of s.expanded)if(!s.tree.has(folder)&&!s.treeErrors.has(folder))void loadFolder(s,folder);
  renderTree(s);events(s,page,d);
  if(d.preview){
    const host=by(page,'preview'),detached=document.createElement('div');
    hooks.renderPreview(detached,d,false);
    const download=detached.querySelector('a[download]'),content=detached.querySelector('.preview-content');
    if(download)host.append(download);if(content)host.append(content);
    by(page,'service').textContent=t('只读预览','Read-only preview');
  }else{
    const fallback=page.querySelector('[name=editorcode]');fallback.value=d.content;
    if(!d.path&&hooks.focus)page.querySelector('[name=editorname]').focus();
    void mountCode(s,d,page);
  }
  if(s.output){if(s.runView)paintRun(s);else void showOutput(s)}
  document.title=(d.name||t('新文件','New file'))+' · '+s.project.name+' · LabCompute';
}
