const assert=require('node:assert/strict');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

withPortalBrowser(async(browser,base)=>{
  const headers={Origin:base,'X-LabCompute':'1'};
  const owner=await browser.newContext(), admin=await browser.newContext(), member=await browser.newContext();
  const api=async(ctx,method,path,data)=>{
    const response=await ctx.request.fetch(base+'/api/'+path,{method,data,headers});
    assert.ok(response.ok(),method+' '+path+' '+response.status());
  };
  const password=newPassword();
  await api(owner,'POST','setup',{username:'testowner',password});
  await api(owner,'POST','auth/login',{username:'testowner',password});
  for(const [ctx,id] of [[admin,'testadmin'],[member,'testmember']]){
    const temporary=newPassword(),personal=newPassword();
    await api(owner,'POST','accounts',{id,label:id,password:temporary});
    if(ctx===admin)await api(owner,'PATCH','accounts/'+id,{role:'admin'});
    await api(ctx,'POST','auth/login',{username:id,password:temporary});
    await api(ctx,'POST','auth/password',{current_password:temporary,new_password:personal});
    await api(ctx,'POST','auth/login',{username:id,password:personal});
  }
  await api(member,'POST','projects',{name:'Private project'});
  for(const ctx of [owner,admin,member]){
    const page=await ctx.newPage();
    await page.goto(base+'/#packages');
    await page.locator('[data-action=pkg-import]').waitFor();
    assert.equal(await page.locator('[data-action=pkg-shared-command]').count(),ctx===member?0:1);
    assert.equal(await page.locator('a.navlink[href="#ops"]').count(),ctx===member?0:1);
    await page.locator('[data-action=search]').click();
    assert.equal(await page.locator('.search-hit[href="#accounts"]').count(),ctx===member?0:1);
    await page.keyboard.press('Escape');
    if(ctx===member){
      await page.locator('[data-action=pkg-import]').click();
      assert.equal(await page.locator('dialog [name=scope]').count(),0);
      await page.keyboard.press('Escape');
      await page.goto(base+'/#ops');
      await page.waitForURL('**/#home');continue;
    }
    await page.goto(base+'/#power');
    await page.locator('[data-performance]').waitFor();
    assert.equal(await page.locator('[data-action=ops-power]').count(),ctx===owner?2:0);
    await page.goto(base+'/#accounts');await page.locator('[data-action=account-new]').waitFor();
    assert.equal(await page.locator('[data-action=account-role]').count()>0,ctx===owner);
  }
  const page=owner.pages()[0],command='pip3 install six==1.17.0 idna==3.10';
  await page.goto(base+'/#packages');
  await page.locator('[data-action=pkg-shared-command]').click();
  await page.locator('dialog [name=command]').fill(command);
  const accepted=page.waitForResponse(r=>r.url().endsWith('/packages/transfers/command'));
  await page.locator('dialog [type=submit]').click();
  const response=await accepted;assert.equal(response.status(),202);
  const id=(await response.json()).id;
  await page.goto(base+'/#projects');
  await page.locator('a.navlink[href="#projects"][aria-current]').waitFor();
  await page.goto(base+'/#downloads');
  const card=page.locator('[data-job="'+id+'"]');await card.waitFor();
  assert.equal(await card.locator('code').textContent(),command);
  await page.waitForFunction(id=>document.querySelector('[data-job="'+id+'"]')?.dataset.state==='done',id,{timeout:90000});
  const log=await card.locator('pre').textContent();
  for(const name of ['six-1.17.0','idna-3.10'])assert.ok(log.includes(name));
  assert.equal(await member.request.get(base+'/api/packages/transfers').then(r=>r.json()).then(r=>r.jobs.length),0);
  console.log('PASS three roles, restricted navigation/search/actions, public wheel downloads and cross-page progress.');
}).catch(e=>{console.error(e);process.exitCode=1});
