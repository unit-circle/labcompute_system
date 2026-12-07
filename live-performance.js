import {api,esc,t,humanBytes,localTime} from './live-base.js';

const names={
  cpu:['CPU','CPU'],memory:['内存','Memory'],disk:['块设备','Block device'],physical:['RAID 物理盘','RAID drive'],
  network:['网卡','Network'],gpu:['GPU','GPU'],power:['整机电源','Chassis power'],psu:['电源模块','Power supply'],
  physical_nic:['物理网卡','Physical interface'],virtual_nic:['虚拟网卡','Virtual interface'],loopback:['回环','Loopback'],
  model:['型号','Model'],sockets:['处理器颗数','Sockets'],cores:['物理核心','Physical cores'],threads:['逻辑处理器','Logical processors'],
  os_memory:['系统可用总容量','OS-visible total'],capacity:['容量','Capacity'],slot:['槽位','Slot'],type:['类型','Type'],speed:['速率','Speed'],rated:['额定功率','Rated power'],
  controller:['控制器','Controller'],interface:['接口','Interface'],scope:['计数范围','Counter scope'],state:['状态','State'],
  pci:['PCI 地址','PCI bus'],reading:['传感器读数','Sensor reading'],driver:['驱动版本','Driver'],cuda:['驱动支持 CUDA','Driver CUDA support'],
  utilization:['利用率','Utilization'],mhz:['平均频率','Average frequency'],used:['已用','Used'],available:['可用','Available'],
  cached:['缓存','Cached'],swap:['已用交换空间','Swap used'],read:['读取','Read'],write:['写入','Write'],
  read_iops:['读操作','Read operations'],write_iops:['写操作','Write operations'],busy:['繁忙度','Active time'],
  rx:['接收','Receive'],tx:['发送','Send'],temp:['温度','Temperature'],watts:['功耗','Power'],
  ready:['已采样','Sampled'],unsupported:['硬件未提供','Unsupported'],permission:['缺少采集权限','Sensor access unavailable'],
  error:['读取失败','Read failed'],stale:['采样过期','Stale'],up:['已连接','Connected'],down:['已断开','Disconnected'],
  os_block:['操作系统块设备','OS block device'],unknown:['未知','Unknown'],timeout:['采样超时','Sensor timeout']
};
const label=key=>names[key]?t(...names[key]):key;
const groups={
  cpu:{title:['CPU','CPU'],kinds:['cpu'],color:'var(--monitor-cpu)'},
  memory:{title:['内存','Memory'],kinds:['memory'],color:'var(--monitor-memory)'},
  disk:{title:['存储','Storage'],kinds:['disk'],color:'var(--monitor-disk)'},
  network:{title:['网络','Network'],kinds:['network'],color:'var(--monitor-network)'},
  gpu:{title:['显卡','GPU'],kinds:['gpu'],color:'var(--monitor-gpu)'},
  power:{title:['电源','Power'],kinds:['power','psu'],color:'var(--monitor-power)'}
};
const states=new WeakMap();
function format(key,value){
  if(value==null||value==='')return '—';
  if(typeof value!=='number')return label(String(value));
  if(['used','cached','available','swap','capacity','os_memory'].includes(key))return humanBytes(value);
  if(['read','write','rx','tx'].includes(key))return humanBytes(value)+'/s';
  const units={utilization:'%',busy:'%',temp:' °C',watts:' W',mhz:' MHz',speed:' Mbps',read_iops:' IOPS',write_iops:' IOPS'};
  return Number(value.toFixed(1)).toLocaleString()+(units[key]||'');
}
export async function refreshPerformance(ctx){
  const panel=document.querySelector('[data-performance]');if(!panel||ctx.signal.aborted)return;
  let s=states.get(panel);
  if(!s){s={history:new Map(),selected:null,metric:"utilization"};states.set(panel,s);
    panel.onpointermove=e=>{
      const grid=e.target.closest('[data-history-id]');
      if(!grid||!s.data)return;
      const bounds=grid.getBoundingClientRect(),at=s.data.sampled_at-60+60*(e.clientX-bounds.left)/bounds.width;
      const rows=s.history.get(grid.dataset.historyId)||[];
      const point=rows.reduce((best,row)=>!best||Math.abs(row.time-at)<Math.abs(best.time-at)?row:best,null);
      if(!point)return;
      grid.title=localTime(point.time)+' · '+grid.dataset.keys.split(',').map(k=>label(k)+' '+format(k,grid.dataset.core?point.cores?.[grid.dataset.core]:point.metrics[k])).join(' / ');
    };
    panel.onclick=e=>{
      const button=e.target.closest('[data-device-key],[data-metric]');
      if(!button||!s.data)return;
      if(button.dataset.deviceKey)s.selected=button.dataset.deviceKey;
      if(button.dataset.metric)s.metric=button.dataset.metric;
      render(panel,s);
    };
  }
  if(s.pending)return;s.pending=true;
  try{
    const data=await api('/ops/performance',{signal:ctx.signal});if(!panel.isConnected||ctx.signal.aborted)return;
    for(const d of data.devices){
      const rows=(s.history.get(d.id)||[]).filter(r=>r.time>=data.sampled_at-60);
      const time=Object.hasOwn(d,'sampled_at')?d.sampled_at:data.sampled_at;
      if(time>=data.sampled_at-60&&(!rows.length||time>rows.at(-1).time))rows.push({time,metrics:d.metrics,cores:d.cores,state:d.specs.state,reading:d.specs.reading});
      s.history.set(d.id,rows);
    }
    s.data=data;render(panel,s);
  }catch(e){if(!ctx.signal.aborted)panel.textContent=t('性能采集失败','Performance sampling failed')+' · '+e.message}
  finally{s.pending=false}
}

