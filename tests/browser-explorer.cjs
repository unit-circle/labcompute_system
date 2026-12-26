'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

async function checkEmptyPersonalFolder(browser,base,storageState){
 // A 2560 × 1350 desktop at 125% scaling, before the owner has created a project.
 const desktop=await browser.newContext({viewport:{width:2048,height:1080},deviceScaleFactor:1.25,storageState});
 try{
   const page=await desktop.newPage();
   page.setDefaultTimeout(5000);
   await page.goto(base+'/#explorer?id=personal%3Anotebooks');
   const panel=page.locator('.file-browser');
   await panel.locator('nav a[aria-current][href*="personal%3Anotebooks"]').waitFor();
   await panel.locator('[data-file-empty] > .fs-empty-content').waitFor();
   assert.equal(await panel.locator('tbody tr').count(),0);
   await page.evaluate(()=>document.fonts.ready);
   const layout=await panel.evaluate(el=>{
     const list=el.querySelector('.file-scroll'),box=list.getBoundingClientRect();
     const head=list.querySelector('thead').getBoundingClientRect();
     // Measure the icon, message and action together, not their full-height container.
     const content=document.createRange();
     content.selectNodeContents(list.querySelector('.fs-empty-content'));
     const message=content.getBoundingClientRect();
     return {
       bottom:innerHeight-el.getBoundingClientRect().bottom,
       x:(message.left+message.right-box.left-box.right)/2,
       y:(message.top+message.bottom-head.bottom-box.bottom)/2,
       columns:[...list.querySelectorAll('th')].map(th=>th.getBoundingClientRect().width),
       width:box.width,overflow:Math.max(document.documentElement.scrollWidth-innerWidth,list.scrollWidth-list.clientWidth)
     };
   });
   if(process.env.LABCOMPUTE_UI_SHOTS)await page.screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,'files-personal-empty.png'),animations:'disabled'});
   const [name,modified,size,actions]=layout.columns,details=JSON.stringify(layout);
   assert.ok(layout.bottom>=8&&layout.bottom<=48,'Expected 8–48 px below the explorer: '+details);
   assert.ok(Math.abs(layout.x)<=8&&Math.abs(layout.y)<=8,'Empty state not centered below headers: '+details);
   assert.ok(name>=layout.width*.4&&modified>=150&&size>=80&&actions>=140,'Cramped file columns: '+details);
   assert.ok(layout.overflow<=1,'Horizontal overflow: '+details);
 }finally{await desktop.close()}
}

