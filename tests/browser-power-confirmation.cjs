const assert = require('node:assert/strict');
const {withPortalBrowser,newPassword} = require('./browser-smoke.cjs');

withPortalBrowser(async(browser,base)=>{
  const page = await browser.newPage();
  const host = 'fixture-node', password = newPassword();
  let needsPassword = true, deny = true;
  const submissions = [];
  await page.route('**/api/auth/me',route=>route.fulfill({json:{user:{id:'fixture',label:'Fixture',role:'owner'}}}));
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
  console.log('PASS both power dialogs, validation, broker denial, retry and hostname-only mode (mocked actions).');
}).catch(error=>{console.error(error);process.exitCode=1});
