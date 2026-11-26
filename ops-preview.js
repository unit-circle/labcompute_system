import {gpuState} from './model.js';
import {containerState, demoContainers, demoServices, serviceOn} from './ops-state.js';

export const opsMessages = {
  '服务器管理':'Server management', '本地模拟采样':'Local simulated readings', 'GPU 监测':'GPU monitoring',
  'GPU 指标采集':'GPU metrics collection', '容器运行时':'Container runtime',
  '采集服务已停止':'Metrics collector stopped', '温度':'Temperature', '功耗':'Power', '显存':'GPU memory',
  '系统服务':'System services', '容器管理':'Container management', '本地模拟控制':'Local simulation controls',
  '查看容器配置':'Inspect container configuration', '镜像':'Image', '绑定 GPU':'Assigned GPU',
  '启动':'Start', '停止':'Stop', '已停止':'Stopped', '运行中':'Running',
  '修改 GPU 前请先停止容器。':'Stop the container to change its GPU.',
  '请先启动容器运行时。':'Start the container runtime first.',
  '请先停止演示容器，再停止运行时。':'Stop the demo containers before stopping the runtime.',
  '所选 GPU 正在使用。':'The selected GPU is in use.',
  '只有群主和管理员可以执行此操作。':'Only owners and administrators can perform this operation.',
  '模拟服务已启动':'Demo service started', '模拟服务已停止':'Demo service stopped',
  '模拟容器已启动':'Demo container started', '模拟容器已停止':'Demo container stopped',
  '容器已更新 GPU 绑定':'Container GPU assignment updated',
  '无法保存模拟状态。':'Could not save the simulation state.',
  '多用户任务调度':'Multi-user job scheduling', '后期规划':'Planned for a later phase'
};
const elevated = user => user?.enabled && ['admin', 'owner'].includes(user.role);
const gpuName = id => 'GPU 0' + id;
const pill = on => '<span class="ops-pill' + (on ? ' is-on' : '') + '">' + (on ? '运行中' : '已停止') + '</span>';
const button = (key, id, label, disabled = false) => '<button type="button" class="smallbtn ops-control" data-act="' +
  key + '" data-id="' + id + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';

function title(name, system, caption = '本地模拟控制') {
  return '<header class="ops-heading"><div><h2>' + name + '</h2><strong translate="no">' + system +
    '</strong></div><small>' + caption + '</small></header>';
}

export function gpuMonitorPanel(state) {
  const heading = title('GPU 监测', 'NF5468M6 · Grafana / DCGM', '本地模拟采样');
  if (!serviceOn(state, 'dcgm')) {
    return '<section class="ops-section">' + heading + '<p class="ops-hint">采集服务已停止</p></section>';
  }
  const metrics = [0, 1, 2].map(i => {
    const gpu = gpuState(state, i);
    const entries = [
      ['计算利用率', gpu.util + '%'], ['显存', gpu.used + ' / 80 GB'],
      ['温度', (34 + i + Math.round(0.42 * gpu.util)) + ' °C'],
      ['功耗', (43 + 2 * i + Math.round(2.7 * gpu.util)) + ' W']
    ];
    return '<article class="ops-gpu"><h3 translate="no">' + gpuName(i) + ' · A100</h3><dl>' +
      entries.map(([label, value]) => '<div><dt>' + label + '</dt><dd translate="no">' + value + '</dd></div>').join('') +
      '</dl></article>';
  }).join('');
  return '<section class="ops-section">' + heading + '<div class="ops-gpus">' + metrics + '</div></section>';
}

function servicesPanel(state) {
  const containersRunning = demoContainers.some(c => containerState(state, c).running);
  const rows = demoServices.map(service => {
    const on = serviceOn(state, service.id), blocked = on && service.id === 'docker' && containersRunning;
    return '<div class="ops-record"><div class="ops-bar"><div class="ops-label"><strong translate="no">' +
      service.unit + '</strong><span>' + service.label + '</span></div>' + pill(on) +
      button(on ? 'ops-service-stop' : 'ops-service-start', service.id, on ? '停止' : '启动', blocked) +
      '</div>' + (blocked ? '<p class="ops-hint">请先停止演示容器，再停止运行时。</p>' : '') + '</div>';
  }).join('');
  return '<section class="ops-section">' + title('系统服务', 'Cockpit') + rows + '</section>';
}

