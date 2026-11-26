'use strict';

// Optional dependency supplied by the developer. See browser.md.
const {chromium} = require(process.env.LABCOMPUTE_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {setTimeout:delay} = require('node:timers/promises');

const checkout = path.resolve(__dirname, '..');
const newPassword = () => crypto.randomBytes(24).toString('base64url');

async function startPortal(data) {
  // Bind only once. The Python child holds this socket from port selection through shutdown.
  const launcher = [
    'import socket, sys, uvicorn',
    'from labcompute.server import create_app',
    'app = create_app(sys.argv[1], production=False, local_setup=True)',
    'with socket.socket() as listener:',
    "    listener.bind(('127.0.0.1', 0))",
    '    listener.listen(64)',
    '    print(listener.getsockname()[1], flush=True)',
    "    config = uvicorn.Config(app, log_level='warning', access_log=False, proxy_headers=False)",
    '    uvicorn.Server(config).run(sockets=[listener])'
  ].join('\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LABCOMPUTE_')));
  env.PYTHONDONTWRITEBYTECODE = '1';
  const python = process.env.LABCOMPUTE_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const proc = spawn(python, ['-c',launcher,data], {cwd:checkout, env, windowsHide:true, stdio:['ignore','pipe','inherit']});
  const exited = new Promise(resolve => {
    proc.once('exit',resolve);
    proc.once('error',resolve);
  });
  const stop = async () => {
    if (proc.exitCode === null && !proc.signalCode) proc.kill();
    await Promise.race([exited,delay(3000,undefined,{ref:false})]);
  };
  const lines = createInterface({input:proc.stdout});
  try {
    const [line] = await Promise.race([
      once(lines,'line'),
      exited.then(() => {throw Error('Temporary API server exited before binding a port')}),
      delay(15000, undefined, {ref:false}).then(() => {throw Error('Temporary API server did not start')})
    ]);
    if (!/^\d+$/.test(line)) throw Error('Temporary server returned an invalid port');
    const base = 'http://127.0.0.1:' + line;
    for (let i=0;i<50;i++) {
      try { if ((await fetch(base+'/api/health')).ok) return {base,stop}; } catch {}
      await delay(100);
    }
    throw Error('Temporary API server did not become healthy');
  } catch (error) {await stop();throw error}
  finally {lines.close()}
}

async function exercise(browser,base) {
  const context = await browser.newContext({viewport:{width:1440,height:900}});
  const memberContext = await browser.newContext({viewport:{width:390,height:740}});
  try {
    const page = await context.newPage(), memberPage = await memberContext.newPage();
    const errors = [];
    for (const tab of [page,memberPage]) {
      tab.setDefaultTimeout(7000);
      tab.on('pageerror',e=>errors.push(e.message));
    }
    const ownerPassword=newPassword(), temporary=newPassword(), memberPassword=newPassword();
    const dialog=page.locator('dialog[open] form');
    const field=(k,v)=>dialog.locator('[name="'+k+'"]').fill(v);
    const submit=()=>dialog.locator('[type=submit]').click();
    await page.goto(base);
    await page.locator('[data-action=setup]').click();
    await field('username','smokeowner');
    await field('label','Smoke owner');
    await field('password',ownerPassword);
    await submit();
    await page.locator('a.navlink[href="#accounts"]').click();
    await page.locator('[data-action=account-new]').click();
    await field('id','smokemember');
    await field('label','Smoke member');
    await field('password',temporary);
    await submit();
    await page.locator('[data-action=account-state][data-id=smokemember]').waitFor();
    await page.locator('a.navlink[href="#projects"]').click();
    await page.locator('[data-action=project-new]').click();
    await field('name','Smoke project');
    await submit();
    await page.locator('[data-action=file-new]').click();
    await page.locator('[name=editorname]').fill('train.py');
    const code='print("browser-smoke")\n';
    await page.locator('[name=editorcode]').fill(code);
    await page.locator('[data-act=editorsave]').click();
    await page.waitForFunction(()=>location.hash.startsWith('#editor?') && new URLSearchParams(location.hash.split('?')[1]).get('path')==='train.py');
    await page.locator('[name=editorname]').fill('saved.py');
    await page.locator('[data-act=editorsave]').click();
    await page.waitForFunction(()=>new URLSearchParams(location.hash.split('?')[1]).get('path')==='saved.py');
    const download=await page.locator('a.editor-sideaction[download]').getAttribute('href');
    const response=await context.request.get(new URL(download,base).href);
    assert.equal(response.status(),200);
    assert.equal(await response.text(),code);
    const editorURL=page.url(), id=new URLSearchParams(new URL(editorURL).hash.split('?')[1]).get('id');
    await page.reload();
    await page.locator('#main.editor-page').waitFor();
    assert.equal(await page.locator('[name=editorcode]').inputValue(),code);
    assert.equal(await page.locator('dialog[open], .sidebar').count(),0);

    async function signIn(password) {
      const f=memberPage.locator('#login-form');
      await f.locator('[name=username]').fill('smokemember');
      await f.locator('[name=password]').fill(password);
      await f.locator('[type=submit]').click();
    }
    await memberPage.goto(base);
    await signIn(temporary);
    const reset=memberPage.locator('#first-password');
    await reset.locator('[name=current]').fill(temporary);
    await reset.locator('[name=next]').fill(memberPassword);
    await reset.locator('[name=confirm]').fill(memberPassword);
    await reset.locator('[type=submit]').click();
    await signIn(memberPassword);
    await memberPage.locator('[data-action=menu].live-mobile').click();
    await memberPage.locator('a.navlink[href="#projects"]').click();
    await memberPage.getByRole('heading',{name:'我的项目',exact:true}).waitFor();
    assert.equal(await memberPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    assert.equal(await memberPage.locator('a.navlink[href="#accounts"]').count(),0);
    const denied=await memberContext.request.get(base+'/api/projects/'+encodeURIComponent(id)+'/file?path=saved.py');
    assert.ok([403,404].includes(denied.status()),'A member must not read another account’s file');
    assert.ok(!(await denied.text()).includes('browser-smoke'));
    await memberPage.goto(editorURL);
    await memberPage.locator('main [role=alert]').waitFor();
    assert.equal(await memberPage.locator('[name=editorcode]').count(),0);
    assert.deepEqual(errors,[]);
  } finally {await Promise.all([context.close(),memberContext.close()])}
}

(async()=>{
  const parent = await fs.realpath(process.env.LABCOMPUTE_TEST_TMP || os.tmpdir());
  const data = await fs.mkdtemp(path.join(parent,'labcompute-browser-'));
  let server,browser;
  try {
    server = await startPortal(data);
    browser = await chromium.launch({
      headless:true,executablePath:process.env.LABCOMPUTE_BROWSER_EXECUTABLE || undefined
    });
    await exercise(browser,server.base);
    console.log('PASS real login, first-password change, file editor save/reload, mobile navigation and cross-account denial.');
  } finally {
    try {if(browser)await browser.close()}
    finally {
      if(server)await server.stop();
      const resolved=await fs.realpath(data);
      if(path.dirname(resolved)===parent && path.basename(resolved).startsWith('labcompute-browser-'))
        await fs.rm(resolved,{recursive:true,maxRetries:5,retryDelay:200});
    }
  }
})().catch(e=>{console.error(e.stack);process.exitCode=1});
