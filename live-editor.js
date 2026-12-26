import {renderEditor,syncEditor} from './project-editor.js';
import {prefs} from './appearance.js';
import {api,projectPath,endpoint,t,esc,humanBytes,controls,paint,modal,toast,btn,field,input} from './live-base.js';
import {childPath,parentPath} from './live-project.js';
import * as ide from './live-ide.js';

let draft=null;
function modified(d){return !!d&&(d.content!==d.baseContent||d.name!==d.baseName)}
export const dirty=()=>modified(draft)||ide.hasUnsaved(modified);
export const clearDraft=()=>{ide.closeWorkspace();draft=null};
export function editorPath(){return draft?.url}
function status(){
  const el=document.querySelector('[data-editor-status]');if(!el||!draft)return;
  const state=draft.busy?'busy':draft.conflict?'conflict':!draft.path||modified(draft)?'dirty':'saved';
  el.dataset.state=state;
  el.textContent={busy:t('保存中…','Saving…'),conflict:t('保存冲突','Conflict'),dirty:t('未保存','Unsaved'),saved:t('已保存','Saved')}[state];
  ide.updateLabels(draft,modified);
}
function problem(message){const el=document.querySelector('[data-editor-error]');if(el){el.textContent=message;if(message)el.focus()}}
function loadText(d,raw){
  d.sourceText=raw;
  d.content=d.baseContent=raw.replace(/\r\n?/g,'\n');
}
function textForDisk(d){
  if(d.content===d.baseContent)return d.sourceText;
  if(!d.sourceText.includes('\r'))return d.content;
  if(!d.sourceText.includes('\n'))return d.content.replaceAll('\n','\r');
  if(!/\r(?!\n)|(?:^|[^\r])\n/.test(d.sourceText))return d.content.replaceAll('\n','\r\n');
  // Keep the original separators of matching lines, including a suffix
  // shifted by an insertion or deletion.
  const endings=d.sourceText.match(/\r\n|\r|\n/g),before=d.baseContent.split('\n'),after=d.content.split('\n');
  let tail=0;
  while(tail<before.length&&tail<after.length&&before.at(-1-tail)===after.at(-1-tail))tail++;
  return after.map((line,i)=>{
    if(i===after.length-1)return line;
    const j=i>=after.length-tail?i+before.length-after.length:i;
    return line+(endings[j]??endings.at(-1));
  }).join('');
}
function showConflict(d,focus=true,message){
  const warning=document.querySelector('[data-editor-error]');if(!warning)return;
  const reason=d.conflict.lang===prefs.lang?d.conflict.reason:t('文件名或版本冲突。','File name or revision conflict.');
  status();
  warning.innerHTML='<span>'+esc(message??reason)+'</span> <span>'+t('当前输入已保留。','Your edits are preserved.')+'</span> '+
    btn('editor-copy',t('另存副本…','Save a copy…'))+(d.path?' '+btn('editor-reload',t('重新打开原文件…','Reload original…')):'');
  if(focus)warning.focus();
}
async function readDraft(p,path,isNew,dir,signal){
  let record={content:'',etag:null};
  if(!isNew){
    try{record=await api(projectPath(p.id)+'/file',{query:{path,preview:true},signal})}
    catch(error){
      // An earlier portal may only provide text editing and the original download.
      if(![413,415].includes(error.status))throw error;
      record={mode:'download'};
    }
  }
  signal.throwIfAborted();
  const name=isNew?'':path.split('/').at(-1);
  const url='#editor?'+(p.explorer?'from=explorer&':'')+new URLSearchParams(isNew?{id:p.id,new:'1',dir}:{id:p.id,path});
  const file={project:p,path:isNew?'':path,dir,name,baseName:name,content:record.content,baseContent:record.content,etag:record.etag,url,busy:false};
  if(record.mode&&record.mode!=='text')file.preview=record;
  else loadText(file,record.content);
  return file;
}
export async function openEditor(p,route,signal){
  const path=route.p.get('path')??'',isNew=route.p.get('new')==='1';
  draft=await readDraft(p,path,isNew,isNew?route.p.get('dir')??'':parentPath(path),signal);
}
function renderPreview(shell,d,focus){
  const previous=focus?null:shell.querySelector('.preview-content pre');
  const position=previous?[previous.scrollTop,previous.scrollLeft]:null;
  const active=focus?null:document.activeElement?.dataset.act;
  const file=d.preview, download=endpoint(projectPath(d.project.id)+'/download',{path:d.path});
  const safeRaster=file.mode==='image'&&['image/png','image/jpeg','image/webp'].includes(file.mime);
  const root=d.project.display_path??d.project.path??d.project.name;
  const context=root.includes('\\')?root+'\\'+d.path.replaceAll('/','\\'):childPath(root,d.path);
  const type=safeRaster?file.mime:file.mode==='excerpt'?t('文本节选','Text excerpt'):t('原始文件','Original file');
  const details=[esc(type),file.size==null?'':esc(humanBytes(file.size)),safeRaster?esc(file.width)+' × '+esc(file.height):''].filter(Boolean).join(' · ');
  let body;
  if(safeRaster){
    body='<img class="preview-raster" alt="'+esc(d.name)+'" src="data:'+file.mime+';base64,'+esc(file.base64)+'">';
  }else if(file.mode==='excerpt'){
    const atEnd=d.previewFrom==='tail', canToggle=typeof file.tail==='string';
    const segments=canToggle?'<div role="group" aria-label="'+t('预览位置','Preview position')+'">'+
      '<button type="button" class="btn" data-act="editor-head" aria-pressed="'+!atEnd+'">'+t('开头','Start')+'</button>'+
      '<button type="button" class="btn" data-act="editor-tail" aria-pressed="'+atEnd+'">'+t('末尾','End')+'</button></div>':'';
    body='<div class="preview-toolbar"><p class="preview-hint">'+t('大文件只读预览，下载可查看完整内容。','Large file preview. Download the original for its full contents.')+'</p>'+segments+'</div>'+
      '<pre tabindex="0">'+esc(atEnd?file.tail:file.content)+'</pre>';
  }else{
    const note=file.reason==='image_preview_limit'?
      t('图片超过在线预览上限 ','This image exceeds the preview limit of ')+humanBytes(file.preview_limit)+t('，可下载原图。','. Download the original to view it.'):
      t('此格式可下载到本机，用对应的软件打开。','Download the original and open it in a compatible application.');
    body='<p class="preview-hint">'+esc(note)+'</p>';
  }
  shell.innerHTML='<main id="main" class="editor-page file-preview" tabindex="-1" aria-labelledby="preview-title"><header class="editor-header">'+
    '<button type="button" class="btn editor-back" data-act="editorback"><span aria-hidden="true">←</span><span>'+t('返回文件列表','Back to files')+'</span></button>'+
    '<h1 id="preview-title">'+esc(d.name)+'</h1><div class="editor-tools">'+controls()+'<a class="btn primary" download href="'+esc(download)+'">'+t('下载原文件','Download original')+'</a></div></header>'+
    '<div class="preview-meta"><span>'+details+'</span><span class="mono" title="'+esc(context)+'">'+esc(d.project.name+' / '+d.path)+'</span></div>'+
    '<section class="preview-content" aria-label="'+t('文件预览','File preview')+'">'+body+'</section>'+
    (file.revision?'<footer class="editor-footer"><button type="button" class="editor-sideaction" data-action="editor-delete">'+t('删除文件','Delete file')+'</button></footer>':'')+'</main>';
  if(safeRaster)shell.querySelector('img').addEventListener('error',event=>{
    const note=document.createElement('p');note.className='preview-hint';
    note.textContent=t('浏览器无法解码这张图片，可以下载原文件。','This image could not be decoded. You can download the original.');
    event.currentTarget.replaceWith(note);
  },{once:true});
  paint();document.title=d.name+' · LabCompute';
  const excerpt=shell.querySelector('.preview-content pre');
  if(excerpt&&position){excerpt.scrollTop=position[0];excerpt.scrollLeft=position[1]}
  if(focus)shell.querySelector('main').focus({preventScroll:true});
  else if(['theme','language','editor-head','editor-tail'].includes(active))shell.querySelector('[data-act="'+active+'"]').focus({preventScroll:true});
}

