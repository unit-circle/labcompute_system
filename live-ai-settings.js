import {esc,t,field,input,select} from './live-base.js';
import {prefs} from './appearance.js';

let serial=0;
export function mountAiSettings(shell,signal,account){
 const panel=shell.querySelector('[data-ai-panel]');
 if(!panel)return;
 const bridge=window.chrome.webview;
 const errors={
   model:t('请填写有效的模型 ID。','Enter a valid model ID.'),
   key:t('请填写有效的 API Key，不能包含空格。','Enter an API key without whitespace.'),
   endpoint:t('请输入完整的 HTTPS 地址，本机服务可使用 HTTP。','Use a full HTTPS URL. HTTP is allowed for localhost.'),
   session:t('账号已变化，请重新登录。','Account changed. Sign in again.'),
   local:t('无法读写本机 AI 设置，请重试。','Cannot access local AI settings. Please retry.'),
   tls:t('安全连接失败，请检查代理或证书。','Check your proxy or TLS certificate.'),
   request:t('请求失败或超时，请检查网络和请求地址。','Check your network and endpoint. The request failed or timed out.'),
   invalid:t('返回内容不是有效的代码补全，请核对接口格式。','Invalid completion response. Check the API format.'),
   empty:t('连接成功，但模型没有返回补全内容。','Connected, but no completion was returned.')
 };
 function send(type,fields={}){
   return new Promise((resolve,reject)=>{
     const id='ai-pref-'+Date.now()+'-'+(++serial);
     function end(){
       clearTimeout(timer);bridge.removeEventListener('message',receive);signal.removeEventListener('abort',abort);
     }
     function abort(){end();reject(Error(errors.request))}
     function receive({data}){
       if(data?.type!=='ai-form-result'||data.id!==id)return;
       end();
       if(data.error)reject(Error(data.detail||errors[data.error]||errors.local));
       else resolve(data);
     }
     const timer=setTimeout(abort,type==='ai-form-test'?28000:9000);
     bridge.addEventListener('message',receive);
     signal.addEventListener('abort',abort,{once:true});
     try{bridge.postMessage({type,id,account,english:prefs.lang==='en',...fields})}catch{abort()}
   });
 }
 function render(settings){
   if(signal.aborted||!panel.isConnected)return;
   panel.innerHTML='<form class="ai-inline" autocomplete="off"><fieldset><div class="sectionhead"><h2>'+t('行内代码补全','Inline code completion')+'</h2>'+
     '<label class="ai-toggle"><input type="checkbox" name="enabled">'+t('为当前账号启用','Enable for this account')+'</label></div>'+
     '<div class="ai-grid">'+field(t('厂商','Provider'),select('provider',settings.vendors.map(v=>[v.id,v.label]),settings.provider))+
     field(t('接口格式','API format'),select('protocol',[['responses','Responses'],['chat','Chat Completions']],'responses'))+
     field(t('模型 ID','Model ID'),input('model','','text','maxlength="256" spellcheck="false"'))+'</div>'+
     '<div class="ai-endpoint">'+field(t('API 请求地址','API request URL'),input('endpoint','','text','spellcheck="false" maxlength="2048"'))+
     '<button type="button" class="btn" data-official>'+t('恢复官方地址','Restore official URL')+'</button></div>'+
     field(t('个人 API Key','Personal API key'),'<input type="password" data-secret autocomplete="new-password" maxlength="8192" spellcheck="false">')+
     '<div class="ai-key-info"><span data-key-hint></span><label hidden><input name="erase" type="checkbox">'+t('移除此地址已保存的密钥并关闭补全','Remove this host’s key and disable completion')+'</label></div>'+
     '<p class="net-note">'+t('密钥由 Windows 账户加密保存在本机。开启后将向上述地址发送光标前最多 3,000 个字符和后最多 1,000 个字符。测试使用示例代码，会消耗个人额度。','Your key is encrypted locally with your Windows account. Completions send up to 3,000 characters before and 1,000 after the cursor to this URL. Tests send sample code and use your quota.')+'</p>'+
     '<div class="net-footer"><button type="button" class="btn" data-probe>'+t('测试补全','Test completion')+'</button><span role="status"></span>'+
     '<button type="button" class="btn" data-undo>'+t('取消','Cancel')+'</button><button type="submit" class="btn primary">'+t('保存设置','Save settings')+'</button></div></fieldset></form>';
   const form=panel.querySelector('form'),f=form.elements,secret=form.querySelector('[data-secret]'),probe=form.querySelector('[data-probe]');
   const vendor=()=>settings.vendors.find(v=>v.id===f.provider.value);
   const status=(message,error=false)=>{
     const label=form.querySelector('[role=status]');label.textContent=message;label.classList.toggle('net-error',error);
   };
   let host,version=0,lookup;
   function keyState(saved){
     f.erase.parentElement.hidden=!saved;
     form.querySelector('[data-key-hint]').textContent=saved?t('此地址已有密钥，留空继续使用。','A saved key is available. Leave blank to keep it.'):t('更换厂商或主机时需单独配置密钥。','Each provider and host has a separate key.');
   }
   function options(){return {provider:f.provider.value,endpoint:f.endpoint.value.trim(),chat:f.protocol.value==='chat'}}
   function destination(){
     let origin;
     try{origin=new URL(f.endpoint.value).origin}catch{origin=''}
     if(host===origin)return;
     host=origin;secret.value='';f.erase.checked=false;secret.disabled=false;
     clearTimeout(lookup);const current=++version;
     keyState(false);
     if(origin)lookup=setTimeout(async()=>{
       try{
         const data=await send('ai-form-key',options());
         if(version===current)keyState(data.hasKey);
       }catch{}
     },350);
   }
   function load(){
     clearTimeout(lookup);version++;
     const v=vendor();f.model.value=v.model;f.endpoint.value=v.url;
     f.protocol.closest('label').hidden=v.id!=='openai';f.protocol.value=v.chat?'chat':'responses';
     host=new URL(v.url).origin;secret.value='';secret.disabled=false;f.erase.checked=false;keyState(v.hasKey);
   }
   f.enabled.checked=settings.enabled;load();
   f.provider.onchange=load;
   f.endpoint.oninput=destination;
   f.erase.onchange=()=>{secret.value='';secret.disabled=f.erase.checked;if(f.erase.checked)f.enabled.checked=false};
   f.enabled.onchange=()=>{if(f.enabled.checked){f.erase.checked=false;secret.disabled=false}};
   f.protocol.onchange=()=>{
     const v=vendor();
     if([v.chatUrl,v.official].includes(f.endpoint.value))f.endpoint.value=options().chat?v.chatUrl:v.official;
     destination();
   };
   form.oninput=()=>status('');
   form.querySelector('[data-official]').onclick=()=>{f.endpoint.value=options().chat?vendor().chatUrl:vendor().official;destination();status('')};
   form.querySelector('[data-undo]').onclick=()=>{clearTimeout(lookup);secret.value='';render(settings)};
   signal.addEventListener('abort',()=>{clearTimeout(lookup);secret.value=''},{once:true});
   async function apply(test){
     const lock=form.querySelector('fieldset');
     if(lock.disabled)return;
     lock.disabled=true;
     status(test?t('正在测试…','Testing…'):t('正在保存…','Saving…'));
     try{
       const data=await send(test?'ai-form-test':'ai-form-save',{...options(),model:f.model.value.trim(),enabled:f.enabled.checked,erase:f.erase.checked,replacement:secret.value});
       if(test)status(t('测试通过，已收到补全。','Completion received.')+
         (data.characters?t('共 '+data.characters+' 个字符。',' '+data.characters+' characters.'):'')+
         t('保存并启用后，在编辑器点「立即补全」，按 Tab 接受建议。',' Save and enable, then click Suggest in the editor. Press Tab to accept.'));
       else{
         clearTimeout(lookup);secret.value='';render(data.settings);
         if(panel.isConnected)panel.querySelector('[role=status]').textContent=t('设置已保存','Settings saved');
       }
     }catch(e){status(e.message,true)}
     finally{lock.disabled=false}
   }
   form.onsubmit=e=>{e.preventDefault();void apply(false)};
   probe.onclick=()=>apply(true);
 }
 send('ai-form-read').then(data=>render(data.settings)).catch(e=>{
   if(!signal.aborted)panel.innerHTML='<p role="alert">'+esc(e.message)+'</p><button class="btn" data-action="refresh">'+t('重试','Retry')+'</button>';
 });
}
