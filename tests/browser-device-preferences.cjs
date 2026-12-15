'use strict';

const assert=require('node:assert/strict');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

async function newProject(page){
  await page.locator('a.navlink[href="#projects"]').click();
  await page.locator('[data-action=project-new]').first().click();
  const form=page.locator('dialog[open] form');
  await form.locator('[name=preferred_device]').waitFor();
  return form;
}

async function createFromForm(page,form,name,device){
  await form.locator('[name=preferred_device]').selectOption(device);
  await form.locator('[name=name]').fill(name);
  await form.locator('[type=submit]').click();
  await page.getByRole('heading',{name,exact:true}).waitFor();
  const id=new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('id');
  assert.ok(id);
  return id;
}

async function checkRealInventory(page,base){
  const api=page.context().request;
  const response=await api.get(base+'/api/compute');
  assert.ok(response.ok());
  const snapshot=await response.json();
  const card=snapshot.gpus[0], expected=card?.uuid??'auto';
  const form=await newProject(page), picker=form.locator('[name=preferred_device]');
  assert.ok(await picker.locator('option[value=auto]').count());
  if(card){
    const label=await picker.locator('option').filter({hasText:card.name}).allTextContents();
    assert.ok(label.some(text=>text.includes(card.name)));
    if(!snapshot.gpu_choices.some(c=>c.uuid===card.uuid)){
      assert.match(await picker.locator('option[value="'+card.uuid+'"]').textContent(),/待绑定/);
    }
  }
  const id=await createFromForm(page,form,'Detected project device',expected);
  await page.reload();
  await page.locator('[data-action=project-settings]').click();
  assert.equal(await picker.inputValue(),expected);
  await form.locator('[data-dialog-close]').click();
  assert.equal((await (await api.get(base+'/api/projects/'+id)).json()).preferred_device,expected);
  console.log('PASS detected project preference:',card?.name??'automatic GPU (no device detected)');
}

async function checkInventoryOutage(page,base){
  const compute=base+'/api/compute';
  await page.route(compute,r=>r.fulfill({status:503,json:{detail:'Telemetry unavailable'}}));
  try{
    const form=await newProject(page);
    const picker=form.locator('[name=preferred_device]');
    assert.deepEqual(await picker.locator('option').evaluateAll(opts=>opts.map(o=>o.value)),['cpu','auto']);
    assert.match(await form.locator('#project-device-help').textContent(),/设备清单/);
    const id=await createFromForm(page,form,'Offline GPU preference','auto');
    assert.equal((await (await page.context().request.get(base+'/api/projects/'+id)).json()).preferred_device,'auto');
  }finally{await page.unroute(compute)}
}

async function checkLegacyProtocol(page,base){
  // Simulate the earlier response schema and verify writes with the real backward-compatible API.
  const me=base+'/api/auth/me',compute=base+'/api/compute',projectRoute=/\/api\/projects\/[\da-f-]{36}$/;
  await page.route(me,async route=>{
    const {user}=await (await route.fetch()).json();
    return route.fulfill({json:{user}});
  });
  await page.route(compute,route=>route.fulfill({json:{capabilities:{slurm:false},gpu_choices:[],
    gpus:[{uuid:'GPU-old',index:0,name:'Legacy GPU zero'}],projects:[],workloads:[],errors:[]}}));
  await page.route(projectRoute,async route=>{
    if(route.request().method()!=='GET')return route.continue();
    const project=await (await route.fetch()).json();
    delete project.preferred_device;
    return route.fulfill({json:project});
  });
  try{
    await page.goto(base+'/#projects');
    await page.reload();
    const form=await newProject(page);
    const picker=form.locator('[name=preferred_device]');
    assert.deepEqual(await picker.locator('option').evaluateAll(opts=>opts.map(o=>o.value)),['cpu','index:0']);
    const sent=page.waitForRequest(r=>r.url()===base+'/api/projects'&&r.method()==='POST');
    const id=await createFromForm(page,form,'Legacy numeric GPU','index:0');
    const created=(await sent).postDataJSON();
    assert.equal(created.gpu,0);
    assert.ok(!('preferred_device' in created));
    const url=base+'/api/projects/'+id;
    const read=async()=>(await page.context().request.get(url)).json();
    assert.equal((await read()).gpu,0);
    await page.locator('[data-action=project-settings]').click();
    assert.equal(await picker.inputValue(),'index:0');
    await picker.selectOption('cpu');
    const write=page.waitForRequest(r=>r.url()===url&&r.method()==='PATCH');
    await form.locator('[type=submit]').click();
    await form.waitFor({state:'hidden'});
    const changed=(await write).postDataJSON();
    assert.equal(changed.gpu,null);
    assert.ok(!('preferred_device' in changed));
    assert.equal((await read()).gpu,null);
  }finally{
    await page.unroute(projectRoute);
    await page.unroute(compute);
    await page.unroute(me);
  }
}

