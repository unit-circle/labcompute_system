import {prefs, appearanceControls, paintControls} from './appearance.js';

export const t = (zh,en) => prefs.lang==='en'?en:zh;
export const canManageLab = user => user?.role==='owner'||user?.role==='admin';
export const esc = value => String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export const endpoint = (path, query={}) => {
  const params=new URLSearchParams(Object.entries(query).filter(([,v])=>v!==undefined&&v!==null&&v!==''));
  return '/api'+path+(params.size?'?'+params:'');
};
const messages={
  "Power confirmation failed. Verify the owner confirmation password or contact the host operator.": "电源授权验证失败。请核对启用电源控制时设置的密码。若密码无误，请联系主机管理员检查授权服务。",
  "Shutdown confirmation was declined. Refresh the power page.": "服务器未接受关机确认，请刷新电源页。",
  "Power controls are disabled.": "服务器尚未启用电源控制。",
  "Enter the exact hostname to confirm.": "主机名不匹配，请输入上方显示的完整主机名。",
  "Invalid credentials": "账号或密码不正确。",
  "Sign in required": "请重新登录。",
  "Current password is incorrect": "当前密码不正确。",
  "Choose a different new password": "新密码必须与原密码不同。",
  "Password must contain 10 to 512 characters": "密码长度应为 10–512 个字符。",
  "Too many login attempts. Try again later.": "登录尝试过于频繁，请稍后重试。",
  "Account already exists": "该账号已存在。",
  "Account must start with a lowercase letter and use 2–32 letters, digits, _ or -": "账号须以小写字母开头，共 2–32 位，可使用字母、数字、下划线和短横线。",
  "Account directory already exists": "该账号目录已存在。",
  "Account management permission required": "当前账号无权管理成员。",
  "This account is outside your management scope": "此账号不在你的管理范围内。",
  "Only the workspace owner can assign administrators": "只有群主可以任免管理员。",
  "Project name already exists": "项目名已存在。",
  "Stop or cancel the project's active training jobs before deleting it.": "请先在「训练与日志」中停止或取消此项目的活动任务，再删除项目。",
  "Stop the project's Jupyter or terminal session before deleting it.": "请先停止此项目的 Jupyter 或终端会话，再删除项目。",
  "Enter the project name to confirm deletion.": "请输入完整项目名称以确认删除。",
  "Project cleanup is pending. Retry deletion.": "项目清理尚未完成，请重试删除。",
  "Another session changed the Python interpreter. Reload and retry.": "另一个会话已切换解释器，请刷新后重试。",
  "The project environment changed. Reload and retry.": "项目环境已更改，请刷新后重试。",
  "Choose an interpreter from the server catalog.": "请选择服务器上可用的 Python 解释器。",
  "The server interpreter configuration is unavailable.": "服务器暂时无法读取解释器配置。",
  "The project interpreter changed during launch. Retry.": "启动期间项目解释器已更改，请重新提交。",
  "Project not found": "项目不存在或当前账号无权访问。",
  "Name already exists": "当前目录下已存在该名称。",
  "File already exists": "当前目录下已存在同名文件。",
  "Destination already exists": "目标名称已存在。",
  "Use Download for binary files": "此为二进制文件，请使用下载原文件。",
  "File or folder not found": "文件或目录不存在。",
  "File exceeds the text editor limit": "文件超过在线文本编辑器的大小限制。",
  "Invalid relative path": "项目相对路径无效。",
  "Invalid name": "名称无效。",
  "Insufficient storage": "服务器剩余存储空间不足。",
  "File was changed; reopen before saving": "该文件已有更新，请保留修改后重新打开。",
  "File was changed; reopen before deleting": "文件已更新，请重新打开后再删除。",
  "Project script unavailable": "找不到这个项目脚本，或脚本无法读取。",
  "Choose a project-relative Python script": "请选择项目目录内的 Python 脚本。",
  "Requested GPU has no configured Slurm device binding": "这张 GPU 尚未配置 Slurm 设备绑定。",
  "Active workload limit reached": "运行中和排队任务数已达上限。",
  "JupyterHub is not configured": "服务器未配置 JupyterHub。",
  "This project needs its provisioned Linux identity and a configured Slurm worker": "需要先为项目配置 Linux 运行身份并接入 Slurm。",
  "Prometheus unavailable": "Prometheus 当前不可用。",
  "Project file upload is too large": "上传文件超过服务器限制。"
};
export const serviceMessage=value=>prefs.lang==='zh'&&Object.hasOwn(messages,value)?messages[value]:value;
export class ApiError extends Error {
  constructor(status,message){super(message);this.status=status}
}
let uploads=0;
export const uploading=()=>uploads>0;
export async function api(path,{method='GET',body,raw,query,signal,idempotencyKey}={}){
  const headers={Accept:'application/json'};
  if(method!=='GET')headers['X-LabCompute']='1';
  if(idempotencyKey)headers['Idempotency-Key']=idempotencyKey;
  if(body!==undefined)headers['Content-Type']='application/json';
  let response;
  if(raw!=null)uploads++;
  try{
    response=await fetch(endpoint(path,query),{method,body:body===undefined?raw:JSON.stringify(body),headers,
      signal,credentials:'same-origin',cache:'no-store',redirect:'error'});
  }catch(error){
    if(signal?.aborted)throw error;
    throw new ApiError(0,t('无法连接服务器。请检查网络后重试。','Could not reach the server. Check your connection and try again.'));
  }
  finally{if(raw!=null)uploads--}
  if(response.status===204)return null;
  let result;
  try{result=await response.json()}catch{throw new ApiError(response.status,t('服务器未返回有效的 API 响应。','The server did not return a valid API response.'))}
  if(!response.ok){
    const detail=result?.detail;
    const message=Array.isArray(detail)?detail.map(e=>[...(e.loc??[]).slice(1),e.msg].join(' · ')).join('\n'):typeof detail==='string'?detail:typeof result?.message==='string'?result.message:response.statusText;
    if(response.status===401&&path!=='/auth/login')window.dispatchEvent(new Event('lab-session-ended'));
    throw new ApiError(response.status,serviceMessage(message)||('HTTP '+response.status));
  }
  return result;
}
export async function runtimeCatalog(signal){
  try{return await api('/runtimes',{signal})}
  catch(error){
    if(error.status!==404)throw error;
    return {default:'default',runtimes:[{id:'default'}]};
  }
}
export const runtimeLabel=r=>r.python?(r.label||('Python '+r.python+(r.id==='default'||r.id?.startsWith('local-')?'':' · '+r.id))):r.id==='default'?t('默认 Python','Default Python'):(r.label||r.id);
export const projectPath = id=>'/projects/'+encodeURIComponent(id);
export const hashLink=(view,params={})=>'#'+view+(Object.keys(params).length?'?'+new URLSearchParams(params):'');
export const roleName=role=>({owner:t('群主','Owner'),admin:t('管理员','Administrator'),member:t('成员','Member')})[role]??role;
export const title=(label,sub='',controls='')=>'<header class="pagehead"><div><h1>'+esc(label)+'</h1>'+(sub?'<p>'+esc(sub)+'</p>':'')+'</div><div class="actions">'+controls+'</div></header>';
const actionPaths={
  refresh:'M20 10a8 8 0 0 0-14-3L3 10m0-6v6h6m-5 4a8 8 0 0 0 14 3l3-3m0 6v-6h-6',
  plus:'M5 12h14M12 5v14',
  upload:'M12 16V3M7 8l5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
  terminal:'M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2M6 9l3 3-3 3m7 0h4',
  notebook:'M6 3h13q1 0 1 1v16q0 1-1 1H6z M3 7h5m-5 5h5m-5 5h5 M12 9l4 3-4 3z',
  change:'M3 8h17l-4-4M21 16H4l4 4',
  folder:'M3 18V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2M9 13h6m-3-3v6',
  run:'M6 5l12 7-12 7z'
};
const actionMarks={
  refresh:'refresh','ops-network-refresh':'refresh','connect-retry':'refresh','project-new':'plus',
  'account-new':'plus','file-new':'plus','folder-new':'folder','file-upload':'upload','file-run':'run',
  'gallery-upload':'upload','pkg-import':'upload','pkg-terminal':'terminal','pkg-shared-command':'terminal',
  'pkg-runtime':'change','job-board-start':'notebook','jupyter-terminal':'terminal','job-new':'plus'
};
const actionMark=action=>Object.hasOwn(actionMarks,action)?'<svg class="action-mark" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="'+actionPaths[actionMarks[action]]+'"/></svg>':'';
export const btn=(action,label,id='',primary=false,extra='')=>'<button type="button" class="btn'+(primary?' primary':'')+'" data-action="'+esc(action)+'" data-id="'+esc(id)+'" '+extra+'>'+actionMark(action)+esc(label)+'</button>';
export const link=(href,label,primary=false)=>'<a class="btn'+(primary?' primary':'')+'" href="'+esc(href)+'">'+esc(label)+'</a>';
export const empty=message=>'<div class="live-empty">'+esc(message)+'</div>';
export const errorBox=message=>'<div class="live-problem" role="alert">'+esc(message)+'</div>';
export const field=(label,input)=>'<label class="field"><span>'+esc(label)+'</span>'+input+'</label>';
export const input=(name,value='',type='text',attr='')=>'<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+attr+'>';
export const opts=(items,selected)=>items.map(([value,label])=>'<option value="'+esc(value)+'"'+(String(value)===String(selected)?' selected':'')+'>'+esc(label)+'</option>').join('');
export const select=(name,items,selected,attr='')=>'<select name="'+name+'" '+attr+'>'+opts(items,selected)+'</select>';
export const val=(f,name)=>f.elements.namedItem(name)?.value??'';
export const num=(f,name)=>Number(val(f,name));
export const humanBytes=n=>{
  if(n===null||n===undefined||!Number.isFinite(Number(n)))return '—';
  const units=['B','KiB','MiB','GiB','TiB'];let i=0,x=Number(n);
  while(x>=1024&&i<units.length-1){x/=1024;i++}
  return new Intl.NumberFormat(prefs.lang==='en'?'en-US':'zh-CN',{maximumFractionDigits:x<10?2:1}).format(x)+' '+units[i];
};
export const localTime=v=>{
  if(v===null||v===undefined||v==='')return '—';
  const date=new Date(typeof v==='number'&&v<1e12?v*1000:v);
  if(Number.isNaN(date.valueOf()))return '—';
  const digits=n=>String(n).padStart(2,'0');
  return [date.getFullYear(),digits(date.getMonth()+1),digits(date.getDate())].join('-')+' '+
    [date.getHours(),date.getMinutes(),date.getSeconds()].map(digits).join(':');
};
export function external(href,label){
  try{
    const url=new URL(href);
    if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))return '';
    if(url.username||url.password)return '';
    return '<a class="btn" target="_blank" rel="noopener noreferrer" href="'+esc(url.href)+'">'+esc(label)+'</a>';
  }catch{return ''}
}
export function toast(message){
  const box=document.createElement('div');box.className='toast';box.textContent=message;
  document.querySelector('#toasts').append(box);setTimeout(()=>box.remove(),4200);
}
const dialog=document.querySelector('#dialog');
let current=null;
export function closeModal(){current=null;if(dialog.open)dialog.close();dialog.replaceChildren()}
export function modalActive(){return dialog.open}
export function modal({name,fields,submit,onSave,onChange,init}){
  closeModal();
  dialog.innerHTML='<div class="modalhead"><h2 id="dialog-title">'+esc(name)+'</h2><button type="button" class="iconbtn" data-dialog-close aria-label="'+t('关闭','Close')+'">×</button></div>'+
    (onSave?'<form class="live-form">'+fields+'<p class="live-problem" role="alert" hidden></p><div class="formfoot"><button type="button" class="btn" data-dialog-close>'+t('取消','Cancel')+'</button><button type="submit" class="btn primary">'+esc(submit??t('保存','Save'))+'</button></div></form>':fields);
  const form=dialog.querySelector('form'),record={onSave,onChange,form};current=record;
  dialog.showModal();init?.(dialog,form);(dialog.querySelector('input:not([disabled]),select:not([disabled]),textarea,button:not([data-dialog-close])')??dialog.querySelector('button'))?.focus();
}
dialog.addEventListener('click',e=>{if(!current?.busy&&e.target.closest('[data-dialog-close]'))closeModal()});
dialog.addEventListener('cancel',e=>{e.preventDefault();if(!current?.busy)closeModal()});
dialog.addEventListener('change',e=>current?.onChange?.(current.form,e));
dialog.addEventListener('submit',async e=>{
  e.preventDefault();const record=current;if(!record?.onSave||e.target!==record.form||record.busy)return;
  const f=record.form,button=f.querySelector('[type=submit]'),error=f.querySelector('[role=alert]'),previous=button.textContent;
  record.busy=true;dialog.querySelectorAll('[data-dialog-close]').forEach(el=>el.disabled=true);f.setAttribute('aria-busy','true');button.disabled=true;button.textContent=t('处理中…','Working…');error.hidden=true;
  try{await record.onSave(f);if(current===record)closeModal()}
  catch(ex){if(current===record){error.textContent=ex.message;error.hidden=false;error.tabIndex=-1;error.focus()}}
  finally{record.busy=false;f.removeAttribute('aria-busy');if(current===record)dialog.querySelectorAll('[data-dialog-close]').forEach(el=>el.disabled=false);button.disabled=false;button.textContent=previous}
});
export function controls(){return appearanceControls()}
export function paint(){paintControls()}
