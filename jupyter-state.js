export const actorEnabled = (state, uid) => state.users.some(u => u.id === uid && u.enabled);

export function sessionActive(project) {
  const s = project?.jupyter;
  return !!s && s.status === 'running' && s.owner === project.owner &&
    s.projectId === project.id;
}

export function sessionForGpu(state, gpu) {
  if (!Number.isInteger(gpu)) return;
  return state.projects.find(p => sessionActive(p) && p.jupyter.gpu === gpu && actorEnabled(state, p.owner));
}

export function endJupyter(project, reason = 'stopped') {
  const session = project?.jupyter;
  if (session?.status !== 'running') return;
  session.status = reason;
  session.stoppedAt = Date.now();
}
