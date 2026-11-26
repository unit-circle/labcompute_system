import {api,endpoint,projectPath,runtimeCatalog,runtimeLabel,t,esc,title,btn,link,hashLink,field,input,select,val,humanBytes,localTime,modal,toast,empty} from './live-base.js';

export const kindName=k=>({robot:t('机器人仿真','Robotics'),turbine:t('机械装配','Mechanical assembly'),chips:t('视觉识别','Computer vision'),general:t('通用计算','General compute')})[k]??k;
export const childPath=(dir,name)=>dir?dir+'/'+name:name;
export const parentPath=path=>path.split('/').slice(0,-1).join('/');
export const preferredDevice=p=>p.preferred_device??(p.gpu==null?'cpu':'legacy');
export function preferenceLabel(p){
  const device=preferredDevice(p);
  if(device==='cpu')return 'CPU';
  if(device==='auto')return t('自动分配 GPU','Automatic GPU allocation');
  if(device==='legacy')return t('原 GPU 编号 ','Previous GPU index ')+p.gpu+' · '+t('待确认','Needs confirmation');
  return device;
}
export function deviceOptions(snapshot){
  const cards=new Map((snapshot.gpus??[]).map(card=>[card.uuid,card]));
  const options=[['cpu','CPU'],['auto',t('由调度器分配 GPU','Let scheduler assign GPUs')]];
  for(const {uuid} of snapshot.gpu_choices??[]){
    const card=cards.get(uuid);
    const name=[card?.index!=null?'GPU '+card.index:'',card?.name,uuid].filter(Boolean).join(' · ');
    options.push([uuid,name]);
  }
  return options;
}
export function cover(p,feature=false){
  const art=['robot','turbine','chips'].includes(p.kind)?p.kind:'robot';
  return p.cover?.image_id?'<img class="cover-img" alt="" loading="lazy" src="'+esc(endpoint('/gallery/'+encodeURIComponent(p.cover.image_id)+'/content'))+'">':'<canvas aria-hidden="true" data-art="'+art+'"'+(feature?' data-feature':'')+'></canvas>';
}
const projectLink=id=>hashLink('project',{id});
export function projectCards(list){
  return '<div class="cards" id="projects-list">'+list.map(p=>'<a class="project-card" href="'+esc(projectLink(p.id))+'" data-search="'+esc((p.name+' '+kindName(p.kind)).toLowerCase())+'"><div class="cover">'+cover(p)+'<span class="cover-tag">'+esc(kindName(p.kind))+'</span></div><div class="cardbody"><div class="cardtitle"><h3>'+esc(p.name)+'</h3><span aria-hidden="true">→</span></div><div class="cardmeta">'+esc(Object.entries(p.env??{}).map(([k,v])=>k+' '+v).slice(0,2).join(' · ')||t('项目环境','Project environment'))+'</div><div class="cardfoot"><span>'+esc(t('首选设备','Preferred device')+' · '+preferenceLabel(p))+'</span><span>'+esc(p.owner)+'</span></div></div></a>').join('')+'</div><p data-none="projects" hidden>'+t('没有匹配的项目','No matching projects')+'</p>';
}
export function projectsView(ctx){
  return title(t('我的项目','My projects'),'',btn('project-new',t('创建项目','Create project'),'',true))+
    (ctx.projects.length?'<label class="filterbox"><input type="search" data-filter="projects" placeholder="'+t('搜索我的项目','Search my projects')+'"></label>'+projectCards(ctx.projects):empty(t('还没有项目。创建项目后即可保存代码、选用软件包和运行任务。','Create a project to save files, select packages and run jobs.')));
}
export async function filesView(p,path,signal){
  const {entries}=await api(projectPath(p.id)+'/files',{query:{path},signal});
  const parts=path.split('/').filter(Boolean);
  const browse=dir=>hashLink('project',{id:p.id,tab:'files',dir});
  return '<div class="sectionhead file-head"><nav class="live-path" aria-label="'+t('目录','Directory')+'"><a href="'+esc(browse(''))+'">'+esc(p.name)+'</a>'+parts.map((name,i)=>' / <a href="'+esc(browse(parts.slice(0,i+1).join('/')))+'">'+esc(name)+'</a>').join('')+'</nav><div class="actions">'+btn('file-upload',t('上传文件','Upload file'))+btn('folder-new',t('新建文件夹','New folder'))+btn('file-new',t('新建文件','New file'),'',true)+'</div></div>'+
    (entries.length?'<div class="live-files">'+entries.map(f=>{
      const next=childPath(path,f.name),dir=f.kind==='folder',url=dir?browse(next):hashLink('editor',{id:p.id,path:next});
      return '<div><a href="'+esc(url)+'"><span class="live-file-symbol" aria-hidden="true">'+(dir?'⌑':'‹›')+'</span><strong>'+esc(f.name)+'</strong><small>'+(dir?t('文件夹','Folder'):humanBytes(f.size))+'</small></a>'+
        (dir||!f.name.toLowerCase().endsWith('.py')?'':btn('job-new',t('运行','Run'),next))+(dir?'':'<a class="file-download" download href="'+esc(endpoint(projectPath(p.id)+'/download',{path:next}))+'" aria-label="'+esc(t('下载 ','Download ')+f.name)+'">↓</a>')+'</div>';
    }).join('')+'</div>':empty(t('这个文件夹是空的。','This folder is empty.')));
}
export async function projectAction(k,ctx){
  const {project,route,navigate,refresh}=ctx;
  if(k==='project-new'){
    const result=await Promise.allSettled([api('/packages',{query:{scope:'shared'}}),api('/gallery',{query:{scope:'shared'}}),api('/compute'),runtimeCatalog(ctx.signal)]);
    const [pkgs,images]=['packages','images'].map((key,i)=>result[i].status==='fulfilled'?(result[i].value[key]??[]):[]);
    const snapshot=result[2].status==='fulfilled'?result[2].value:{};
    const devices=snapshot.capabilities?.project_device_preferences?deviceOptions(snapshot):[['cpu','CPU']];
    const catalog=result[3].status==='fulfilled'?result[3].value:{default:'default',runtimes:[{id:'default'}]};
    const fields=field(t('项目名称','Project name'),input('name','','text','required maxlength="64" autocomplete="off"'))+
      field(t('项目类型','Project type'),select('kind',['robot','turbine','chips','general'].map(k=>[k,kindName(k)]),'general'))+
      field(t('Python 解释器','Python interpreter'),select('runtime_id',catalog.runtimes.map(r=>[r.id,runtimeLabel(r)]),catalog.default))+
      '<div class="live-form-grid">'+field(t('首选计算设备','Preferred device'),select('preferred_device',devices,'cpu'))+
      field(t('公共环境版本','Shared package version'),select('package_id',[['',t('稍后选择','Choose later')],...pkgs.filter(x=>x.scope==='shared').map(x=>[x.id,x.name+' '+x.version])],''))+'</div>'+
      field(t('项目封面','Project cover'),select('cover',[['',t('项目默认封面','Default project cover')],...images.filter(x=>x.scope==='shared').map(x=>[x.id,x.label]),['__upload',t('上传自己的图片','Upload a custom image')]],''))+
      '<div data-custom hidden>'+field(t('图片文件','Image file'),'<input name="custom" type="file" accept="image/jpeg,image/png,image/webp" disabled required>')+'</div>'+
      result.filter(r=>r.status==='rejected').map(r=>'<p class="live-hint">'+esc(r.reason.message)+'</p>').join('');
    modal({name:t('创建项目','Create project'),fields,submit:t('创建项目','Create project'),onChange:f=>{
      const custom=val(f,'cover')==='__upload';f.querySelector('[data-custom]').hidden=!custom;f.elements.custom.disabled=!custom;
    },onSave:async f=>{
      const requested=val(f,'cover'),coverId=requested==='__upload'?'':requested,pkg=val(f,'package_id');
      const p=await api('/projects',{method:'POST',body:{name:val(f,'name').trim(),kind:val(f,'kind'),...(val(f,'runtime_id')==='default'?{}:{runtime_id:val(f,'runtime_id')}),...(val(f,'preferred_device')==='cpu'?{}:{preferred_device:val(f,'preferred_device')}),cover:coverId?{image_id:coverId}:null}});
      const errors=[];
      if(requested==='__upload')try{
        const file=f.elements.custom.files[0],item=await api('/gallery/upload',{method:'POST',query:{scope:'project',project_id:p.id,filename:file.name,label:file.name},raw:file});
        const id=(item.image??item).id;if(!id)throw Error(t('服务器未返回图片编号。','The image ID was not returned.'));
        await api(projectPath(p.id),{method:'PATCH',body:{cover:{image_id:id}}});
      }catch(e){errors.push(e.message)}
      if(pkg)try{await api(projectPath(p.id)+'/packages',{method:'POST',body:{package_id:pkg}})}catch(e){errors.push(e.message)}
      navigate('project',{id:p.id});
      toast(errors.length?t('项目已创建，部分设置需要重试。','Project created. Some settings need to be retried.')+' '+errors.join(' · '):t('项目已创建','Project created'));
    }});return;
  }
  if(k==='project-settings'){
    const snap=await api('/compute',{signal:ctx.signal}).catch(()=>({})),current=preferredDevice(project);
    const devices=project.preferred_device!=null||snap.capabilities?.project_device_preferences?deviceOptions(snap):[[current,preferenceLabel(project)]];
    if(!devices.some(([id])=>id===current))devices.unshift([current,preferenceLabel(project)+(current==='legacy'?'':' · '+t('当前不可调度','Currently unavailable'))]);
    modal({name:t('项目设置','Project settings'),fields:field(t('项目名称','Project name'),input('name',project.name,'text','required maxlength="64"'))+
      field(t('项目类型','Project type'),select('kind',['robot','turbine','chips','general'].map(k=>[k,kindName(k)]),project.kind))+
      field(t('首选计算设备','Preferred device'),select('preferred_device',devices,current)),onSave:async f=>{const device=val(f,'preferred_device');
        await api(projectPath(project.id),{method:'PATCH',body:{name:val(f,'name').trim(),kind:val(f,'kind'),...(device===current?{}:{preferred_device:device})}});await refresh()}});return;
  }
  const dir=route.p.get('dir')??'';
  if(k==='file-new'){navigate('editor',{id:project.id,dir,new:'1'});return}
  if(k==='file-upload'){
    modal({name:t('上传项目文件','Upload project file'),fields:field(t('本地文件','Local file'),'<input name="upload" type="file" required>'),submit:t('上传','Upload'),onSave:async f=>{
      const file=f.elements.upload.files[0];await api(projectPath(project.id)+'/upload',{method:'POST',query:{path:childPath(dir,file.name)},raw:file});await refresh()}});return;
  }
  if(k==='folder-new'){
    modal({name:t('新建文件夹','New folder'),fields:field(t('文件夹名称','Folder name'),input('name','','text','required maxlength="120"')),
      onSave:async f=>{const name=val(f,'name').trim();if(/[\\/]/.test(name)||['.','..',''].includes(name))throw Error(t('请输入单个文件夹名称。','Enter a single folder name.'));
        await api(projectPath(project.id)+'/folders',{method:'POST',body:{path:childPath(dir,name)}});await refresh()}});return;
  }
}
