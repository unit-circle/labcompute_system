'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');
withPortalBrowser(async(browser,base)=>{
  const ctx=await browser.newContext({viewport:{width:1366,height:850}});
  const credentials={username:'lab_owner',password:newPassword()};
  const post=(route,data)=>ctx.request.post(base+'/api/'+route,{headers:{'X-LabCompute':'1'},data});
  for(const route of ['setup','auth/login'])assert.ok((await post(route,credentials)).ok());
  const member={id:'alex',label:'Alex',password:newPassword()};
  assert.ok((await post('accounts',member)).ok());
  const page=await ctx.newPage(),errors=[];
  page.setDefaultTimeout(6500);
  page.on('pageerror',e=>errors.push(e.message));
  const cap={mount:'/data',total:40*2**40,free:37*2**40,used:2**34};
  const personal={root:'/data/research',local_port:18888,state:'active',startup:'enabled',capacity:cap,
    folders:['projects','notebooks','datasets','models','runs','environments','packages','cache']};
  await page.route('**/api/ops/workspace',r=>r.fulfill({json:{personal,project_volume:{mount:'/',total:2**41,free:2**40,used:2**40},isolated:false,ssh_notebooks:true,hub:false,slurm:false}}));
  await page.route('**/api/ops',r=>r.fulfill({json:{node:{platform:'Ubuntu',hostname:'fixture',cpu_count:112,storage:{project_mount:'/',volumes:[{mount:'/',device:'sda5',usage:cap},{mount:'/data',device:'sda4',usage:cap}]}}}}));
  await page.route('**/api/ops/performance',r=>r.fulfill({json:{devices:[]}}));
  async function visit(route){
    await page.goto(base+'/#'+route);
    await page.locator('main h1').waitFor();
    assert.equal(await page.locator('.navlink[aria-current=page]').getAttribute('href'),'#'+route);
  }
  async function check(name){
    await page.evaluate(()=>document.fonts.ready);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name);
    if(process.env.LABCOMPUTE_UI_SHOTS)await page.screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,name+'.png'),animations:'disabled'});
  }
  await visit('workspace');
  await page.getByText('http://127.0.0.1:18888',{exact:true}).waitFor();
  await page.getByRole('heading',{name:'项目所在卷 · /（系统盘）'}).waitFor();
  await page.getByRole('heading',{name:'个人目录所在卷 · /data'}).waitFor();
  await check('runtime');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:v=>window.copied=v}}));
  await page.locator('[data-action=ops-copy-url]').click();
  assert.equal(await page.evaluate(()=>window.copied),'http://127.0.0.1:18888');
  const legacy=r=>r.fulfill({status:404,json:{detail:'Not Found'}});
  await page.route('**/api/ops/workspace',legacy);
  await page.reload();
  await page.locator('[data-runtime-legacy] a[href="#storage"]').waitFor();
  await page.unroute('**/api/ops/workspace',legacy);
  await visit('storage');
  assert.equal(await page.locator('.drive-map meter').count(),2);
  await check('storage');
  await visit('accounts');
  await page.locator('[data-roster]').selectOption('member');
  assert.equal(await page.locator('#accounts-list article:visible').count(),1);
  await page.locator('[data-filter=accounts]').fill('zzzz');
  await page.locator('[data-none=accounts]').waitFor();
  await visit('profile');
  await check('profile');
  assert.equal(await page.locator('a[href="#settings"],a[href="#personalai"]').count(),0);
  await visit('home');
  await page.locator('#workspace-devices .live-node-footer').waitFor();
  await check('home');
  await page.locator('.desk-tools a[href="#workspace"]').click();
  await page.locator('.runtime-grid').waitFor();
  for(const size of [{width:390,height:840},{width:940,height:730}]){
    await page.setViewportSize(size);
    await check('runtime-'+size.width);
    for(const r of ['accounts','profile','host','storage','home','workspace']){
      await visit(r);await check(r+'-'+size.width);
    }
  }
  await page.setViewportSize({width:1300,height:820});
  await page.locator('.topbar [data-action=language],.topbar [data-act=language]').first().click();
  await page.getByText('Personal Jupyter',{exact:true}).waitFor();
  await page.locator('.topbar [data-action=theme],.topbar [data-act=theme]').first().click();
  await check('runtime-en');
  for(const role of ['admin','member']){
    await page.route('**/api/auth/me',r=>r.fulfill({json:{user:{id:'alex',label:'Alex',role}}}));
    await page.reload();
    await page.locator('main h1').waitFor();
    assert.equal(await page.locator('[data-personal-runtime],.navlink[href="#invitation"]').count(),0);
    if(role==='member'){
      assert.equal(await page.locator('.navlink[href="#workspace"],[data-tree-group=lab],[data-tree-group=server]').count(),0);
      assert.equal(await page.locator('.navlink[aria-current=page]').getAttribute('href'),'#home');
    }
  }
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'userAgent',{value:navigator.userAgent+' LabComputeDesktop/1.0'});
    window.messages=[];
    const bridge=window.chrome.webview=new EventTarget();
    let options={Mode:'reverse',Protocol:'http',ProxyPort:7897,ProjectPort:17890,BrowserPort:8888,ServicePort:8888};
    bridge.postMessage=m=>{
      window.messages.push(m);
      if(m.type==='ai-form-read'||m.type==='ai-form-key'){
        const settings={enabled:true,provider:'openai',vendors:[{id:'openai',label:'OpenAI',model:'example-model',url:'https://api.openai.com/v1/responses',official:'https://api.openai.com/v1/responses',chatUrl:'https://api.openai.com/v1/chat/completions',hasKey:true}]};
        const data={type:'ai-form-result',id:m.id,settings,hasKey:true};
        queueMicrotask(()=>bridge.dispatchEvent(new MessageEvent('message',{data})));return;
      }
      if(!['network-read','network-save'].includes(m.type))return;
      const error=m.options?.ProxyPort===18750?'reserved':null;
      if(!error&&m.options)options=m.options;
      const data={type:'network-result',id:m.id,options,error};
      queueMicrotask(()=>bridge.dispatchEvent(new MessageEvent('message',{data})));
    };
  });
  await page.reload();
  await page.locator('main h1').waitFor();
  await visit('settings');
  const net=page.locator('[data-network]');
  const mode=value=>net.locator('input[name=Mode][value="'+value+'"]');
  const port=key=>net.locator('[name='+key+']');
  const save=net.locator('[type=submit]');
  await mode('reverse').waitFor();
  assert.ok(await mode('reverse').isChecked());
  assert.equal(await port('ProxyPort').inputValue(),'7897');
  assert.equal(await port('BrowserPort').isVisible(),false);
  assert.equal(await page.locator('[data-action=desktop-mode],[data-action=desktop-connection]').count(),0);
  await check('inline-en');
  await page.locator('.topbar [data-action=language],.topbar [data-act=language]').first().click();
  await net.getByText('反向代理',{exact:true}).waitFor();
  await check('inline-light');
  await mode('direct').check();
  assert.equal(await net.locator('.net-fields:visible').count(),0);
  await mode('local').check();
  assert.equal(await port('BrowserPort').isVisible(),true);
  assert.equal(await port('ProxyPort').isVisible(),false);
  await mode('both').check();
  await port('BrowserPort').fill('7897');
  assert.ok(await save.isDisabled());
  await port('BrowserPort').fill('65536');
  assert.ok(await save.isDisabled());
  await port('BrowserPort').fill('8999');
  await port('ServicePort').fill('17890');
  assert.ok(await save.isDisabled());
  await net.locator('[data-net-reset]').click();
  assert.ok(await mode('reverse').isChecked());
  assert.ok(await save.isDisabled());
  await mode('both').check();
  await port('Protocol').selectOption('socks5h');
  await port('ProxyPort').fill('18750');
  await save.click();
  await net.getByText(/端口已被工作台占用/).waitFor();
  await port('ProxyPort').fill('8000');
  await save.click();
  await net.getByText('设置已保存').waitFor();
  assert.ok(await save.isDisabled());
  assert.equal(await page.locator('dialog[open]').count(),0);
  await page.setViewportSize({width:390,height:840});
  await check('inline-mobile');
  await page.setViewportSize({width:1440,height:900});
  await page.locator('.topbar [data-action=theme],.topbar [data-act=theme]').first().click();
  await check('inline-both');
  await visit('profile');
  await page.evaluate(()=>window.chrome.webview.dispatchEvent(new MessageEvent('message',{data:{type:'open-network-settings'}})));
  await mode('both').waitFor();
  assert.ok(await mode('both').isChecked());
  assert.equal(await port('ProxyPort').inputValue(),'8000');
  assert.equal(await port('Protocol').inputValue(),'socks5h');
  assert.deepEqual(await page.evaluate(()=>Object.keys(window.messages.find(m=>m.type==='network-save').options).sort()),
    ['BrowserPort','Mode','ProjectPort','Protocol','ProxyPort','ServicePort']);
  await visit('personalai');
  const ai=page.locator('.ai-inline');
  await ai.locator('[name=provider]').selectOption('openai');
  await ai.locator('[name=protocol]').selectOption('chat');
  assert.ok((await ai.locator('[name=endpoint]').inputValue()).endsWith('/chat/completions'));
  await ai.locator('[data-secret]').fill('fixture');
  await ai.locator('[name=endpoint]').fill('https://example.invalid/new');
  assert.equal(await ai.locator('[data-secret]').inputValue(),'');
  await ai.locator('[data-official]').click();
  await ai.locator('[data-undo]').click();
  await check('ai-dark');
  await page.locator('.topbar [data-act=theme],.topbar [data-action=theme]').first().click();
  await check('ai');
  await page.setViewportSize({width:390,height:840});await check('ai-small');
  assert.equal(await page.locator('[data-action=desktop-ai]').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS workspace, disk, account filters, settings, navigation, permissions, desktop and mobile');
}).catch(e=>{console.error(e);process.exitCode=1});
