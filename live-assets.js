import {api,endpoint,projectPath,runtimeCatalog,runtimeLabel,t,esc,title,btn,empty,field,input,select,val,humanBytes,modal,toast,external,canManageLab} from './live-base.js';
import {computeAction} from './live-compute.js';
import {packageMark} from './package-marks.js';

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
const aliases={torch:'pytorch', 'opencv-python':'opencv cv2','opencv-python-headless':'opencv cv2','scikit-learn':'sklearn',pillow:'pil','beautifulsoup4':'bs4','pyyaml':'yaml'};
function searchText(name,details){
  return esc([name,aliases[name.toLowerCase()]||'',details].join(' ').toLowerCase());
}
function searchField(key){
  const label=t('搜索包名、别名或版本','Search name, alias or version');
  return '<label class="catalog-search"><span aria-hidden="true">⌕</span><input type="search" data-filter="'+key+'" aria-label="'+label+'" placeholder="'+label+' · torch, PyTorch…"><kbd>/</kbd></label>';
}
function pager(key){
  return '<div class="catalog-pages" data-pager="'+key+'"><span role="status"></span><div>'+btn('catalog-prev',t('上一页','Previous'),key)+btn('catalog-next',t('下一页','Next'),key)+'</div></div>';
}
export function filterCatalog(key,offset=0,reset=false){
  const list=document.getElementById(key+'-list'),input=document.querySelector('[data-filter="'+key+'"]'),bar=document.querySelector('[data-pager="'+key+'"]');
  if(!list||!input||!bar)return;
  const terms=input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows=[...list.children];
  const matches=rows.filter(row=>terms.every(term=>row.dataset.search.includes(term)));
  const rank=row=>{
    if(!terms.length)return 0;
    const name=row.dataset.name,alias=aliases[name]||'';
    return [name,alias].includes(terms[0])?0:name.startsWith(terms[0])?1:2;
  };
  matches.sort((a,b)=>rank(a)-rank(b)||a.dataset.name.localeCompare(b.dataset.name));

  const limit=12,pages=Math.max(1,Math.ceil(matches.length/limit));
  const page=reset?0:Math.max(0,Math.min(pages-1,Number(list.dataset.page||0)+offset));
  list.dataset.page=page;
  const visible=new Set(matches.slice(page*limit,(page+1)*limit));
  for(const row of rows)row.hidden=!visible.has(row);
  list.prepend(...visible);
  for(const row of visible){
    const picker=row.querySelector('[data-change="archive-version"]');
    if(!picker||!terms.length)continue;
    const archives=[...row.querySelectorAll('[data-archive]')];
    const relevant=archives.filter(item=>terms.every(term=>item.dataset.buildSearch.includes(term)));
    if(relevant.length&&!relevant.some(item=>item.dataset.archive===picker.value)){
      picker.value=relevant[0].dataset.archive;
      for(const item of archives)item.hidden=item.dataset.archive!==picker.value;
    }
  }
  bar.querySelector('span').textContent=(matches.length?(page*limit+1)+'–'+Math.min(matches.length,(page+1)*limit)+' / ':'')+matches.length+' '+t('个软件包','packages');
  const buttons=bar.querySelectorAll('button');buttons[0].disabled=!page;buttons[1].disabled=page+1>=pages;
  bar.querySelector('div').hidden=pages===1;
  document.querySelector('[data-none="'+key+'"]').hidden=matches.length!==0;
}
function installedPanel(data){
  const packages=data?.packages??[];
  const sources={base:t('基础解释器','Base interpreter'),selected:t('项目选用','Project selection'),dependency:t('项目依赖','Project dependency')};
  let notice='';
  if(!data||data.base_status!=='ready')notice=t('暂未读取到基础解释器的包清单。','Base interpreter inventory unavailable.');
  if(data?.project_status&&data.project_status!=='ready')notice=t('项目依赖清单暂不可用。','Project dependency inventory unavailable.');
  const heading='<div class="sectionhead"><h3>'+t('已安装的 Python 包','Installed Python packages')+' <span class="count">'+packages.length+'</span></h3>'+btn('refresh',t('重新读取','Refresh'))+'</div>';
  const warning=notice?'<p role="status" class="live-hint">'+esc(notice)+'</p>':'';
  if(!packages.length)return heading+warning+(notice?'':empty(t('当前环境没有已安装的发行包。','No distributions installed in this environment.')));
  return heading+warning+searchField('installed')+pager('installed')+
    '<div class="live-list installed-packages" id="installed-list" tabindex="0" aria-label="'+t('已安装包列表','Installed packages')+'">'+packages.map(p=>
      '<div class="live-row" data-name="'+esc(p.name.toLowerCase())+'" data-search="'+searchText(p.name,p.version)+'">'+packageMark(p.name)+'<strong class="row-major">'+esc(p.name)+'</strong><b class="mono">'+esc(p.version)+'</b><small>'+esc(sources[p.source]??p.source)+'</small></div>'
    ).join('')+'</div><p hidden data-none="installed">'+t('没有匹配的软件包','No matching packages')+'</p>';
}
function archiveGroups(packages,selected,canSelect,user){
  const groups=new Map();
  for(const item of packages){
    if(!groups.has(item.name))groups.set(item.name,[]);
    groups.get(item.name).push(item);
  }
  return [...groups].sort(([a],[b])=>a.localeCompare(b)).map(([name,items])=>{
    const current=items.find(p=>selected.has(p.id))??items[0];
    const versions=items.map(p=>[p.id,p.version+' · '+(p.filename.endsWith('.whl')?p.filename.split('-').slice(-3).join(' / ').replace(/\.whl$/,''):p.filename)+' · '+(p.scope==='shared'?shared():privateScope())]);
    const search=items.map(p=>p.name+' '+p.version+' '+p.filename).join(' ').toLowerCase();
    return '<article class="live-entry catalog-row" data-name="'+esc(name.toLowerCase())+'" data-search="'+searchText(name,search)+'">'+packageMark(name)+' <strong>'+esc(name)+'</strong>'+
      field(t('版本与构建','Version and build'),select('archive-version',versions,current.id,'data-change="archive-version"'))+
      items.map(p=>'<div data-archive="'+esc(p.id)+'" data-build-search="'+searchText(name,p.version+' '+p.filename)+'" '+(p.id===current.id?'':'hidden')+'><small>'+humanBytes(p.size)+'</small><div class="actions">'+
        '<a class="btn" href="'+esc(endpoint('/packages/'+encodeURIComponent(p.id)+'/download'))+'" download>'+t('下载文件','Download')+'</a>'+
        (selected.has(p.id)?btn('pkg-remove',t('取消选用','Deselect'),p.id):canSelect?btn('pkg-select',t('选用此版本','Use this version'),p.id,false,p.project_id?'data-private-project="'+esc(p.project_id)+'"':''):'')+
        (canManageLab(user)||p.scope==='project'?btn('pkg-delete',t('删除此版本','Delete this version'),p.id,false,'data-filename="'+esc(p.filename)+'"'):'')+'</div></div>').join('')+'</article>';
  }).join('');
}
export async function packageView(ctx,project){
  const {user,route,signal}=ctx,projects=ctx.projects??[];
  const target=project?.id??route.p.get('target')??'';
  if(!project&&route.view==='downloads'){
    return title(t('我的下载','My downloads'),t('软件包','Packages'))+'<section class="live-card transfer-panel" data-transfers><p data-transfer-error role="alert" hidden></p><p data-transfer-empty hidden>'+t('当前账号还没有下载记录。','No downloads for this account yet.')+'</p><div data-job-list></div></section>';
  }
  if(!project&&route.view==='runtimes'){
    const catalog=await runtimeCatalog(signal),chosen=route.p.get('runtime')||catalog.default||'default';
    const inventory=await api('/runtimes/'+encodeURIComponent(chosen)+'/packages',{signal});
    return title(t('解释器与已安装包','Interpreters & packages'),t('软件包','Packages'))+'<section class="live-card">'+field(t('服务器 Python 解释器','Server Python interpreter'),select('catalog-runtime',catalog.runtimes.map(r=>[r.id,runtimeLabel(r)]),chosen,'data-change="catalog-runtime"'))+installedPanel(inventory)+'</section>';
  }
  const [response,inventory]=await Promise.all([api('/packages',{query:optionalProject(target),signal}),project?api(projectPath(project.id)+'/environment',{signal}).catch(error=>{if(signal.aborted||error.status===401)throw error;return null}):null]);
  const interpreterText=project?runtimeLabel({id:project.runtime_id||'default',python:project.runtime_python,label:project.runtime_label}):'';
  const runtimeWarning={
    changed:t('服务器上的解释器配置已变更。可切换到可用版本，或联系管理员恢复原配置。','The server interpreter profile changed. Switch to an available version or ask an administrator to restore the original.'),
    missing:t('原解释器已移除。请切换到服务器上可用的 Python 版本。','The interpreter was removed. Choose an available Python interpreter on the server.'),
    unavailable:t('服务器暂时无法读取解释器配置或镜像。','The server cannot read the runtime configuration or image.')
  }[project?.runtime_status];
  const selected=new Set(response.selected??[]),packages=(response.packages??[]).filter(item=>target||item.scope==='shared');
  const manager=canManageLab(user),hasProject=Boolean(project||projects.length);
  const commandButton=!target&&manager?btn('pkg-shared-command',t('公共库命令行安装','Install to shared library')):hasProject?btn('pkg-terminal',t('项目命令行安装','Project terminal'),target):'';
  const actions='<div class="actions">'+(project?btn('pkg-runtime',t('切换解释器','Switch interpreter')):'')+commandButton+(manager||hasProject?btn('pkg-import',manager?t('添加软件包','Add package'):t('添加到我的项目','Add to my project'),target,true):'')+'</div>';
  const heading=project?'<div class="sectionhead"><h2>'+t('环境与软件包','Environment & packages')+'</h2>'+actions+'</div>':title(t('公共软件库','Package library'),'',actions);
  const selectTarget=project?'':'<div class="live-filters">'+field(t('查看范围','Show packages for'),select('catalog-target',[['',shared()],...projects.map(p=>[p.id,p.name])],target,'data-change="catalog-target"'))+'</div>';
  const usage=response.storage;
  const capacity=usage?.quota?'<p class="live-hint">'+t('公共库已用','Shared library usage')+' <strong>'+humanBytes(usage.bytes)+' / '+humanBytes(usage.quota)+'</strong> · '+t('磁盘可用','Free disk space')+' '+humanBytes(usage.free)+'</p>':'';
  const library=packages.length?'<section class="live-card catalog"><div class="catalog-tools">'+searchField('packages')+selectTarget+'</div>'+pager('packages')+'<div class="live-list" id="packages-list">'+archiveGroups(packages,selected,hasProject,user)+'</div><p hidden data-none="packages">'+t('没有匹配的软件包','No matching packages')+'</p></section>':empty(t('这个范围内还没有安装包。','There are no packages in this scope.'));
  return heading+(packages.length?'':selectTarget)+(runtimeWarning?'<p class="live-problem" role="status">'+esc(runtimeWarning)+'</p>':'')+
    (project?'<dl class="live-facts"><div><dt>'+t('Python 解释器','Python interpreter')+'</dt><dd>'+esc(interpreterText)+'</dd></div><div><dt>'+t('项目环境','Project environment')+'</dt><dd>'+esc(Object.entries(project.env??{}).map(([k,v])=>k+' '+v).join(' · ')||t('尚未选择软件包','No packages selected'))+'</dd></div></dl><details class="live-card"><summary>'+t('查看已安装的 Python 包','View installed Python packages')+'</summary>'+installedPanel(inventory)+'</details><h3>'+t('可选安装包','Available archives')+'</h3>':'')+library+capacity;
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
  const admin=canManageLab(user),preferred=project?.id??route.p.get('target')??'';
  if(k==='pkg-delete'){
    const filename=document.querySelector('[data-action="pkg-delete"][data-id="'+CSS.escape(id)+'"]')?.dataset.filename??'';
    modal({name:t('删除软件包版本','Delete package version'),fields:'<p>'+esc(filename)+'</p>',submit:t('确认删除此版本','Delete this version'),onSave:async()=>{
      await api('/packages/'+encodeURIComponent(id),{method:'DELETE'});await refresh();
    }});return;
  }
  if(k==='pkg-shared-command'&&admin){
    modal({name:t('公共库命令行安装','Install to shared library'),fields:
      field(t('安装命令','Install command'),input('command','','text','placeholder="pip install numpy==2.2.6" required maxlength="512" spellcheck="false"'))+
      '<p class="live-hint">'+t('支持 pip install 和 pip download，可同时输入多个包名，或用 == 指定版本。成员可在项目中选用该版本。系统会按服务器 Python 解析并下载兼容依赖。','Use pip install or pip download with one or more names. Pin versions with ==. Members can select it in their project. Compatible dependencies are included.')+'</p>',
      submit:t('下载到公共库','Download to shared library'),onSave:async f=>{
        try{await api('/packages/transfers/command',{method:'POST',body:{command:val(f,'command').trim()}})}
        catch(e){if(e.status===404)throw Error(t('服务器未提供公共库命令接口，请更新 Ubuntu 服务端再重试。','Update the Ubuntu backend to enable shared library commands.'));throw e}
        toast(t('下载已开始，可在“我的下载任务”查看进度','Download started. See My downloads for progress.'));navigate('downloads');
      }});return;
  }
  if(k==='pkg-terminal'){
    const open=p=>computeAction('jupyter-terminal','',{...ctx,project:p});
    const target=project||projects.find(p=>p.id===preferred);
    if(target)return open(target);
    if(!projects.length){toast(t('请先创建项目。','Create a project first.'));return}
    modal({name:t('命令行安装','Install via terminal'),fields:projectPick(projects,projects[0].id),
      submit:t('打开项目终端','Open project terminal'),onSave:f=>open(projects.find(p=>p.id===val(f,'project_id')))});
    return;
  }
  if(k==='pkg-runtime'&&project){
    const catalog=await runtimeCatalog(ctx.signal);
    const current=project.runtime_id||'default';
    const fields=field(t('服务器 Python 解释器','Server Python interpreter'),select('runtime_id',catalog.runtimes.map(r=>[r.id,runtimeLabel(r)]),current))+
      '<p class="live-hint">'+t('系统会为新解释器重新准备项目软件包。成功后用于新任务和新会话。','Project packages will be prepared for the selected interpreter. New jobs and sessions will use it after a successful switch.')+'</p>';
    const enable=(_d,f)=>{f.querySelector('[type=submit]').disabled=!val(f,'runtime_id')||(val(f,'runtime_id')===current&&project.runtime_status==='ok')};
    modal({name:t('切换项目解释器','Switch project interpreter'),fields,init:enable,onChange:f=>enable(null,f),onSave:async f=>{
      await api(projectPath(project.id)+'/environment/runtime',{method:'PUT',body:{runtime_id:val(f,'runtime_id'),previous_id:current,previous_fingerprint:project.runtime_fingerprint||''}});
      toast(t('项目解释器已更新','Project interpreter updated'));await refresh();
    }});return;
  }
  if(k==='pkg-import'){
    if(!projects.length&&!admin){navigate('projects');toast(t('请先创建一个项目。','Create a project first.'));return}
    const fields=field(t('安装包来源','Distribution source'),select('source',[['url',t('下载链接','Download link')],['file',t('本地上传','Local upload')]],'url'))+
      '<div data-source="url">'+field(t('安装包 HTTPS 直链','HTTPS archive URL'),input('url','','url','required placeholder="https://…/package-1.0.0-py3-none-any.whl"'))+'</div>'+
      '<div data-source="file">'+field(t('选择安装包文件','Choose distribution file'),uploadField('archive','.whl,.tar.gz,.zip'))+'</div>'+
      scopeControls(projects,admin,preferred)+'<p class="live-hint">'+t('服务器会读取实际文件。项目环境准备完成后即可选用。','The server reads the archive and prepares the selected project environment.')+'</p>';
    modal({name:t('添加软件包','Add package'),fields,submit:t('导入安装包','Import distribution'),init:(_d,f)=>adaptForm(f),onChange:adaptForm,onSave:async f=>{
      const scope=val(f,'scope')||'project',project_id=scope==='project'?val(f,'project_id'):undefined;
      let result;
      if(val(f,'source')==='url'){
        await api('/packages/transfers/import',{method:'POST',body:{url:val(f,'url').trim(),scope,project_id}});
        toast(t('已开始下载','Download started'));
        navigate('downloads');
        return;
      }
      else{const file=f.elements.archive.files[0];if(!file)throw Error(t('请选择安装包。','Choose a distribution file.'));
        result=await api('/packages/upload',{method:'POST',query:{scope,project_id,filename:file.name},raw:file})}
      if(result.selection_changed){
        toast(t('安装包已保存。传输期间项目环境已更改，请点击“选用此版本”应用到当前环境。','Archive saved. The project environment changed during transfer. Choose “Use this version” to apply it to the current environment.'));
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
  return title(t('图片库','Image library'),t('为项目选择公共图片或保存自己的封面。','Choose a shared image or store a private project cover.'),canManageLab(user)||projects.length?btn('gallery-upload',canManageLab(user)?t('添加图片','Add image'):t('添加项目封面','Add project cover'),'',true):'')+
    '<div class="live-filters">'+field(t('查看范围','Show images for'),select('gallery-target',[['',t('公共图库','Shared gallery')],...projects.map(p=>[p.id,p.name])],target,'data-change="gallery-target"'))+'</div>'+
    (images?.length?'<div class="live-tiles">'+images.map(i=>'<article class="live-card cover-tile"><img loading="lazy" alt="" src="'+esc(imageUrl(i))+'"><div><h3>'+esc(i.label)+'</h3><p>'+esc(i.scope==='shared'?t('公共图片','Shared image'):privateScope())+'</p>'+
      ((i.scope==='shared'?canManageLab(user):projects.some(p=>p.id===i.project_id))?'<div class="actions">'+btn('gallery-edit',t('重命名','Rename'),i.id)+btn('gallery-remove',t('移除','Remove'),i.id)+'</div>':'')+'</div></article>').join('')+'</div>':empty(t('这个范围内还没有图片。','There are no images in this scope.')));
}
