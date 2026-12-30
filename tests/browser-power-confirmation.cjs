const assert = require('node:assert/strict');
const {withPortalBrowser,newPassword} = require('./browser-smoke.cjs');

withPortalBrowser(async(browser,base)=>{
  const page = await browser.newPage();
  const host = 'fixture-node', password = newPassword();
  let needsPassword = true, deny = true, role='owner';
  const submissions = [];
  await page.route('**/api/compute',r=>r.fulfill({json:{workloads:[{kind:'job'},{kind:'jupyter'}],sampled_at:1700000000}}));
  await page.route('**/api/auth/me',route=>route.fulfill({json:{user:{id:'fixture',label:'Fixture',role}}}));
  await page.route('**/api/ops/performance',route=>route.fulfill({json:{devices:[]}}));
  await page.route('**/api/ops',route=>route.fulfill({json:{node:{hostname:host},capabilities:{power:true,power_password:needsPassword}}}));
  await page.route('**/api/ops/power/*',route=>{
    submissions.push({action:new URL(route.request().url()).pathname.split('/').pop(),body:route.request().postDataJSON()});
    return deny?route.fulfill({status:403,json:{detail:'Power confirmation failed. Verify the owner confirmation password or contact the host operator.'}}):route.fulfill({json:{ok:true}});
  });
  await page.goto(base+'/#power');
  const dialog = page.locator('dialog[open]'), submit = dialog.locator('[type=submit]');
  const problem = dialog.getByRole('alert'), hostname = dialog.locator('[name=confirm]');
  for(const action of ['poweroff','reboot']){
    const before = submissions.length;
    deny = true;
    await page.locator('[data-operation="'+action+'"]').click();
    const proof = dialog.getByLabel('群主电源确认密码',{exact:true});
    assert.equal(await proof.getAttribute('type'),'password');
    await hostname.fill('other-node');
    await submit.click();
    await problem.filter({hasText:'主机名不匹配'}).waitFor();
    await hostname.fill(host);
    await submit.click();
    await problem.filter({hasText:'请输入群主电源确认密码'}).waitFor();
    assert.equal(submissions.length,before);
    await proof.fill(password);
    await submit.click();
    await problem.filter({hasText:'电源授权验证失败'}).waitFor();
    deny = false;
    await submit.click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(submissions.slice(before),Array(2).fill({action,body:{confirm:host,password}}));
  }
  needsPassword = false;
  await page.reload();
  await page.locator('[data-operation="reboot"]').click();
  assert.equal(await dialog.locator('[name=password]').count(),0);
  await hostname.fill(host);
  await submit.click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(submissions.at(-1),{action:'reboot',body:{confirm:host}});
  await page.route('**/api/ops/power/poweroff',r=>r.abort('connectionreset'));
  await page.locator('[data-operation="poweroff"]').click();
  await hostname.fill(host);
  await submit.click();
  await dialog.waitFor({state:'hidden'});
  await page.locator('[data-power-outcome]').filter({hasText:'未收到服务器回执'}).waitFor();
  assert.equal(await page.locator('[data-action=ops-wake-setup]').count(),0);
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'userAgent',{value:navigator.userAgent+' LabComputeDesktop/1.0 LabComputePower/1'});
    window.powerEvents=[];
    const bridge=window.chrome.webview=new EventTarget();
    bridge.postMessage=m=>{
      window.powerEvents.push(m.type);
      if(['power-setup','power-open','power-read'].includes(m.type))
        setTimeout(()=>bridge.dispatchEvent(new MessageEvent('message',{data:{id:m.id,type:'power-result',configured:m.type!=='power-read',quick:window.quick===true}})),10);
    };
  });
  await page.reload();
  await page.locator('[data-wake-state]').filter({hasText:'尚未配置'}).waitFor();
  await page.locator('[data-power-load]').filter({hasText:'训练任务 1 · Jupyter 1'}).waitFor();
  await page.locator('[data-wake-open]').click();
  await page.locator('[data-wake-state]').filter({hasText:'已绑定'}).waitFor();
  assert.equal(await page.evaluate(()=>window.powerEvents.includes('power-open')),false);
  await page.locator('[data-wake-open]').click();
  await page.waitForFunction(()=>window.powerEvents.includes('power-open'));
  await page.evaluate(()=>{window.quick=true});
  await page.locator('[data-action=ops-wake-setup]').click();
  assert.ok(await page.evaluate(()=>window.powerEvents.includes('power-setup')));
  await page.locator('[data-wake-state]').filter({hasText:'窗口底部的一键开关机'}).waitFor();
  assert.equal(await page.locator('[data-wake-open]').isVisible(),false);
  assert.equal(await page.locator('[data-operation=poweroff]').textContent(),'通过系统关机…');
  assert.equal(await page.evaluate(()=>window.powerEvents.some(s=>/power-(start|shutdown|quick|off)/.test(s))),false);
  role='admin';await page.reload();
  await page.locator('[data-power-outcome]').waitFor();
  assert.equal(await page.locator('[data-wake-open],[data-operation=poweroff],[data-operation=reboot]').count(),0);
  assert.equal(await page.locator('[data-action=ops-wake-setup]').count(),0);
  role='member';await page.reload();
  await page.waitForFunction(()=>window.powerEvents.includes('power-session'));
  assert.equal(await page.locator('[data-action=ops-wake-setup]').count(),0);
  console.log('PASS both power dialogs, validation, broker denial, retry and hostname-only mode (mocked actions).');
}).catch(error=>{console.error(error);process.exitCode=1});
