'use strict';

const assert=require('node:assert/strict');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

async function exercise(browser,base){
  const context=await browser.newContext();
  try{
    const page=await context.newPage();
    page.setDefaultTimeout(7000);
    const errors=[];page.on('pageerror',err=>errors.push(err.message));
    const dialog=page.locator('dialog[open] form'), submit=()=>dialog.locator('[type=submit]').click();
    await page.goto(base);
    await page.locator('[data-action=setup]').click();
    await dialog.locator('[name=username]').fill('deviceowner');
    await dialog.locator('[name=label]').fill('Device owner');
    await dialog.locator('[name=password]').fill(newPassword());
    await submit();
    await page.locator('a.navlink[href="#projects"]').click();
    const a='GPU-00000000-0000-0000-0000-00000000000a', b=a.slice(0,-1)+'b';
    let cards=[{uuid:a,index:0,name:'GPU A'},{uuid:b,index:null,name:'GPU B'},{uuid:'GPU-unbound',index:2}];
    let choices=[a,b];
    await page.route(base+'/api/compute',r=>r.fulfill({json:{capabilities:{project_device_preferences:true},gpus:cards,gpu_choices:choices.map(uuid=>({uuid})),workloads:[],projects:[]}}));

    await page.locator('[data-action=project-new]').first().click();
    let picker=dialog.locator('[name=preferred_device]');
    assert.equal(await picker.inputValue(),'cpu');
    assert.deepEqual(await picker.locator('option').evaluateAll(els=>els.map(e=>e.value)),['cpu','auto',a,b]);
    await picker.selectOption('auto');
    await dialog.locator('[name=name]').fill('GPU choices');
    await submit();
    await page.getByRole('heading',{name:'GPU choices',exact:true}).waitFor();
    const id=new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('id');
    const projectUrl=base+'/api/projects/'+id;
    const saved=await (await context.request.get(projectUrl)).json();
    assert.equal(saved.preferred_device,'auto');
    await page.locator('[data-action=project-settings]').click();
    picker=dialog.locator('[name=preferred_device]');
    assert.equal(await picker.inputValue(),'auto');
    await picker.selectOption(a);
    const attempt=page.waitForRequest(req=>req.url()===projectUrl&&req.method()==='PATCH');
    await submit();
    assert.equal((await attempt).postDataJSON().preferred_device,a);
    await dialog.locator('[role=alert]').waitFor({state:'visible'});
    await dialog.locator('[data-dialog-close]').click();

    // Supply hardware and scheduler responses for this Windows browser test. Profile persistence,
    // driver-to-project lookup, scheduling and the allocation receipt are covered in Python.
    let preferred=a,legacy=null;
    await page.route(projectUrl,route=>route.fulfill({json:{...saved,preferred_device:preferred,gpu:legacy,runtime_user:'fixture'}}));
    const launches=[];
    await page.route(projectUrl+'/jobs',route=>{
      if(route.request().method()==='POST')launches.push(route.request().postDataJSON());
      return route.fulfill({json:{jobs:[],errors:[]}});
    });
    await page.route(projectUrl+'/jupyter',route=>{
      if(route.request().method()==='POST')launches.push(route.request().postDataJSON());
      return route.fulfill({json:{state:'STOPPED',available:true}});
    });
    async function open(tab){
      await page.goto(base+'/#project?id='+encodeURIComponent(id)+'&tab='+tab);
      await page.reload();
      await page.locator('[data-action='+(tab==='jobs'?'job-new':'jupyter-start')+']').click();
      return dialog.locator('[name=device]');
    }
    const cancel=()=>dialog.locator('[data-dialog-close]').click();
    cards=[{uuid:b,index:0,name:'GPU B'},{uuid:a,index:1,name:'GPU A'}];
    picker=await open('jobs');
    assert.equal(await picker.inputValue(),a);
    await dialog.locator('[name=script]').fill('train.py');
    await submit();await dialog.waitFor({state:'hidden'});
    assert.equal(launches.at(-1).gpu_uuid,a);
    picker=await open('jupyter');assert.equal(await picker.inputValue(),a);
    await submit();await dialog.waitFor({state:'hidden'});
    assert.equal(launches.at(-1).gpu_uuid,a);

    choices=[b];cards=[{uuid:b,index:null,name:'Telemetry-only index'}];
    picker=await open('jobs');assert.equal(await picker.inputValue(),'');
    assert.equal(await picker.evaluate(el=>el.checkValidity()),false);
    await picker.selectOption('cpu');await dialog.locator('[name=script]').fill('train.py');
    await submit();await dialog.waitFor({state:'hidden'});
    assert.equal(launches.at(-1).gpus,0);assert.equal(launches.at(-1).gpu_uuid,null);
    preferred='cpu';
    picker=await open('jupyter');assert.equal(await picker.inputValue(),'cpu');await cancel();
    preferred='legacy';legacy=0;
    picker=await open('jupyter');assert.equal(await picker.inputValue(),'');
    assert.ok((await picker.locator('option:checked').textContent()).includes('0'));
    await picker.selectOption(b);await submit();await dialog.waitFor({state:'hidden'});
    assert.equal(launches.at(-1).gpu_uuid,b);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
}

withPortalBrowser(exercise).then(()=>console.log('PASS stable project GPU preferences in creation, settings, training and Jupyter, including missing, reindexed and legacy devices.'))
  .catch(e=>{console.error(e.stack);process.exitCode=1});
