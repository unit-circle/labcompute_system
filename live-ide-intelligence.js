import {api,projectPath,t} from './live-base.js';

// LSP and Monaco both count columns in UTF-16. Only their indexing differs.
function range(monaco,value){
  return new monaco.Range(value.start.line+1,value.start.character+1,value.end.line+1,value.end.character+1);
}
function projectFile(uri){
  try{
    const url=new URL(uri);
    if(url.protocol!=='project:'||url.host||url.search||url.hash)return null;
    const path=decodeURIComponent(url.pathname).slice(1);
    return path&&!path.includes('\\')&&path.split('/').every(part=>part&&part!=='.'&&part!=='..')?path:null;
  }catch{return null}
}
const completionKinds=['Text','Method','Function','Constructor','Field','Variable','Class','Interface','Module',
  'Property','Unit','Value','Enum','Keyword','Snippet','Color','File','Reference','Folder','EnumMember',
  'Constant','Struct','Event','Operator','TypeParameter'];
const builtins=('abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip __import__').split(' ');
function documentation(value){return typeof value==='string'?value:value?.value}

export function attachIntelligence(monaco,session){
  const disposables=[],requests=new Set();
  const markers='labcompute-pyright';
  let timer,stamp=0;
  async function query(method,model,position,token){
    const file=session.fileFor(model);
    if(!file?.path||model.getLanguageId()!=='python')return null;
    const controller=new AbortController();
    if(token?.isCancellationRequested)return null;
    const subscription=token?.onCancellationRequested(()=>controller.abort());
    requests.add(controller);
    const version=model.getVersionId();
    try{
      const response=await api(projectPath(file.project.id)+'/intelligence',{method:'POST',signal:controller.signal,
        body:{method,path:file.path,text:model.getValue(),line:position.lineNumber-1,character:position.column-1}});
      if(model.isDisposed()||version!==model.getVersionId()||controller.signal.aborted)return null;
      session.serviceState(response.available?'Pyright':t('代码分析未就绪','Code analysis unavailable'),response.detail);
      return response.available?response.result:null;
    }catch(error){
      if(!controller.signal.aborted)session.serviceState(t('代码分析未就绪','Code analysis unavailable'),error.message);
      return null;
    }finally{requests.delete(controller);subscription?.dispose()}
  }
  disposables.push(monaco.languages.registerCompletionItemProvider('python',{
    triggerCharacters:['.'],
    async provideCompletionItems(model,position,context,token){
      const word=model.getWordUntilPosition(position);
      const fallback=new monaco.Range(position.lineNumber,word.startColumn,position.lineNumber,position.column);
      const kinds=monaco.languages.CompletionItemKind;
      const before=model.getLineContent(position.lineNumber).slice(0,word.startColumn-1);
      const local=word.word&&!before.endsWith('.')?builtins.filter(name=>name.startsWith(word.word)).map(name=>({
        label:name,kind:kinds.Function,insertText:name,detail:'Python · built-in',range:fallback,sortText:'1'+name
      })):[];
      // Offer the exact built-in prefix before doing any network work.
      if(word.word==='pr'&&local.length)return {incomplete:true,suggestions:local};
      // Keep common builtins responsive while the remote language server starts.
      let timeout;
      const remote=query('completion',model,position,token);
      const result=local.length?await Promise.race([remote,new Promise(resolve=>{timeout=setTimeout(()=>resolve(null),120)})]):await remote;
      clearTimeout(timeout);
      const suggestions=(result?.items??result??[]).map(item=>{
        const editRange=item.textEdit?.range??item.textEdit?.replace;
        return {label:item.label,kind:kinds[completionKinds[item.kind-1]]??kinds.Text,detail:item.detail,
          documentation:documentation(item.documentation),insertText:item.textEdit?.newText??item.insertText??item.label,
          insertTextRules:item.insertTextFormat===2?monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet:undefined,
          sortText:item.sortText,filterText:item.filterText,range:editRange?range(monaco,editRange):fallback};
      });
      const labels=new Set(suggestions.map(item=>item.label));
      return {incomplete:!result||!!result.isIncomplete,suggestions:suggestions.concat(local.filter(item=>!labels.has(item.label)))};
    }
  }));
  disposables.push(monaco.languages.registerSignatureHelpProvider('python',{
    signatureHelpTriggerCharacters:['(', ','],signatureHelpRetriggerCharacters:[','],
    async provideSignatureHelp(model,position,token){
      const value=await query('signature',model,position,token);
      if(!value?.signatures?.length)return null;
      return {dispose(){},value:{activeSignature:value.activeSignature??0,activeParameter:value.activeParameter??0,
        signatures:value.signatures.map(s=>({label:s.label,documentation:documentation(s.documentation),
          parameters:(s.parameters??[]).map(p=>({label:p.label,documentation:documentation(p.documentation)}))}))}};
    }
  }));
  disposables.push(monaco.languages.registerDefinitionProvider('python',{
    async provideDefinition(model,position,token){
      const result=await query('definition',model,position,token);
      return (Array.isArray(result)?result:result?[result]:[]).flatMap(def=>{
        const path=projectFile(def.uri??def.targetUri),location=def.range??def.targetSelectionRange;
        return path&&location?[{uri:session.uri(path),range:range(monaco,location)}]:[];
      });
    }
  }));
  disposables.push(monaco.editor.registerEditorOpener({
    async openCodeEditor(_source,uri,location){
      if(uri.scheme!=='labcompute'||uri.authority!==session.authority)return false;
      const path=uri.path.slice(1);
      await session.open(path,location);
      return true;
    }
  }));
  function diagnose(model){
    clearTimeout(timer);
    const generation=++stamp;
    if(!model||!session.fileFor(model)?.path||model.getLanguageId()!=='python')return;
    timer=setTimeout(async()=>{
      const data=await query('diagnostics',model,{lineNumber:1,column:1});
      if(model.isDisposed()||generation!==stamp)return;
      const levels=monaco.MarkerSeverity;
      monaco.editor.setModelMarkers(model,markers,(data?.items??data??[]).map(issue=>({
        ...range(monaco,issue.range),severity:([levels.Error,levels.Warning,levels.Info,levels.Hint])[issue.severity-1]??levels.Info,
        message:issue.message,source:issue.source??'Pyright'
      })));
    },600);
  }
  return {diagnose,dispose(){
    clearTimeout(timer);stamp++;
    for(const request of requests)request.abort();
    for(const disposable of disposables)disposable.dispose();
  }};
}
