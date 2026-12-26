'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

withPortalBrowser(async(browser,base)=>{
  const owner=await browser.newContext({viewport:{width:1366,height:850},userAgent:'LabComputePower/1'});
  const member=await browser.newContext();
  const chief={username:'lab_lead',password:newPassword()};
  const next={id:'candidate',label:'Research <A>',password:newPassword()};
  const post=async(ctx,route,data)=>{
    const res=await ctx.request.post(base+'/api/'+route,{headers:{'X-LabCompute':'1'},data});
    assert.ok(res.ok(),route+' '+res.status());
  };
  await post(owner,'setup',chief);
  await post(owner,'auth/login',chief);
  await post(owner,'accounts',next);
  const page=await owner.newPage(),errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(8000);
  await page.addInitScript(()=>{
    window.messages=[];
    window.chrome=window.chrome||{};
    window.chrome.webview={postMessage:m=>window.messages.push(m.type),addEventListener(){}};
  });
  const transfer=page.locator('[data-action="account-transfer"]');
  const modal=page.locator('#dialog');
  const submit=modal.locator('[type=submit]');
  const shot=async name=>{
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    if(await modal.isVisible())assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.LABCOMPUTE_UI_SHOTS)await page.screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,name+'.png'),animations:'disabled'});
  };
  await page.goto(base+'/#accounts');
  await transfer.click();
  await modal.getByText(/暂无可接任/).waitFor();
  await page.keyboard.press('Escape');
  await post(member,'auth/login',{username:next.id,password:next.password});
  const password=newPassword();
  await post(member,'auth/password',{current_password:next.password,new_password:password});
  await post(member,'auth/login',{username:next.id,password});
  // Test that ordinary account dialogs still work beside the transfer flow.
  for(const action of ['account-role','account-state','account-delete']){
    await page.locator('[data-action="'+action+'"][data-id=candidate]').click();
    await submit.waitFor();
    await page.keyboard.press('Escape');
  }
  for(const [theme,lang,width] of [['dark','zh',1366],['light','en',390]]){
    await page.evaluate(prefs=>localStorage.setItem('labcompute.appearance.v1',JSON.stringify(prefs)),{theme,lang});
    await page.setViewportSize({width,height:880});
    await page.reload();
    await transfer.waitFor();
    await shot('accounts-'+lang);
    await transfer.click();
    const select=modal.locator('select[name=recipient]');
    await select.waitFor();
    assert.equal(await select.inputValue(),'');
    await select.selectOption(next.id);
    await submit.click();
    await modal.locator('[name=confirm]').waitFor();
    assert.equal(await modal.locator('.identity-card strong').textContent(),next.label);
    await shot('owner-confirm-'+lang);
    if(lang==='zh')await page.keyboard.press('Escape');
  }
  const confirmation=modal.locator('[name=confirm]'),proof=modal.locator('[name=current_password]');
  await confirmation.fill('wrong');
  await proof.fill(newPassword());
  await submit.click();
  await modal.getByText('The username does not match.').waitFor();
  await confirmation.fill(next.id);
  await submit.click();
  await modal.getByText('Current password is incorrect').waitFor();
  assert.equal(await proof.inputValue(),'');
  await proof.fill(chief.password);
  await submit.click();
  await page.locator('#login-form').waitFor();
  assert.ok(await page.evaluate(()=>window.messages.includes('power-signout')));
  assert.equal((await member.request.get(base+'/api/auth/me')).status(),401);
  await post(owner,'auth/login',chief);
  await page.reload();
  await page.locator('#accounts-list').waitFor();
  assert.equal(await transfer.count(),0);
  assert.equal(await page.locator('[data-action=account-role],a[href="#invitation"]').count(),0);
  await post(member,'auth/login',{username:next.id,password});
  const successor=await member.newPage();
  await successor.goto(base+'/#accounts');
  await successor.locator('[data-action=account-transfer]').waitFor();
  const info=await (await member.request.get(base+'/api/ops/workspace')).json();
  assert.equal(info.personal,undefined);
  assert.deepEqual(errors,[]);
  console.log('PASS ownership eligibility, account dialogs, confirmation, re-authentication, revoked sessions and switched access.');
},{personalFiles:true}).catch(err=>{console.error(err.stack);process.exitCode=1});
