export const actorEnabled = (state, uid) => state.users.some(u => u.id === uid && u.enabled);

export function sessionActive(project, now = Date.now()) {
  const s = project?.jupyter;
  return !!s && s.status === 'running' && s.owner === project.owner &&
    s.projectId === project.id && s.expiresAt > now;
}

export function sessionForGpu(state, gpu, now = Date.now()) {
  if (!Number.isInteger(gpu)) return;
  return state.projects.find(p => sessionActive(p, now) && p.jupyter.gpu === gpu && actorEnabled(state, p.owner));
}

export function endJupyter(project, reason = 'stopped') {
  const session = project?.jupyter;
  if (session?.status !== 'running') return;
  session.status = reason;
  session.stoppedAt = Date.now();
}
