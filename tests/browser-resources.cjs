'use strict';

const assert = require('node:assert/strict');
const {withPortalBrowser, newPassword} = require('./browser-smoke.cjs');

const owner = 'resourceowner';
const cardID = 'GPU-00000000-0000-0000-0000-000000000001';
const idleID = 'GPU-00000000-0000-0000-0000-000000000002';
const GiB = 1024 ** 3;

function snapshot(cpuProject, gpuProject) {
  const measured=Math.floor(Date.now()/1000);
  const cpu = {id:'fixture-cpu', kind:'job', owner, project_id:cpuProject.id, project_name:cpuProject.name,
    state:'RUNNING', scheduler_id:'101', cpus:4, memory_mb:8192, gpus:0, requested_gpu_uuid:null,
    cpu_cores:3.25, memory_bytes:6*GiB, metrics_reason:null, gpu_uuids:[], allocated_gpu_uuids:[],
    cgroup_sampled_at:measured, sample_timestamps:{cpu_cores:measured,memory_bytes:measured-.1},
    cpu_interval:{start:measured-2,end:measured,duration_seconds:2}};
  const gpu = {...cpu, id:'fixture-gpu', project_id:gpuProject.id, project_name:gpuProject.name,
    scheduler_id:'102', cpus:2, memory_mb:4096, gpus:1, requested_gpu_uuid:cardID,
    cpu_cores:1.25, memory_bytes:2*GiB, gpu_uuids:[cardID], allocated_gpu_uuids:[cardID]};
  const device = {index:0, uuid:cardID, name:'A100 80GB', memory_used_bytes:7*GiB,
    memory_total_bytes:80*GiB, temperature_c:55, utilization_pct:49, power_w:173,
    process_sample_available:true, processes_sampled_at:measured-1, source:'dcgm',
    sample_timestamps:{memory_used_bytes:measured,memory_total_bytes:measured,utilization_pct:measured,
      temperature_c:measured-16,power_w:measured-20},
    sample_sources:{memory_used_bytes:'nvidia-smi',memory_total_bytes:'nvidia-smi',utilization_pct:'nvidia-smi',
      temperature_c:'dcgm',power_w:'dcgm'},
    processes:[{pid:4101, memory_bytes:2*GiB, workload_id:gpu.id, owner,
      project_id:gpuProject.id, project_name:gpuProject.name},
    {pid:7729, memory_bytes:384*1024**2, workload_id:null, project_id:null, project_name:null, owner:null}]};
  const workloads=[cpu,gpu];
  const projects=workloads.map(w=>({project_id:w.project_id, project_name:w.project_name, owner,
    workload_count:1, cpu_cores:w.cpu_cores, memory_bytes:w.memory_bytes, allocated_gpu_uuids:w.allocated_gpu_uuids,
    cpu_cores_sampled_workloads:1, memory_bytes_sampled_workloads:1, allocation_complete:true}));
  return {node:'fixture-node', sampled_at:new Date().toISOString(), capabilities:{slurm:true,gpu:true,dcgm:false,jupyter:false},
    errors:[], workloads, projects, gpu_choices:[], gpus:[device,{...device, index:1, uuid:idleID,
      memory_used_bytes:0, utilization_pct:0, processes:[]}]};
}

