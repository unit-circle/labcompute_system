const dbName='labcompute.cover-images.v1';
let database;
function openDB(){
  if(!database)database=new Promise((resolve,reject)=>{
    const request=indexedDB.open(dbName,1);
    request.onupgradeneeded=()=>request.result.createObjectStore('images');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>{database=null;reject(request.error)};
  });
  return database;
}
async function access(mode,perform){
  const db=await openDB();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('images',mode);
    const request=perform(tx.objectStore('images'));
    tx.oncomplete=()=>resolve(request.result);
    tx.onerror=tx.onabort=()=>reject(tx.error||request.error);
  });
}
export const storeImage=(id,blob)=>access('readwrite',s=>s.put(blob,id));
export const removeImage=id=>access('readwrite',s=>s.delete(id));
export async function prepareImage(file){
  if(!file)throw Error('请选择一张图片。');
  if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('图片格式不支持，请选择 JPG、PNG 或 WebP。');
  if(file.size>16*1024*1024)throw Error('图片超过 16 MB。');
  const url=URL.createObjectURL(file);
  try{
    const image=new Image(); image.src=url; await image.decode();
    const ratio=Math.min(1,1440/Math.max(image.naturalWidth,image.naturalHeight));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.naturalWidth*ratio));
    canvas.height=Math.max(1,Math.round(image.naturalHeight*ratio));
    const ctx=canvas.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(image,0,0,canvas.width,canvas.height);
    return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error()),'image/webp',.87));
  }catch{throw Error('图片无法读取，请重新选择。')}
  finally{URL.revokeObjectURL(url)}
}

const loaded=new Map();
export function hydrateImages(){
  const images=[...document.querySelectorAll('img[data-asset]')];
  const needed=new Set(images.map(img=>img.dataset.asset));
  for(const [id,promise] of loaded)if(!needed.has(id)){
    loaded.delete(id);promise.then(url=>{if(url)URL.revokeObjectURL(url)});
  }
  for(const img of images){
    const id=img.dataset.asset;
    if(!loaded.has(id))loaded.set(id,access('readonly',s=>s.get(id)).then(blob=>blob?URL.createObjectURL(blob):null).catch(()=>null));
    const pending=loaded.get(id);
    pending.then(url=>{if(url&&img.isConnected&&img.dataset.asset===id&&loaded.get(id)===pending&&img.getAttribute('src')!==url)img.src=url});
  }
}
export function defaultGallery(){
  return [['robot','双臂工作站'],['turbine','涡轮叶盘'],['chips','芯片阵列']].map(([art,label])=>({id:art,label,cover:{art},builtinLabel:true}));
}
export function referencedAssets(data){
  return new Set([...data.projects,...(data.gallery||[])].map(item=>item.cover?.asset).filter(Boolean));
}
