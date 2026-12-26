'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {withPortalBrowser,newPassword}=require('./browser-smoke.cjs');

// Only the Linux drive inventory and its directory listing are simulated.
withPortalBrowser(async(browser,base)=>{
  const owner=await browser.newContext(),member=await browser.newContext({viewport:{width:1440,height:900}});
  const headers={'X-LabCompute':'1',Origin:base};
  async function post(ctx,route,data){
    const response=await ctx.request.post(base+'/api/'+route,{headers,data});
    assert.ok(response.ok(),route+' HTTP '+response.status());
    return response;
  }
  try{
    const admin={username:'driveowner',password:newPassword()},temporary=newPassword();
    await post(owner,'setup',admin);
    await post(owner,'auth/login',admin);
    await post(owner,'accounts',{id:'drivemember',label:'Drive member',password:temporary});
    await post(member,'auth/login',{username:'drivemember',password:temporary});
    const password=newPassword();
    await post(member,'auth/password',{current_password:temporary,new_password:password});
    const session=await post(member,'auth/login',{username:'drivemember',password});
    assert.equal((await session.json()).user.role,'member');
    const project=await (await post(member,'projects',{name:'Vision project'})).json();
    const saved=await member.request.put(base+'/api/projects/'+project.id+'/file',{
      headers,data:{path:'member.txt',content:'Project file',etag:null}
    });
    assert.ok(saved.ok());

    const drive={id:'drive:data',name:'数据盘 1',mount:'/data',total:44*1024**4,
      free:38*1024**4,used:4*1024**4,display_path:'/data/sample/space',runtime_path:'/drives/data'};
    const page=await member.newPage(),errors=[],listings=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>{
      if(new URL(req.url()).pathname==='/api/ops/directories')errors.push('Member requested a system directory');
    });
    page.setDefaultTimeout(5000);
    let legacy=false,missing=0;
    await page.route('**/api/file-drives',route=>{
      if(route.request().method()!=='GET')errors.push('Unexpected drive inventory write');
      if(legacy){
        missing++;
        return route.fulfill({status:404,json:{detail:'Not Found'}});
      }
      return route.fulfill({json:{drives:[drive]}});
    });
    await page.route(url=>decodeURIComponent(url.pathname)==='/api/projects/drive:data/files',route=>{
      const req=route.request();
      listings.push([req.method(),new URL(req.url()).searchParams.get('path')||'']);
      return route.fulfill({json:{entries:[]}});
    });
    const panel=page.locator('.file-browser'),disk=panel.locator('.fs-drive');
    const empty=panel.locator('[data-file-empty] .fs-empty-content');
    const noRoot=async()=>assert.equal(await panel.locator('.fs-host,a[href*="system="],a[href*="personal%3A"]').count(),0);
    const checkWidth=async name=>{
      await page.evaluate(()=>document.fonts.ready);
      assert.ok(await panel.evaluate(el=>document.documentElement.scrollWidth<=innerWidth+1&&
        [...el.querySelectorAll('.file-body,.file-scroll,.fs-capacity')].every(n=>n.scrollWidth<=n.clientWidth+1)),name);
      if(process.env.LABCOMPUTE_UI_SHOTS)
        await page.screenshot({path:path.join(process.env.LABCOMPUTE_UI_SHOTS,name+'.png'),animations:'disabled'});
    };
    await page.goto(base+'/#explorer?id='+encodeURIComponent(drive.id));
    await disk.waitFor();
    await noRoot();
    assert.match(await disk.innerText(),/数据盘 1\s*整盘可用\s*38\s*TiB/);
    const capacity=await panel.locator('.fs-capacity').innerText();
    assert.ok(capacity.includes(drive.mount));
    await panel.locator('[data-op=copy-runtime]').waitFor();
    assert.match(capacity,/44\s*TiB\s*整盘容量/);
    assert.match(capacity,/38\s*TiB\s*整盘可用/);
    assert.equal(await panel.locator('.fs-address input').inputValue(),drive.display_path);
    assert.deepEqual(listings,[['GET','']]);
    await empty.locator('[data-op=pick-files]').click();
    await page.locator('dialog[open] input[type=file]').waitFor();
    await page.keyboard.press('Escape');
    await panel.locator('input[type=search]').fill('absent');
    await empty.locator('[data-op=clear-filter]').click();
    await empty.locator('[data-op=pick-files]').waitFor();
    await checkWidth('drive-member');
    await page.setViewportSize({width:390,height:844});
    await checkWidth('drive-member-narrow');
    await page.setViewportSize({width:320,height:700});
    await checkWidth('drive-member-small');
    await panel.locator('nav a[href*="'+project.id+'"]').click();
    await panel.locator('tbody tr').filter({hasText:'member.txt'}).waitFor();
    await noRoot();
    await disk.click();
    await empty.waitFor();
    const address=panel.locator('.fs-address input');
    await address.fill('/drives/data/datasets');
    await address.press('Enter');
    await panel.locator('[data-op=copy-runtime][title="/drives/data/datasets"]').waitFor();
    assert.equal(await address.inputValue(),drive.display_path+'/datasets');
    assert.deepEqual(listings.at(-1),['GET','datasets']);
    await disk.click();
    await empty.waitFor();
    assert.equal(await panel.locator('.fs-address input').inputValue(),drive.display_path);

    // An old portal has no inventory endpoint. Existing project files must still open.
    legacy=true;
    await page.goto(base+'/#explorer?id='+project.id);
    await panel.locator('tbody tr').filter({hasText:'member.txt'}).waitFor();
    assert.ok(missing>0);
    assert.equal(await disk.count(),0);
    await noRoot();
    assert.deepEqual(errors,[]);
    console.log('PASS member drive, capacity, empty state, narrow layout, project switch and legacy portal.');
  }finally{await member.close();await owner.close()}
}).catch(e=>{console.error(e.stack);process.exitCode=1});
