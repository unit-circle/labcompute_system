// Only local preview containers are represented here.
export const demoServices = [
  {id: 'dcgm', unit: 'dcgm-exporter.service', label: 'GPU 指标采集'},
  {id: 'docker', unit: 'docker.service', label: '容器运行时'}
];
export const demoContainers = [
  {id: 'torch-check', image: 'lab/pytorch:2.6.0', gpu: 2, memory: 2, load: 5},
  {id: 'cuda-check', image: 'lab/cuda-tools:12.4', gpu: 1, memory: 1, load: 3}
];

export function serviceOn(state, id) {
  return state.opsPreview?.services?.[id] !== false;
}

export function containerState(state, template) {
  const saved = state.opsPreview?.containers?.[template.id];
  return {
    gpu: [0, 1, 2].includes(saved?.gpu) ? saved.gpu : template.gpu,
    running: saved?.running === true,
    actor: saved?.actor ?? 'labcompute'
  };
}

export function opsGpuAllocation(state, gpu) {
  if (!serviceOn(state, 'docker')) return null;
  for (const template of demoContainers) {
    const container = containerState(state, template);
    if (container.running && container.gpu === gpu) {
      return {id: gpu, busy: true, used: template.memory, util: template.load, user: container.actor, project: null};
    }
  }
  return null;
}
