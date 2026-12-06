'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

withPortalBrowser(async(browser,base,server)=>{
  const contexts=[],headers={Origin:base,'X-LabCompute':'1'};
  const profile=await fs.mkdtemp(path.join(path.dirname(server.runtimeConfig),'webview-profile-'));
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
    const fixture={server:base+'/'};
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
    const [status]=await ending;assert.equal(status,0);
  }finally{await Promise.all(contexts.map(c=>c.close()))}
}).catch(error=>{console.error(error.message);process.exitCode=1});
