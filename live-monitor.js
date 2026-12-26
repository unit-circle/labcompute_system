import {esc,localTime,t} from './live-base.js';

const order=['cpu','memory','gpu','disk','network'];
const gpuMetrics=['utilization','used','temp','watts'];
const memoryMetrics=['used','available','cached','swap'];
const byNumber=new Intl.Collator(undefined,{numeric:true});

function deviceName(d){
  if(d.kind==='cpu')return 'CPU';
  if(d.kind==='memory')return t('内存','Memory');
  if(d.kind==='gpu'){
    const index=(d.name||'').split(' · ')[0];
    return /^\d+$/.test(index)?'GPU '+index:index||'GPU';
  }
  return d.name||d.id;
}

function deviceModel(d,format){
  if(d.kind==='memory')return d.specs.capacity!=null?format('capacity',d.specs.capacity):d.name;
  if(d.kind==='gpu')return d.specs.model||d.name?.split(' · ').slice(1).join(' · ');
  if(d.kind==='cpu')return d.specs.model||d.name;
  return d.specs.model;
}

function shortName(d){
  const name=deviceName(d);
  return d.kind==='disk'?t('磁盘 ','Disk ')+name.replace(/^\/dev\//,''):name;
}

function inventory(s){
  const rank=d=>d.kind!=='network'?0:d.specs.interface==='loopback'||d.name==='lo'?3:
    d.specs.state==='up'?0:d.specs.interface==='virtual_nic'?1:2;
  return s.data.devices.filter(d=>order.includes(d.kind)).sort((a,b)=>
    order.indexOf(a.kind)-order.indexOf(b.kind)||rank(a)-rank(b)||byNumber.compare(a.name,b.name));
}

function snapshot(d,s,{format,trace,label}){
  const {metrics:m,specs:p}=d;
  const key={cpu:'utilization',memory:'used',gpu:'utilization',disk:'busy',network:'rx'}[d.kind];
  const keys=d.kind==='network'?['rx','tx']:[key];
  const rows=s.history.get(d.id)||[];
  const values=rows.flatMap(r=>keys.map(k=>r.metrics[k])).filter(Number.isFinite);
  const ceiling=key==='utilization'||key==='busy'?100:
    Math.max(1,...values,key==='used'?(p.os_memory||p.capacity||0):0);
  let value=format(key,m[key]);
  if(d.kind==='memory'&&Number.isFinite(m.used)&&p.os_memory>0)value+=' · '+format('utilization',100*m.used/p.os_memory);
  if(d.kind==='gpu'&&m.temp!=null)value+=' · '+format('temp',m.temp);
  if(d.kind==='network'){
    if(p.state==='down')value=label('down');
    else if(m.tx!=null&&(m.rx==null||m.tx>m.rx))value='↑ '+format('tx',m.tx);
    else if(m.rx!=null)value='↓ '+format('rx',m.rx);
  }
  const lines=keys.map((k,i)=>trace(rows,s.data.sampled_at,r=>r.metrics[k],ceiling,
    i?'var(--trace-alt)':'var(--plot)',6)).join('');
  return {value,lines};
}

const modePaths={
  matrix:'M2 2h5v5H2z M10 2h5v5h-5z M2 10h5v5H2z M10 10h5v5h-5z',
  trend:'M1 10h3l2-7 4 11 2-7 1 3h3',
  heat:'M2 15V9h2v6zm5 0V3h2v12zm5 0V6h2v9z'
};
function switches(attr,title,choices,active){
  return '<div class="mc-switch" role="group" aria-label="'+title+'">'+choices.map(([key,text])=>
    '<button type="button" '+attr+'="'+esc(key)+'" aria-pressed="'+(active===key)+'">'+
    (attr==='data-cpu-mode'?'<svg viewBox="0 0 17 17" aria-hidden="true"><path d="'+modePaths[key]+'"/></svg>':'')+
    esc(text)+'</button>').join('')+'</div>';
}

// Match the matrix to the number actually reported. 112 threads fit in 14 × 8.
function gridColumns(n){
  if(n<=4)return Math.min(2,n);
  const target=Math.min(16,Math.ceil(Math.sqrt(n*1.45)));
  for(let i=target;i<=Math.min(16,target+2);i++)if(n%i===0)return i;
  return target;
}

function cpuPlots(d,s,{trace,plot,format},ids,mode){
  if(mode==='trend')return plot(s,d,['utilization'],t('总利用率','Overall utilization'));
  const columns=gridColumns(ids.length),rows=s.history.get(d.id)||[],heat=mode==='heat';
  const tiles=ids.map(id=>{
    const name=id.replace(/^cpu/i,''),value=d.cores[id],available=Number.isFinite(value);
    const socket=d.sockets?.[id],text=available?format('utilization',value):'—';
    const title='CPU '+name+(socket!=null?' · '+t('插槽 ','Socket ')+socket:'')+' · '+text;
    const lines=heat||rows.length<2?'':trace(rows,s.data.sampled_at,r=>r.cores?.[id],100,'var(--plot)',6);
    const shade=heat&&available?' style="--load:'+Math.max(0,Math.min(100,value))+'%"':'';
    const history=heat?' title="'+esc(title)+'"':' data-history-id="'+esc(d.id)+'" data-keys="utilization"';
    const cls=!available?' mc-unknown':heat&&value>=60?' mc-high':'';
    return '<div class="mc-cell'+(heat?'':' meter-grid')+cls+'"'+history+' data-core="'+esc(id)+
      '" role="img" aria-label="'+esc(title)+'"'+shade+'><span class="mc-id">'+esc(name)+'</span>'+
      (lines?'<svg aria-hidden="true" viewBox="0 0 600 100" preserveAspectRatio="none">'+lines+'</svg>':
        '<b>'+esc(text)+'</b>')+'</div>';
  }).join('');
  return '<div class="mc-matrix" data-mode="'+mode+'" style="--cols:'+columns+';--rows:'+
    Math.ceil(ids.length/columns)+'">'+tiles+'</div>';
}

function chart(d,s,helpers){
  const {format,label,plot}=helpers;
  let controls='',graphs='',socketOptions='',scale=t('最近 60 秒','Last 60 seconds');
  if(d.kind==='cpu'){
    const ids=Object.keys(d.cores||{}).sort(byNumber.compare);
    const mode=ids.length?(s.cpuMode||'matrix'):'trend';
    if(ids.length)controls=switches('data-cpu-mode',t('CPU 显示方式','CPU view'),[
      ['matrix',t('逻辑处理器','Logical processors')],['trend',t('总利用率','Overall')],['heat',t('热力图','Heatmap')]
    ],mode);
    const sockets=[...new Set(ids.map(id=>d.sockets?.[id]).filter(v=>v!=null).map(String))].sort(byNumber.compare);
    if(mode!=='trend'&&sockets.length>1){
      socketOptions='<option value="">'+t('全部插槽','All sockets')+'</option>'+sockets.map(id=>
        '<option value="'+esc(id)+'">'+t('插槽 ','Socket ')+esc(id)+'</option>').join('');
    }
    if(!sockets.includes(s.socket))s.socket='';
    const visible=socketOptions&&s.socket?ids.filter(id=>String(d.sockets[id])===s.socket):ids;
    graphs=cpuPlots(d,s,helpers,visible,mode);
    scale=mode==='heat'?t('当前利用率','Current utilization')+' · 0% <i></i> 100%':scale+' · 0–100%';
  }else if(d.kind==='gpu'||d.kind==='memory'){
    const gpu=d.kind==='gpu',keys=gpu?gpuMetrics:memoryMetrics;
    const key=gpu?(s.metric||'utilization'):(s.memoryMetric||'used');
    const name=k=>gpu&&k==='used'?t('显存','VRAM'):label(k);
    controls=switches(gpu?'data-metric':'data-memory-metric',t('选择指标','Select metric'),keys.map(k=>[k,name(k)]),key);
    graphs=plot(s,d,[key],name(key));
  }else if(d.kind==='disk'){
    graphs=plot(s,d,['read','write'],t('吞吐量','Throughput'))+plot(s,d,['read_iops','write_iops'],'IOPS');
  }else{
    graphs=plot(s,d,['rx','tx'],t('网络流量','Network traffic'));
  }
  return {controls,scale,graphs,socketOptions};
}

function readings(d,{label,format,deviceFacts}){
  const {specs:p,metrics:m}=d;
  const stat=(key,value,name=label(key))=>{
    const text=key==='mhz'&&Number.isFinite(value)?(value/1000).toFixed(2)+' GHz':format(key,value);
    return '<div><dt>'+esc(name)+'</dt><dd>'+esc(text)+'</dd></div>';
  };
  let stats='',facts='';
  if(d.kind==='cpu'){
    stats=stat('utilization',m.utilization)+stat('mhz',m.mhz)+stat('sockets',p.sockets,t('插槽','Sockets'))+
      stat('cores',p.cores)+stat('threads',p.threads);
  }else if(d.kind==='gpu'){
    stats=stat('utilization',m.utilization)+stat('used',m.used,t('显存占用','VRAM used'))+
      stat('capacity',p.capacity,t('显存容量','VRAM capacity'))+stat('temp',m.temp)+stat('watts',m.watts);
    facts=deviceFacts({driver:p.driver,cuda:p.cuda,pci:p.pci});
  }else if(d.kind==='memory'){
    stats=memoryMetrics.map(k=>stat(k,m[k])).join('')+stat('os_memory',p.os_memory);
  }else if(d.kind==='network'){
    stats=stat('rx',m.rx)+stat('tx',m.tx)+stat('speed',p.speed)+stat('state',p.state)+stat('interface',p.interface);
  }else{
    stats=stat('busy',m.busy)+stat('read',m.read)+stat('write',m.write)+stat('capacity',p.capacity)+stat('interface',p.interface);
    facts=deviceFacts({type:p.type,scope:p.scope});
  }
  return '<dl class="mc-readings">'+stats+'</dl>'+facts;
}

function slots(d,{deviceFacts}){
  if(!d.modules?.length)return '';
  const from=d.previous_boot?' · '+t('上次开机记录','From previous boot'):'';
  return '<details data-slots><summary>'+t('内存插槽','Memory slots')+' · '+d.modules.length+from+
    '</summary><div class="dimm-grid">'+d.modules.map(row=>deviceFacts(row)).join('')+'</div></details>';
}

// Leave interactive controls mounted during polling so focus and scroll position survive a sample.
export function renderMonitor(panel,s,helpers){
  panel.classList.add('mc-root');
  const {groups,format}=helpers,devices=inventory(s);
  const d=devices.find(device=>device.id===s.selected)||devices[0];
  if(!d){
    panel.innerHTML='<p class="live-empty">'+t('节点没有上报设备性能数据。','No performance data reported.')+'</p>';
    return;
  }
  s.selected=d.id;
  let board=panel.querySelector('.mc-board');
  if(!board){
    panel.innerHTML='<div class="mc-board"><nav aria-label="'+t('选择设备','Select a device')+'"></nav>'+
      '<article><header class="mc-heading"><h2></h2><strong></strong><time></time></header>'+
      '<div class="mc-tools"><div class="mc-controls"></div><select hidden aria-label="'+
        t('按插槽显示逻辑处理器','Filter logical processors by socket')+'"></select><span></span></div>'+
      '<div class="mc-graphs"></div><div class="mc-summary"></div><div class="mc-slots"></div></article></div>';
    board=panel.querySelector('.mc-board');
    board.querySelector('.mc-tools select').onchange=e=>{
      s.socket=e.target.value;
      renderMonitor(panel,s,helpers);
    };
    board.onclick=e=>{
      const button=e.target.closest('[data-cpu-mode],[data-memory-metric]');
      if(!button)return;
      if(button.dataset.cpuMode)s.cpuMode=button.dataset.cpuMode;
      else s.memoryMetric=button.dataset.memoryMetric;
      renderMonitor(panel,s,helpers);
    };
  }
  const nav=board.querySelector('nav'),article=board.querySelector('article');
  if(nav.children.length!==devices.length||devices.some((dev,i)=>nav.children[i].dataset.deviceKey!==dev.id)){
    nav.innerHTML=devices.map(dev=>'<button type="button" data-device-key="'+esc(dev.id)+'" style="--plot:'+
      groups[dev.kind].color+'"><svg aria-hidden="true" viewBox="0 0 600 100" preserveAspectRatio="none"></svg>'+
      '<span><strong></strong><small></small></span></button>').join('');
  }
  devices.forEach((dev,i)=>{
    const button=nav.children[i],{value,lines}=snapshot(dev,s,helpers);
    button.querySelector('strong').textContent=shortName(dev);
    button.setAttribute('aria-pressed',String(dev===d));
    button.querySelector('svg').innerHTML=lines;
    button.querySelector('small').textContent=value;
    button.title=[deviceName(dev),deviceModel(dev,format),value].filter(Boolean).join(' · ');
  });
  article.style.setProperty('--plot',groups[d.kind].color);
  article.querySelector('h2').textContent=deviceName(d);
  article.querySelector('header strong').textContent=deviceModel(d,format)||'';
  const timestamp=Object.hasOwn(d,'sampled_at')?d.sampled_at:s.data.sampled_at;
  article.querySelector('time').textContent=localTime(timestamp);
  const {controls,graphs,scale,socketOptions}=chart(d,s,helpers);
  const sockets=article.querySelector('.mc-tools select');
  sockets.hidden=!socketOptions;
  if(socketOptions&&(socketOptions!==s.socketOptions||!sockets.length)){
    sockets.innerHTML=socketOptions;
    sockets.value=s.socket;
    s.socketOptions=socketOptions;
  }
  const switcher=article.querySelector('.mc-controls');
  if(article.dataset.device!==d.id||Boolean(controls)!==Boolean(switcher.firstChild)){
    switcher.innerHTML=controls;
    article.dataset.device=d.id;
  }else{
    for(const button of switcher.querySelectorAll('button')){
      const active=button.dataset.cpuMode?button.dataset.cpuMode===(s.cpuMode||'matrix'):
        button.dataset.memoryMetric?button.dataset.memoryMetric===(s.memoryMetric||'used'):button.dataset.metric===s.metric;
      button.setAttribute('aria-pressed',String(active));
    }
  }
  article.querySelector('.mc-tools>span').innerHTML=scale;
  article.querySelector('.mc-graphs').innerHTML=graphs;
  article.querySelector('.mc-summary').innerHTML=readings(d,helpers);
  const slotBox=article.querySelector('.mc-slots'),html=slots(d,helpers);
  if(s.slotContent!==html||Boolean(slotBox.firstChild)!==Boolean(html)){
    const open=slotBox.querySelector('details')?.open;
    s.slotContent=html;
    slotBox.innerHTML=html;
    if(open&&html)slotBox.querySelector('details').open=true;
  }
}
