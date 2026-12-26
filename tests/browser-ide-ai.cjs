'use strict';
// Real Monaco and portal. Only the native message peer is simulated; the
// companion native test covers the packaged C# bridge against a loopback stub.
const assert=require('node:assert/strict');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');
withPortalBrowser(async(browser,base)=>{
  const ctx=await browser.newContext({viewport:{width:1440,height:920},userAgent:'LabComputeDesktop/test'});
  try{
    const page=await ctx.newPage(),errors=[];
    page.setDefaultTimeout(6500);
    page.on('pageerror',err=>{
      // Monaco 0.58 cancels its own queued accessibility signal if a newer
      // suggestion replaces it. Never suppress application or provider errors.
      if(err.name==='Canceled'&&err.message==='Canceled'&&err.stack.includes('/ide-assets/editor.js:')&&
         !err.stack.includes('/live-'))return;
      errors.push(err.message);
    });
    await page.addInitScript(()=>{
      const bridge=new EventTarget();
      const test=window.aiFixture={requests:[],cancelled:[],enabled:false,account:'inlinecheck'};
      test.send=data=>queueMicrotask(()=>bridge.dispatchEvent(new MessageEvent('message',{data})));
      bridge.postMessage=msg=>{
        if(msg.type==='ai-status')test.send({type:'ai-status',id:msg.id,enabled:test.enabled,account:test.account});
        if(msg.type==='ai-complete')test.requests.push(msg);
        if(msg.type==='ai-cancel')test.cancelled.push(msg.id);
      };
      Object.defineProperty(window.chrome,'webview',{value:bridge});
    });
    const headers={Origin:base,'X-LabCompute':'1'},credentials={username:'inlinecheck',password:newPassword()};
    for(const suffix of ['/setup','/auth/login'])assert.ok((await ctx.request.post(base+'/api'+suffix,{headers,data:credentials})).ok());
    const p=await (await ctx.request.post(base+'/api/projects',{headers,data:{name:'AI fixture'}})).json();
    const content='def add(a, b):\n    return ';
    assert.ok((await ctx.request.put(base+'/api/projects/'+p.id+'/file',{headers,data:{path:'main.py',content,etag:null}})).ok());
    await page.goto(base+'/#editor?'+new URLSearchParams({id:p.id,path:'main.py'}));
    const state=s=>page.locator('[data-ide=ai][data-state="'+s+'"]').waitFor();
    const button=page.locator('[data-ide=ai-trigger]');
    const trigger=()=>button.click();
    const respond=data=>page.evaluate(data=>aiFixture.send({type:'ai-result',id:aiFixture.requests.at(-1).id,...data}),data);
    const change=data=>page.evaluate(data=>{Object.assign(aiFixture,data);aiFixture.send({type:'ai-changed'})},data);
    await state('off');
    await trigger();
    assert.equal(await page.evaluate(()=>aiFixture.requests.length),0);
    await change({enabled:true,account:'other'});await state('error');
    await trigger();
    assert.equal(await page.evaluate(()=>aiFixture.requests.length),0);
    await change({account:'inlinecheck'});await state('on');
    await page.evaluate(async()=>{
      const {editor}=await import('/ide-assets/editor.js');
      const e=window.testEditor=editor.getEditors()[0],d=e.getModel();
      e.setPosition(d.getPositionAt(d.getValueLength()));e.focus();
    });
    await page.keyboard.press('Alt+Backslash');await state('loading');
    assert.equal(await page.evaluate(()=>aiFixture.requests.at(-1).prefix),content);
    await respond({text:'a + b'});await state('ready');
    await page.locator('.ghost-text-decoration').first().waitFor();
    // Let Monaco finish its 50 ms accessibility announcement before accepting.
    await page.waitForTimeout(120);
    await page.keyboard.press('Tab');
    await page.waitForFunction(()=>testEditor.getValue().endsWith('return a + b'));
    await page.keyboard.type(' # ');
    await state('loading');
    const stale=await page.evaluate(()=>aiFixture.requests.at(-1).id);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(id=>aiFixture.cancelled.includes(id),stale);
    await respond({id:stale,text:'STALE'});
    assert.ok(!(await page.evaluate(()=>testEditor.getValue())).includes('STALE'));
    await page.keyboard.press('Control+End');await trigger();await state('loading');
    await respond({error:'HTTP 401'});await state('error');
    assert.match(await page.locator('[data-ide=ai]').innerText(),/401/);
    await trigger();await state('loading');
    await respond({text:'sample'});await state('ready');
    await page.waitForTimeout(120);
    await page.keyboard.press('Escape');await state('on');
    assert.ok(!(await page.evaluate(()=>testEditor.getValue())).includes('sample'));
    assert.equal(await page.evaluate(()=>aiFixture.requests.length),4,'Each trigger should send only one request');
    assert.deepEqual(errors,[]);
    console.log('PASS Monaco AI: opt-in, account mismatch, Alt+Backslash, Tab, cancellation, stale result, HTTP 401, retry, Escape.');
  }finally{await ctx.close()}
}).catch(err=>{console.error(err);process.exitCode=1});
