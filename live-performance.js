import {api,esc,t,humanBytes,localTime} from './live-base.js';
import {renderMonitor} from './live-monitor.js';
import {renderEnergy} from './live-energy.js';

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
    const move=e=>{
      const grid=e.target.closest('[data-history-id][data-keys]');
      if(!grid||!s.data){clearCursor(s);return}
      s.pointer={x:e.clientX,y:e.clientY};
      inspect(panel,s,grid);
    };
    panel.onpointermove=move;
    panel.onpointerdown=move;
    panel.onpointerleave=()=>clearCursor(s);
    window.addEventListener('keydown',e=>{if(e.key==='Escape')clearCursor(s)},{signal:ctx.signal});
    window.addEventListener('scroll',()=>clearCursor(s),{capture:true,passive:true,signal:ctx.signal});
    panel.onclick=e=>{
      const button=e.target.closest('[data-device-key],[data-metric],[data-span]');
      if(!button||!s.data)return;
      clearCursor(s);
      if(button.dataset.deviceKey)s.selected=button.dataset.deviceKey;
      if(button.dataset.metric)s.metric=button.dataset.metric;
      if([60,300,900].includes(+button.dataset.span))s.span=+button.dataset.span;
      render(panel,s);
    };
  }
  if(s.pending)return;s.pending=true;
  try{
    const data=await api('/ops/performance',{signal:ctx.signal});if(!panel.isConnected||ctx.signal.aborted)return;
    for(const d of data.devices){
      const windowSec=d.kind==='power'?900:60;
      const rows=(s.history.get(d.id)||[]).filter(r=>r.time>=data.sampled_at-windowSec&&r.time<=data.sampled_at);
      const time=Object.hasOwn(d,'sampled_at')?d.sampled_at:data.sampled_at;
      if(Number.isFinite(time)&&time>=data.sampled_at-windowSec&&time<=data.sampled_at&&(!rows.length||time>rows.at(-1).time))rows.push({time,metrics:d.metrics,cores:d.cores,state:d.specs.state,reading:d.specs.reading});
      s.history.set(d.id,rows);
    }
    s.data=data;render(panel,s);
    if(s.pointer){
      const target=document.elementFromPoint(s.pointer.x,s.pointer.y)?.closest('[data-history-id][data-keys]');
      if(target&&panel.contains(target))inspect(panel,s,target);else clearCursor(s);
    }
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
  return '<figure class="hardware-meter '+(core?'core-meter':'')+'"><figcaption><strong>'+esc(title)+'</strong><b>'+latest+'</b></figcaption><div class="meter-grid" data-history-id="'+esc(d.id)+'" data-keys="'+esc(keys.join(','))+'" data-core="'+esc(core||'')+'">'+chart+'</div>'+(core?'':'<footer><span>−60 s</span><span>'+t('量程 ','Scale ')+esc(format(keys[0],max))+'</span></footer>')+'</figure>';
}
function renderDiskIO(panel,s){
  const disks=s.data.devices.filter(d=>d.kind==='disk');
  const selected=disks.find(d=>d.id===s.selected)??disks[0];
  const oldNav=panel.querySelector('nav'),scroll=oldNav?.scrollLeft||0;
  const focus=panel.contains(document.activeElement)?document.activeElement.dataset.deviceKey:null;
  const heading='<header class="storage-head"><h2>'+t('逻辑盘 I/O','Logical disk I/O')+'</h2><time>'+
    t('最近 60 秒','Last 60 s')+' · '+esc(localTime(s.data.sampled_at))+'</time></header>';
  if(!selected){
    panel.innerHTML=heading+'<p class="live-empty">'+t('当前没有块设备的 I/O 采样。','No block device I/O samples available.')+'</p>';
    return;
  }
  s.selected=selected.id;
  const nav='<nav aria-label="'+t('切换逻辑盘','Choose logical disk')+'">'+disks.map(d=>
    '<button type="button" data-device-key="'+esc(d.id)+'" aria-pressed="'+(d===selected)+'">'+esc(d.name)+'</button>').join('')+'</nav>';
  const {specs,metrics}=selected;
  const summary=[specs.model,specs.interface,specs.type?label(specs.type):null,specs.capacity!=null?format('capacity',specs.capacity):null]
    .filter(Boolean).map(esc).join(' · ');
  panel.innerHTML=heading+'<div class="storage-io-tools">'+nav+'<span>'+summary+'</span><span class="storage-busy">'+
    t('繁忙度','Active time')+' <b>'+esc(format('busy',metrics.busy))+'</b></span></div>'+
    '<div class="storage-charts">'+plot(s,selected,['read','write'],t('吞吐量','Throughput'))+
    plot(s,selected,['read_iops','write_iops'],'IOPS')+'</div>';
  panel.querySelector('nav').scrollLeft=scroll;
  if(focus)panel.querySelector('[data-device-key="'+CSS.escape(focus)+'"]')?.focus({preventScroll:true});
}
function render(panel,s){
  if(panel.dataset.performance==='disk')return renderDiskIO(panel,s);
  if(panel.dataset.performance==='power')return renderEnergy(panel,s);
  if(panel.dataset.performance==='network')return renderNetwork(panel,s);
  return renderMonitor(panel,s,{plot,trace,format,label,groups,deviceFacts});
}

function clearCursor(s){
  s.pointer=null;
  s.guide?.remove();s.tip?.remove();
}

