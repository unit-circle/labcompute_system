'use strict';

const assert = require('node:assert/strict');
const {withPortalBrowser,newPassword} = require('./browser-smoke.cjs');

withPortalBrowser(async (browser,base)=>{
  const context=await browser.newContext();
  try{
    const page=await context.newPage(),other=await context.newPage(),errors=[];
    for(const tab of [page,other]){
      tab.setDefaultTimeout(7000);
      tab.on('pageerror',e=>errors.push(e.message));
    }
    const headers={Origin:base,'X-LabCompute':'1'},credentials={username:'editcheck',password:newPassword()};
    for(const url of ['/setup','/auth/login']){
      assert.ok((await context.request.post(base+'/api'+url,{headers,data:credentials})).ok());
    }
    const project=await (await context.request.post(base+'/api/projects',{headers,data:{name:'Editor recovery'}})).json();
    const api=base+'/api/projects/'+project.id;
    const read=async path=>(await context.request.get(api+'/file',{params:{path}})).json();
    const create=async(path,content)=>{
      assert.ok((await context.request.put(api+'/file',{headers,data:{path,content,etag:null}})).ok());
    };
    await context.request.post(api+'/folders',{headers,data:{path:'src'}});
    const path='src/run.py',url=base+'/#editor?'+new URLSearchParams({id:project.id,path});
    await create(path,'first\r\nsecond\r\n');
    const code=tab=>tab.locator('[name=editorcode]'),filename=page.locator('[name=editorname]');
    const save=async(tab,status=200)=>{
      const result=tab.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===api+'/file');
      await tab.locator('[data-act=editorsave]').click();
      assert.equal((await result).status(),status);
      if(status===200)await tab.waitForFunction(()=>document.querySelector('[data-editor-status]')?.textContent==='已保存');
    };
    await page.goto(url);await code(page).waitFor();
    assert.equal(await page.locator('.sidebar').count(),0);
    await code(page).fill('first updated\nsecond\n');await save(page);
    assert.equal((await read(path)).content,'first updated\r\nsecond\r\n');
    await other.goto(url);await code(other).fill('from another tab\n');await save(other);
    await code(page).fill('keep this draft\n');await save(page,409);
    await page.locator('[data-act=language]').click();
    await page.getByRole('button',{name:'Save a copy…'}).waitFor();
    assert.equal(await code(page).inputValue(),'keep this draft\n');
    await page.locator('[data-act=language]').click();

    const dialog=page.locator('dialog[open]'),copy=page.getByRole('button',{name:'另存副本…'});
    await copy.click();await dialog.locator('[name=copyname]').fill('run.py');
    await dialog.locator('[type=submit]').click();await dialog.getByRole('alert').waitFor();
    await create('src/taken.py','occupied');
    await dialog.locator('[name=copyname]').fill('taken.py');await dialog.locator('[type=submit]').click();
    await dialog.getByText('当前目录下已存在同名文件。').waitFor();
    assert.equal((await read('src/taken.py')).content,'occupied');
    await dialog.locator('[name=copyname]').fill('recovered.py');await dialog.locator('[type=submit]').click();
    await page.waitForURL('**/*path=src%2Frecovered.py');
    assert.equal((await read(path)).content,'from another tab\r\n');
    assert.equal((await read('src/recovered.py')).content,'keep this draft\r\n');
    await filename.fill('renamed.py');await save(page);
    assert.equal(new URL(await page.locator('a[download]').getAttribute('href'),base).searchParams.get('path'),'src/renamed.py');

    // A real write in the second tab invalidates the open revision in the first tab.
    await other.goto(page.url());
    await other.waitForFunction(()=>document.querySelector('[name=editorname]')?.value==='renamed.py');
    await code(other).fill('newest revision\n');await save(other);
    await code(page).fill('discard only when confirmed');await save(page,409);
    await page.getByRole('button',{name:'重新打开原文件…'}).click();
    await dialog.getByRole('button',{name:'取消'}).click();
    assert.equal(await code(page).inputValue(),'discard only when confirmed');
    await page.getByRole('button',{name:'重新打开原文件…'}).click();
    await dialog.getByRole('button',{name:'载入服务器版本'}).click();
    await page.waitForFunction(()=>document.querySelector('[name=editorcode]')?.value==='newest revision\n');
    await code(page).fill('after reload');await save(page);

    // Wait for the real upload to finish on the server, delay just its HTTP response.
    await page.locator('[data-act=editorback]').click();
    await page.getByRole('button',{name:'上传文件'}).click();
    let arrived,release;
    const uploaded=new Promise(resolve=>{arrived=resolve}),hold=new Promise(resolve=>{release=resolve});
    const binary=Buffer.from([0xff,0,6,0x20,0x80]);
    await page.route('**/upload?**',async route=>{
      const response=await route.fetch();arrived();await hold;await route.fulfill({response});
    });
    await dialog.locator('input[type=file]').setInputFiles({name:'raw.bin',mimeType:'application/octet-stream',buffer:binary});
    await dialog.locator('[type=submit]').click();await uploaded;await page.goBack();await code(page).waitFor();
    await code(page).fill('draft while upload finishes');
    const complete=page.waitForResponse(r=>r.url().startsWith(api+'/upload?'));
    release();await complete;await page.waitForLoadState('networkidle');
    assert.equal(await code(page).inputValue(),'draft while upload finishes','An upload from another view must not reload the editor');
    await save(page);
    assert.deepEqual(await (await context.request.get(api+'/download',{params:{path:'src/raw.bin'}})).body(),binary);
    await page.reload();await code(page).waitFor();
    assert.equal(await code(page).inputValue(),'draft while upload finishes');
    await create('mixed.txt','one\r\ntwo\nthree\rfour\r\n');
    await page.goto(base+'/#editor?'+new URLSearchParams({id:project.id,path:'mixed.txt'}));
    await page.waitForFunction(()=>document.querySelector('[name=editorname]')?.value==='mixed.txt');
    await code(page).fill('prefix\none\ntwo\nthree\nfour\n');await save(page);
    assert.equal((await read('mixed.txt')).content,'prefix\r\none\r\ntwo\nthree\rfour\r\n');

    await code(page).fill('expired-session draft');
    await context.request.post(base+'/api/auth/logout',{headers});
    await save(page,401);
    await page.getByText('登录已过期。请先复制未保存的内容，再重新登录。').waitFor();
    assert.equal(await code(page).inputValue(),'expired-session draft');
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
}).then(()=>console.log('PASS editor conflict recovery, concurrent upload/navigation, line endings, rename/download and expired session.'))
  .catch(e=>{console.error(e.stack);process.exitCode=1});
