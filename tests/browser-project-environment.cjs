'use strict';
const assert=require('node:assert/strict');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

async function exercise(browser,base) {
  const context=await browser.newContext();
  try {
    const user={username:'env_owner',password:newPassword()};
    const headers={'X-LabCompute':'1'};
    assert.equal((await context.request.post(base+'/api/setup',{headers,data:user})).status(),201);
    assert.equal((await context.request.post(base+'/api/auth/login',{headers,data:user})).status(),200);
    const project=await (await context.request.post(base+'/api/projects',{headers,data:{name:'Python environment'}})).json();
    const endpoint=base+'/api/projects/'+project.id+'/environment';
    const catalog=await (await context.request.get(base+'/api/runtimes')).json();
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(12000);
    await page.goto(base+'/#project?id='+project.id+'&tab=env');

    async function checkInventory(id) {
      const view=await (await context.request.get(endpoint)).json();
      assert.equal(view.runtime_id,id);
      assert.equal(view.base_status,'ready');
      const rows=page.locator('#installed-list [data-search]');
      const details=page.locator('details:has(#installed-list)');
      if(!await details.evaluate(el=>el.open))await details.locator('summary').click();
      await rows.first().waitFor();
      assert.equal(await rows.count(),view.packages.length);
      const pkg=view.packages.find(p=>p.name.toLowerCase()==='torch')||view.packages[0];
      const filter=page.locator('[data-filter=installed]');
      await filter.fill(pkg.name);
      assert.ok(await rows.filter({hasText:pkg.name}).first().isVisible());
      await filter.fill('this-distribution-does-not-exist');
      await page.locator('[data-none=installed]').waitFor();
      await filter.fill('');
      if(pkg.name.toLowerCase()==='torch'){
        assert.equal(await page.locator('#installed-list [data-name="torch"] img[src="/package-icons/pytorch.webp"]').evaluate(img=>img.complete&&img.naturalWidth>0),true);
      }
      return view;
    }
    const current=await checkInventory('default');
    await page.locator('[data-action=pkg-runtime]').click();
    const dialog=page.locator('dialog[open]'), options=dialog.locator('[name=runtime_id]');
    await options.waitFor();
    assert.deepEqual(await options.locator('option').evaluateAll(nodes=>nodes.map(el=>el.value)),catalog.runtimes.map(r=>r.id));
    const local=catalog.runtimes.filter(r=>r.id.startsWith('local-')).sort((a,b)=>b.python.localeCompare(a.python,undefined,{numeric:true}))[0];
    if(local){
      await options.selectOption(local.id);
      await dialog.locator('button[type=submit]').click();
      await dialog.waitFor({state:'hidden'});
      await page.reload();
      const next=await checkInventory(local.id);
      assert.equal(next.python,local.python);
      console.log('Switched',current.python,'→',next.python,'; installed packages',current.packages.length,'→',next.packages.length);
    }else{
      assert.equal(await dialog.locator('button[type=submit]').isDisabled(),true);
    }
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
}

withPortalBrowser(exercise,{discoverLocalInterpreters:true})
  .then(()=>console.log('PASS project interpreter picker, installed package inventory and persisted selection.'))
  .catch(error=>{console.error(error);process.exitCode=1});
