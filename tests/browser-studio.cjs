'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

withPortalBrowser(async(browser,base)=>{
  const ctx=await browser.newContext({viewport:{width:1460,height:954}});
  const page=await ctx.newPage(),errors=[];
  page.setDefaultTimeout(6000);
  page.on('pageerror',error=>errors.push(error.message));
  const shot=async name=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name);
    if(process.env.LABCOMPUTE_UI_SHOTS)await page.screenshot({animations:'disabled',path:path.join(process.env.LABCOMPUTE_UI_SHOTS,name+'.png')});
  };
  try{
    const headers={'X-LabCompute':'1',Origin:base},auth={username:'studio',password:newPassword()};
    await page.goto(base);
    await page.locator('#login-form').waitFor();
    await shot('login');
    await page.locator('[data-action=setup]').click();
    await shot('setup');
    for(const route of ['setup','auth/login']){
      const r=await ctx.request.post(base+'/api/'+route,{headers,data:auth});
      assert.ok(r.ok());
    }
    const account={id:'operator',label:'试用成员',password:newPassword()};
    assert.ok((await ctx.request.post(base+'/api/accounts',{headers,data:account})).ok());
    const member=await browser.newContext();
    try{
      const login=await member.request.post(base+'/api/auth/login',{headers,data:{username:account.id,password:account.password}});
      assert.ok(login.ok());
      const tab=await member.newPage();await tab.goto(base);
      await tab.locator('#first-password').waitFor({timeout:5000});
      if(process.env.LABCOMPUTE_UI_SHOTS)await tab.screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,'password.png')});
    }finally{await member.close()}
    const r=await ctx.request.post(base+'/api/projects',{headers,data:{name:'Optics bench'}});
    assert.equal(r.status(),201);
    const {id}=await r.json(),files=base+'/#project?id='+id+'&tab=files',api=base+'/api/projects/'+id;
    await page.goto(base+'/?studio#projects');
    await page.locator('.projects-mode input').check();
    await page.locator('.project-card').first().click();
    await page.locator('.proj-null').waitFor();
    await shot('empty-project');
    for(const [name,content] of [['main.py','print("<img src=x onerror=alert(1)>")'],['README.md','## Notes'],['other.html','<script>throw Error("unsafe")</script>'],['large.txt','a'.repeat(260*1024)]]){
      const response=await ctx.request.put(api+'/file',{headers,data:{path:name,content,etag:null}});
      assert.equal(response.status(),200);
    }
    await page.goto(files);
    await page.reload();
    const pane=page.locator('.proj-preview'),search=page.locator('.proj-filter input');
    await pane.locator('pre').waitFor();
    assert.ok((await pane.innerText()).includes('<img'));
    assert.equal(await pane.locator('img').count(),0);
    assert.equal(await page.locator('[data-filename="large.txt"] [data-preview-file]').count(),0);
    await page.locator('[data-filename="other.html"] [data-preview-file]').click();
    await pane.locator('pre').waitFor();
    assert.equal(await pane.locator('script').count(),0);
    await page.locator('[data-dismiss-preview]').click();
    await page.locator('[data-sort=filename]').click();
    assert.equal(await page.locator('.proj-row').first().getAttribute('data-filename'),'large.txt');
    await search.fill('readme');
    assert.equal(await page.locator('.proj-row:visible').count(),1);
    await search.fill('absent');
    assert.ok(await page.locator('.proj-null').isVisible());
    await search.fill('');
    for(const width of [2048,1366,940,390,320]){
      await page.setViewportSize({width,height:880});
      await page.reload();
      await search.waitFor();
      assert.equal(await pane.isVisible(),width>=1366);
      if(width<1366)await page.locator('[data-filename="main.py"] [data-preview-file]').click();
      await pane.locator('pre').waitFor();
      assert.ok(await page.evaluate(()=>[...document.querySelectorAll('.proj-row,.proj-toolbar,.proj-preview header,.project-mast')].every(n=>n.scrollWidth<=n.clientWidth+1)),String(width));
      await shot('project-'+width);
    }
    await page.goto(base+'/#gallery');
    await page.locator('.show-cover').first().click();
    await page.keyboard.press('ArrowRight');
    assert.match(await page.locator('.cover-view span').innerText(),/2 \/ 8/);
    await shot('gallery-mobile');
    await page.keyboard.press('Escape');
    await page.goto(base+'/#appearance');
    for(const value of ['dark','en','light','zh']){
      await page.locator('.pref-choice[data-value='+value+']').click();
      await page.locator('.pref-choice[data-value='+value+'][aria-pressed=true]').waitFor();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS project studio, preview escaping, search, sort, gallery, language and theme.');
  }finally{await ctx.close()}
}).catch(e=>{console.error(e);process.exitCode=1});