function containersPanel(state) {
  const runtime = serviceOn(state, 'docker');
  const rows = demoContainers.map(template => {
    const c = containerState(state, template);
    const blocked = !c.running && (!runtime || gpuState(state, c.gpu).busy);
    const hint = blocked ? (runtime ? '所选 GPU 正在使用。' : '请先启动容器运行时。') : '';
    let bindings = [0, 1, 2].map(i => '<button type="button" class="smallbtn" data-act="ops-container-gpu" data-id="' +
      template.id + '/' + i + '" aria-pressed="' + (i === c.gpu) + '"' + (c.running ? ' disabled' : '') + '>' +
      gpuName(i) + '</button>').join('');
    return '<div class="ops-record"><div class="ops-bar"><div class="ops-label"><strong translate="no">' +
      template.id + '</strong><span translate="no">' + gpuName(c.gpu) + '</span></div>' + pill(c.running) +
      button(c.running ? 'ops-container-stop' : 'ops-container-start', template.id, c.running ? '停止' : '启动', blocked) +
      '</div>' + (hint ? '<p class="ops-hint">' + hint + '</p>' : '') +
      '<details class="ops-config"><summary>查看容器配置</summary><dl><div><dt>镜像</dt><dd translate="no">' +
      template.image + '</dd></div></dl><fieldset><legend>绑定 GPU</legend>' + bindings + '</fieldset>' +
      (c.running ? '<p class="ops-hint">修改 GPU 前请先停止容器。</p>' : '') + '</details></div>';
  }).join('');
  return '<section class="ops-section">' + title('容器管理', 'Portainer') + rows + '</section>';
}

export function opsPanel(state, uid) {
  const user = state.users.find(u => u.id === uid && u.enabled);
  if (!user) return '';
  if (!elevated(user)) return gpuMonitorPanel(state);
  return '<div class="ops-sections"><div class="ops-admin-grid">' + servicesPanel(state) + containersPanel(state) +
    '</div>' + gpuMonitorPanel(state) + '<section class="ops-section ops-planned">' +
    title('多用户任务调度', 'Slurm / Open OnDemand', '后期规划') + '</section></div>';
}

const actions = new Set(['ops-service-start', 'ops-service-stop', 'ops-container-start', 'ops-container-stop', 'ops-container-gpu']);

function change(key, id, {uid, readState, saveState, refresh, notice}) {
  const state = readState();
  if (!elevated(state.users.find(user => user.id === uid))) { notice('只有群主和管理员可以执行此操作。'); return; }
  const ops = state.opsPreview ??= {};
  let message;
  if (key.startsWith('ops-service-')) {
    if (!demoServices.some(s => s.id === id)) return;
    const start = key === 'ops-service-start';
    if (serviceOn(state, id) === start) return;
    if (id === 'docker' && !start && demoContainers.some(c => containerState(state, c).running)) {
      notice('请先停止演示容器，再停止运行时。'); return;
    }
    (ops.services ??= {})[id] = start;
    message = start ? '模拟服务已启动' : '模拟服务已停止';
  } else {
    const [name, gpu] = id.split('/');
    const template = demoContainers.find(c => c.id === name);
    if (!template) return;
    const current = containerState(state, template);
    if (key === 'ops-container-gpu') {
      if (!/^[0-2]$/.test(gpu)) return;
      if (current.running) { notice('修改 GPU 前请先停止容器。'); return; }
      current.gpu = Number(gpu); message = '容器已更新 GPU 绑定';
    } else {
      const start = key === 'ops-container-start';
      if (current.running === start) return;
      if (start && !serviceOn(state, 'docker')) { notice('请先启动容器运行时。'); return; }
      if (start && gpuState(state, current.gpu).busy) { notice('所选 GPU 正在使用。'); return; }
      current.running = start; current.actor = uid;
      message = start ? '模拟容器已启动' : '模拟容器已停止';
    }
    (ops.containers ??= {})[name] = current;
  }
  saveState(state);
  refresh(state);
  notice(message);
}

export function opsAction(key, id, context) {
  if (!actions.has(key)) return false;
  const apply = () => change(key, id, context);
  const done = navigator.locks ? navigator.locks.request('labcompute.compute', apply) : Promise.resolve().then(apply);
  return done.then(() => true, () => { context.notice('无法保存模拟状态。'); return true; });
}
