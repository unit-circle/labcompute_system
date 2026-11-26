import {prefs} from './appearance.js';
import {gpuState} from './model.js';
import {actorEnabled, endJupyter, sessionActive} from './jupyter-state.js';
export {endJupyter, sessionActive, sessionForGpu} from './jupyter-state.js';

const idleWindow = 60 * 60 * 1000;
const t = (zh, en) => prefs.lang === 'en' ? en : zh;
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const literal = value => '<span translate="no">'+esc(value)+'</span>';
function gpuBusy(state, gpu) {
  return ![0,1,2].includes(gpu) || gpuState(state,gpu).busy;
}

function hubAddress(input) {
  if (!input.trim()) return '';
  let url;
  try { url = new URL(input.trim()); } catch { /* Supply the same field guidance below. */ }
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      /\/(?:hub|user)(?:\/|$)/.test(url.pathname)) {
    throw Error(t('请输入 JupyterHub 的 HTTPS 根地址，可包含部署子路径。','Enter the HTTPS base URL of JupyterHub, including its deployment prefix if needed.'));
  }
  return url.href.replace(/\/+$/, '');
}

function projectUrl(project, base) {
  return base + '/user/' + encodeURIComponent(project.owner) + '/' + encodeURIComponent(project.id) + '/lab';
}

function commandFor(project) {
  const route = projectUrl(project, project.jupyterHubBase || '<JUPYTERHUB_BASE_URL>');
  return "Start-Process '" + route.replaceAll("'", "''") + "'";
}

function action(id, label, primary = false) {
  return '<button type="button" class="btn'+(primary?' primary':'')+'" data-act="jupyter-'+id+'">'+label+'</button>';
}

function resourceLabel(gpu) { return Number.isInteger(gpu) ? 'GPU ' + String(gpu).padStart(2,'0') + ' · A100' : 'CPU'; }

function details(label, value) { return '<div><dt>'+label+'</dt><dd>'+value+'</dd></div>'; }

export function jupyterPanel(state, uid, project) {
  if (!project || project.owner !== uid || !actorEnabled(state, uid)) return '';
  const s = project.jupyter, running = sessionActive(project), canUseGpu = !gpuBusy(state, project.gpu);
  const expired = s?.status === 'expired' || (s?.status === 'running' && !running);
  const status = running ? t('演示会话运行中','Preview session running') :
    expired ? t('空闲超时，资源已释放','Idle timeout · resources released') :
    s ? t('会话已停止','Session stopped') : t('尚未启动','Not started');
  const env = running ? s.env : project.env;
  const vers = Object.entries(env ?? {}).map(([key, value]) => literal((key === 'torch' ? 'PyTorch' : key.replace(/^dist-/,''))+' '+value)).join(' · ');
  const resources = running ? literal(resourceLabel(s.gpu)) :
    '<select id="jupyter-resource" aria-label="'+t('计算资源','Compute resource')+'">'+
    '<option value="cpu"'+(!canUseGpu?' selected':'')+'>CPU</option><option value="project"'+
    (canUseGpu?' selected':' disabled')+'>'+resourceLabel(project.gpu)+(canUseGpu?'':' · '+t('使用中','In use'))+'</option></select>';
  const when = running ? new Date(s.expiresAt).toLocaleTimeString(prefs.lang==='en'?'en-GB':'zh-CN',{hour:'2-digit',minute:'2-digit'}) : '';
  const controls = running ? action('renew',t('延长会话','Extend session'))+action('stop',t('停止并释放资源','Stop and release')) :
    action('start',t('启动演示会话','Start preview session'),true);
  const baseInput = '<div class="jp-hub"><label for="jupyter-hub-base">'+t('项目的 JupyterHub 根地址','Project JupyterHub base URL')+'</label><div><input id="jupyter-hub-base" type="url" autocomplete="off" spellcheck="false" placeholder="https://…" value="'+esc(project.jupyterHubBase ?? '')+'">'+action('address',t('保存地址','Save URL'))+'</div></div>';
  let connectLink = '';
  if (running && project.jupyterHubBase) {
    try {
      const url = projectUrl(project, hubAddress(project.jupyterHubBase));
      connectLink = '<a class="btn primary jp-open" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+t('打开 JupyterLab','Open JupyterLab')+'</a>';
    } catch { /* Older saved values must pass validation before becoming links. */ }
  }
  const command = running ? '<div class="jp-connect"><div class="jp-head"><h3>'+t('账号连接命令','Account connection command')+'</h3><div class="actions">'+connectLink+action('copy',t('复制命令','Copy command'))+'</div></div><pre translate="no" tabindex="0"><code>'+esc(commandFor(project))+'</code></pre><p>'+
    (project.jupyterHubBase ? t('在 Windows PowerShell 中运行可打开账号的项目地址。实际连接需要已部署的项目服务。','Run in Windows PowerShell to open your project URL. A deployed project server is required.') :
    t('填入已部署的 JupyterHub 根地址后，即可生成完整命令。','Enter your deployed JupyterHub base URL to complete the command.'))+'</p>'+baseInput+'</div>' : '';
  return '<section class="jp-panel"><div class="jp-head"><h2>'+t('JupyterLab 会话','JupyterLab session')+'</h2><strong class="jp-status'+(running?' jp-on':'')+'">'+status+'</strong></div>'+
    '<p>'+t('会话在此浏览器中演示。真实计算和登录由后续接入的 JupyterHub 提供。','Session controls run in this browser preview. Live compute and sign-in require a connected JupyterHub.')+'</p>'+
    '<dl class="jp-facts">'+details(t('账号','Account'),literal(uid))+details(t('计算资源','Compute resource'),resources)+
    details(t('项目目录','Project folder'),literal('/data/users/'+uid+'/'+project.name))+
    details(t('启动环境','Launch environment'),vers || 'Python')+'</dl><div class="jp-footer"><p>'+
    (running?t('空闲回收时间','Idle expiry')+' '+when:t('空闲 60 分钟后释放资源。','Resources are released after 60 idle minutes.'))+
    '</p><div class="actions">'+controls+'</div></div>'+command+'</section>';
}

