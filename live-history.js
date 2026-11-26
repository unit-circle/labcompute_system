import {api,t,esc,select,field,humanBytes,localTime,modal} from './live-base.js';

const metrics=()=>[
  ['utilization_pct',t('利用率','Utilization'),'%'],
  ['temperature_c',t('温度','Temperature'),'°C'],
  ['power_w',t('功耗','Power'),'W'],
  ['memory_used_bytes',t('显存','GPU memory'),'GiB']
];
const timeOnly=stamp=>new Date(stamp*1000).toLocaleTimeString(document.documentElement.lang,{hour:'2-digit',minute:'2-digit',hour12:false});
function plot(container,points,key,minutes){
  const canvas=container.querySelector('canvas'),caption=container.querySelector('.chart-caption'),table=container.querySelector('tbody');
  const metric=metrics().find(m=>m[0]===key),unit=metric[2],scale=value=>key==='memory_used_bytes'?value/1073741824:value;
  points=points.map(p=>({...p,timestamp:p.sample_timestamps?.[key]??p.timestamp})).sort((a,b)=>a.timestamp-b.timestamp);
  const valid=points.filter(p=>p[key]!=null&&Number.isFinite(p[key])&&Number.isFinite(p.timestamp));
  canvas.hidden=!valid.length;
  caption.textContent=valid.length?metric[1]+' · '+timeOnly(valid[0].timestamp)+' – '+timeOnly(valid.at(-1).timestamp)+' · '+valid.length+' '+t('个有效样本','valid samples'):t('所选时段没有此项指标的有效样本。','No valid samples for this metric in the selected window.');
  table.innerHTML=points.slice(-40).reverse().map(p=>'<tr><td>'+esc(localTime(p.timestamp))+'</td><td>'+esc(p[key]==null?'—':key==='memory_used_bytes'?humanBytes(p[key]):Number(p[key]).toFixed(1)+' '+unit)+'</td></tr>').join('');
  if(!valid.length)return;
  const width=canvas.clientWidth,height=210,dpr=Math.min(devicePixelRatio||1,2);
  if(!width)return;
  canvas.width=width*dpr;canvas.height=height*dpr;
  const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);
  const style=getComputedStyle(container),ink=style.getPropertyValue('--accent').trim(),grid=style.getPropertyValue('--line').trim(),label=style.getPropertyValue('--soft').trim();
  const left=51,bottom=183,right=width-10,top=13;
  const max=key==='utilization_pct'?100:Math.max(1,...valid.map(p=>scale(p[key])))*1.05;
  const first=points[0].timestamp,last=points.at(-1).timestamp,span=Math.max(1,last-first);
  const x=v=>left+(v-first)/span*(right-left),y=v=>bottom-scale(v)/max*(bottom-top);
  ctx.font='600 12px system-ui';ctx.fillStyle=label;ctx.strokeStyle=grid;ctx.lineWidth=1;
  for(let i=0;i<=4;i++){
    const cy=bottom-(bottom-top)*i/4;
    ctx.beginPath();ctx.moveTo(left,cy);ctx.lineTo(right,cy);ctx.stroke();ctx.fillText((max*i/4).toFixed(max<10?1:0),3,cy+4);
  }
  ctx.fillText(unit,3,11);ctx.fillText(timeOnly(first),left,205);ctx.textAlign='right';ctx.fillText(timeOnly(last),right,205);
  const diffs=points.slice(1).map((p,i)=>p.timestamp-points[i].timestamp).filter(n=>n>0).sort((a,b)=>a-b);
  const cadence=diffs[Math.floor(diffs.length/2)]??minutes*60;
  ctx.strokeStyle=ink;ctx.fillStyle=ink;ctx.lineWidth=2;ctx.beginPath();
  let prev=null;
  for(const p of points){
    if(p[key]==null||!Number.isFinite(p[key])){prev=null;continue}
    const cx=x(p.timestamp),cy=y(p[key]);if(prev==null||p.timestamp-prev>cadence*2.5)ctx.moveTo(cx,cy);else ctx.lineTo(cx,cy);prev=p.timestamp;
  }
  ctx.stroke();
  for(const p of valid){ctx.beginPath();ctx.arc(x(p.timestamp),y(p[key]),1.8,0,Math.PI*2);ctx.fill()}
}
export function openHistory(uuid){
  const fields='<p class="mono">'+esc(uuid)+'</p><div class="live-form-grid">'+field(t('时段','Time window'),select('window',[[15,t('15 分钟','15 minutes')],[60,t('1 小时','1 hour')],[360,t('6 小时','6 hours')],[1440,t('24 小时','24 hours')]],60))+
    field(t('指标','Metric'),select('metric',metrics().map(m=>[m[0],m[1]]),'utilization_pct'))+'</div><section class="gpu-chart"><p class="chart-caption" role="status"></p><canvas aria-hidden="true" hidden></canvas>'+
    '<details><summary>'+t('查看最近 40 条采样','View latest 40 samples')+'</summary><div class="table-wrap"><table><thead><tr><th>'+t('采样时间','Sample time')+'</th><th>'+t('指标值','Value')+'</th></tr></thead><tbody></tbody></table></div></details></section>';
  modal({name:t('GPU 历史趋势','GPU history'),fields,init:async d=>{
    const panel=d.querySelector('.gpu-chart'),win=d.querySelector('[name=window]'),metric=d.querySelector('[name=metric]');
    let points=[],generation=0;
    const redraw=()=>plot(panel,points,metric.value,Number(win.value));
    async function read(){
      const current=++generation;points=[];panel.querySelector('tbody').replaceChildren();
      panel.querySelector('canvas').hidden=true;panel.querySelector('.chart-caption').textContent=t('正在读取 Prometheus 历史采样…','Loading Prometheus samples…');
      try{
        const result=await api('/compute/history',{query:{uuid,minutes:Number(win.value)}});
        if(current!==generation||!panel.isConnected)return;
        points=(result.points??[]).filter(p=>Number.isFinite(p.timestamp)).sort((a,b)=>a.timestamp-b.timestamp);redraw();
      }catch(error){if(current===generation&&panel.isConnected)panel.querySelector('.chart-caption').textContent=error.message}
    }
    win.addEventListener('change',read);metric.addEventListener('change',redraw);await read();
  }});
}
