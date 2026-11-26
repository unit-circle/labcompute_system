import {api,endpoint,projectPath,runtimeLabel,t,esc,title,btn,empty,field,input,select,val,humanBytes,modal,toast,external} from './live-base.js';

const shared=()=>t('整机公共库','Server-wide library');
const privateScope=()=>t('我的项目','My project');
const uploadField=(name,accept)=>'<input type="file" name="'+name+'" accept="'+accept+'" required>';
const optionalProject=(id)=>id?{project_id:id}:{scope:'shared'};
export function imageUrl(item){
  if(!item?.url)return '';
  try{
    const url=new URL(item.url,location.origin);
    return url.origin===location.origin&&url.pathname.startsWith('/api/gallery/')?url.pathname+url.search:'';
  }catch{return ''}
}
export async function packageView(ctx,project){
  const {user,route,signal}=ctx,projects=ctx.projects??[];
  const target=project?.id??route.p.get('target')??'';
  const response=await api('/packages',{query:optionalProject(target),signal});
  const interpreterText=project?runtimeLabel({id:project.runtime_id||'default',python:project.runtime_python}):'';
  const runtimeWarning={
    changed:t('站点已更改此解释器配置。请联系管理员恢复项目原先选择的版本。','This runtime profile has changed. Ask an administrator to restore the version selected for this project.'),
    missing:t('站点已移除此解释器。请联系管理员恢复该配置。','This runtime profile was removed. Ask an administrator to restore it.'),
    unavailable:t('服务器暂时无法读取解释器配置或镜像。','The server cannot read the runtime configuration or image.')
  }[project?.runtime_status];
  const selected=new Set(response.selected??[]),packages=(response.packages??[]).filter(item=>target||item.scope==='shared');
  const actions=btn('pkg-import',t('添加软件包','Add package'),target,true);
  const heading=project?'<div class="sectionhead"><h2>'+t('环境与软件包','Environment & packages')+'</h2>'+actions+'</div>':title(t('软件包','Packages'),t('导入新的发行包，或选用已保存的版本。','Import a distribution or reuse a saved version.'),actions);
  const selectTarget=project?'':'<div class="live-filters">'+field(t('查看范围','Show packages for'),select('catalog-target',[['',shared()],...projects.map(p=>[p.id,p.name])],target,'data-change="catalog-target"'))+'</div>';
  return heading+selectTarget+(runtimeWarning?'<p class="live-problem" role="status">'+esc(runtimeWarning)+'</p>':'')+
    (project?'<dl class="live-facts"><div><dt>'+t('Python 解释器','Python interpreter')+'</dt><dd>'+esc(interpreterText)+'</dd></div><div><dt>'+t('项目环境','Project environment')+'</dt><dd>'+esc(Object.entries(project.env??{}).map(([k,v])=>k+' '+v).join(' · ')||t('尚未选择软件包','No packages selected'))+'</dd></div></dl>':'')+
    (packages.length?'<div class="live-sectionhead"><label class="filterbox"><input type="search" data-filter="packages" placeholder="'+t('搜索软件包或文件名','Search package or filename')+'"></label></div><div class="live-list" id="packages-list">'+packages.map(p=>{
      const scope=p.scope==='shared'?shared():privateScope();
      return '<article class="live-row" data-search="'+esc((p.name+' '+p.filename).toLowerCase())+'"><span class="pkg-mark">'+esc((p.name??'?').slice(0,2))+'</span><div class="row-major"><strong>'+esc(p.name)+' <b class="mono">'+esc(p.version)+'</b></strong><small>'+esc(p.filename)+'</small><small>'+esc(scope)+' · '+humanBytes(p.size)+'</small></div>'+
        '<div class="actions"><a class="btn" href="'+esc(endpoint('/packages/'+encodeURIComponent(p.id)+'/download'))+'" download>'+t('下载文件','Download')+'</a>'+
        (selected.has(p.id)?'<span class="live-pill good">'+t('项目已选用','Selected')+'</span>'+btn('pkg-remove',t('取消选用','Deselect'),p.id):(projects.length||project?btn('pkg-select',t('选用此版本','Use this version'),p.id,false,p.scope==='project'?'data-private-project="'+esc(p.project_id)+'"':''):''))+'</div></article>';
    }).join('')+'</div><p hidden data-none="packages">'+t('没有匹配的软件包','No matching packages')+'</p>':empty(t('这个范围内还没有安装包。','There are no packages in this scope.')));
}
function scopeControls(projects,canShare,preferred){
  const isShared=canShare&&!preferred;
  return (canShare?field(t('保存位置','Destination'),select('scope',[['shared',shared()],['project',privateScope()]],isShared?'shared':'project')):'')+
    '<div data-target-wrap>'+field(t('目标项目','Target project'),select('project_id',projects.map(p=>[p.id,p.name]),preferred??'', 'required'))+'</div>';
}
function adaptForm(f){
  const projectScope=val(f,'scope')!=='shared';
  const target=f.querySelector('[data-target-wrap]');if(target){target.hidden=!projectScope;f.elements.project_id.disabled=!projectScope}
  const source=val(f,'source');
  f.querySelectorAll('[data-source]').forEach(el=>{const show=el.dataset.source===source;el.hidden=!show;el.querySelectorAll('input').forEach(input=>input.disabled=!show)});
  f.querySelector('[type=submit]').disabled=projectScope&&f.elements.project_id&&!val(f,'project_id');
}
function projectPick(projects,id){return field(t('目标项目','Target project'),select('project_id',projects.map(p=>[p.id,p.name]),id,'required'))}
export async function assetsAction(k,id,ctx,privateProjectId){
  const {user,projects,project,route,refresh,navigate}=ctx;
  const admin=user.role==='owner'||user.role==='admin',preferred=project?.id??route.p.get('target')??'';
  if(k==='pkg-import'){
    if(!projects.length&&!admin){navigate('projects');toast(t('请先创建一个项目。','Create a project first.'));return}
    const fields=field(t('安装包来源','Distribution source'),select('source',[['url',t('下载链接','Download link')],['file',t('本地上传','Local upload')]],'url'))+
      '<div data-source="url">'+field(t('安装包 HTTPS 直链','HTTPS archive URL'),input('url','','url','required placeholder="https://…/package-1.0.0-py3-none-any.whl"'))+'</div>'+
      '<div data-source="file">'+field(t('选择安装包文件','Choose distribution file'),uploadField('archive','.whl,.tar.gz,.zip'))+'</div>'+
      scopeControls(projects,admin,preferred)+'<p class="live-hint">'+t('服务器会读取实际文件。项目环境准备完成后即可选用。','The server reads the archive and prepares the selected project environment.')+'</p>';
    modal({name:t('添加软件包','Add package'),fields,submit:t('导入安装包','Import distribution'),init:(_d,f)=>adaptForm(f),onChange:adaptForm,onSave:async f=>{
      const scope=val(f,'scope')||'project',project_id=scope==='project'?val(f,'project_id'):undefined;
      let result;
      if(val(f,'source')==='url')result=await api('/packages/import',{method:'POST',body:{url:val(f,'url').trim(),scope,project_id}});
      else{const file=f.elements.archive.files[0];if(!file)throw Error(t('请选择安装包。','Choose a distribution file.'));
        result=await api('/packages/upload',{method:'POST',query:{scope,project_id,filename:file.name},raw:file})}
      if(result.selection_changed){
        toast(t('安装包已保存。传输期间你已更改此包的选择，要切换请点击“选用此版本”。','Archive saved. Your selection changed during transfer. Choose “Use this version” to switch.'));
      }else{
        toast(result.preparation_error?t('安装包已保存，环境准备失败。可点击“选用此版本”重试。','Archive saved. Choose “Use this version” to retry preparation.')+' '+result.preparation_error:t('安装包已保存','Distribution saved'));
      }
      if(!project&&project_id&&preferred!==project_id)navigate('packages',{target:project_id});else await refresh();
    }});return;
  }
  if(k==='pkg-remove'){
    if(!preferred)return;
    modal({name:t('取消选用软件包','Deselect package'),fields:'<p>'+t('这会重新准备项目环境，其他软件包仍然依赖的版本会被保留。','The project environment will be rebuilt. Versions required by other packages remain available.')+'</p>',submit:t('取消选用','Deselect'),onSave:async()=>{
      await api(projectPath(preferred)+'/packages/'+encodeURIComponent(id),{method:'DELETE'});await refresh()}});return;
  }
  if(k==='pkg-select'){
    const allowed=project?[project]:privateProjectId?projects.filter(p=>p.id===privateProjectId):projects;
    modal({name:t('选用软件包版本','Use package version'),fields:projectPick(allowed,preferred),submit:t('应用到项目','Apply to project'),onSave:async f=>{
      const target=val(f,'project_id');await api(projectPath(target)+'/packages',{method:'POST',body:{package_id:id}});
      if(!project)navigate('packages',{target});else await refresh();toast(t('项目环境已更新','Project environment updated'))}});return;
  }
  if(k==='gallery-upload'){
    if(!admin&&!projects.length){navigate('projects');toast(t('请先创建一个项目。','Create a project first.'));return}
    modal({name:t('添加图片','Add image'),fields:field(t('图片名称','Image label'),input('label','','text','required maxlength="80"'))+
      field(t('图片文件','Image file'),uploadField('image','image/jpeg,image/png,image/webp'))+scopeControls(projects,admin,preferred),
      init:(_d,f)=>adaptForm(f),onChange:adaptForm,onSave:async f=>{const file=f.elements.image.files[0],scope=val(f,'scope')||'project',target=scope==='project'?val(f,'project_id'):undefined;
        await api('/gallery/upload',{method:'POST',query:{scope,project_id:target,filename:file.name,label:val(f,'label').trim()},raw:file});
        if(!project&&target&&preferred!==target)navigate('gallery',{target});else await refresh()}});return;
  }
  if(k==='gallery-edit'){
    const {images}=await api('/gallery',{query:optionalProject(preferred)}),item=images.find(i=>i.id===id);if(!item)return;
    modal({name:t('重命名图片','Rename image'),fields:field(t('图片名称','Image label'),input('label',item.label,'text','maxlength="80" required')),
      onSave:async f=>{await api('/gallery/'+encodeURIComponent(id),{method:'PATCH',body:{label:val(f,'label').trim()}});await refresh()}});return;
  }
  if(k==='gallery-remove'){
    modal({name:t('移除图片','Remove image'),fields:'<p>'+t('确认从图片库中移除这张图片？','Remove this image from the library?')+'</p>',submit:t('确认移除','Remove'),onSave:async()=>{await api('/gallery/'+encodeURIComponent(id),{method:'DELETE'});await refresh()}});return;
  }
  if(k==='project-cover'){
    const {images}=await api('/gallery',{query:{project_id:project.id}});
    const choices=[['',t('项目默认封面','Default project cover')],...images.map(i=>[i.id,i.label]),['__upload',t('上传自己的图片','Upload a custom image')]];
    const toggle=f=>{const local=val(f,'image_id')==='__upload';f.querySelector('[data-custom]').hidden=!local;f.elements.custom.disabled=!local};
    modal({name:t('更换项目封面','Change project cover'),fields:field(t('项目封面','Cover'),select('image_id',choices,project.cover?.image_id??''))+'<div data-custom>'+field(t('图片文件','Image file'),uploadField('custom','image/jpeg,image/png,image/webp'))+'</div>',
      init:(_d,f)=>toggle(f),onChange:toggle,onSave:async f=>{
        let imageId=val(f,'image_id');
        if(imageId==='__upload'){const file=f.elements.custom.files[0];const item=await api('/gallery/upload',{method:'POST',query:{scope:'project',project_id:project.id,filename:file.name,label:file.name},raw:file});imageId=(item.image??item).id;if(!imageId)throw Error(t('服务器未返回图片编号。','The image ID was not returned.'))}
        await api(projectPath(project.id),{method:'PATCH',body:{cover:imageId?{image_id:imageId}:null}});await refresh()}});
  }
}
export async function galleryView(ctx){
  const {user,route,projects,signal}=ctx,target=route.p.get('target')??'',response=await api('/gallery',{query:optionalProject(target),signal});
  const images=(response.images??[]).filter(item=>target||item.scope==='shared');
  return title(t('图片库','Image library'),t('为项目选择公共图片或保存自己的封面。','Choose a shared image or store a private project cover.'),btn('gallery-upload',t('添加图片','Add image'),'',true))+
    '<div class="live-filters">'+field(t('查看范围','Show images for'),select('gallery-target',[['',t('公共图库','Shared gallery')],...projects.map(p=>[p.id,p.name])],target,'data-change="gallery-target"'))+'</div>'+
    (images?.length?'<div class="live-tiles">'+images.map(i=>'<article class="live-card cover-tile"><img loading="lazy" alt="" src="'+esc(imageUrl(i))+'"><div><h3>'+esc(i.label)+'</h3><p>'+esc(i.scope==='shared'?t('公共图片','Shared image'):privateScope())+'</p>'+
      ((i.scope==='shared'?user.role!=='member':projects.some(p=>p.id===i.project_id))?'<div class="actions">'+btn('gallery-edit',t('重命名','Rename'),i.id)+btn('gallery-remove',t('移除','Remove'),i.id)+'</div>':'')+'</div></article>').join('')+'</div>':empty(t('这个范围内还没有图片。','There are no images in this scope.')));
}
