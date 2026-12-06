'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

if(!fs.existsSync(path.join(__dirname,'../desktop/ide/dist/editor.js')))throw Error('Build desktop/ide before this test.');
withPortalBrowser(async(browser,base)=>{
  const ctx=await browser.newContext({viewport:{width:1340,height:820},userAgent:'LabComputeDesktop/test'});
  try{
    const page=await ctx.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(9000);
    await page.addInitScript(()=>{
      const events=new EventTarget(),test=window.aiTest={enabled:false,requests:[]};
      const send=data=>queueMicrotask(()=>events.dispatchEvent(new MessageEvent('message',{data})));
      Object.defineProperty(window.chrome,'webview',{value:{
        addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events),
        postMessage(msg){
          if(msg.type==='ai-status')send({type:'ai-status',id:msg.id,account:'desktopcheck',enabled:test.enabled});
          if(msg.type==='ai-settings'){test.enabled=!test.enabled;send({type:'ai-changed'})}
          if(msg.type==='ai-complete'){test.requests.push(msg);send({type:'ai-result',id:msg.id,text:'AI_PROBE'})}
        }
      }});
    });
    const headers={Origin:base,'X-LabCompute':'1'},credentials={username:'desktopcheck',password:newPassword()};
    for(const suffix of ['/setup','/auth/login'])assert.ok((await ctx.request.post(base+'/api'+suffix,{headers,data:credentials})).ok());
    const p=await (await ctx.request.post(base+'/api/projects',{headers,data:{name:'Desktop editor fixture'}})).json();
    const api=base+'/api/projects/'+p.id;
    async function create(file,content){assert.ok((await ctx.request.put(api+'/file',{headers,data:{path:file,content,etag:null}})).ok())}
    await create('main.py','import helper\r\n');await create('helper.py','def solve():\n    return 1\n');
    await page.goto(base+'/#editor?'+new URLSearchParams({id:p.id,path:'main.py'}));
    const editor=()=>page.locator('.monaco-editor').first();
    const clickEditor=async()=>{await editor().locator('.view-lines').click({position:{x:45,y:8}})};
    await editor().waitFor();await clickEditor();await page.keyboard.press('Control+End');await page.keyboard.type('pr');
    await page.getByRole('option',{name:/^print\b/}).first().waitFor();
    await page.keyboard.press('Tab');
    await page.waitForFunction(()=>document.querySelector('[name=editorcode]').value.endsWith('print'));
    await page.keyboard.press('Shift+Home');await page.keyboard.press('Backspace');
    await page.keyboard.type('helper.');
    await page.getByRole('option',{name:/solve/}).waitFor({timeout:18000});await page.keyboard.press('Escape');
    assert.ok((await page.getByRole('tab',{name:/main\.py/}).innerText()).includes('●'));
    await page.locator('[data-ide=runtime]').click();
    await page.getByRole('dialog').locator('select[name=runtime_id]').waitFor();
    await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('[data-ide=device]').click();
    await page.getByRole('dialog').locator('select[name=preferred_device]').waitFor();
    await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
    assert.ok(await page.locator('[name=editorcode]').inputValue().then(v=>v.endsWith('helper.')));
    await page.locator('[data-file-path="helper.py"]').click();
    await page.getByRole('tab',{name:'helper.py',exact:true}).waitFor();
    await page.getByRole('tab',{name:/main\.py/}).click();
    await page.waitForFunction(()=>document.querySelector('[name=editorcode]').value.includes('helper.'));
    await clickEditor();await page.keyboard.press('Control+End');await page.keyboard.type('solve');
    await page.locator('[data-act="editorsave"]').click();
    await page.waitForFunction(()=>document.querySelector('[data-editor-status]').textContent==='已保存');
    assert.equal((await (await ctx.request.get(api+'/file',{params:{path:'main.py'}})).json()).content,'import helper\r\nhelper.solve');
    await clickEditor();await page.keyboard.press('Control+End');await page.keyboard.press('ArrowLeft');await page.keyboard.press('F12');
    await page.waitForURL('**/*path=helper.py');
    const area=page.locator('.ide-document'),tree=page.locator('.ide-explorer');
    assert.ok((await area.boundingBox()).width>(await tree.boundingBox()).width*3);
    await page.locator('[data-ide="logs"]').click();
    await page.locator('[data-ide="output"]').getByText('这个项目暂无任务。').waitFor();
    await page.getByText('运行目录：/workspace（当前项目）').waitFor();
    assert.match(await page.getByRole('link',{name:'查看结果文件'}).getAttribute('href'),/tab=files/);
    await page.locator('[data-ide="run"]').click();
    await page.locator('[data-ide="logtext"]').getByText('当前服务器未启用项目隔离会话。').waitFor();
    await page.route('**/jupyter', route=>route.fulfill({json:{available:true,state:'RUNNING',transport:'ssh'}}));
    let submitted;
    await page.route('**/run/*', route=>{
      if(route.request().method()==='POST')submitted=route.request().postDataJSON().path;
      return route.fulfill({json:{output:'42\n',python:'/workspace/env/bin/python',exit_code:0}});
    });
    await page.locator('[data-ide="run"]').click();
    await page.waitForFunction(()=>document.querySelector('[data-ide="logtext"]').textContent.includes('退出码 0'));
    assert.equal(submitted,'helper.py');
    assert.equal(await page.evaluate(()=>window.aiTest.requests.length),0);
    await page.locator('[data-ide="ai"]').click();
    await page.locator('[data-ide="ai"]').getByText('AI 补全已开启').waitFor();
    await clickEditor();await page.keyboard.press('Control+End');await page.keyboard.type('# ');
    await page.locator('.ghost-text-decoration').first().waitFor();
    await page.keyboard.press('Tab');
    await page.waitForFunction(()=>document.querySelector('[name=editorcode]').value.endsWith('# AI_PROBE'));
    const requests=await page.evaluate(()=>window.aiTest.requests.map(msg=>({
      shape:Object.keys(msg).sort(),prefixLength:msg.prefix.length,suffixLength:msg.suffix.length})));
    assert.ok(requests.length>0);
    for(const request of requests){
      assert.deepEqual(request.shape,['account','id','language','prefix','suffix','type']);
      assert.ok(request.prefixLength<=3000&&request.suffixLength<=1000);
    }
    await page.locator('[data-act=editorsave]').click();
    await page.waitForFunction(()=>document.querySelector('[data-editor-status]')?.textContent==='已保存');
    await page.goto(base+'/?ide=1#project?id='+p.id+'&tab=files');
    submitted=null;
    await page.locator('[data-action=file-run][data-id="helper.py"]').click();
    await page.waitForFunction(()=>document.querySelector('[data-ide=logtext]')?.textContent.includes('退出码 0'));
    assert.equal(submitted,'helper.py');
    submitted=null;await page.reload();
    await page.locator('[data-ide=run]').waitFor();
    assert.equal(submitted,null);
    assert.deepEqual(errors,[]);
    console.log('PASS Monaco desktop, tabs retaining drafts, completion, F12, saved CRLF, layout, run/logs and scoped opt-in inline suggestions.');
  }finally{await ctx.close()}
}).catch(err=>{console.error(err);process.exitCode=1});