async function exercise(browser,base) {
  const context=await browser.newContext({viewport:{width:1440,height:960}});
  try {
    const page=await context.newPage();
    page.setDefaultTimeout(7500);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const password=newPassword(), headers={'X-LabCompute':'1', Origin:base};
    const setup=await context.request.post(base+'/api/setup',{headers,data:{username:owner,label:'Resource operator',password}});
    assert.equal(setup.status(),201);
    await page.goto(base);
    const login=page.locator('#login-form');
    await login.getByLabel('账号').fill(owner);
    await login.getByLabel('密码').fill(password);
    await login.getByRole('button',{name:'登录',exact:true}).click();
    const resources=page.getByRole('navigation').getByRole('link',{name:'计算资源',exact:true});
    await resources.waitFor();
    assert.equal((await (await context.request.get(base+'/api/auth/me')).json()).user.id,owner);
    async function project(name) {
      const result=await context.request.post(base+'/api/projects',{headers,data:{name}});
      assert.equal(result.status(),201);
      return result.json();
    }
    const cpu=await project('Geometry CPU'), gpu=await project('Assembly GPU');
    let sample=snapshot(cpu,gpu);
    await page.route(base+'/api/compute',route=>route.fulfill({json:sample}));
    await page.route(base+'/api/compute/software',route=>route.fulfill({json:{
      driver_version:'580.82',cuda_driver_max:'13.0',cuda_toolkit:'12.8',sampled_at:Date.now()/1000}}));
    await page.route(base+'/api/projects/'+gpu.id+'/environment',route=>route.fulfill({json:{
      torch_build:{status:'cuda',version:'2.6.0+cu124',cuda:'12.4'}}}));
    await resources.click();
    const monitor=page.locator('[data-resource-monitor]');
    const card=monitor.locator('[data-device="'+cardID+'"]');
    const idle=monitor.locator('[data-device="'+idleID+'"]');
    const deviceProject=card.locator('[data-device-project="'+gpu.id+'"]');
    const cpuCard=monitor.locator('[data-project-usage="'+cpu.id+'"]');
    const gpuCard=monitor.locator('[data-project-usage="'+gpu.id+'"]');
    const cpuRow=monitor.locator('[data-workload="fixture-cpu"]');
    const waitText=(el,text)=>el.getByText(text,{exact:false}).first().waitFor();
    const includes=async(el,...parts)=>{const content=await el.innerText();for(const p of parts)assert.ok(content.includes(p),JSON.stringify(p)+' missing from '+JSON.stringify(content))};
    await deviceProject.waitFor();
    await page.getByLabel('查看项目环境').selectOption(gpu.id);
    const software=monitor.locator('[data-monitor-key="gpu-software"]');
    await software.getByText('CUDA 12.4',{exact:true}).waitFor();
    await includes(software,'580.82','13.0','12.8','2.6.0+cu124');
    await includes(cpuCard,cpu.name,owner,'3.25','6 GiB');
    await includes(gpuCard,gpu.name,owner,'1.25','2 GiB');
    assert.equal(await cpuRow.isVisible(),false,'Project allocation should start collapsed');
    await cpuCard.locator('summary').click();
    await cpuRow.waitFor();
    await includes(cpuRow,'仅 CPU');
    await includes(cpuRow,'平均时段','cgroup','读取于');
    assert.ok(await cpuRow.locator('time[datetime="'+new Date(sample.workloads[0].cpu_interval.start*1000).toISOString()+'"]').count());
    await includes(deviceProject,gpu.name,owner,'已申请','已分配','实测使用','2 GiB');
    assert.equal(await card.locator('[data-device-project="'+cpu.id+'"]').count(),0);
    assert.equal(await idle.locator('[data-device-project]').count(),0);
    await includes(card.locator('[data-external-processes]'),'384 MiB');

    const details=card.locator('details'),summary=details.locator('summary');
    await summary.click();
    const sampleTimes=details.locator('[data-monitor-key="metric-times"]');
    await includes(sampleTimes,'nvidia-smi','DCGM','计算进程');
    const powerSample=sampleTimes.locator('li').filter({hasText:'功耗'});
    assert.equal(await powerSample.locator('time').getAttribute('datetime'),new Date(sample.gpus[0].sample_timestamps.power_w*1000).toISOString());
    const worker=details.locator('[data-process="4101"]'),external=details.locator('[data-process="7729"]');
    await includes(worker,'4101','2 GiB',gpu.name);
    await includes(external,'7729','384 MiB');
    assert.ok(!(await external.innerText()).includes(gpu.name));
    const idleSummary=idle.locator('details summary');
    await idleSummary.click();
    await includes(idle,'0 B','计算空闲','没有采样到计算进程');

    const refresh=page.getByRole('button',{name:'刷新',exact:true});
    const lang=page.locator('[data-act=language]');
    await lang.click();
    await page.getByRole('heading',{name:'Compute resources',exact:true}).waitFor();
    await includes(cpuRow,'CPU only');
    await includes(cpuRow,'Averaging interval','Read at');
    await includes(sampleTimes,'Compute processes','DCGM');
    await includes(deviceProject,gpu.name,'Requested','Allocated','Observed');
    assert.equal(await details.evaluate(el=>el.open),true);
    const englishRefresh=page.getByRole('button',{name:'Refresh',exact:true});
    const unknown=structuredClone(sample);
    unknown.gpus[1].memory_used_bytes=null;
    unknown.gpus[1].process_sample_available=false;
    unknown.workloads[0].cpu_cores=null;
    unknown.workloads[0].metrics_reason='cpu_sample_unavailable';
    unknown.projects[0].cpu_cores=null;
    unknown.projects[0].cpu_cores_sampled_workloads=0;
    unknown.workloads[1].allocated_gpu_uuids=null;
    unknown.projects[1].allocated_gpu_uuids=[];
    unknown.projects[1].allocation_complete=false;
    sample=unknown;
    await englishRefresh.click();
    await waitText(cpuRow,/unavailable|not sampled|unknown/i);
    await includes(cpuCard,'No reading');
    assert.ok(!(await cpuRow.innerText()).includes('Averaging interval'));
    await includes(gpuCard,'Awaiting allocation receipt');
    await includes(deviceProject,'Requested','Observed','2 GiB');
    assert.ok(!(await deviceProject.innerText()).includes('Allocated'));
    await includes(idle,'—','Process sampling unavailable');
    await waitText(idle,/unavailable|not sampled|unknown/i);
    assert.equal(await englishRefresh.evaluate(el=>el===document.activeElement),true,'Manual refresh lost keyboard focus');
    assert.equal(await details.evaluate(el=>el.open),true);

    await lang.click();
    await refresh.waitFor();
    await summary.focus();
    sample=snapshot(cpu,gpu);
    sample.workloads[0].cpu_cores=3.75;
    sample.projects[0].cpu_cores=3.75;
    // This is the ordinary periodic sample, with the operator still focused inside an open card.
    await cpuCard.getByText(/3\.75/).first().waitFor({timeout:35000});
    assert.equal(await summary.evaluate(el=>el===document.activeElement),true,'Polling lost device-summary focus');
    assert.equal(await details.evaluate(el=>el.open),true);

    sample={...sample,gpus:[],workloads:[],projects:[],gpu_choices:[],errors:[]};
    await refresh.click();
    await monitor.getByText('当前没有已登记的工作负载。',{exact:true}).waitFor();
    assert.equal(await monitor.locator('[data-workload],[data-device],[data-project-usage]').count(),0);

    sample=snapshot(cpu,gpu);
    const job=sample.workloads[0],notebook=sample.workloads[1];
    notebook.kind='jupyter';
    sample.workloads.push({...job,owner:'someone-else',project_id:'foreign',id:'foreign-job'});
    sample.workloads.push({...job,scheduler_id:'301',id:'queued',state:'PENDING',cpu_cores:null,memory_bytes:null});
    await page.route(base+'/api/projects',route=>route.fulfill({json:{projects:[{...cpu,runtime_user:'test_cpu'},gpu]}}));
    await page.route(base+'/api/projects/'+cpu.id+'/jupyter',route=>route.fulfill({json:{available:true,state:'STOPPED'}}));
    let deleted=false;
    await page.route(base+'/api/projects/'+gpu.id+'/jupyter',route=>{
      if(route.request().method()==='DELETE')deleted=true;
      return route.fulfill({json:{available:true,state:'RUNNING',id:'replaced-session'}});
    });
    await page.route(base+'/api/projects/'+cpu.id+'/jobs/'+job.id+'/logs',route=>route.fulfill({json:{text:'mock training log'}}));
    await page.route(base+'/api/projects/'+gpu.id+'/jupyter/ide',route=>route.fulfill({json:{url:'https://example.invalid/mock-notebook'}}));
    await page.locator('.navlink[href="#sessions"]').click();
    const queue=page.locator('[data-schedule]'),rows=queue.locator('[data-workload]:visible');
    const query=queue.locator('[name=run-search]'),status=queue.locator('[name=run-state]');
    await query.waitFor();
    const dialog=page.locator('dialog');
    for(const [action,field] of [['new','script'],['start','memory_mode']]){
      await queue.locator('[data-action=job-board-'+action+']').click();
      await dialog.locator('[name=target]').selectOption(cpu.id);
      await dialog.locator('button[type=submit]').click();
      await dialog.locator('[name='+field+']').waitFor();
      await page.keyboard.press('Escape');
    }
    assert.equal(await rows.count(),3);
    assert.equal(await queue.locator('[data-workload="foreign-job"]').count(),0);
    await status.selectOption('queued');
    assert.equal(await rows.count(),1);
    assert.equal(await rows.getAttribute('data-workload'),'queued');
    assert.equal(await rows.locator('.run-meter').count(),0);
    await status.selectOption('running');
    await queue.locator('.run-tabs [data-id="jupyter"]').click();
    assert.equal(await rows.count(),1);
    await rows.locator('[data-action="job-board-connect"]').click();
    await page.locator('dialog input[type=password]').waitFor();
    await page.keyboard.press('Escape');
    await rows.locator('[data-action="job-board-stop"]').click();
    await dialog.locator('button[type=submit]').click();
    await dialog.getByText(/会话已变化/).waitFor();
    assert.equal(deleted,false);
    await page.keyboard.press('Escape');
    await queue.locator('.run-tabs [data-id="jobs"]').click();
    await rows.locator('[data-action="job-board-log"]').click();
    await page.locator('dialog').getByText('mock training log').waitFor();
    await page.keyboard.press('Escape');
    await rows.locator('summary').click();
    await query.fill('101');
    await query.evaluate(el=>el.setSelectionRange(1,2));
    sample.workloads[0].cpu_cores=3.61;
    // Dispatch without moving focus, as in the timer-driven refresh.
    await queue.locator('[data-action="refresh"]').evaluate(el=>el.click());
    await rows.getByText(/3\.61/).first().waitFor();
    assert.deepEqual(await query.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd]),[true,'101',1,2]);
    assert.equal(await status.inputValue(),'running');
    assert.equal(await rows.locator('details').evaluate(el=>el.open),true);
    assert.equal(await rows.count(),1);
    await query.fill('102');
    assert.equal(await rows.count(),0);
    await queue.locator('.run-no-results').waitFor();

    // Project tabs must keep server-side ownership boundaries and their selected filter.
    const projectUrl=base+'/api/projects/'+cpu.id;
    await page.route(projectUrl,route=>route.fulfill({json:{...cpu,runtime_user:'test_cpu'}}));
    await page.route(projectUrl+'/jobs',route=>route.fulfill({json:{jobs:[
      {...job,script:'train.py',time_minutes:60},
      {...job,id:'done',script:'prepare.py',state:'COMPLETED',scheduler_id:'100'}
    ]}}));
    await page.goto(base+'/#project?id='+cpu.id+'&tab=jobs');
    const projectMonitor=page.locator('.project-compute');
    await projectMonitor.locator('.job-scopes a[href*="state=finished"]').click();
    await projectMonitor.locator('.project-job[data-job="done"]:only-of-type').waitFor();
    assert.equal(await projectMonitor.locator('[data-action=job-cancel]').count(),0);
    await projectMonitor.locator('.job-scopes a[href*="state=active"]').click();
    await projectMonitor.locator('[data-action=job-logs]').click();
    await dialog.getByText('mock training log').waitFor();
    await page.route(projectUrl+'/jobs/'+job.id+'/logs',route=>route.fulfill({json:{text:'updated <i>job</i> log'}}));
    await dialog.locator('[data-log-refresh]').click();
    await dialog.getByText('updated <i>job</i> log').waitFor();
    await page.keyboard.press('Escape');
    await page.reload();
    await projectMonitor.locator('.project-job[data-job="fixture-cpu"]:only-of-type').waitFor();
    await page.goto(base+'/#project?id='+cpu.id+'&tab=resources');
    await projectMonitor.locator('[data-workload="fixture-cpu"]').waitFor();
    assert.equal(await projectMonitor.locator('[data-workload]').count(),2);
    assert.equal(await projectMonitor.locator('[data-workload="fixture-gpu"],[data-workload="foreign-job"]').count(),0);
    await page.route(projectUrl+'/jupyter',route=>route.fulfill({json:{available:true,state:'UNKNOWN',transport:'ssh'}}));
    await page.goto(base+'/#project?id='+cpu.id+'&tab=terminal');
    await projectMonitor.getByText(/请先刷新/).waitFor();
    assert.equal(await projectMonitor.locator('[data-action=jupyter-terminal]').count(),0);
    assert.deepEqual(errors,[]);
  } finally {await context.close()}
}

withPortalBrowser(exercise)
  .then(()=>console.log('PASS resource monitoring, scheduling, launch dialogs, private logs, stale sessions, filtering, refresh and focus.'))
  .catch(e=>{console.error(e.stack);process.exitCode=1});
