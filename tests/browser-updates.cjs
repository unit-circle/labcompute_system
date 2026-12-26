'use strict';
// Runs the real portal with a deterministic WebView bridge. Never starts an installer.
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');

withPortalBrowser(async(browser,base)=>{
  const ctx=await browser.newContext({viewport:{width:1440,height:940}});
  const headers={'X-LabCompute':'1'};
  async function post(url,data,context=ctx){
    const r=await context.request.post(base+'/api/'+url,{headers,data});
    assert.ok(r.ok(),url+' '+r.status());
    return r;
  }
  const auth={username:'research',label:'林澈',password:newPassword()};
  await post('setup',auth);await post('auth/login',{username:auth.username,password:auth.password});
  const page=await ctx.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6500);
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'userAgent',{value:navigator.userAgent+' LabComputeDesktop/1.0 LabComputeUpdate/1'});
    const bridge=window.chrome.webview=new EventTarget();
    window.requests=[];
    window.reply=data=>bridge.dispatchEvent(new MessageEvent('message',{data}));
    bridge.postMessage=m=>{
      if(!m.type.startsWith('update-'))return;
      window.requests.push(m);
      if(m.type==='update-read')queueMicrotask(()=>window.reply({
        type:'update-result',id:m.id,current:'0.1.14',installed:true,latest:null,available:false
      }));
    };
  });
  const open=async view=>{
    await page.goto(base+'/#'+view);
    await page.locator('.stage[data-page="'+view+'"] main h1').waitFor();
  };
  const snap=async name=>{
    await page.evaluate(()=>document.fonts.ready);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.ok(await page.evaluate(()=>{
      const bar=document.querySelector('.topbar').getBoundingClientRect();
      return [...document.querySelectorAll('.topright button,.topright a')].every(b=>b.getBoundingClientRect().bottom<=bar.bottom+1);
    }));
    if(process.env.LABCOMPUTE_UI_SHOTS)await page.screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,name+'.png'),animations:'disabled'});
  };
  await open('updates');
  const check=page.locator('[data-check]'),install=page.locator('[data-install]');
  const last=()=>page.evaluate(()=>window.requests.at(-1));
  const reply=async fields=>page.evaluate(data=>window.reply(data),{
    id:(await last()).id,type:'update-result',installed:true,current:'0.1.14',...fields
  });
  await page.getByText('v0.1.14',{exact:true}).waitFor();
  assert.equal((await last()).type,'update-read');
  await check.click();
  assert.equal((await last()).type,'update-check');
  await reply({id:-1,available:true,latest:'0.1.15'});
  assert.ok(await check.isDisabled());
  await reply({latest:'0.1.14',available:false});
  assert.ok(await install.isHidden());
  await snap('updates');
  await check.click();
  await reply({latest:'0.1.13',available:false});
  await page.getByText(/高于已发布的稳定版/).waitFor();
  assert.ok(await install.isHidden());
  await check.click();
  await reply({latest:'0.1.15',available:true,size:8000000});
  await install.click();
  const request=await last();
  assert.deepEqual(request,{id:request.id,type:'update-install',lang:'zh',version:'0.1.15'});
  await reply({type:'update-progress',received:4000000,total:8000000});
  assert.equal(await page.locator('progress').evaluate(p=>p.position),.5);
  await reply({error:'integrity'});
  await page.getByText(/安装包校验失败/).waitFor();
  assert.ok(await install.isHidden());
  for(const error of ['cancelled','network','changed']){
    await check.click();await reply({available:true,latest:'0.1.15'});
    await install.click();await reply({error});
    assert.ok(await check.isEnabled());assert.ok(await install.isHidden());
  }
  await check.click();await reply({installed:false,latest:'0.1.15',available:true});
  assert.ok(await install.isHidden());assert.ok(await page.locator('[data-manual]').isVisible());
  await page.locator('.topbar [data-act=language]').click();
  await page.getByRole('button',{name:'Check for updates'}).waitFor();
  await page.setViewportSize({width:360,height:800});
  await check.click();await reply({latest:'0.1.15',available:true,size:8000000});
  await snap('updates-mobile');
  await install.click();assert.equal((await last()).lang,'en');
  await reply({restarting:true});assert.ok(await check.isDisabled());
  await page.setViewportSize({width:1440,height:940});
  await page.locator('.topbar [data-act=language]').click();
  await page.getByRole('button',{name:'检查更新'}).waitFor();
  await page.locator('.topbar [data-act=theme]').click();
  if(process.env.LABCOMPUTE_UI_SHOTS){
    // Documentation fixtures only. Never populate screenshots from a deployed site.
    const user=await browser.newContext();
    const member={id:'chen',label:'陈可',password:newPassword()};
    await post('accounts',member);
    await post('auth/login',{username:member.id,password:member.password},user);
    await post('auth/password',{current_password:member.password,new_password:newPassword()},user);
    await post('accounts',{id:'mira',label:'Mira',password:newPassword()});
    await post('accounts',{id:'lin',label:'林远',password:newPassword()});
    await post('accounts',{id:'avery',label:'Avery',password:newPassword()});
    const project=await (await post('projects',{name:'双臂协同装配',kind:'robot',cover:{art:'dual-arm'}})).json();
    await post('projects',{name:'视觉缺陷检测',kind:'chips',cover:{art:'wafer'}});
    await post('projects',{name:'涡轮叶片重建',kind:'turbine',cover:{art:'turbine'}});
    const sample={node:'gpu-lab',sampled_at:new Date().toISOString(),
      workloads:['job','job','jupyter'].map(kind=>({owner:auth.username,kind})),
      gpus:[32,14,0].map((used,index)=>({index,name:'NVIDIA A100 80GB',memory_used_bytes:used*2**30,memory_total_bytes:80*2**30}))};
    await page.route('**/api/compute',r=>r.fulfill({json:sample}));
    await page.goto(base+'/#project?id='+project.id);
    await page.locator('.stage[data-page=projects] .tabs').waitFor();
    await open('home');
    await page.locator('.live-node-footer').waitFor();
    await page.evaluate(async()=>Promise.all([...document.images].map(i=>i.decode())));
    await snap('dashboard');
    await open('accounts');
    await snap('roster');
    await page.locator('[data-action=account-transfer]').click();
    await page.locator('select[name=recipient]').selectOption('chen');
    await page.locator('#dialog [type=submit]').click();
    await page.locator('[name=confirm]').waitFor();
    await snap('transfer');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS desktop update UI, progress, stale responses, cancellation, integrity, portable mode and restart.');
}).catch(e=>{console.error(e);process.exitCode=1});
