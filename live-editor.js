import {renderEditor,syncEditor} from './project-editor.js';
import {prefs} from './appearance.js';
import {api,projectPath,endpoint,t,esc,controls,paint,modal,toast} from './live-base.js';
import {childPath,parentPath} from './live-project.js';

let draft=null;
export const dirty=()=>!!draft&&(draft.content!==draft.baseContent||draft.name!==draft.baseName);
export const clearDraft=()=>{draft=null};
export function editorPath(){return draft?.url}
function status(){
  const el=document.querySelector('[data-editor-status]');if(!el||!draft)return;
  el.textContent=draft.busy?t('保存中…','Saving…'):!draft.path||dirty()?t('未保存','Unsaved'):t('已保存','Saved');
}
function problem(message){const el=document.querySelector('[data-editor-error]');if(el){el.textContent=message;if(message)el.focus()}}
export async function openEditor(p,route,signal){
  const path=route.p.get('path')??'',isNew=route.p.get('new')==='1',dir=isNew?route.p.get('dir')??'':parentPath(path);
  const record=isNew?{content:'',etag:null}:await api(projectPath(p.id)+'/file',{query:{path},signal});
  signal.throwIfAborted();
  const name=isNew?'':path.split('/').at(-1);
  draft={project:p,path:isNew?'':path,dir,name,baseName:name,content:record.content,baseContent:record.content,etag:record.etag,url:location.hash,busy:false};
}
export function renderLiveEditor(shell,focus=true){
  if(!draft)return;
  const d=draft;
  shell.innerHTML=renderEditor({projectName:d.project.name,path:childPath(d.project.display_path??d.project.path??d.project.name,d.dir),name:d.name,content:d.content,isNew:!d.path,appearance:controls()});
  if(prefs.lang==='en'){
    const pairs=[['.editor-back span:last-child','Back to files'],['#editor-title','Code editor'],['.editor-save span','Save'],['.editor-filename > span','Filename'],['label[for=editor-code]','File contents'],['.editor-position span:first-child','Line'],['.editor-position span:nth-of-type(2)','Column']];
    for(const [selector,value] of pairs){const element=shell.querySelector(selector);if(element)element.textContent=value}
    shell.querySelector('[name=editorname]').placeholder='Enter a filename';
  }
  const code=shell.querySelector('[name=editorcode]');code.value=d.content;
  const footer=shell.querySelector('.editor-footer');
  if(d.path){
    const a=document.createElement('a');a.className='editor-sideaction';a.textContent=t('下载','Download');a.download='';
    a.href=endpoint(projectPath(d.project.id)+'/download',{path:d.path});footer.insertBefore(a,footer.querySelector('.editor-position'));
    const b=document.createElement('button');b.type='button';b.className='editor-sideaction';b.dataset.action='editor-delete';b.textContent=t('删除','Delete');footer.insertBefore(b,footer.querySelector('.editor-position'));
  }
  syncEditor(shell.querySelector('.editor-page'));paint();status();
  document.title=(d.name||t('新建文件','New file'))+' · LabCompute';
  if(focus)(d.path?code:shell.querySelector('[name=editorname]')).focus({preventScroll:true});
}
export function editorInput(el){
  if(!draft)return;
  if(el.name==='editorname')draft.name=el.value;
  if(el.name==='editorcode')draft.content=el.value;
  problem('');status();
}
export async function editorAction(k,navigate){
  const d=draft;if(!d||d.busy)return;
  if(k==='editorback'){navigate('project',{id:d.project.id,tab:'files',dir:d.dir});return}
  if(k==='editor-delete'){
    if(!d.path)return;
    modal({name:t('删除项目文件','Delete project file'),fields:'<p>'+esc(d.path)+'</p>',submit:t('确认删除','Delete file'),onSave:async()=>{
      await api(projectPath(d.project.id)+'/file',{method:'DELETE',query:{path:d.path,etag:d.etag}});
      clearDraft();navigate('project',{id:d.project.id,tab:'files',dir:d.dir})}});return;
  }
  if(k!=='editorsave')return;
  const name=d.name.trim(),content=d.content,path=childPath(d.dir,name);
  if(!name||['.','..'].includes(name)||/[\\/]/.test(name)){problem(t('请输入有效的文件名。','Enter a valid filename.'));return}
  const button=document.querySelector('[data-act=editorsave]');button.disabled=true;d.busy=true;status();
  try{
    const result=await api(projectPath(d.project.id)+'/file',{method:'PUT',body:{path:d.path||path,new_path:d.path&&d.path!==path?path:undefined,content,etag:d.etag}});
    if(draft!==d)return;
    d.path=result.path??path;d.etag=result.etag;d.baseContent=content;d.baseName=name;
    if(d.name.trim()===name){d.name=name;document.querySelector('[name=editorname]').value=name}
    d.url='#editor?'+new URLSearchParams({id:d.project.id,path:d.path});history.replaceState(null,'',d.url);
    document.title=name+' · LabCompute';problem('');toast(t('已保存到项目目录','Saved to project'));
    const download=document.querySelector('a.editor-sideaction[download]');
    if(download)download.href=endpoint(projectPath(d.project.id)+'/download',{path:d.path});
    else{
      const code=document.querySelector('[name=editorcode]'),selection=[code.selectionStart,code.selectionEnd],top=code.scrollTop;
      renderLiveEditor(document.querySelector('#shell'),false);
      const next=document.querySelector('[name=editorcode]');next.setSelectionRange(...selection);next.scrollTop=top;next.focus({preventScroll:true});
    }
  }catch(e){if(draft===d)problem((e.status===409||e.status===412?t('文件版本冲突，已保留当前输入。','File version conflict. Your edits are preserved.')+' ':'')+e.message)}
  finally{d.busy=false;if(draft===d){document.querySelector('[data-act=editorsave]').disabled=false;status()}}
}
