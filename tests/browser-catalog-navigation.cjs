'use strict';
const assert=require('node:assert/strict');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

withPortalBrowser(async(browser,base)=>{
  const ctx=await browser.newContext({viewport:{width:1440,height:900}});
  const credentials={username:'catalog_owner',password:newPassword()};
  for(const path of ['setup','auth/login']){
    const res=await ctx.request.post(base+'/api/'+path,{headers:{'X-LabCompute':'1'},data:credentials});
    assert.ok(res.ok());
  }
  const page=await ctx.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const item=(name,version)=>({name,version,id:name+'-'+version,scope:'shared',size:2400,filename:name+'-'+version+'-py3-none-any.whl'});
  const names=['accelerate','attrs','certifi','click','filelock','h5py','idna','jinja2','joblib','matplotlib','numpy','packaging','pandas','pillow','pytest','scipy','setuptools','torch','torchvision','tqdm','uvicorn'];
  const records=[...names.map(n=>item(n,'1.0')),item('torch','2.6.0')];
  await page.route('**/api/packages?scope=shared',r=>r.fulfill({json:{packages:records,selected:[]}}));
  await page.goto(base);
  await page.locator('[data-my-jobs]').waitFor();
  await page.locator('[data-tree-group=library] summary').click();
  await page.locator('.navlink[href="#packages"]').click();
  const input=page.locator('[data-filter=packages]'), visible=page.locator('#packages-list article:visible');
  await input.waitFor();
  assert.equal(await visible.count(),12);
  await page.locator('[data-action=catalog-next]').click();
  assert.equal(await visible.count(),9);
  await page.keyboard.press('/');assert.equal(await input.evaluate(el=>el===document.activeElement),true);
  await input.fill('PyTorch 2.6');
  assert.equal(await visible.count(),1);
  assert.equal(await visible.locator('select').inputValue(),'torch-2.6.0');
  await input.fill('missing-distribution');await page.locator('[data-none=packages]').waitFor();
  await input.fill('');assert.equal(await visible.count(),12);
  await page.locator('.navlink[href="#runtimes"]').click();
  await page.locator('[data-change=catalog-runtime]').waitFor();
  await page.locator('[data-filter=installed]').fill('pip');
  assert.ok(await page.locator('#installed-list [data-search]:visible').count()>0);
  await page.locator('.navlink[href="#downloads"]').click();
  await page.locator('[data-transfer-empty]').waitFor();
  for(const route of ['sessions','host','ops','storage','network','power','services','audit','invitation','appearance','settings','personalai']){
    await page.goto(base+'/#'+route);
    await page.locator('main h1').waitFor();
    assert.equal(await page.locator('.navlink[aria-current=page]').getAttribute('href'),'#'+route);
  }
  await page.keyboard.press('Control+k');
  await page.locator('dialog [name=q]').fill('PyTorch 2.6');
  await page.locator('dialog a[href^="#packages?"]').click();
  await input.waitFor();
  assert.equal(await visible.count(),1);
  assert.equal(await visible.locator('select').inputValue(),'torch-2.6.0');
  assert.deepEqual(errors,[]);
  console.log('PASS catalog pagination, alias and version search, reset, runtime filter, downloads, dashboard and independent workbench routes.');
}).catch(e=>{console.error(e);process.exitCode=1});
