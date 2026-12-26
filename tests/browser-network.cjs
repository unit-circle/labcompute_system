'use strict';

const assert=require('node:assert/strict');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

async function exercise(browser,base){
  const context=await browser.newContext({viewport:{width:1320,height:850}});
  try{
    const page=await context.newPage();
    await page.goto(base);
    await page.locator('[data-action=setup]').click();
    const form=page.locator('dialog[open] form');
    await form.locator('[name=username]').fill('networkowner');
    await form.locator('[name=label]').fill('Network owner');
    await form.locator('[name=password]').fill(newPassword());
    await form.locator('[type=submit]').click();
    const group=page.locator('[data-tree-group=server]');
    await group.waitFor();
    if(!await group.evaluate(el=>el.open))await group.locator('summary').click();
    await page.locator('a.navlink[href="#network"]').click();
    const panel=page.locator('[data-network-panel]');
    const refresh=panel.locator('[data-action=ops-network-refresh]');
    await refresh.waitFor();
    const first=page.waitForResponse(r=>r.url()===base+'/api/ops/network');
    await refresh.click();
    const real=await (await first).json();
    assert.ok(Array.isArray(real.network)&&Number.isFinite(Date.parse(real.sampled_at)));
    if(real.network.length)await panel.getByText(real.network[0].name,{exact:true}).first().waitFor();

    let incoming=1536,failed=false;
    await page.route(base+'/api/ops/network',r=>r.fulfill(failed?{status:503,json:{detail:'test offline'}}:{
      json:{sampled_at:new Date().toISOString(),sample_interval_seconds:5,network:[
        {name:'test-wireless',state:'down',received_bytes:null,sent_bytes:null,receive_bytes_per_second:null,send_bytes_per_second:null},
        {name:'test-ethernet',state:'up',received_bytes:8192,sent_bytes:4096,receive_bytes_per_second:incoming,send_bytes_per_second:0}
      ]}
    }));
    await page.route(base+'/api/ops/performance',r=>r.fulfill({json:{sampled_at:Date.now()/1000,devices:
      ['test-ethernet','test-wireless'].map((name,i)=>({name,id:'net:'+name,kind:'network',specs:{state:i?'down':'up'},metrics:{rx:i?0:incoming,tx:0}}))
    }}));
    await refresh.click();
    const ethernet=panel.getByRole('button',{name:/test-ethernet/});
    const wireless=panel.getByRole('button',{name:/test-wireless/});
    await ethernet.getByText('1.5 KiB/s',{exact:true}).waitFor();
    await ethernet.getByText('0 B/s',{exact:true}).waitFor();
    assert.equal(await panel.locator('.nic-card strong').first().textContent(),'test-ethernet');
    assert.equal(await wireless.getByText('—',{exact:true}).count(),4);
    await wireless.click();
    await page.locator('[data-history-id="net:test-wireless"]').waitFor();
    assert.equal(await wireless.getAttribute('aria-pressed'),'true');
    await ethernet.click();
    await page.locator('[data-history-id="net:test-ethernet"]').waitFor();
    assert.equal(await wireless.getAttribute('aria-pressed'),'false');
    incoming=3072;
    await refresh.focus();
    await ethernet.getByText('3 KiB/s',{exact:true}).waitFor({timeout:12000});
    assert.ok(await refresh.evaluate(el=>el===document.activeElement));
    failed=true;
    await refresh.click();
    await panel.locator('[data-net-error]').waitFor({state:'visible'});
    await ethernet.getByText('3 KiB/s',{exact:true}).waitFor();
    failed=false;
    await refresh.click();
    await panel.locator('[data-net-error]').waitFor({state:'hidden'});
  }finally{await context.close()}
}
withPortalBrowser(exercise).then(()=>console.log('PASS host network: real API, link state, directional rates, automatic refresh, keyboard focus and failed sample recovery.'))
  .catch(e=>{console.error(e.stack);process.exitCode=1});
