import {api,endpoint,projectPath,runtimeCatalog,runtimeLabel,t,esc,title,btn,link,hashLink,field,input,select,val,humanBytes,localTime,modal,toast,empty} from './live-base.js';
import {coverPicker,projectPhoto,selectedCover,updateCoverPicker} from './live-project-covers.js';

export const kindName=k=>({robot:t('机器人仿真','Robotics'),turbine:t('机械装配','Mechanical assembly'),chips:t('视觉识别','Computer vision'),general:t('通用计算','General compute')})[k]??k;
export const childPath=(dir,name)=>dir?dir+'/'+name:name;
export const parentPath=path=>path.split('/').slice(0,-1).join('/');
export const preferredDevice=p=>p.preferred_device??(p.gpu==null?'cpu':'legacy');
export function preferenceLabel(p){
  const device=preferredDevice(p);
  if(device==='cpu')return 'CPU';
  if(device==='auto')return t('自动分配 GPU','Automatic GPU allocation');
  if(device==='legacy')return p.preferred_device==null?'GPU '+p.gpu+' · '+t('按编号保存','Saved by index'):
    t('原 GPU 编号 ','Previous GPU index ')+p.gpu+' · '+t('待确认','Needs confirmation');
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

function projectDevicePicker(ctx,snapshot,project){
  const capabilities=snapshot?.capabilities;
  const stable=ctx.detectedGpuPreferences||capabilities?.project_device_preferences===true||project?.preferred_device!=null;
  const indexed=!stable&&typeof capabilities?.slurm==='boolean';
  const cards=new Map((snapshot?.gpus??[]).filter(card=>/^GPU-[A-Za-z0-9-]{1,64}$/.test(card.uuid)).map(card=>[card.uuid,card]));
  const bound=new Set((snapshot?.gpu_choices??[]).map(item=>item.uuid));
  const options=[['cpu','CPU']];
  if(stable)options.push(['auto',t('GPU · 自动分配','GPU · automatic allocation')]);
  let unbound=false,ambiguousIndex=false;
  const indexes=new Map();
  if(indexed)for(const card of cards.values())indexes.set(card.index,(indexes.get(card.index)??0)+1);
  for(const [uuid,card] of cards){
    const hasIndex=Number.isInteger(card.index)&&card.index>=0&&card.index<4096;
    const name=[hasIndex?'GPU '+card.index:uuid,card.name].filter(Boolean).join(' · ');
    if(stable){
      if(bound.has(uuid))options.push([uuid,name]);
      else{
        unbound=true;
        if(ctx.detectedGpuPreferences)options.push([uuid,name+' · '+t('待绑定','Binding required')]);
      }
    }else if(indexed&&hasIndex){
      if(indexes.get(card.index)===1)options.push(['index:'+card.index,name]);
      else ambiguousIndex=true;
    }
  }
  let current=project?preferredDevice(project):'cpu';
  if(indexed&&current==='legacy')current='index:'+project.gpu;
  if(!options.some(([key])=>key===current)){
    options.unshift([current,preferenceLabel(project)+(current==='legacy'?'':' · '+t('保留原选择','Keep saved preference'))]);
  }
  const notes=[];
  if(!snapshot||!Array.isArray(snapshot.gpus)){
    notes.push(t('设备清单暂时读不到，重新打开此窗口可重试。','The device list is unavailable. Reopen this window to retry.'));
  }else if(!cards.size){
    notes.push(snapshot.errors?.includes('nvidia_smi_unavailable')
      ?t('无法读取 NVIDIA 驱动的设备清单。','Could not read the device list from the NVIDIA driver.')
      :t('本次采样未发现 GPU。','No GPU was detected in this sample.'));
  }
  if(indexed){
    if(ambiguousIndex)notes.push(t('多张显卡报告了相同编号，暂时无法按此编号选卡。','Multiple GPUs report the same index. This index cannot be selected.'));
    notes.push(t('此版服务按显卡编号保存首选，提交任务时仍需确认。升级门户服务后可使用自动分配。',
      'This server saves a GPU index. Confirm the device when submitting a job. Upgrade the portal service for automatic allocation.'));
  }else if(!stable){
    notes.push(t('暂时无法确认服务器支持哪些 GPU 设置。','The server’s supported GPU settings could not be confirmed.'));
  }else if(capabilities?.slurm===false){
    notes.push(t('Slurm 尚未接入。可先保存 GPU 首选，运行任务时需要调度服务，指定显卡还需完成绑定。',
      'Slurm is offline. You can save a GPU preference now. Running a job requires the scheduler and a device binding for a specific GPU.'));
  }else if(unbound){
    notes.push(ctx.detectedGpuPreferences
      ?t('标有“待绑定”的显卡可保存为首选，管理员完成调度绑定后即可用于任务。',
        'You can save a GPU marked “Binding required”. An administrator must bind it to the scheduler before it can run jobs.')
      :t('此版服务仅支持指定已绑定的显卡，也可选择自动分配 GPU。',
        'This version accepts individual GPUs with a scheduler binding. Automatic allocation is also available.'));
  }
  const hint=notes.length?'<p id="project-device-help" class="live-hint">'+esc(notes.join(' '))+'</p>':'';
  const control=field(t('首选计算设备','Preferred device'),select('preferred_device',options,current,hint?'aria-describedby="project-device-help"':''));
  function changes(value){
    if(value===current)return {};
    if(value.startsWith('index:'))return {gpu:Number(value.slice(6))};
    if(stable)return {preferred_device:value};
    return {gpu:null};
  }
  return {control,hint,changes};
}
export {projectPhoto as cover};
const projectLink=id=>hashLink('project',{id});
export function projectCards(list){
  return '<div class="cards" id="projects-list">'+list.map(p=>'<a class="project-card" href="'+esc(projectLink(p.id))+'" data-search="'+esc((p.name+' '+kindName(p.kind)).toLowerCase())+'"><div class="cover">'+projectPhoto(p)+'<span class="cover-tag">'+esc(kindName(p.kind))+'</span></div><div class="cardbody"><div class="cardtitle"><h3>'+esc(p.name)+'</h3><span aria-hidden="true">→</span></div><div class="cardmeta">'+esc(Object.entries(p.env??{}).map(([k,v])=>k+' '+v).slice(0,2).join(' · ')||t('项目环境','Project environment'))+'</div><div class="cardfoot"><span>'+esc(t('首选设备','Preferred device')+' · '+preferenceLabel(p))+'</span><span>'+esc(p.owner)+'</span></div></div></a>').join('')+'</div><p data-none="projects" hidden>'+t('没有匹配的项目','No matching projects')+'</p>';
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
        (dir||!f.name.toLowerCase().endsWith('.py')?'':btn('file-run',t('运行','Run'),next))+(dir?'':'<a class="file-download" download href="'+esc(endpoint(projectPath(p.id)+'/download',{path:next}))+'" aria-label="'+esc(t('下载 ','Download ')+f.name)+'">↓</a>')+'</div>';
    }).join('')+'</div>':empty(t('这个文件夹是空的。','This folder is empty.')));
}
function cudaPicker(versions,current=''){
  const items=[['',t('使用运行环境默认设置','Use runtime default')],...(versions??[]).map(v=>[v,'CUDA Toolkit '+v])];
  if(current&&!items.some(([v])=>v===current))items.push([current,'CUDA '+current+' · '+t('未检测到','Unavailable')]);
  return field('CUDA Toolkit',select('cuda_toolkit',items,current))+'<p class="live-hint">'+t('只有编译 CUDA 源码或 PyTorch 扩展时，才需要选择已安装的 Toolkit。编译扩展时，优先匹配项目中 torch.version.cuda 的版本。','Select an installed toolkit when compiling CUDA code or PyTorch extensions. For extensions, prefer the version matching torch.version.cuda in this project.')+'</p>';
}
export async function projectAction(k,ctx){
  const {project,route,navigate,refresh}=ctx;
  if(k==='project-new'){
    const result=await Promise.allSettled([api('/packages',{query:{scope:'shared'}}),api('/gallery',{query:{scope:'shared'}}),api('/compute'),runtimeCatalog(ctx.signal),api('/compute/software',{signal:ctx.signal})]);
    const [pkgs,images]=['packages','images'].map((key,i)=>result[i].status==='fulfilled'?(result[i].value[key]??[]):[]);
    if(ctx.signal.aborted)return;
    const picker=projectDevicePicker(ctx,result[2].status==='fulfilled'?result[2].value:null);
    const catalog=result[3].status==='fulfilled'?result[3].value:{default:'default',runtimes:[{id:'default'}]};
    const fields=field(t('项目名称','Project name'),input('name','','text','required maxlength="64" autocomplete="off"'))+
      '<div class="live-form-grid">'+field(t('项目类型','Project type'),select('kind',['robot','turbine','chips','general'].map(k=>[k,kindName(k)]),'general'))+
      field(t('Python 解释器','Python interpreter'),select('runtime_id',catalog.runtimes.map(r=>[r.id,runtimeLabel(r)]),catalog.default))+'</div>'+
      picker.control+picker.hint+cudaPicker(result[4].value?.toolkits)+
      field(t('公共环境版本','Shared package version'),select('package_id',[['',t('稍后选择','Choose later')],...pkgs.filter(x=>x.scope==='shared').map(x=>[x.id,x.name+' '+x.version])],''))+
      coverPicker({kind:'general'},images.filter(x=>x.scope==='shared'))+
      result.filter((r,i)=>r.status==='rejected'&&i!==2).map(r=>'<p class="live-hint">'+esc(r.reason.message)+'</p>').join('');
    modal({name:t('创建项目','Create project'),fields,submit:t('创建项目','Create project'),onChange:updateCoverPicker,onSave:async f=>{
      const requested=val(f,'cover'),pkg=val(f,'package_id');
      const p=await api('/projects',{method:'POST',body:{name:val(f,'name').trim(),kind:val(f,'kind'),...(val(f,'runtime_id')==='default'?{}:{runtime_id:val(f,'runtime_id')}),cuda_toolkit:val(f,'cuda_toolkit'),...picker.changes(val(f,'preferred_device')),cover:selectedCover(requested)}});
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
    const [snapshot,software]=await Promise.all([api('/compute',{signal:ctx.signal}).catch(()=>null),api('/compute/software',{signal:ctx.signal}).catch(()=>null)]);
    if(ctx.signal.aborted)return;
    const picker=projectDevicePicker(ctx,snapshot,project);
    modal({name:t('项目设置','Project settings'),fields:field(t('项目名称','Project name'),input('name',project.name,'text','required maxlength="64"'))+
      field(t('项目类型','Project type'),select('kind',['robot','turbine','chips','general'].map(k=>[k,kindName(k)]),project.kind))+
      picker.control+picker.hint+cudaPicker(software?.toolkits,project.cuda_toolkit)+
      '<div class="project-delete-row">'+btn('project-delete',t('删除项目','Delete project'))+'</div>',onSave:async f=>{
        await api(projectPath(project.id),{method:'PATCH',body:{name:val(f,'name').trim(),kind:val(f,'kind'),cuda_toolkit:val(f,'cuda_toolkit'),...picker.changes(val(f,'preferred_device'))}});await refresh()}});return;
  }
  if(k==='project-delete'){
    const fields='<p>'+t('将永久删除项目','Permanently delete project')+' <strong>'+esc(project.name)+'</strong> '+
      t('及其文件、训练记录、项目环境和项目专属的软件包与图片。','and its files, job history, project environment, private packages and images.')+'</p>'+
      field(t('输入完整项目名称以确认','Enter the full project name to confirm'),input('confirm','','text','required autocomplete="off"'));
    modal({name:t('删除项目','Delete project'),fields,submit:t('永久删除项目','Permanently delete project'),init:(_d,f)=>{
      const button=f.querySelector('[type=submit]');
      button.classList.add('project-delete-confirm');
      button.disabled=true;
      f.elements.confirm.addEventListener('input',()=>{button.disabled=val(f,'confirm')!==project.name});
    },onSave:async f=>{
      await api(projectPath(project.id),{method:'DELETE',body:{confirm:val(f,'confirm')}});
      navigate('projects');toast(t('项目已删除','Project deleted'));
    }});return;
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