withPortalBrowser(async(browser,base)=>{
 const ctx=await browser.newContext({viewport:{width:1440,height:880}});
 const auth={username:'researcher',password:newPassword()},headers={'X-LabCompute':'1'};
 const post=async(route,data)=>{
   const r=await ctx.request.post(base+'/api/'+route,{headers,data});assert.ok(r.ok(),route);return r;
 };
 await post('setup',auth);await post('auth/login',auth);
 await checkEmptyPersonalFolder(browser,base,await ctx.storageState());
 const project=await(await post('projects',{name:'Robot Vision'})).json();
 await post('projects',{name:'Assembly'});
 const page=await ctx.newPage(),errors=[];
 page.setDefaultTimeout(5000);
 page.on('pageerror',e=>errors.push(e.message));
 const explorer=page.locator('.file-browser');
 const modal=page.locator('dialog[open]');
 const confirm=async()=>{await modal.locator('[type=submit]').click();await modal.waitFor({state:'hidden'})};
 const item=n=>explorer.locator('tbody tr').filter({hasText:n});
 const shot=async name=>{
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   if(process.env.LABCOMPUTE_UI_SHOTS)await page.screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,name+'.png'),animations:'disabled'});
 };
 await page.goto(base+'/#explorer?id='+project.id);
 await explorer.locator('[data-op=folder]').click();
 await modal.locator('[name=name]').fill('images');await confirm();
 await explorer.locator('.file-commands [data-op=upload]').click();
 await modal.locator('[type=file]').setInputFiles(['main.py','labels.csv','README.md'].map(name=>({name,mimeType:'text/plain',buffer:Buffer.from('hello')})));await confirm();
 await item('main.py').waitFor();
 await explorer.locator('input[type=search]').fill('labels');assert.equal(await explorer.locator('tbody tr:visible').count(),1);
 await explorer.locator('input[type=search]').fill('');
 await explorer.locator('[data-sort=mtime]').click();await shot('files-dark');
 await page.locator('.topbar [data-act=theme],.topbar [data-action=theme]').first().click();
 await shot('files');
 await ctx.grantPermissions(['clipboard-read','clipboard-write']);
 await item('main.py').locator('[data-op=copy]').click();
 assert.ok((await page.evaluate(()=>navigator.clipboard.readText())).endsWith('main.py'));
 await page.setViewportSize({width:390,height:850});await shot('files-small');
 await page.setViewportSize({width:1440,height:880});
 await item('images').getByRole('link').click();
 await explorer.locator('.file-commands a').click();
 await page.locator('[name=editorname]').fill('a.txt');await page.locator('[name=editorcode]').fill('ok');
 await page.locator('[data-act=editorsave]').click();await page.waitForURL(/path=images%2Fa.txt/);
 await page.locator('[data-act=editorback]').click();
 await item('a.txt').locator('[data-op=rename]').click();await modal.locator('[name=name]').fill('b.txt');await confirm();
 await item('b.txt').locator('[data-op=delete]').click();await confirm();
 await explorer.locator('.file-crumbs a.btn').click();await item('images').locator('[data-op=delete]').click();await confirm();
 await explorer.locator('nav a[href*="personal%3Anotebooks"]').click();
 await explorer.locator('.file-location').filter({hasText:'Jupyter'}).waitFor();
 await explorer.locator('.file-commands a').click();
 await page.locator('[name=editorname]').fill('example.py');await page.locator('[name=editorcode]').fill('print(1)');
 await page.locator('[data-act=editorsave]').click();await page.waitForURL(/path=example.py/);
 await page.locator('[data-act=editorback]').click();
 await item('example.py').locator('td:first-child a').click();
 assert.equal(await page.locator('[name=editorcode]').inputValue(),'print(1)');
 await page.locator('[name=editorcode]').fill('print(2)');
 const saved=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/file')&&r.ok());
 await page.locator('[data-act=editorsave]').click();await saved;
 await page.getByText('已保存到个人 Jupyter 目录',{exact:true}).last().waitFor();
 await page.locator('[data-act=editorback]').click();
 await item('example.py').waitFor();await shot('files-personal');
 const download=await ctx.request.get(base+'/api/projects/personal%3Anotebooks/download?path=example.py');
 assert.equal(await download.text(),'print(2)');
 await page.locator('.topbar [data-act=language],.topbar [data-action=language]').first().click();
 await page.getByText('New folder',{exact:true}).waitFor();await shot('files-en');
 // Exercise the Linux-only UI with a synthetic inventory on all browser-test hosts.
 await page.route('**/api/ops/workspace',r=>r.fulfill({json:{system_files:true}}));
 await page.route('**/api/ops/directories**',r=>{
   const query=new URL(r.request().url()).searchParams,path=query.get('path');
   assert.equal(r.request().method(),'GET');
   if(path==='/root')return r.fulfill({status:403,json:{detail:'Protected'}});
   const names=path==='/'?['home','root']:path==='/home'?['student']:[];
   const entries=names.map(name=>({name,kind:'folder',mode:'drwxr-xr-x',size:null,mtime:1700000000}));
   if(!query.has('folders'))entries.push({name:'.hidden',kind:'file',mode:'-rw-------',size:3,mtime:1700000000});
   return r.fulfill({json:{path,entries,next:null}});
 });
 await page.goto(base+'/#explorer');
 await explorer.locator('.fs-results').waitFor();
 assert.equal(await explorer.locator('[data-op=delete],[data-op=upload],[data-op=rename],a[download]').count(),0);
 await explorer.locator('[data-dir="/home"]').click();
 await explorer.locator('.fs-twigs a[title="/home/student"]').click();
 const address=explorer.locator('.fs-address input');
 await explorer.locator('.fs-address input[value="/home/student"]').waitFor();
 await explorer.locator('[data-op=details]').click();
 await explorer.locator('.fs-node code').getByText('-rw-------').waitFor();
 await explorer.locator('.fs-hidden input').uncheck();
 assert.equal(await explorer.locator('.fs-node').count(),0);
 await address.fill('/root');await address.press('Enter');
 await explorer.locator('.fs-empty').getByText(/restricted/).waitFor();
 await explorer.locator('.file-crumbs .btn').click();
 await explorer.locator('.fs-address input[value="/"]').waitFor();
 await explorer.locator('nav a[href*="'+project.id+'"]').click();
 await item('main.py').waitFor();
 assert.deepEqual(errors,[]);await ctx.close();
 console.log('PASS explorer upload, sort, filter, create, rename, delete, personal edit and download.');
},{personalFiles:true}).catch(e=>{console.error(e.stack);process.exitCode=1});
