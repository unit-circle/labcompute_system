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
  await page.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const item=(name,version)=>({name,version,id:name+'-'+version,scope:'shared',size:2400,filename:name+'-'+version+'-py3-none-any.whl'});
  const names=['accelerate','attrs','certifi','click','filelock','h5py','idna','jinja2','joblib','matplotlib','numpy','packaging','pandas','pillow','pytest','scipy','setuptools','torch','torchvision','tqdm','uvicorn'];
  const records=[...names.map(n=>item(n,'1.0')),item('torch','2.6.0'),
    ...Array.from({length:125},(_,i)=>item('test-package-'+i,'1.0'))];
  await page.route('**/api/packages?scope=shared',r=>r.fulfill({json:{packages:records,selected:[],storage:{bytes:4294967296,free:12644383719424,quota:107374182400}}}));
  await page.route('**/api/runtimes',r=>r.fulfill({json:{default:'default',runtimes:[
    {id:'default',python:'3.11.9',label:'Python 3.11'},{id:'alt',python:'3.12.4',label:'Python 3.12'},
    {id:'offline',python:'3.10.9',label:'Missing'}
  ]}}));
  await page.route('**/api/runtimes/default/packages',r=>r.fulfill({json:{
    python:'3.11.9',base_status:'ready',torch_build:{status:'cuda',cuda:'12.4'},
    packages:['pip','torch','torchvision','numpy','pandas'].map(name=>({name,source:'base',version:name==='torch'?'2.6.0':'1.0'}))
  }}));
  await page.route('**/api/runtimes/alt/packages',r=>r.fulfill({json:{
    python:'3.12.4',base_status:'ready',torch_build:{status:'cpu'},
    packages:[{name:'pip',version:'1.0'},{name:'Torch',version:'2.5.0'},{name:'matplotlib',version:'3.9.4'}]
  }}));
  await page.route('**/api/runtimes/offline/packages',r=>r.fulfill({status:503,json:{detail:'offline'}}));
  await page.goto(base);
  await page.locator('[data-my-jobs]').waitFor();
  await page.locator('[data-tree-group=library] summary').click();
  await page.locator('.navlink[href="#packages"]').click();
  const input=page.locator('[data-filter=packages]'), visible=page.locator('#packages-list article:visible');
  await input.waitFor();
  assert.equal(await visible.count(),146);
  assert.equal(await visible.locator('select').count(),0);
  assert.equal(await page.locator('.pkg-library').getAttribute('data-layout'),'compact');
  const tag=visible.first().locator('[data-tag]');
  await page.locator('[data-density=details]').click();
  assert.ok(await tag.isVisible());
  await page.locator('[data-density=compact]').click();
  assert.ok(await tag.isHidden());
  await page.locator('[data-category=ai]').click();
  assert.equal(await visible.count(),3);
  await page.locator('[data-clear]').click();
  await page.locator('[data-initial]').selectOption('N');
  assert.equal(await visible.count(),1);
  assert.equal(await visible.getAttribute('data-name'),'numpy');
  await page.locator('[data-clear]').click();
  const torch=page.locator('#packages-list [data-name=torch] [data-inspect]');
  await torch.click();
  await page.locator('[data-build="torch-2.6.0"]').click();
  assert.equal(await page.locator('[data-archive]').getAttribute('data-archive'),'torch-2.6.0');
  assert.match(await page.locator('.pkg-detail a[download]').getAttribute('href'),/torch-2\.6\.0\/download$/);
  await page.keyboard.press('/');assert.equal(await input.evaluate(el=>el===document.activeElement),true);
  await input.fill('PyTorch 2.6');
  assert.equal(await visible.count(),1);
  assert.equal(await visible.locator('[data-version]').innerText(),'2.6.0');
  await input.fill('missing-distribution');await page.locator('[data-none=packages]').waitFor();
  await input.fill('');assert.equal(await visible.count(),146);
  await page.locator('.navlink[href="#runtimes"]').click();
  await page.locator('[data-change=catalog-runtime]').waitFor();
  assert.match(await page.locator('.pkg-interpreter').innerText(),/Python 3\.11\.9/);
  const pin=page.locator('[data-pin=torch]');
  assert.match(await pin.innerText(),/2\.6\.0 · CUDA 12\.4/);
  await pin.click();
  assert.equal(await page.locator('#installed-list [data-search]:visible').first().getAttribute('data-name'),'torch');
  await pin.click();
  assert.equal(await page.locator('#installed-list [data-search]:visible').count(),5);
  await page.waitForFunction(()=>[...document.querySelectorAll('.pkg-pins img')].every(el=>el.complete&&el.naturalWidth&&el.width>0));
  const compare=page.locator('[data-compare-runtime]');
  await compare.selectOption('alt');
  for(const [kind,total] of [['changed',1],['added',1],['removed',3],['same',1]]){
    await page.locator('[data-diff="'+kind+'"]').click();
    assert.equal(await page.locator('#installed-list [data-search]:visible').count(),total);
  }
  await compare.selectOption('offline');
  await page.locator('[data-compare-status]').filter({hasText:'无法读取'}).waitFor();
  assert.equal(await page.locator('#installed-list [data-search]:visible').count(),5);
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
  assert.equal(await visible.locator('[data-version]').innerText(),'2.6.0');
  await page.setViewportSize({width:390,height:844});
  for(const selector of ['[name=catalog-target]','[data-kind-picker]']){
    assert.ok((await page.locator(selector).boundingBox()).width>=130,selector);
  }
  await torch.click();
  await page.locator('[data-archive="torch-2.6.0"]').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await torch.click();
  await page.locator('[data-archive]').waitFor({state:'hidden'});
  const member=await browser.newPage({viewport:{width:1280,height:800}});
  member.on('pageerror',e=>errors.push(e.message));
  await member.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  await member.route('**/api/auth/me',r=>r.fulfill({json:{user:{id:'fixture',label:'Fixture',role:'member'}}}));
  await member.route('**/api/projects',r=>r.fulfill({json:{projects:[{id:'fixture',name:'Fixture'},{id:'other',name:'Other project'}]}}));
  await member.route('**/api/packages?project_id=fixture',r=>r.fulfill({json:{
    packages:[item('torch','2.6.0'),{...item('torch','2.5.0'),scope:'project',project_id:'fixture'},item('numpy','2.1.0')],
    selected:['torch-2.6.0']
  }}));
  await member.goto(base+'/#packages?target=fixture');
  await member.locator('[data-selected-only]').check();
  assert.equal(await member.locator('#packages-list article:visible').count(),1);
  await member.locator('[data-name=torch] [data-inspect]').click();
  assert.equal(await member.locator('[data-build]').count(),1);
  assert.equal(await member.locator('[data-action=pkg-remove]').getAttribute('data-id'),'torch-2.6.0');
  assert.equal(await member.locator('[data-action=pkg-delete]').count(),0);
  await member.locator('[data-selected-only]').uncheck();
  await member.locator('[data-name=torch] [data-inspect]').click();
  await member.locator('[data-build="torch-2.5.0"]').click();
  assert.equal(await member.locator('[data-action=pkg-delete]').getAttribute('data-id'),'torch-2.5.0');
  await member.locator('[data-action=pkg-select]').click();
  await member.locator('dialog[open] select[name=project_id]').waitFor();
  assert.deepEqual(await member.locator('dialog select[name=project_id] option').allTextContents(),['Fixture']);
  assert.deepEqual(errors,[]);
  await member.close();
  await ctx.close();
  console.log('PASS compact catalog, categories, initials, build details, alias search, mobile, runtime filter, downloads and workbench routes.');
}).catch(e=>{console.error(e);process.exitCode=1});
