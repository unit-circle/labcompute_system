import {t,esc,localTime} from './live-base.js';

const watts=v=>Number.isFinite(v)&&v>=0;
const number=v=>watts(v)?v.toLocaleString(undefined,{maximumFractionDigits:1}):'—';
const timeLabel=time=>Number.isFinite(time)?new Date(time*1000).toLocaleTimeString([],{hour12:false}):'—';

// This is a wattmeter with an auto-ranging scale, never a percentage of PSU capacity.
function dial(current,ceiling){
  const arc='M 45 188 A 94 94 0 1 1 189 188';
  const ticks=Array.from({length:45},(_,i)=>'<path d="M117 14v'+(i%4?'4':'9')+'" transform="rotate('+(-130+i*260/44)+' 117 127)"/>').join('');
  return '<div class="wattmeter"><svg viewBox="0 0 234 213" aria-hidden="true">'+
    '<defs><linearGradient id="watt-band"><stop stop-color="#64edcd"/><stop offset="1" stop-color="#ffc45a"/></linearGradient></defs>'+
    '<g stroke="#82a5b8" stroke-width="1.25">'+ticks+'</g>'+
    '<g fill="none" stroke-width="11" stroke-linecap="round"><path d="'+arc+'" stroke="#2c495d"/>'+
    (current>0?'<path d="'+arc+'" stroke="url(#watt-band)" pathLength="100" stroke-dasharray="'+(100*current/ceiling)+' 100"/>':'')+
    '</g><g fill="#bcd0dc" font-size="13" text-anchor="middle"><text x="45" y="211">0</text><text x="189" y="211">'+number(ceiling)+'</text></g></svg>'+
    '<div><span>'+t('当前功耗','Power now')+'</span><strong data-live-watts'+(number(current).length>4?' data-compact':'')+'>'+number(current)+'</strong><b>W</b></div></div>';
}

function plot(rows,device,end,span,max){
  const parts=[];let current=[],previous;
  for(const row of rows){
    if(!watts(row.metrics.watts)||row.time-previous>90){
      if(current.length)parts.push(current);
      current=[];
    }
    if(watts(row.metrics.watts))current.push([(1000*(1-(end-row.time)/span)).toFixed(2),(156-152*row.metrics.watts/max).toFixed(2)]);
    previous=row.time;
  }
  if(current.length)parts.push(current);
  const tracks=parts.map(points=>{
    const start=points[0],last=points.at(-1),line=points.join(' ');
    if(points.length===1)return '<circle cx="'+start[0]+'" cy="'+start[1]+'" r="3" fill="#ffcb70"/>';
    return '<polygon fill="url(#watt-area)" points="'+start[0]+',160 '+line+' '+last[0]+',160"/>'+
      '<polyline points="'+line+'" stroke="#ffcb70" stroke-width="2.1" stroke-linejoin="round" fill="none" vector-effect="non-scaling-stroke"/>';
  }).join('');
  const last=parts.at(-1)?.at(-1);
  const ticks=[1,.75,.5,.25,0].map(x=>'<span>'+number(max*x)+'</span>').join('');
  const times=[1,.75,.5,.25,0].map(x=>'<span>'+timeLabel(end-span*x)+'</span>').join('');
  return '<div class="watt-plot"><div class="watt-scale">'+ticks+'</div><div class="watt-history"'+
    (device?' data-history-id="'+esc(device.id)+'" data-seconds="'+span+'" data-keys="watts"':'')+'>'+
    (tracks?'<svg viewBox="0 0 1000 160" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="watt-area" x2="0%" y2="100%"><stop stop-color="#ffbd5b" stop-opacity=".36"/><stop offset="1" stop-color="#ffbd5b" stop-opacity=".01"/></linearGradient></defs>'+tracks+'</svg>'+
      '<i style="left:'+last[0]/10+'%;top:'+last[1]/1.6+'%"></i>':
      '<span>'+t('本时段暂无功耗读数','No readings in this time range')+'</span>')+
    '</div><div class="watt-times">'+times+'</div></div>';
}

function moduleRow(d,history){
  const {state,reading,rated,model}=d.specs;
  const measured=Number.isFinite(d.sampled_at);
  const good=measured&&/^(ok|normal|good)$/i.test(state)&&!/(fail|absent|not present|lost|fault)/i.test(reading);
  const problem=measured&&(/^(cr|nr|nc|failed|fault)$/i.test(state)||/(fail|lost|fault)/i.test(reading));
  const tag=measured?(state||t('已采样','Sampled')):t('仅硬件清单','Inventory only');
  const info=[model,rated&&t('额定 ','Rated ')+rated,measured&&reading?t('读数 ','Reading ')+reading:!measured&&state].filter(Boolean);
  const recent=history.filter(r=>r.state||r.reading);
  const timeline=recent.length>1?'<details><summary>'+t('最近 60 秒','Last 60 s')+' · '+recent.length+'</summary><ul>'+
    recent.slice().reverse().map(r=>'<li><time>'+timeLabel(r.time)+'</time>'+esc([r.state,r.reading].filter(Boolean).join(' · '))+'</li>').join('')+'</ul></details>':'';
  return '<article class="psu-unit '+(good?'psu-good':problem?'psu-alert':'')+'">'+
    '<svg aria-hidden="true" viewBox="0 0 78 46"><rect x="1" y="1" width="76" height="44" rx="5" fill="currentColor" fill-opacity=".055" stroke="currentColor"/>'+
    '<g fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="23" cy="23" r="15"/><circle cx="23" cy="23" r="11"/><circle cx="23" cy="23" r="7"/><path d="m11 11 24 24m0-24L11 35M46 15h18l5 6v13H46zM52 20v6m10-6v6m-5 0v5"/></g>'+
    '<circle cx="67" cy="8" r="3" fill="var(--indicator)"/></svg><div><header><strong>'+esc(d.name)+'</strong><span>'+esc(tag)+'</span></header>'+
    '<p>'+esc(info.join(' · ')||t('暂无模块读数','No module readings'))+'</p>'+timeline+'</div></article>';
}