// Read only actual sample times. Leave long gaps empty instead of interpolating.
function inspect(panel,s,grid){
  const box=grid.getBoundingClientRect(),span=+grid.dataset.seconds||60;
  const end=s.data.sampled_at,at=end-span+span*(s.pointer.x-box.left)/box.width;
  const rows=s.history.get(grid.dataset.historyId)??[];
  const point=rows.reduce((best,r)=>r.time>=end-span&&(!best||Math.abs(r.time-at)<Math.abs(best.time-at))?r:best,null);
  if(!point||Math.abs(point.time-at)>(panel.dataset.performance==='power'?45:4)){
    s.guide?.remove();s.tip?.remove();return;
  }
  const guide=s.guide??=document.createElement('span'),tip=s.tip??=document.createElement('div');
  guide.className='reading-guide';tip.className='reading-tip';
  guide.setAttribute('aria-hidden','true');
  guide.style.left=(100*(1-(end-point.time)/span))+'%';
  if(guide.parentNode!==grid)grid.append(guide);
  const core=grid.dataset.core;
  const stamp=new Date(point.time*1000).toLocaleTimeString([], {hour12:false});
  tip.innerHTML='<b>'+esc((core?core.toUpperCase()+' · ':'')+stamp)+'</b>'+grid.dataset.keys.split(',').map(k=>
    '<span>'+esc(label(k))+' <strong>'+esc(format(k,core?point.cores?.[core]:point.metrics[k]))+'</strong></span>').join('');
  if(tip.parentNode!==panel)panel.append(tip);
  const {x,y}=s.pointer,w=tip.offsetWidth,h=tip.offsetHeight;
  tip.style.left=Math.max(6,Math.min(x+w+22<innerWidth?x+16:x-w-16,innerWidth-w-6))+'px';
  tip.style.top=Math.max(6,Math.min(y-h-14>0?y-h-14:y+12,innerHeight-h-6))+'px';
}

export function chooseInterface(root,name){
  const panel=root.querySelector('[data-performance="network"]'),s=states.get(panel);
  root.dataset.activeNic=name;
  for(const card of root.querySelectorAll('[data-action="ops-interface"]')){
    card.setAttribute('aria-pressed',String(card.dataset.id===name));
  }
  if(s?.data){clearCursor(s);renderNetwork(panel,s)}
}

function renderNetwork(panel,s){
  const rank=d=>d.specs.interface==='loopback'||d.name==='lo'?4:d.specs.interface==='virtual_nic'?2:d.specs.state==='up'?0:3;
  const devices=s.data.devices.filter(d=>d.kind==='network')
    .sort((a,b)=>rank(a)-rank(b)||a.name.localeCompare(b.name,undefined,{numeric:true}));
  const root=panel.closest('.hardware-network');
  const cards=Array.from(root?.querySelectorAll('[data-action="ops-interface"]')||[]);
  const names=new Set(cards.map(b=>b.dataset.id));
  const requested=root?.dataset.activeNic;
  let selected=devices.find(d=>d.name===requested);
  if(!selected&&!names.has(requested))selected=devices.find(d=>d.id===s.selected)||devices[0];
  const active=selected?.name||requested||cards[0]?.dataset.id;
  if(root&&active)root.dataset.activeNic=active;
  for(const card of cards)card.setAttribute('aria-pressed',String(card.dataset.id===active));
  const focus=panel.contains(document.activeElement)?document.activeElement.dataset.deviceKey:null;
  const scroll=panel.querySelector('nav')?.scrollLeft||0;
  const head='<header class="sectionhead"><h2>'+t('接口流量','Interface traffic')+
    (active?' <code>'+esc(active)+'</code>':'')+'</h2><time>'+esc(localTime(s.data.sampled_at))+'</time></header>';
  if(!selected){panel.innerHTML=head+'<p>'+t('该接口暂无流量采样。','No traffic samples for this interface.')+'</p>';return}
  s.selected=selected.id;
  const tabs=devices.every(d=>names.has(d.name))?'':'<nav class="nic-picker" aria-label="'+t('切换网卡','Choose interface')+'">'+
    devices.map(d=>'<button type="button" data-device-key="'+esc(d.id)+'" aria-pressed="'+(d===selected)+'">'+
      '<i class="'+(d.specs.state==='up'?'link-active':'')+'"></i>'+esc(d.name)+'</button>').join('')+'</nav>';
  const card=(key,name)=>'<div class="link-rate '+key+'"><span>'+name+'</span><strong>'+esc(format(key,selected.metrics[key]))+'</strong></div>';
  panel.innerHTML=head+tabs+
    '<div class="traffic-focus"><aside>'+card('rx',t('↓ 接收','↓ Receive'))+card('tx',t('↑ 发送','↑ Send'))+
    '<small>'+esc([selected.specs.interface&&label(selected.specs.interface),label(selected.specs.state),selected.specs.speed&&format('speed',selected.specs.speed)].filter(Boolean).join(' · '))+'</small></aside>'+
    plot(s,selected,['rx','tx'],t('最近 60 秒','Last 60 s'))+'</div>';
  if(tabs)panel.querySelector('nav').scrollLeft=scroll;
  if(focus)panel.querySelector('[data-device-key="'+CSS.escape(focus)+'"]')?.focus({preventScroll:true});
}
