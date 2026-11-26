import {packages} from './model.js';

const unsupported = '请使用带包名和版本号的 .whl、.tar.gz 或 .zip 安装包。';
const formatError = '文件内容与安装包格式不符，请检查文件或使用指向安装包的直链。';

export function archiveInfo(filename) {
  if (!filename || filename.length > 255 || /[\\/\x00-\x1f]/.test(filename)) throw Error(unsupported);
  const wheel = filename.match(/^([a-z\d_.]+)-([a-z\d_.+!]+)-(?:\d[\w.]*-)?[\w.]+-[\w.]+-[\w.]+\.whl$/i);
  const source = filename.match(/^([a-z\d][a-z\d._-]*)-(\d[a-z\d._+!]*)\.(?:tar\.gz|zip)$/i);
  const match = wheel || source;
  if (!match || !/^\d/.test(match[2])) throw Error(unsupported);
  const name = match[1].replace(/[-_.]+/g, '-');
  const key = name.toLowerCase();
  const builtin = packages.find(p => p.id === key || p.name.toLowerCase() === key ||
    (key === 'opencv-python' && p.id === 'opencv'));
  return {packageId: builtin?.id ?? 'dist-' + key, name: builtin?.name ?? name, version: match[2], filename};
}

export function packageUrl(value) {
  let url;
  try { url = new URL(value); } catch { /* Report the same actionable error below. */ }
  const loopback = url?.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!url || url.username || url.password || (url.protocol !== 'https:' && !loopback))
    throw Error('请输入指向安装包的 HTTPS 下载链接。');
  return url;
}

function basename(url) {
  const part = new URL(url).pathname.split('/').pop();
  try { return decodeURIComponent(part); } catch { return part; }
}

export async function downloadArchive(url, signal) {
  let response;
  try {
    response = await fetch(url, {signal, credentials: 'omit', referrerPolicy: 'no-referrer'});
  } catch (error) {
    if (signal.aborted) throw error;
    throw Error('无法读取下载链接。请检查网络和跨域访问权限，或下载文件后使用本地上传。');
  }
  if (!response.ok) throw Error('下载失败，HTTP ' + response.status);
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const encoded = disposition.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
  const fallback = disposition.match(/filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
  let decoded;
  if (encoded) { try { decoded = decodeURIComponent(encoded[1]); } catch { /* Try other names. */ } }
  const candidates = [decoded, fallback?.[1] ?? fallback?.[2], basename(response.url || url), basename(url)];
  let info;
  for (const name of candidates.filter(Boolean)) {
    try { info = archiveInfo(name); break; } catch { /* CDN paths may use opaque IDs. */ }
  }
  if (!info) {
    if (response.body) await response.body.cancel();
    throw Error('链接没有提供可识别的安装包文件名。请使用文件直链，或下载后通过本地上传。');
  }
  let blob;
  try { blob = await response.blob(); } catch (error) {
    if (signal.aborted) throw error;
    throw Error('文件下载中断，请重试。');
  }
  return {info, blob};
}

export async function checkArchive(blob, filename) {
  const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  const gzip = filename.toLowerCase().endsWith('.tar.gz');
  if (gzip) {
    if (blob.size < 18 || header[0] !== 31 || header[1] !== 139 || header[2] !== 8) throw Error(formatError);
    return;
  }
  if (blob.size < 22 || header[0] !== 80 || header[1] !== 75 || header[2] !== 3 || header[3] !== 4)
    throw Error(formatError);
  // ZIP ends with a fixed-size record followed by a comment of at most 65,535 bytes.
  const tail = new DataView(await blob.slice(Math.max(0, blob.size - 65557)).arrayBuffer());
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50 && i + 22 + tail.getUint16(i + 20, true) === tail.byteLength) return;
  }
  throw Error(formatError);
}

let database;
async function fileStore(mode, operation) {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('labcompute.packages.v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('archives');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => { database = null; throw error; });
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('archives', mode);
    const request = operation(tx.objectStore('archives'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = tx.onerror = () => reject(tx.error || request.error);
  });
}

export const storeArchive = (id, blob) => fileStore('readwrite', store => store.add(blob, id));
export const getArchive = id => fileStore('readonly', store => store.get(id));
export const deleteArchive = id => fileStore('readwrite', store => store.delete(id));

export function visibleArchives(state, account) {
  const projects = new Set(state.projects.filter(p => p.owner === account).map(p => p.id));
  return (state.packageImports ?? []).filter(a => !a.projectId || projects.has(a.projectId));
}

export function availablePackages(state, account, targetId) {
  const result = new Map(packages.map(p => [p.id, {...p, versions: [...(state.library[p.id] ?? [])]}]));
  const own = state.projects.filter(p => p.owner === account && (!targetId || p.id === targetId));
  const add = (id, name, version) => {
    if (!result.has(id)) result.set(id, {id, name, symbol: name.slice(0, 2), color: 'mint', category: '导入的软件包', versions: []});
    const versions = result.get(id).versions;
    if (!versions.includes(version)) versions.push(version);
  };
  for (const a of visibleArchives(state, account)) {
    if (!a.projectId || !targetId || a.projectId === targetId) add(a.packageId, a.name, a.version);
  }
  for (const p of own) for (const [id, version] of Object.entries(p.env)) {
    if (result.has(id)) add(id, result.get(id).name, version);
  }
  return [...result.values()];
}

export function checkDestination(state, actor, projectId, info) {
  const user = state.users.find(u => u.id === actor && u.enabled);
  const project = state.projects.find(p => p.id === projectId && p.owner === actor);
  if (!user || (projectId ? !project : !['admin', 'owner'].includes(user.role))) throw Error('无法向此位置添加软件包。');
  if (info && (state.packageImports ?? []).some(a => a.projectId === projectId && a.filename.toLowerCase() === info.filename.toLowerCase()))
    throw Error('此位置已保存同名安装包。');
  return project;
}