const supported = new Set(['jupyter-start','jupyter-stop','jupyter-renew','jupyter-address','jupyter-copy']);
export function jupyterAction(key, ctx) {
  if (!supported.has(key)) return false;
  const {uid, projectId, readState, saveState, refresh, notice} = ctx;
  const resource = document.querySelector('#jupyter-resource')?.value;
  const address = document.querySelector('#jupyter-hub-base')?.value;
  const act = () => {
    const latest = readState(), project = latest.projects.find(p => p.id === projectId && p.owner === uid);
    if (!actorEnabled(latest, uid) || !project) { refresh(latest); return; }
    const live = sessionActive(project), now = Date.now();
    if (key === 'jupyter-start') {
      if (live) return refresh(latest);
      const gpu = resource === 'cpu' ? null : project.gpu;
      if (gpu !== null && gpuBusy(latest, gpu)) {
        refresh(latest);notice(t('这张 GPU 正在使用，可以选择 CPU 或其他空闲 GPU。','This GPU is in use. Choose CPU or an available project GPU.'));return;
      }
      project.jupyter = {owner:uid,projectId,gpu,env:{...project.env},status:'running',startedAt:now,expiresAt:now+idleWindow};
    } else {
      if (!live) { refresh(latest); return; }
      if (key === 'jupyter-stop') endJupyter(project);
      if (key === 'jupyter-renew') project.jupyter.expiresAt = now + idleWindow;
      if (key === 'jupyter-address') project.jupyterHubBase = hubAddress(address ?? '');
      if (key === 'jupyter-copy') {
        const cmd = commandFor(project);
        if (!navigator.clipboard) throw Error(t('请选中上方命令并复制。','Select the command above and copy it.'));
        return navigator.clipboard.writeText(cmd).then(()=>notice(t('已复制连接命令','Connection command copied')),
          ()=>notice(t('请选中上方命令并复制。','Select the command above and copy it.')));
      }
    }
    saveState(latest);refresh(latest);
    if (key === 'jupyter-address') notice(t('项目连接地址已更新','Project connection URL updated'));
    if (key === 'jupyter-renew') notice(t('空闲回收时间已延长','Idle expiry extended'));
  };
  const report = error => notice(error instanceof Error && !(error instanceof DOMException) ? error.message :
    t('无法保存会话，请检查浏览器存储。','Unable to save the session. Check browser storage.'));
  try {
    if (key !== 'jupyter-copy' && navigator.locks) navigator.locks.request('labcompute.compute',act).catch(report);
    else Promise.resolve(act()).catch(report);
  } catch(error) { report(error); }
  return true;
}
