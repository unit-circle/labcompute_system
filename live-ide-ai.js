import {t} from './live-base.js';

function explain(error){
  const code=String(error).match(/\bHTTP\s+([45][0-9]{2})\b/)?.[1];
  let detail=t('检查配置或网络','Check settings or network');
  if(error==='TLS')detail=t('安全连接失败','TLS negotiation failed');
  if(error==='config')detail=t('请设置模型和密钥','Set a model and API key');
  if(error==='session')detail=t('账号已变化，请重新登录','Account changed. Sign in again');
  if(error==='timeout')detail=t('请求超时，请重试','Timed out. Retry');
  if(error==='empty')detail=t('未收到建议','No suggestion returned');
  if(error==='invalid')detail=t('响应格式异常','Invalid response');
  if(code==='401')detail=t('核对 API Key','Check your API key');
  if(code==='403')detail=t('检查模型权限','Check model permissions');
  if(code==='402'||code==='429')detail=t('检查额度或稍后重试','Check quota or retry later');
  if(code==='400'||code==='404')detail=t('检查模型 ID 和接口','Check model ID and endpoint');
  return 'AI'+(code?' '+code:'')+' · '+detail;
}

export function attachInlineAI(M,account,active,display){
  const bridge=navigator.userAgent.includes('LabComputeDesktop')&&window.chrome?.webview;
  if(!bridge||!account)return null;
  let enabled=false,disposed=false,statusId,statusTimer,pending,shown,retry=false;
  const update=()=>display(enabled?t('AI 补全已开启','AI suggestions on'):t('AI 补全已关闭','AI suggestions off'),enabled?'on':'off');
  const fail=error=>{retry=true;display(explain(error),'error')};
  function send(msg){
    try{bridge.postMessage(msg);return true}catch{return false}
  }
  function finish(item,text='',cancel=false){
    if(!item||pending!==item)return;
    pending=null;clearTimeout(item.timer);
    for(const sub of item.subscriptions)sub.dispose();
    if(cancel&&item.sent)send({type:'ai-cancel',id:item.id});
    item.resolve(text);
    if(cancel&&!disposed)update();
  }
  function refresh(){
    enabled=false;shown=null;finish(pending,'',true);clearTimeout(statusTimer);
    display(t('正在读取 AI 设置…','Checking AI settings…'),'checking');
    statusId=crypto.randomUUID();
    statusTimer=setTimeout(()=>{statusId=null;fail('timeout')},9000);
    if(!send({type:'ai-status',id:statusId})){clearTimeout(statusTimer);statusId=null;fail('session')}
  }
  function receive({data:msg}){
    if(!msg||typeof msg!=='object'||disposed)return;
    if(msg.type==='ai-changed'){refresh();return}
    if(msg.type==='ai-status'&&statusId&&msg.id===statusId){
      clearTimeout(statusTimer);statusId=null;
      enabled=msg.enabled===true&&msg.account===account;
      if(msg.error||msg.account!==account)fail(msg.error||'session');else update();
      return;
    }
    if(msg.type!=='ai-result'||!pending?.sent||msg.id!==pending.id)return;
    const text=!msg.error&&typeof msg.text==='string'?msg.text:'';
    finish(pending,text);
    if(msg.error==='session')enabled=false;
    if(msg.error)fail(msg.error);
    else if(!text.trim())fail('empty');
    else update();
  }
  bridge.addEventListener('message',receive);refresh();
  const register=()=>M.languages.registerInlineCompletionsProvider({scheme:'labcompute'},{
    async provideInlineCompletions(model,position,context,token){
      if(!enabled||disposed||context.selectedSuggestionInfo||token.isCancellationRequested||model!==active())return {items:[]};
      const id=crypto.randomUUID(),version=model.getVersionId();retry=false;
      const editor=M.editor.getEditors().find(e=>e.getModel()===model);
      if(!editor)return {items:[]};
      const valid=()=>enabled&&!disposed&&!token.isCancellationRequested&&model===active()&&!model.isDisposed()&&
        version===model.getVersionId()&&position.equals(editor.getPosition());
      const explicit=context.triggerKind===M.languages.InlineCompletionTriggerKind.Explicit;
      finish(pending,'',true);shown=null;
      const text=await new Promise(resolve=>{
        const item=pending={id,resolve,sent:false,subscriptions:[]};
        // Monaco can retain an in-flight provider after a cursor move. Stop the
        // provider call immediately rather than spend quota on obsolete context.
        const cancel=()=>finish(item,'',true);
        item.subscriptions.push(token.onCancellationRequested(cancel),editor.onDidDispose(cancel),
          editor.onDidBlurEditorText(cancel),editor.onDidChangeModelContent(cancel),
          editor.onDidChangeCursorPosition(e=>{if(!position.equals(e.position))cancel()}),
          editor.onKeyDown(e=>{if(e.keyCode===M.KeyCode.Escape)cancel()}));
        item.timer=setTimeout(()=>{
          if(!valid()){finish(item);return}
          const at=model.getOffsetAt(position),end=model.getValueLength();
          const prefix=model.getValueInRange(M.Range.fromPositions(model.getPositionAt(Math.max(0,at-3000)),position)).replace(/^[\uDC00-\uDFFF]/,'');
          const suffix=model.getValueInRange(M.Range.fromPositions(position,model.getPositionAt(Math.min(end,at+1000)))).replace(/[\uD800-\uDBFF]$/,'');
          if(!prefix.trim()){
            finish(item);
            if(explicit)display(t('先输入代码或注释','Start with code or a comment'),'on');
            return;
          }
          item.sent=true;
          display(t('AI 正在补全…','AI is completing…'),'loading');
          item.timer=setTimeout(()=>{if(item===pending){finish(item,'',true);fail('timeout')}},25000);
          if(!send({type:'ai-complete',id,account,language:model.getLanguageId(),prefix,suffix})){
            finish(item);fail('session');
          }
        },explicit?0:350);
      });
      return {items:text.trim()&&valid()?[{insertText:text,range:M.Range.fromPositions(position,position)}]:[]};
    },
    handleItemDidShow(result){
      if(!disposed&&enabled&&!pending){shown=result;display(t('Tab 接受 · Esc 取消','Tab accept · Esc dismiss'),'ready')}
    },
    disposeInlineCompletions(result){
      if(shown===result&&!disposed){shown=null;update()}
    }
  });
  let provider=register();
  return {refresh,settings:()=>send({type:'ai-settings'}),
    trigger(editor){
      if(disposed||statusId||!editor||pending?.sent)return;
      if(!enabled){display(t('请在个人 AI 设置中开启补全','Enable AI in personal settings'),'off');return}
      editor.focus();
      editor.trigger('keyboard','hideSuggestWidget',{});
      // Monaco caches an empty explicit result for the same provider and cursor.
      // A user-initiated retry after an error must get a fresh request.
      if(retry){provider.dispose();provider=register()}
      editor.trigger('keyboard','editor.action.inlineSuggest.trigger',{});
    },
    dispose(){disposed=true;clearTimeout(statusTimer);finish(pending,'',true);bridge.removeEventListener('message',receive);provider.dispose()}};
}