async function checkPreviewSession(page,base){
  await page.goto(base+'/preview/');
  async function open(){
    await page.locator('[data-act=project]').first().click();
    await page.locator('[role=tab][data-id=jupyter]').click();
  }
  await open();
  await page.locator('#jupyter-resource').selectOption('cpu');
  await page.locator('[data-act=jupyter-start]').click();
  await page.locator('[data-act=jupyter-stop]').waitFor();
  assert.equal(await page.locator('[data-act=jupyter-renew]').count(),0);
  await page.clock.setFixedTime(new Date(Date.now()+48*3600*1000));
  await page.reload();await open();
  await page.locator('[data-act=jupyter-stop]').click();
  await page.locator('[data-act=jupyter-start]').waitFor();
}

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
    await checkRealInventory(page,base);
    await checkInventoryOutage(page,base);
    await page.locator('a.navlink[href="#projects"]').click();
    const a='GPU-00000000-0000-0000-0000-00000000000a', b=a.slice(0,-1)+'b';
    let cards=[{uuid:a,index:0,name:'GPU A'},{uuid:b,index:null,name:'GPU B'},{uuid:'GPU-unbound',index:2}];
    let choices=[a,b];
    await page.route(base+'/api/compute',r=>r.fulfill({json:{capabilities:{project_device_preferences:true},gpus:cards,gpu_choices:choices.map(uuid=>({uuid})),workloads:[],projects:[]}}));

    await page.locator('[data-action=project-new]').first().click();
    let picker=dialog.locator('[name=preferred_device]');
    assert.equal(await picker.inputValue(),'cpu');
    assert.deepEqual(await picker.locator('option').evaluateAll(els=>els.map(e=>e.value)),['cpu','auto',a,b,'GPU-unbound']);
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
    let sessionState='STOPPED',transport='ssh',cpuLimits={physical:56,logical:112};
    await page.route(projectUrl+'/jupyter',route=>{
      if(route.request().method()==='POST'){
        launches.push(route.request().postDataJSON());
        sessionState='RUNNING';
      }
      if(route.request().method()==='DELETE')sessionState='STOPPED';
      return route.fulfill({json:{state:sessionState,available:true,transport,cpu_limits:cpuLimits}});
    });
    await page.route(projectUrl+'/jupyter/ide',route=>route.fulfill({json:{url:base,token:'fixture'}}));
    async function open(tab){
      await page.goto(base+'/#project?id='+encodeURIComponent(id)+'&tab='+tab);
      await page.reload();
      await page.locator('[data-action='+(tab==='jobs'?'job-new':'jupyter-start')+']').click();
      return dialog.locator('[name=device]');
    }
    const cancel=()=>dialog.locator('[data-dialog-close]').click();
    async function stopSession(){
      await page.locator('[data-action=jupyter-stop]').click();
      await submit();await dialog.waitFor({state:'hidden'});
      assert.equal(sessionState,'STOPPED');
    }
    cards=[{uuid:b,index:0,name:'GPU B'},{uuid:a,index:1,name:'GPU A'},{uuid:'GPU-unbound',index:2,name:'Unbound GPU'}];
    picker=await open('jobs');
    assert.equal(await picker.locator('option[value="GPU-unbound"]').count(),0);
    assert.equal(await picker.inputValue(),a);
    await dialog.locator('[name=script]').fill('train.py');
    const cpus=dialog.locator('[name=cpus]');
    assert.equal(await cpus.getAttribute('max'),null);
    assert.equal(await dialog.locator('[name=time_minutes]').inputValue(),'60');
    await dialog.locator('[name=time_minutes]').fill('135');
    await submit();await dialog.waitFor({state:'hidden'});
    assert.equal(launches.at(-1).gpu_uuid,a);
    assert.equal(launches.at(-1).time_minutes,135);
    picker=await open('jupyter');assert.equal(await picker.inputValue(),a);
    assert.equal(await cpus.getAttribute('min'),'1');
    assert.equal(await cpus.getAttribute('max'),'112');
    assert.equal(await cpus.inputValue(),'1');
    await dialog.getByText('逻辑 CPU 数',{exact:true}).waitFor();
    assert.match(await dialog.locator('#jupyter-cpu-capacity').textContent(),/1–112.*56/);
    const beforeInvalid=launches.length;
    for(const [input,issue] of [['113','rangeOverflow'],['0','rangeUnderflow'],['1.5','stepMismatch']]){
      await cpus.fill(input);
      assert.equal(await cpus.evaluate((el,key)=>el.validity[key],issue),true);
      await submit();
      assert.equal(await dialog.isVisible(),true);
      assert.equal(launches.length,beforeInvalid);
    }
    await cpus.fill('112');
    assert.equal(await dialog.locator('[name=time_minutes]').count(),0);
    await dialog.getByText(/停止并释放资源/).waitFor();
    await submit();await dialog.waitFor({state:'hidden'});
    assert.equal(launches.at(-1).gpu_uuid,a);
    assert.equal(launches.at(-1).cpus,112);
    assert.ok(!('time_minutes' in launches.at(-1)));
    await stopSession();

    await page.goto(base+'/#project?id='+encodeURIComponent(id)+'&tab=terminal');
    await page.locator('[data-action=jupyter-terminal]').click();
    await page.locator('dialog[open] a[href*="/static/terminal/"]').waitFor();
    assert.deepEqual(launches.at(-1),{cpus:1,memory_mode:'auto',gpus:0,gpu_uuid:null});
    await page.locator('dialog[open] [data-dialog-close]').click();
    await page.reload();
    await stopSession();

    choices=[b];cards=[{uuid:b,index:null,name:'Telemetry-only index'}];
    picker=await open('jobs');assert.equal(await picker.inputValue(),'');
    assert.equal(await picker.evaluate(el=>el.checkValidity()),false);
    await picker.selectOption('cpu');await dialog.locator('[name=script]').fill('train.py');
    await submit();await dialog.waitFor({state:'hidden'});
    assert.equal(launches.at(-1).gpus,0);assert.equal(launches.at(-1).gpu_uuid,null);
    preferred='cpu';
    transport='hub';cpuLimits={physical:null,logical:24};
    picker=await open('jupyter');assert.equal(await picker.inputValue(),'cpu');
    assert.equal(await cpus.getAttribute('max'),'24');
    assert.doesNotMatch(await dialog.locator('#jupyter-cpu-capacity').textContent(),/物理核/);
    await cancel();
    preferred='legacy';legacy=0;
    cpuLimits=undefined;
    picker=await open('jupyter');assert.equal(await picker.inputValue(),'');
    assert.equal(await cpus.getAttribute('max'),null);
    assert.match(await dialog.locator('#jupyter-cpu-capacity').textContent(),/尚未提供/);
    assert.ok((await picker.locator('option:checked').textContent()).includes('0'));
    await picker.selectOption(b);await submit();await dialog.waitFor({state:'hidden'});
    assert.equal(launches.at(-1).gpu_uuid,b);
    await page.unroute(base+'/api/compute');
    await checkLegacyProtocol(page,base);
    await checkPreviewSession(page,base);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
}

withPortalBrowser(exercise).then(()=>console.log('PASS GPU preferences, batch time limits, manual-stop Jupyter sessions, and terminal launches.'))
  .catch(e=>{console.error(e.stack);process.exitCode=1});
