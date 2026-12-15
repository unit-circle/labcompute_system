'use strict';

const assert=require('node:assert/strict');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

async function exercise(browser,base){
  const context=await browser.newContext({viewport:{width:390,height:800}});
  try{
    const headers={'X-LabCompute':'1',Origin:base};
    const account={username:'previewmember',password:newPassword()};
    assert.equal((await context.request.post(base+'/api/setup',{headers,data:account})).status(),201);
    assert.equal((await context.request.post(base+'/api/auth/login',{headers,data:account})).status(),200);
    const created=await context.request.post(base+'/api/projects',{headers,data:{name:'File review'}});
    assert.equal(created.status(),201);
    const project=(await created.json()).id;
    const filesUrl=base+'/#project?id='+project+'&tab=files';
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2X8AAAAASUVORK5CYII=','base64');
    const binary=Buffer.from([0,2,8,0,210,9,255]);
    const header='epoch,loss <per project>\n';
    const log=Buffer.from(header+('0,0.175,'.repeat(80)+'\n').repeat(6800)+'training finished\n');
    assert.ok(log.length>4*1024*1024);
    for(const [name,content] of [['model.pt',binary],['metrics.log',log],['result.png',png]]){
      const written=await context.request.post(base+'/api/projects/'+project+'/upload',{headers,params:{path:name},data:content});
      assert.equal(written.status(),201);
    }
    const page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(7000);
    await page.goto(filesUrl);
    async function open(name){
      await page.locator('.live-files').getByRole('link',{name:new RegExp(name.replaceAll('.','\\.'))}).first().click();
      const heading=page.getByRole('heading',{name,exact:true});
      await heading.waitFor();
      const box=await heading.boundingBox();
      assert.ok(box&&box.width>8&&box.height>8,'File name should be visible on mobile');
      assert.equal(await page.locator('.sidebar, dialog[open], textarea[name=editorcode]').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    }
    const back=page.getByRole('button',{name:'返回文件列表'});
    await open('result.png');
    await page.waitForFunction(()=>document.querySelector('.preview-raster')?.naturalWidth===1);
    await page.reload();
    await page.getByRole('img',{name:'result.png'}).waitFor();
    await back.click();
    await page.locator('.live-files').getByRole('link',{name:/metrics\.log/}).first().click();
    const code=page.getByRole('textbox',{name:'代码内容'});
    assert.ok(await code.isEditable());
    assert.ok((await code.inputValue())===log.toString());
    await code.press('Control+End');
    const edited='run verified';
    await page.keyboard.insertText(edited);
    const save=page.waitForResponse(r=>r.url()===base+'/api/projects/'+project+'/file'&&r.request().method()==='PUT');
    await page.locator('[data-act=editorsave]').click();
    assert.equal((await save).status(),200);
    await page.waitForFunction(()=>document.querySelector('[data-editor-status]')?.textContent==='已保存');
    const saved=await context.request.get(base+'/api/projects/'+project+'/file',{params:{path:'metrics.log'}});
    assert.ok((await saved.json()).content===log.toString()+edited);
    await back.click();
    await open('model.pt');
    const url=await page.getByRole('link',{name:'下载原文件'}).getAttribute('href');
    assert.deepEqual(await (await context.request.get(new URL(url,base).href)).body(),binary);
    await page.locator('[data-act=language]').click();
    await page.getByRole('link',{name:'Download original'}).waitFor();
    await page.getByRole('button',{name:'Delete file'}).click();
    await page.getByRole('dialog').getByRole('button',{name:'Delete file'}).click();
    await page.getByRole('heading',{name:'File review'}).waitFor();
    assert.equal(await page.locator('.live-files').getByText('model.pt',{exact:true}).count(),0);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
}

withPortalBrowser(exercise).then(()=>console.log('PASS full-page project file viewer: image, large editable log with exact saved content, model download, reload, mobile, English and confirmed deletion.'))
  .catch(e=>{console.error(e.stack);process.exitCode=1});
