'use strict';
const assert=require('node:assert/strict');
const {withPortalBrowser}=require('./browser-smoke.cjs');

withPortalBrowser(async (browser,base)=>{
  const page=await browser.newPage({viewport:{width:1366,height:900}});
  const errors=[];
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  const sample={
    node:{hostname:'fixture',storage:{volumes:[{mount:'/',usage:{used:9,total:10,free:1}}]}},
    capabilities:{systemd:true,portainer:true,invitation:false},
    services:[{unit:'render.service',state:'active'},{unit:'train.service',state:'failed'}],
    containers:[{id:'fixture',name:'worker',state:'running',image:'vision'}],
    images:[{key:'vision',reference:'demo/vision',containers:['worker'],templates:[]}],
    audit:['service.start.failed','service.start.requested','service.restart.accepted'].map((action,i)=>({
      action,actor:'fixture',created:1700000000-i,target:i<2?'train.service':'render.service'
    }))
  };
  // No control operations, real credentials, or host inventory.
  await page.route('**/*',r=>{
    if(!r.request().url().startsWith(base+'/')||r.request().method()!=='GET')return r.abort();
    const {pathname}=new URL(r.request().url());
    if(pathname==='/api/auth/me')return r.fulfill({json:{user:{id:'fixture',role:'owner'}}});
    if(pathname==='/api/projects')return r.fulfill({json:{projects:[]}});
    if(pathname==='/api/ops')return r.fulfill({json:sample});
    if(pathname.startsWith('/api/'))return r.abort();
    return r.continue();
  });
  const find=s=>page.locator(s);
  async function visit(route){
    await page.goto(base+'/#'+route);
    await find('.stage[data-page="'+route+'"] main h1').waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  await visit('host');
  assert.equal(await find('.host-issues a').count(),2);
  await visit('services');
  assert.ok(await find('[data-operation=start][data-id="render.service"]').isDisabled());
  await find('[data-filter=services]').fill('train');
  assert.equal(await find('#services-list article:visible').count(),1);
  for(const group of ['containers','images']){
    await find('[data-action=ops-inventory][data-id='+group+']').click();
    await find('#'+group+'-list').waitFor();
    assert.equal(await find('.service-items:visible').count(),1);
  }
  await visit('invitation');
  assert.equal(await find('.join-file a[download]').count(),0);
  sample.capabilities.invitation=true;
  await visit('audit');
  for(const width of [1366,390]){
    await page.setViewportSize({width,height:840});
    await find('[data-journal-failed]').check();
    assert.equal(await find('#journal-list tr:visible').count(),1);
    await find('[data-filter=journal]').fill('render');
    await find('.console-journal .admin-empty').waitFor();
    await find('[data-journal-failed]').uncheck();
    assert.equal(await find('#journal-list tr:visible').count(),1);
    await find('[data-filter=journal]').clear();
  }
  await visit('invitation');
  assert.equal(await find('.join-file a[download]').getAttribute('download'),'LabCompute.labconnect');
  assert.deepEqual(errors,[]);
  console.log('PASS host checks, inventory, member access and audit search');
}).catch(e=>{console.error(e);process.exitCode=1});
