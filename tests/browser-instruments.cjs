const assert = require('node:assert/strict');
const {withPortalBrowser} = require('./browser-smoke.cjs');

withPortalBrowser(async (browser,base)=>{
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.route('**/api/auth/me',r=>r.fulfill({json:{user:{id:'fixture',label:'Fixture',role:'owner'}}}));
  await page.route('**/api/compute',r=>r.fulfill({json:{workloads:[],sampled_at:1700000000}}));
  await page.route('**/api/ops',r=>r.fulfill({json:{node:{hostname:'fixture-node'},capabilities:{power:true}}}));

  const cores = Object.fromEntries(Array.from({length:112},(_,i)=>['cpu'+i,i%100]));
  cores.cpu11 = null;
  // Repeated polls may carry the same BMC timestamp. Count that sample only once.
  let stamp = 1700000000, watts = 320, legacy = false;
  await page.route('**/api/ops/performance',r=>r.fulfill({json:{
    sampled_at:stamp, status:'ready', devices:legacy?[]:[
      {id:'cpu',kind:'cpu',name:'Fixture CPU',specs:{model:'Fixture CPU',sockets:2,cores:56,threads:112},
        cores,metrics:{utilization:17,mhz:2600}},
      {id:'net:eth0',kind:'network',name:'eth0',specs:{interface:'physical_nic',state:'up',speed:10000},
        metrics:{rx:1048576,tx:null}},
      {id:'power',kind:'power',name:'',sampled_at:stamp,specs:{state:watts==null?'timeout':'ready'},metrics:{watts}},
      {id:'psu:PSU1',kind:'psu',name:'PSU1',sampled_at:stamp,specs:{state:'OK',reading:'184 W'},metrics:{}},
      {id:'psu:PSU2',kind:'psu',name:'PSU2',sampled_at:null,specs:{model:'Fixture module'},metrics:{}}
    ]
  }}));

  await page.goto(base+'/#ops');
  const panel = page.locator('[data-performance]');
  const matrix = panel.locator('.mc-matrix');
  await matrix.waitFor();
  assert.equal(await matrix.getAttribute('data-mode'),'matrix');
  assert.equal(await matrix.locator('[data-core]').count(),112);
  assert.equal(await matrix.locator('[data-core]').nth(10).getAttribute('data-core'),'cpu10');
  assert.equal(await matrix.locator('[data-core=cpu11] b').innerText(),'—');
  assert.equal(await matrix.locator('[data-core=cpu0] b').innerText(),'0%');
  const mode = key=>panel.locator('[data-cpu-mode="'+key+'"]');
  await mode('heat').click();
  assert.equal(await matrix.getAttribute('data-mode'),'heat');
  assert.equal(await matrix.locator('[data-core=cpu0] b').innerText(),'0%');
  assert.equal(await matrix.locator('[data-core=cpu11] b').innerText(),'—');
  assert.equal(await matrix.locator('[data-core=cpu95] b').innerText(),'95%');
  await mode('trend').click();
  assert.equal(await matrix.count(),0);
  await panel.locator('[data-history-id="cpu"][data-keys="utilization"]').waitFor();
  await mode('matrix').click();
  assert.equal(await matrix.locator('[data-core]').count(),112);
  await panel.locator('[data-device-key="net:eth0"]').click();
  await panel.locator('[data-history-id="net:eth0"][data-keys="rx,tx"]').waitFor();
  assert.match(await panel.locator('figcaption').innerText(),/MiB\/s.*—/s);

  await page.goto(base+'/#power');
  const reading = value=>panel.locator('[data-live-watts]').filter({hasText:new RegExp('^'+value+'$')}).waitFor();
  const graph = panel.locator('[data-history-id="power"]');
  const points = ()=>graph.locator('polyline').evaluate(el=>el.points.numberOfItems);
  const span = async seconds=>{
    const button = panel.locator('[data-span="'+seconds+'"]');
    await button.click();
    assert.equal(await button.getAttribute('aria-pressed'),'true');
    assert.equal(await graph.getAttribute('data-seconds'),String(seconds));
  };
  await reading(320);
  assert.equal(await graph.locator('circle').count(),1);
  assert.equal(await panel.locator('.psu-unit').count(),2);
  assert.match(await panel.locator('.psu-good').innerText(),/184 W/);
  assert.match(await panel.locator('.psu-unit').nth(1).innerText(),/仅硬件清单/);
  await page.waitForResponse('**/api/ops/performance');
  stamp+=15; watts=480;
  await reading(480);
  for(const seconds of [300,900,60]){
    await span(seconds);
    assert.equal(await points(),2);
  }
  // The one-minute view must hide, but not discard, the first reading.
  stamp+=50; watts=410;
  await reading(410);
  assert.equal(await points(),2);
  await span(900);
  assert.equal(await points(),3);
  stamp+=5; watts=null;
  await reading('—');
  assert.equal(await points(),3);
  assert.match(await panel.innerText(),/传感器超时/);
  stamp+=5; watts=0;
  await reading(0);
  assert.equal(await points(),3);
  assert.equal(await graph.locator('circle').count(),1,'A gap must separate a genuine zero from earlier readings');

  legacy=true;
  await page.reload();
  await reading('—');
  assert.equal(await graph.count(),0);
  await page.goto(base+'/#ops');
  await panel.locator('.live-empty').waitFor();
  assert.doesNotMatch(await panel.innerText(),/NaN|undefined|性能采集失败/);
  assert.deepEqual(errors,[]);
  console.log('PASS 112-core views, missing samples, network, PSU status, power history and empty device lists.');
}).catch(error=>{console.error(error);process.exitCode=1});
