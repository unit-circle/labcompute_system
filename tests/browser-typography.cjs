'use strict';
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');

withPortalBrowser(async(browser,base)=>{
  const ctx=await browser.newContext({viewport:{width:1440,height:900}});
  const auth={username:'research',password:newPassword()};
  for(const route of ['setup','auth/login']){
    const res=await ctx.request.post(base+'/api/'+route,{headers:{'X-LabCompute':'1'},data:route==='setup'?{...auth,label:'林澈'}:auth});
    assert.ok(res.ok(),route);
  }
  const page=await ctx.newPage(),errors=[];
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  const radio=name=>page.locator('.font-chooser input[value="'+name+'"]');
  const active=()=>page.evaluate(()=>document.documentElement.dataset.typeface);
  const shot=async name=>{
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
      [...document.querySelectorAll('.font-chooser label')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    if(process.env.LABCOMPUTE_UI_SHOTS)
      await page.screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,name+'.png'),animations:'disabled'});
  };
  await page.goto(base+'/#appearance');
  await radio('deng').waitFor();
  // Simulate an existing installation with a stored theme and no font preference.
  await page.evaluate(()=>localStorage.setItem('labcompute.appearance.v1',JSON.stringify({theme:'light',lang:'zh'})));
  await page.reload();
  await radio('deng').waitFor();
  assert.ok(await radio('deng').isChecked());
  assert.equal(await active(),'deng');
  await shot('font-choices');
  if(process.env.LABCOMPUTE_UI_SHOTS)
    await page.locator('.font-chooser').screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,'type-samples.png')});
  const headings=new Set();
  const mono=()=>page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--mono'));
  const original=await mono();
  for(const name of ['deng','yahei','noto','serif']){
    await radio(name).check();
    assert.equal(await active(),name);
    headings.add(await page.locator('main h1').evaluate(el=>getComputedStyle(el).fontFamily));
    assert.equal(await mono(),original);
  }
  assert.equal(headings.size,4);
  await page.reload();
  await radio('serif').waitFor();
  assert.ok(await radio('serif').isChecked());
  assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
  await page.locator('.topbar [data-act=theme]').click();
  await page.locator('html[data-theme=dark] .font-chooser').waitFor();
  await page.locator('.topbar [data-act=language]').click();
  await page.getByText('Interface font',{exact:true}).waitFor();
  assert.equal(await active(),'serif');
  await page.setViewportSize({width:390,height:844});
  await shot('font-choices-mobile');
  await radio('serif').focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await active(),'noto');
  await page.setViewportSize({width:320,height:730});
  await shot('font-choices-small');
  await page.goto(base+'/#home');
  await page.locator('.stage[data-page=home] h1').waitFor();
  assert.equal(await active(),'noto');
  assert.deepEqual(errors,[]);
  console.log('PASS local typeface selection, keyboard, preference migration, narrow layouts and monospace preservation.');
}).catch(e=>{console.error(e);process.exitCode=1});
