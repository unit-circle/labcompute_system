import {api,t,humanBytes,modalActive} from './live-base.js';

const phases={
  queued:['等待开始','Queued'],resolving:['解析依赖','Resolving dependencies'],file:['处理文件','Processing file'],
  downloading:['下载中','Downloading'],verifying:['校验 SHA-256','Verifying SHA-256'],storing:['写入软件库','Adding to library'],
  saved:['已入库','Saved'],reused:['已复用','Reused'],preparing:['准备项目环境','Preparing project environment'],
  warning:['环境需要处理','Environment needs attention'],done:['下载任务完成','Transfer complete'],failed:['下载失败','Transfer failed']
};
const phaseName=key=>phases[key]?t(...phases[key]):key;
function setText(node,value){if(node.textContent!==value)node.textContent=value}

function paintTransfer(card,job){
  const meter=card.querySelector('progress');
  setText(card.querySelector('code'),job.command||t('HTTPS 直链下载','HTTPS download'));
  setText(card.querySelector('[data-state]'),phaseName(job.phase));card.dataset.state=job.state;
  setText(card.querySelector('[data-current]'),[job.count?job.index+' / '+job.count:'',job.file].filter(Boolean).join(' · '));
  const downloading=job.phase==='downloading';
  meter.hidden=!downloading;
  if(downloading&&job.total>0){meter.max=job.total;meter.value=job.received}else meter.removeAttribute('value');
  setText(card.querySelector('[data-stats]'),downloading?[humanBytes(job.received)+(job.total?' / '+humanBytes(job.total):''),job.total?Math.floor(100*job.received/job.total)+'%':'',humanBytes(job.speed)+'/s'].filter(Boolean).join(' · '):'');
  const log=card.querySelector('pre'),bottom=log.scrollHeight-log.scrollTop-log.clientHeight<6;
  setText(log,job.events.map(([stamp,phase,message])=>new Date(stamp*1000).toLocaleTimeString()+'  '+phaseName(phase)+(message?'  '+message:'')).join('\n'));
  if(bottom)log.scrollTop=log.scrollHeight;
  const problem=card.querySelector('[data-problem]');
  const issue=job.events.filter(event=>['warning','failed'].includes(event[1])).at(-1);
  setText(problem,issue?.[2]||'');problem.hidden=!issue;
}

export function watchTransfers(ctx,panel){
  const list=panel.querySelector('[data-job-list]'),error=panel.querySelector('[data-transfer-error]');
  let timer,hadActive=false,initial=ctx.transferSnapshot;
  const update=async()=>{
    if(ctx.signal.aborted||!panel.isConnected)return;
    try{
      const {jobs}=initial??await api('/packages/transfers',{signal:ctx.signal});
      initial=null;
      if(ctx.signal.aborted||!panel.isConnected)return;
      const visible=jobs.filter(j=>!panel.dataset.project||j.project===panel.dataset.project);
      panel.querySelector('[data-transfer-empty]').hidden=visible.length>0;error.hidden=true;
      const ids=new Set(visible.map(j=>j.id));
      for(const card of [...list.children])if(!ids.has(card.dataset.job))card.remove();
      for(const job of visible.slice().reverse()){
        let card=list.querySelector('[data-job="'+CSS.escape(job.id)+'"]');
        if(!card){
          card=document.createElement('article');card.dataset.job=job.id;
          card.innerHTML='<header><code></code><b data-state role="status"></b></header><p data-current></p><progress aria-label="'+t('当前文件下载进度','Current file download progress')+'"></progress><p data-stats></p><p class="live-problem" data-problem hidden></p><details><summary>'+t('下载日志','Download log')+'</summary><pre tabindex="0"></pre></details>';
          card.querySelector('details').open=job.state==='running';list.prepend(card);
        }
        paintTransfer(card,job);
      }
      const active=visible.some(j=>j.state==='running');
      if(hadActive&&!active&&!modalActive()){await ctx.refresh();return}
      hadActive=active||hadActive;
      if(!active){timer=setTimeout(update,15000);return}
    }catch(e){
      if(ctx.signal.aborted||!panel.isConnected)return;
      panel.hidden=false;error.hidden=false;error.textContent=e.message;
      if([401,403,404].includes(e.status))return;
    }
    timer=setTimeout(update,document.hidden?5000:1000);
  };
  ctx.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});void update();
}
