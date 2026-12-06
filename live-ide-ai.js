import {t} from './live-base.js';

export function attachInlineAI(M,account,active,display){
  const bridge=navigator.userAgent.includes('LabComputeDesktop')&&window.chrome?.webview;
  if(!bridge||!account)return null;
  const pending=new Map();
  let enabled=false,disposed=false,statusId;
  const update=()=>display(enabled?t('AI 补全已开启','AI suggestions on'):t('AI 补全已关闭','AI suggestions off'));
  function settle(id,text='',cancel=false){
    const item=pending.get(id);if(!item)return;
    pending.delete(id);clearTimeout(item.timer);item.sub?.dispose();
    if(cancel&&item.sent)bridge.postMessage({type:'ai-cancel',id});
    item.resolve(text);
  }
  function stop(){for(const id of [...pending.keys()])settle(id,'',true)}
  function refresh(){
    enabled=false;stop();update();
    statusId=crypto.randomUUID();
    bridge.postMessage({type:'ai-status',id:statusId});
  }
  function receive(event){
    const msg=event.data;if(!msg||typeof msg!=='object'||disposed)return;
    if(msg.type==='ai-changed'){refresh();return}
    if(msg.type==='ai-status'&&msg.id===statusId){
      enabled=msg.enabled===true&&msg.account===account;update();return;
    }
    if(msg.type==='ai-result'&&pending.has(msg.id)){
      if(msg.error){
        const code=String(msg.error).match(/\bHTTP\s+([45][0-9]{2})\b/)?.[1];
        let detail=t('请检查个人配置或连接','Check personal settings or connection');
        if(msg.error==='TLS')detail=t('TLS 安全连接失败','TLS negotiation failed');
        if(code==='401')detail=t('身份验证失败，请核对 API Key','Authentication failed. Check the API key');
        if(code==='403')detail=t('厂商拒绝访问，请核对账号和模型权限','Access denied. Check account and model permissions');
        if(code==='402'||code==='429')detail=t('检查额度或稍后重试','Check quota or retry later');
        if(code==='400'||code==='404')detail=t('检查模型 ID 和接口','Check model ID and endpoint');
        display('AI'+(code?' '+code:'')+' · '+detail);
      }
      else update();
      settle(msg.id,typeof msg.text==='string'?msg.text:'');
    }
  }
  bridge.addEventListener('message',receive);refresh();
  const provider=M.languages.registerInlineCompletionsProvider({scheme:'labcompute'},{
    async provideInlineCompletions(model,position,context,token){
      if(!enabled||disposed||context.selectedSuggestionInfo||token.isCancellationRequested||model!==active())return {items:[]};
      const id=crypto.randomUUID(),version=model.getVersionId();
      const text=await new Promise(resolve=>{
        const item={resolve,sent:false};pending.set(id,item);
        item.sub=token.onCancellationRequested(()=>settle(id,'',true));
        item.timer=setTimeout(()=>{
          if(!enabled||disposed||model.isDisposed()||model!==active()||version!==model.getVersionId()){settle(id);return}
          const at=model.getOffsetAt(position),end=model.getValueLength();
          const prefix=model.getValueInRange(M.Range.fromPositions(model.getPositionAt(Math.max(0,at-3000)),position));
          const suffix=model.getValueInRange(M.Range.fromPositions(position,model.getPositionAt(Math.min(end,at+1000))));
          if(!prefix.trim()){settle(id);return}
          item.sent=true;item.timer=setTimeout(()=>settle(id,'',true),20000);
          bridge.postMessage({type:'ai-complete',id,account,language:model.getLanguageId(),prefix,suffix});
        },350);
      });
      return {items:text&&enabled&&!token.isCancellationRequested&&model===active()&&version===model.getVersionId()
        ?[{insertText:text,range:M.Range.fromPositions(position,position)}]:[]};
    },
    disposeInlineCompletions(){}
  });
  return {refresh,settings:()=>bridge.postMessage({type:'ai-settings'}),
    dispose(){disposed=true;stop();bridge.removeEventListener('message',receive);provider.dispose()}};
}