function trace(rows,end,get,ceiling,color,gap){
  const segments=[];let points=[],last;
  for(const r of rows){
    const value=get(r);
    if(!Number.isFinite(value)||r.time-last>gap){
      if(points.length)segments.push(points);points=[];
    }
    if(Number.isFinite(value)){
      const x=600*(1-(end-r.time)/60),y=96-92*Math.min(1,Math.max(0,value/ceiling));
      points.push([x.toFixed(1),y.toFixed(1)]);
    }
    last=r.time;
  }
  if(points.length)segments.push(points);
  return segments.map(points=>{
    const line=points.map(p=>p.join(',')).join(' '),first=points[0],tail=points.at(-1);
    if(points.length===1)return '<circle cx="'+tail[0]+'" cy="'+tail[1]+'" r="1.6" fill="'+color+'"/>';
    return '<polygon fill="'+color+'" opacity=".10" points="'+first[0]+',99 '+line+' '+tail[0]+',99"/><polyline fill="none" stroke="'+color+'" stroke-width="1.8" vector-effect="non-scaling-stroke" points="'+line+'"/>';
  }).join('');
}
function deviceFacts(specs){
  return '<dl class="hardware-specs">'+Object.entries(specs).filter(([,v])=>v!=null&&v!=='').map(([k,v])=>'<div><dt>'+esc(label(k))+'</dt><dd>'+esc(format(k,v))+'</dd></div>').join('')+'</dl>';
}
function plot(s,d,keys,title,core){
  const rows=s.history.get(d.id)||[],end=s.data.sampled_at;
  const getters=keys.map(k=>core?r=>r.cores?.[core]:r=>r.metrics[k]);
  const numbers=rows.flatMap(r=>getters.map(get=>get(r))).filter(Number.isFinite);
  const capacity=d.kind==='memory'?d.specs.os_memory:d.specs.capacity;
  const max=keys[0]==='utilization'||keys[0]==='busy'?100:Math.max(1,...numbers,...(['used','available','cached'].includes(keys[0])&&Number.isFinite(capacity)?[capacity]:[]));
  const colors=['var(--plot)','var(--trace-alt)'];
  const latest=keys.map((k,i)=>'<span style="color:'+colors[i]+'">'+(keys.length>1?esc(label(k))+' ':'')+esc(format(k,core?d.cores[core]:d.metrics[k]))+'</span>').join(' · ');
  const chart=numbers.length?'<svg viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true">'+getters.map((get,i)=>trace(rows,end,get,max,colors[i],d.kind==='power'?90:6)).join('')+'</svg>':'<span>'+t('等待读数','Awaiting sample')+'</span>';
  return '<figure class="hardware-meter '+(core?'core-meter':'')+'" title="'+esc(title+' · '+format(keys[0],core?d.cores[core]:d.metrics[keys[0]]))+'"><figcaption><strong>'+esc(title)+'</strong><b>'+latest+'</b></figcaption><div class="meter-grid" data-history-id="'+esc(d.id)+'" data-keys="'+esc(keys.join(','))+'" data-core="'+esc(core||'')+'">'+chart+'</div>'+(core?'':'<footer><span>−60 s</span><span>'+esc(format(keys[0],max))+' max</span></footer>')+'</figure>';
}
function deviceCard(s,d){
  const specs=deviceFacts(d.specs),metrics=deviceFacts(d.metrics);
  if(d.kind==='psu'){
    const rows=(s.history.get(d.id)||[]).filter(r=>r.state||r.reading);
    const dots=rows.map(r=>{
      const x=2+96*Math.max(0,Math.min(1,1-(s.data.sampled_at-r.time)/60));
      return '<i style="left:'+x.toFixed(1)+'%" title="'+esc(localTime(r.time)+' · '+(r.reading||r.state))+'"></i>';
    }).join('');
    return '<section class="device-tile"><h4>'+esc(d.name)+'</h4><div class="sensor-strip">'+(dots||t('等待模块状态','Awaiting module status'))+'</div><small>'+t('最近 60 秒 · 模块状态采样','Last 60 s · module status samples')+'</small>'+specs+'</section>';
  }
  const sets={cpu:[['utilization']],memory:[['used'],['available'],['cached'],['swap']],disk:[['read','write'],['read_iops','write_iops']],network:[['rx','tx']],gpu:[[s.metric]],power:[['watts']]};
  const heading=d.kind==='gpu'?'GPU '+d.name:d.name||label(d.kind);
  const plots=sets[d.kind].map(keys=>plot(s,d,keys,keys.map(label).join(' / '))).join('');
  const cores=Object.keys(d.cores||{});
  const sockets=new Map();
  if(s.showCores)for(const core of cores){
    const socket=d.sockets?.[core]??'';
    if(!sockets.has(socket))sockets.set(socket,[]);
    sockets.get(socket).push(core);
  }
  const matrices=Array.from(sockets,([socket,ids])=>(socket!==''?'<h4>'+t('处理器插槽','Socket')+' '+esc(socket)+'</h4>':'')+'<div class="core-grid">'+ids.map(core=>plot(s,d,['utilization'],core.toUpperCase(),core)).join('')+'</div>').join('');
  const threads=cores.length?'<details data-core-grid '+(s.showCores?'open':'')+'><summary>'+t('逻辑处理器','Logical processors')+' · '+cores.length+'</summary>'+matrices+'</details>':'';
  const modules=d.modules?.length?'<details data-slots '+(s.showSlots?'open':'')+'><summary>'+t('内存插槽','Memory slots')+' · '+d.modules.length+'</summary><div class="dimm-grid">'+d.modules.map(row=>deviceFacts(row)).join('')+'</div></details>':'';
  return '<section class="device-tile"><h4>'+esc(heading)+'</h4><div class="meter-pair">'+plots+'</div>'+metrics+specs+threads+modules+'</section>';
}
function render(panel,s){
  const allowed=panel.dataset.performance.split(' ');
  const types=Object.fromEntries(allowed.flatMap(id=>groups[id].kinds.map(kind=>[kind,id])));
  const devices=s.data.devices.filter(d=>types[d.kind]);
  const networkRank=d=>d.specs.interface==='loopback'||d.name==='lo'?4:
    d.specs.interface==='virtual_nic'?2:d.specs.state==='up'?0:3;
  if(allowed[0]==='network')devices.sort((a,b)=>networkRank(a)-networkRank(b)||a.name.localeCompare(b.name,undefined,{numeric:true}));
  const selected=devices.find(d=>d.id===s.selected)||devices[0];
  s.selected=selected?.id;
  const group=groups[types[selected?.kind]||allowed[0]];
  const focus=panel.contains(document.activeElement)?document.activeElement:null;
  const focusKey=focus?.dataset.deviceKey||focus?.dataset.metric;
  const focusedSummary=focus?.matches('summary')?(focus.parentElement.hasAttribute('data-core-grid')?'[data-core-grid]':'[data-slots]'):null;
  const oldNav=panel.querySelector('nav'),scrollTop=oldNav?.scrollTop||0,scrollLeft=oldNav?.scrollLeft||0;
  const nav=devices.map(d=>{
    const g=groups[types[d.kind]],key={cpu:'utilization',memory:'used',gpu:'utilization',disk:'busy',network:'rx',power:'watts'}[d.kind];
    const rows=s.history.get(d.id)||[],max=['busy','utilization'].includes(key)?100:Math.max(1,...rows.map(r=>r.metrics[key]||0));
    const mini=key?'<i aria-hidden="true"><svg viewBox="0 0 600 100" preserveAspectRatio="none">'+trace(rows,s.data.sampled_at,r=>r.metrics[key],max,g.color,d.kind==='power'?90:6)+'</svg></i>':'';
    const name=d.kind==='gpu'?'GPU '+d.name.split(' · ')[0]:['cpu','memory','power'].includes(d.kind)?t(...g.title):d.name;
    const secondary=d.kind==='network'?[label(d.specs.interface||d.specs.state),format(key,d.metrics[key])].join(' · '):key?format(key,d.metrics[key]):format('state',d.specs.state);
    return '<button type="button" data-device-key="'+esc(d.id)+'" aria-pressed="'+(d===selected)+'" style="--plot:'+g.color+'">'+mini+'<span><strong>'+esc(name)+'</strong><small>'+esc(secondary)+'</small></span></button>';
  }).join('');
  const gpu=selected?.kind==='gpu'?'<div class="metric-switch">'+['utilization','used','temp','watts'].map(k=>'<button data-metric="'+k+'" aria-pressed="'+(k===s.metric)+'">'+esc(label(k))+'</button>').join('')+'</div>':'';
  const heading=allowed.length>1?t('设备性能','Device performance'):allowed[0]==='disk'?t('块设备 I/O','Block device I/O'):allowed[0]==='network'?t('接口流量','Interface traffic'):t('电源读数','Power readings');
  panel.innerHTML='<header class="sectionhead"><h2>'+heading+'</h2><time>'+esc(localTime(s.data.sampled_at))+'</time></header><div class="perf-layout grouped monitor-layout">'+
    '<nav aria-label="'+t('选择设备','Select a device')+'">'+nav+'</nav><article style="--plot:'+group.color+'">'+gpu+
    (selected?deviceCard(s,selected):'<p>'+t('节点未报告此类硬件。','No hardware reported in this group.')+'</p>')+'</article></div>';
  panel.querySelector('nav').scrollTo(scrollLeft,scrollTop);
  for(const [selector,key] of [['[data-core-grid]','showCores'],['[data-slots]','showSlots']]){
    const el=panel.querySelector(selector);
    if(el)el.ontoggle=()=>{if(el.isConnected&&Boolean(s[key])!==el.open){s[key]=el.open;render(panel,s);panel.querySelector(selector+' summary')?.focus({preventScroll:true})}};
  }
  if(focusedSummary)panel.querySelector(focusedSummary+' summary')?.focus({preventScroll:true});
  if(focusKey)panel.querySelector('[data-device-key="'+CSS.escape(focusKey)+'"],[data-metric="'+CSS.escape(focusKey)+'"]')?.focus({preventScroll:true});
}
