'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createServer}=require('node:http');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

withPortalBrowser(async(browser,base,server)=>{
  const contexts=[],headers={Origin:base,'X-LabCompute':'1'};
  const profile=await fs.mkdtemp(path.join(path.dirname(server.runtimeConfig),'webview-profile-'));
  // Only the disposable WebView profile uses this loopback fixture, never a real AI provider.
  const probes=[];
  const provider=createServer(async(req,res)=>{
    try{
      if(req.method!=='POST'||req.url!=='/fixture-completion'||req.headers.authorization!=='Bearer disposable-local-probe'){
        res.writeHead(403).end();return;
      }
      let body='';
      for await(const chunk of req)body+=chunk;
      const {model,prompt,suffix}=JSON.parse(body);
      if(model!=='loopback-test'||!prompt||typeof suffix!=='string'){res.writeHead(400).end();return}
      probes.push(prompt.endsWith('    return ')?'test':prompt.endsWith('# local probe ')?'editor':'other');
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({choices:[{text:'NATIVE_COMPLETION'}]}));
    }catch{res.writeHead(400).end()}
  });
  provider.listen(0,'127.0.0.1');await once(provider,'listening');
  try{
    async function actor(name){
      const context=await browser.newContext();contexts.push(context);
      const http=context.request,credentials={username:name,password:newPassword()};
      async function post(route,data){const r=await http.post(base+'/api'+route,{headers,data});assert.ok(r.ok(),route);return r}
      return {context,http,credentials,post};
    }
    const first=await actor('nativefirst'),second=await actor('nativesecond');
    await first.post('/setup',first.credentials);await first.post('/auth/login',first.credentials);
    const temporary=newPassword();
    await first.post('/accounts',{id:second.credentials.username,label:'Native QA',password:temporary});
    await second.post('/auth/login',{username:second.credentials.username,password:temporary});
    await second.post('/auth/password',{current_password:temporary,new_password:second.credentials.password});
    await second.post('/auth/login',second.credentials);
    const fixture={server:base+'/',ai:'http://127.0.0.1:'+provider.address().port+'/fixture-completion'};
    for(const [prefix,a] of [['first',first],['second',second]]){
      const p=await (await a.post('/projects',{name:'双臂协同装配'})).json();
      const files={
        'main.py':[
          '"""评估双臂装配过程中记录的末端位姿。"""','','from pathlib import Path','from statistics import mean','',
          'import kinematics','','','def evaluate(samples: list[float], target: float) -> dict[str, float]:',
          '    """以米为单位统计末端误差。"""','    errors = [kinematics.target_error(point, target) for point in samples]',
          '    return {','        "mean_error": mean(errors),','        "max_error": max(errors),','    }','','',
          'def save_result(output: Path, summary: dict[str, float]) -> None:',
          '    output.parent.mkdir(parents=True, exist_ok=True)','    with output.open("w", encoding="utf-8") as stream:',
          '        for name, value in summary.items():','            print(name, value, file=stream)','','',
          'if __name__ == "__main__":','    samples = [0.021, 0.018, 0.015]','    summary = evaluate(samples, target=0.016)',
          '    save_result(Path("outputs") / "alignment.txt", summary)',''].join('\n'),
        'kinematics.py':['def target_error(position: float, target: float) -> float:', '    return abs(target - position)','',
          'def target_offset(position: float, target: float) -> float:','    return target - position',''].join('\n'),
        'README.md':'# 双臂协同装配\n','calibration.yaml':'tolerance: 0.003\n'
      };
      for(const [file,content] of Object.entries(files)){
        const r=await a.http.put(base+'/api/projects/'+p.id+'/file',{headers,data:{path:file,content,etag:null}});
        assert.ok(r.ok());
      }
      fixture[prefix+'Project']=p.id;
      fixture[prefix+'Session']=(await a.context.cookies(base+'/api')).find(c=>c.name==='labcompute_session').value;
    }
    const exe=process.env.LABCOMPUTE_NATIVE_TEST_EXE||path.join(__dirname,'../.build/desktop/DesktopEditorWindowTest.exe');
    const app=spawn(exe,[profile],{cwd:path.dirname(exe),stdio:['pipe','inherit','inherit'],windowsHide:true});
    const ending=once(app,'exit');app.stdin.end(JSON.stringify(fixture)+'\n');
    const [status]=await ending;
    if(status!==0)console.error('AI fixture requests:',probes);
    assert.equal(status,0);
    assert.ok(probes.includes('test')&&probes.includes('editor'),'Missing native probe or completion request');
  }finally{provider.close();provider.closeAllConnections();await Promise.all(contexts.map(c=>c.close()))}
}).catch(error=>{console.error(error.message);process.exitCode=1});