export function renderEnergy(panel,s){
  const span=s.span||60,end=s.data.sampled_at;
  const device=s.data.devices.find(d=>d.kind==='power');
  const modules=s.data.devices.filter(d=>d.kind==='psu');
  const windowRows=(s.history.get(device?.id)||[]).filter(row=>row.time>=end-span);
  const values=windowRows.map(row=>row.metrics.watts).filter(watts);
  const current=device?.specs.state==='stale'?null:device?.metrics.watts,peak=values.length?Math.max(...values):null;
  const max=Math.max(1,peak||0,watts(current)?current:0);
  const unit=Math.pow(10,Math.floor(Math.log10(max)));
  const ceiling=([1,1.2,1.6,2,2.4,3.2,4,5,6,8,10,12].find(v=>v*unit>=max*1.04)||12)*unit;
  const average=values.length?values.reduce((sum,v)=>sum+v,0)/values.length:null;
  const metric=(k,v)=>'<div><dt>'+k+'</dt><dd>'+number(v)+(watts(v)?' <small>W</small>':'')+'</dd></div>';
  const stamp=device&&Object.hasOwn(device,'sampled_at')?device.sampled_at:end;
  const text={permission:t('缺少采集权限','Permission required'),stale:t('采样过期','Stale sample'),
    unsupported:t('硬件未提供功耗数据','Unsupported'),timeout:watts(current)?t('部分传感器超时','Some sensors timed out'):t('传感器超时','Sensor timeout'),error:t('传感器读取异常','Sensor error')};
  const status=device?.specs.state;
  const sample=Number.isFinite(stamp)?t('采样于 ','Sampled ')+timeLabel(stamp):'';
  const state=watts(current)?[sample,text[status]].filter(Boolean).join(' · '):
    text[status]||(status==='ready'?t('暂无整机功耗读数','No chassis reading'):t('未上报整机功耗','Chassis power not reported'));
  if(!panel.querySelector('.energy-display')){
    panel.innerHTML='<section class="energy-display"><header><h2>'+t('整机功耗','Chassis power')+'</h2>'+
      '<span class="energy-stamp"></span><div class="energy-ranges" role="group" aria-label="'+t('查看时段','Time range')+'">'+
      [60,300,900].map(sec=>'<button type="button" data-span="'+sec+'">'+sec/60+t(' 分钟',' min')+'</button>').join('')+
      '</div></header><div class="energy-body"></div></section><section class="psu-bank"></section>';
  }
  for(const b of panel.querySelectorAll('[data-span]'))b.setAttribute('aria-pressed',String(+b.dataset.span===span));
  panel.querySelector('.energy-stamp').textContent=state;
  panel.querySelector('.energy-body').innerHTML=dial(current,ceiling)+'<div class="energy-trend">'+plot(windowRows,device,end,span,ceiling)+
    '<dl>'+metric(t('最低','Min'),values.length?Math.min(...values):null)+metric(t('采样均值','Mean'),average)+metric(t('峰值','Peak'),peak)+
    '<div><dt>'+t('有效采样','Samples')+'</dt><dd>'+values.length+'</dd></div></dl></div>';
  const bank=panel.querySelector('.psu-bank');
  bank.hidden=!modules.length;
  const stamps=modules.map(d=>d.sampled_at).filter(Number.isFinite);
  const latest=stamps.length?t('最近采样 ','Last reading ')+localTime(Math.max(...stamps)):'';
  const items=modules.map(d=>moduleRow(d,s.history.get(d.id)||[])).join('');
  if(s.moduleContent!==items||s.moduleTime!==latest||!bank.firstChild){
    const open=new Map([...bank.querySelectorAll('details[open]')].map(box=>
      [box.closest('article').querySelector('strong').textContent,box.querySelector('ul').scrollTop]));
    const focus=bank.querySelector('summary:focus')?.closest('article').querySelector('strong').textContent;
    s.moduleContent=items;s.moduleTime=latest;
    bank.innerHTML='<header><h2>'+t('电源模块','Power supplies')+'</h2><span>'+esc(latest)+'</span></header><div>'+items+'</div>';
    for(const box of bank.querySelectorAll('details')){
      const name=box.closest('article').querySelector('strong').textContent;
      if(open.has(name)){box.open=true;box.querySelector('ul').scrollTop=open.get(name)}
      if(name===focus)box.querySelector('summary').focus({preventScroll:true});
    }
  }
}