export {runActiveFile} from "./live-ide.js";
export function renderLiveEditor(shell,focus=true,forceIde=false){
  if(!draft)return;
  const d=draft;
  if(!d.project.personal&&(forceIde||ide.enabled()||ide.contains(d))){
    ide.render(shell,d,{
      modified,readDraft,controls,focus,showConflict,renderPreview,
      update:()=>status(),
      activate:file=>{draft=file;history.replaceState(null,'',file.url);renderLiveEditor(shell)},
      save:()=>editorAction('editorsave'),
      quit:()=>{clearDraft();location.hash=(d.project.explorer?'explorer?':'project?')+new URLSearchParams({id:d.project.id,tab:'files',dir:d.dir})}
    });
    paint();status();if(d.conflict)showConflict(d,false);return;
  }
  if(d.preview){renderPreview(shell,d,focus);return}
  shell.innerHTML=renderEditor({projectName:d.project.name,path:childPath(d.project.display_path??d.project.path??d.project.name,d.dir),name:d.name,content:d.content,isNew:!d.path,appearance:controls()});
  if(prefs.lang==='en'){
    const pairs=[['.editor-back span:last-child','Back to files'],['#editor-title','Code editor'],['.editor-save span','Save'],['.editor-filename > span','Filename'],['label[for=editor-code]','File contents'],['.editor-position span:first-child','Line'],['.editor-position span:nth-of-type(2)','Column']];
    for(const [selector,value] of pairs){const element=shell.querySelector(selector);if(element)element.textContent=value}
    shell.querySelector('[name=editorname]').placeholder='Enter a filename';
  }
  const code=shell.querySelector('[name=editorcode]');code.value=d.content;
  const footer=shell.querySelector('.editor-footer');
  const position=footer.querySelector('.editor-position'),jump=document.createElement('button');
  jump.type='button';jump.className='editor-goto';
  jump.title=t('跳转到行','Go to line')+' · Ctrl+G';jump.setAttribute('aria-keyshortcuts','Control+G Meta+G');
  position.replaceWith(jump);jump.append(position);
  jump.addEventListener('click',()=>{
    const starts=[0],text=code.value;
    for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1))starts.push(i+1);
    ide.chooseLine(Number(position.querySelector('[data-line]').textContent),starts.length,line=>{
      if(!code.isConnected)return;
      code.focus();code.setSelectionRange(starts[line-1],starts[line-1]);
      code.scrollTop=(line-1)*parseFloat(getComputedStyle(code).lineHeight)-code.clientHeight/2;
    });
  });
  code.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='g'){e.preventDefault();jump.click()}
  });
  if(d.path){
    const a=document.createElement('a');a.className='editor-sideaction';a.textContent=t('下载','Download');a.download='';
    a.href=endpoint(projectPath(d.project.id)+'/download',{path:d.path});footer.insertBefore(a,jump);
    const b=document.createElement('button');b.type='button';b.className='editor-sideaction';b.dataset.action='editor-delete';b.textContent=t('删除','Delete');footer.insertBefore(b,jump);
  }
  syncEditor(shell.querySelector('.editor-page'));paint();status();
  if(d.conflict)showConflict(d,false);
  document.title=(d.name||t('新建文件','New file'))+' · LabCompute';
  if(focus)(d.path?code:shell.querySelector('[name=editorname]')).focus({preventScroll:true});
}
export function editorInput(el){
  if(!draft)return;
  if(el.name==='editorname')draft.name=el.value;
  if(el.name==='editorcode')draft.content=el.value;
  if(!draft.conflict)problem('');
  status();
}
export async function editorAction(k,navigate){
  const d=draft;if(!d||d.busy)return;
  if(k==='editorback'){navigate(d.project.explorer?'explorer':'project',{id:d.project.id,tab:'files',dir:d.dir});return}
  if(d.preview?.mode==='excerpt'&&['editor-head','editor-tail'].includes(k)){
    d.previewFrom=k==='editor-tail'?'tail':'head';
    const section=document.querySelector('.preview-content'),area=section.querySelector('pre');
    area.textContent=d.previewFrom==='tail'?d.preview.tail:d.preview.content;
    for(const button of section.querySelectorAll('[aria-pressed]'))button.setAttribute('aria-pressed',String(button.dataset.act===k));
    area.scrollLeft=0;
    area.scrollTop=d.previewFrom==='tail'?area.scrollHeight:0;
    return;
  }
  if(d.preview&&(k!=='editor-delete'||!d.preview.revision))return;
  if(k==='editor-copy'&&d.conflict){
    const existing=d.name.trim(),dot=existing.lastIndexOf('.');
    const suggestion=existing!==d.baseName&&d.path?existing:
      dot>0?existing.slice(0,dot)+'-copy'+existing.slice(dot):existing+'-copy';
    modal({name:t('另存副本','Save a copy'),fields:field(t('新文件名','New filename'),input('copyname',suggestion,'text','required autocomplete="off"')),
      submit:t('保存副本','Save copy'),onSave:f=>saveEditor(d,f.elements.copyname.value.trim(),true)});return;
  }
  if(k==='editor-reload'&&d.conflict&&d.path){
    modal({name:t('重新打开原文件','Reload original'),fields:'<p>'+t('载入服务器上的最新版本后，将替换当前未保存的修改。','Loading the latest server version will replace the unsaved edits in this tab.')+'</p>',
      submit:t('载入服务器版本','Load server version'),onSave:async()=>{
        const record=await api(projectPath(d.project.id)+'/file',{query:{path:d.path}});
        if(draft!==d)return;
        loadText(d,record.content);d.etag=record.etag;d.name=d.baseName=d.path.split('/').at(-1);d.conflict='';
        renderLiveEditor(document.querySelector('#shell'));
      }});return;
  }
  if(k==='editor-delete'){
    if(!d.path)return;
    const warning=modified(d)?'<p>'+t('此文件还有未保存的修改，删除后将一并丢弃。','Unsaved changes in this file will also be lost.')+'</p>':'';
    modal({name:d.project.personal?t('删除文件','Delete file'):t('删除项目文件','Delete project file'),fields:'<p>'+esc(d.path)+'</p>'+warning+'<p>'+t('将从服务器永久删除，无法撤销。','This permanently removes the file from the server.')+'</p>',submit:t('确认删除','Delete file'),onSave:async()=>{
      await api(projectPath(d.project.id)+'/file',{method:'DELETE',query:{path:d.path,etag:d.preview?.revision??d.etag}});
      if(draft!==d)return;
      if(ide.discardDeleted(d))return;
      clearDraft();navigate(d.project.explorer?'explorer':'project',{id:d.project.id,tab:'files',dir:d.dir})}});return;
  }
  if(k!=='editorsave')return;
  try{await saveEditor(d,d.name.trim())}
  catch(e){
    if(draft!==d||e.status===401&&dirty())return;
    if(e.status===409||e.status===412){d.conflict={reason:e.message,lang:prefs.lang};showConflict(d)}
    else if(d.conflict)showConflict(d,true,e.message);
    else problem(e.message);
  }
}
async function saveEditor(d,name,copy=false){
  const content=d.content,raw=textForDisk(d),path=childPath(d.dir,name),submittedName=d.name;
  if(!name||['.','..'].includes(name)||/[\\/]/.test(name))throw Error(t('请输入有效的文件名。','Enter a valid filename.'));
  if(copy&&path===d.path)throw Error(t('请输入与原文件不同的名称。','Choose a filename different from the original.'));
  const button=document.querySelector('[data-act=editorsave]');button.disabled=true;d.busy=true;status();
  try{
    const body=copy?{path,content:raw,etag:null}:
      {path:d.path||path,new_path:d.path&&d.path!==path?path:undefined,content:raw,etag:d.etag};
    const result=await api(projectPath(d.project.id)+'/file',{method:'PUT',body});
    if(draft!==d&&!ide.contains(d))return;
    d.path=result.path??path;d.etag=result.etag;d.baseContent=content;d.sourceText=raw;d.baseName=name;d.conflict='';
    if(d.name===submittedName)d.name=name;
    d.url='#editor?'+(d.project.explorer?'from=explorer&':'')+new URLSearchParams({id:d.project.id,path:d.path});
    if(draft!==d)return;
    const nameField=document.querySelector('[name=editorname]');nameField.value=d.name;
    nameField.dispatchEvent(new Event('input'));history.replaceState(null,'',d.url);
    document.title=name+' · LabCompute';problem('');toast(d.project.drive?t('已保存到我的数据盘','Saved to my drive'):d.project.personal?t('已保存到个人 Jupyter 目录','Saved to personal Jupyter'):t('已保存到项目目录','Saved to project'));
    if(ide.contains(d)){ide.saved(d);return}
    const download=document.querySelector('a.editor-sideaction[download]');
    if(download)download.href=endpoint(projectPath(d.project.id)+'/download',{path:d.path});
    else{
      const code=document.querySelector('[name=editorcode]'),selection=[code.selectionStart,code.selectionEnd],top=code.scrollTop;
      renderLiveEditor(document.querySelector('#shell'),false);
      const next=document.querySelector('[name=editorcode]');next.setSelectionRange(...selection);next.scrollTop=top;next.focus({preventScroll:true});
    }
  }finally{d.busy=false;if(draft===d){document.querySelector('[data-act=editorsave]').disabled=false;status()}}
}
