import {api,t,esc,hashLink,endpoint,projectPath,humanBytes,localTime,btn,field,input,empty,modal,title,toast} from './live-base.js';
import {childPath,parentPath} from './live-project.js';

const folderIcon='<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"><path fill="#d6972e" d="M2 5a2 2 0 0 1 2-2h6l2 3h8a2 2 0 0 1 2 2v11H2Z"/><rect x="2" y="8" width="20" height="12" rx="2" fill="#f4bd57"/></svg>';
const fileIcon='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M5 2h9l5 5v15H5z M14 2v6h5M8 12h8m-8 4h6"/></svg>';
const browse=(id,dir='')=>hashLink('explorer',{id,dir});
const open=(id,params)=>hashLink('editor',{id,from:'explorer',...params});
const places={projects:['代码项目','Code'],notebooks:['笔记本','Notebooks'],datasets:['数据集','Datasets'],models:['模型','Models'],runs:['训练结果','Runs']};
export async function explorerRoots(ctx){
 const {user,projects,signal}=ctx;
 const roots=projects.filter(p=>p.owner===user.id).map(p=>({...p,explorer:true}));
 if(user.role==='owner'){
   const {personal}=await api('/ops/workspace',{signal}).catch(e=>{if(e.status!==404)throw e;return {}});
   for(const key of personal?.file_areas??[]){
     if(!Object.hasOwn(places,key))continue;
     roots.push({id:'personal:'+key,personal:true,explorer:true,name:t(...places[key]),display_path:childPath(personal.root,key)});
   }
 }
 return roots;
}
export function selectedRoot(roots,id){
 const root=id?roots.find(p=>p.id===id):roots[0];
 if(!root)throw Error(t('此位置不可用，请重新选择目录。','Location unavailable. Select another folder.'));
 return root;
}
export async function explorerView(ctx){
 const {route,signal}=ctx,roots=await explorerRoots(ctx);
 const heading=title(t('文件资源管理器','File explorer'),'',btn('refresh',t('刷新','Refresh')));
 if(!roots.length)return heading+empty(t('创建项目后即可管理项目文件。','Create a project to manage files.'))+btn('project-new',t('创建项目','Create project'),'',true);
 const p=selectedRoot(roots,route.p.get('id')),dir=route.p.get('dir')||'',base=projectPath(p.id);
 const {entries}=await api(base+'/files',{query:{path:dir},signal});
 ctx.files={p,dir,base,entries};
 const group=(personal,label)=>{
   const list=roots.filter(r=>!!r.personal===personal);
   return list.length?'<h3>'+label+'</h3>'+list.map(r=>'<a href="'+esc(browse(r.id))+'" '+(p.id===r.id?'aria-current="true"':'')+'>'+folderIcon+'<span>'+esc(r.name)+'</span></a>').join(''):'';
 };
 const pieces=dir.split('/').filter(Boolean);
 const path=['',...pieces].map((name,i)=>'<a href="'+esc(browse(p.id,pieces.slice(0,i).join('/')))+'">'+esc(i?name:p.personal?p.display_path:p.name)+'</a>').join('<span> / </span>');
 const row=(entry,index)=>{
   const {name,kind,mtime,size}=entry,folder=kind==='folder',next=childPath(dir,name);
   const href=folder?browse(p.id,next):open(p.id,{path:next});
   return '<tr data-entry="'+index+'"><td><a href="'+esc(href)+'">'+(folder?folderIcon:fileIcon)+'<span>'+esc(name)+'</span></a></td><td>'+esc(localTime(mtime))+'</td><td>'+(folder?t('文件夹','Folder'):humanBytes(size))+'</td><td><div>'+
     '<button type="button" data-op="copy">'+t('复制路径','Copy path')+'</button>'+
     (folder?'':'<a download href="'+esc(endpoint(base+'/download',{path:next}))+'">'+t('下载','Download')+'</a>')+
     (entry.revision?'<button type="button" data-op="rename">'+t('重命名','Rename')+'</button><button type="button" data-op="delete">'+t('删除','Delete')+'</button>':'')+'</div></td></tr>';
 };
 return heading+'<section class="live-card file-browser"><nav aria-label="'+t('文件位置','Locations')+'">'+
   group(false,t('我的项目','My projects'))+group(true,t('个人 Jupyter','Personal Jupyter'))+'</nav><div class="file-body">'+
   '<div class="file-crumbs">'+(dir?'<a class="btn" href="'+esc(browse(p.id,parentPath(dir)))+'" aria-label="'+t('上一级','Up one level')+'">↑</a>':'')+path+'</div>'+
   '<div class="file-commands"><a class="btn primary" href="'+esc(open(p.id,{dir,new:'1'}))+'">'+t('新建文件','New file')+'</a><button class="btn" data-op="folder">'+t('新建文件夹','New folder')+'</button>'+
   '<button class="btn" data-op="upload">'+t('上传文件','Upload files')+'</button><input type="search" placeholder="'+t('在当前文件夹搜索','Search this folder')+'" aria-label="'+t('搜索文件','Search files')+'"></div>'+
   '<p class="file-location">'+(p.personal?t('个人 Jupyter 数据目录，仅群主可见。','Personal Jupyter folder · owner only'):t('项目目录，与个人 Jupyter 分开存放。','Project files are separate from personal Jupyter.'))+'</p>'+
   '<div class="file-scroll"><table><thead><tr><th><button data-sort="name">'+t('名称','Name')+' <span>↑</span></button></th><th><button data-sort="mtime">'+t('修改时间','Modified')+' <span></span></button></th><th><button data-sort="size">'+t('大小','Size')+' <span></span></button></th><th>'+t('操作','Actions')+'</th></tr></thead><tbody>'+
   entries.map(row).join('')+'</tbody></table><div data-file-empty hidden></div></div><p class="file-count"></p></div></section>';
}

export function mountExplorer(shell,ctx){
 const panel=shell.querySelector('.file-browser');
 if(!panel)return;
 const {entries,base,dir,p}=ctx.files;
 const list=panel.querySelector('tbody'),rows=[...list.rows],query=panel.querySelector('input[type=search]');
 const refresh=()=>{if(!ctx.signal.aborted)return ctx.refresh()};
 function filter(){
   const q=query.value.toLowerCase().trim();
   let count=0;
   for(const row of rows){
     row.hidden=!entries[row.dataset.entry].name.toLowerCase().includes(q);
     if(!row.hidden)count++;
   }
   const tip=panel.querySelector('[data-file-empty]');
   tip.hidden=count>0;tip.textContent=q?t('未找到匹配的文件。','No matches.'):t('这个文件夹是空的。','This folder is empty.');
   panel.querySelector('.file-count').textContent=t(count+' 项',count+' items');
 }
 query.oninput=filter;filter();
 let key='name',order=1;
 panel.onclick=e=>{
   const sort=e.target.closest('[data-sort]');
   if(sort){
     order=key===sort.dataset.sort?-order:1;key=sort.dataset.sort;
     panel.querySelectorAll('th span').forEach(s=>s.textContent='');
     sort.querySelector('span').textContent=order===1?'↑':'↓';
     rows.sort((x,y)=>{
       const a=entries[x.dataset.entry],b=entries[y.dataset.entry];
       if(a.kind!==b.kind)return a.kind==='folder'?-1:1;
       return order*(key==='name'?a.name.localeCompare(b.name,undefined,{numeric:true}):a[key]-b[key]);
     });
     for(const row of rows)list.append(row);
     return;
   }
   const op=e.target.closest('[data-op]')?.dataset.op;
   if(!op)return;
   const entry=entries[e.target.closest('tr')?.dataset.entry];
   const path=entry?childPath(dir,entry.name):'';
   if(op==='copy'){
     const root=p.display_path||p.path;
     const absolute=root.includes('\\')?root+'\\'+path.replaceAll('/','\\'):childPath(root,path);
     const fallback=()=>{
       const box=panel.querySelector('.file-location');
       box.textContent=absolute;
       const selection=window.getSelection();selection.selectAllChildren(box);
       toast(t('路径已选中，按 Ctrl+C 复制。','Path selected. Press Ctrl+C to copy.'));
     };
     if(!navigator.clipboard?.writeText)fallback();
     else navigator.clipboard.writeText(absolute).then(()=>toast(t('已复制服务器路径','Server path copied')),fallback);
     return;
   }
   if(op==='upload'){
     modal({name:t('上传文件','Upload files'),fields:field(t('选择本机文件','Choose local files'),'<input type="file" name="upload" multiple required>')+'<p role="status"></p>',
       submit:t('上传','Upload'),onSave:async f=>{
         const files=Array.from(f.elements.upload.files);
         let done=0;
         for(const file of files){
           f.querySelector('[role=status]').textContent=(done+1)+' / '+files.length+' · '+file.name;
           try{
             await api(base+'/upload',{method:'POST',query:{path:childPath(dir,file.name)},raw:file,signal:ctx.signal});
             done++;
           }catch(e){
             if(done)await refresh();
             f.elements.upload.value='';
             throw Error(t('已上传 '+done+' 个文件。','Uploaded '+done+' files. ')+file.name+' · '+e.message);
           }
         }
         await refresh();
       }});return;
   }
   if(op==='delete'){
     const folder=entry.kind==='folder';
     modal({name:folder?t('删除空文件夹','Delete empty folder'):t('删除文件','Delete file'),
       fields:'<p>'+esc(path)+'</p><p>'+t('将从服务器永久删除，无法撤销。','This permanently removes the item from the server.')+'</p>',
       submit:t('确认删除','Delete'),onSave:async()=>{
         const params=folder?{path,revision:entry.revision}:{path,etag:entry.revision};
         await api(base+(folder?'/folders':'/file'),{method:'DELETE',query:params,signal:ctx.signal});await refresh();
       }});return;
   }
   modal({name:entry?t('重命名','Rename'):t('新建文件夹','New folder'),fields:field(t('名称','Name'),input('name',entry?.name??'','text','required maxlength="240"')),
     onSave:async f=>{
       const name=f.elements.name.value.trim();
       if(!name||/[\\/]/.test(name)||name==='.'||name==='..')throw Error(t('请输入一个有效的名称。','Enter a valid name.'));
       if(entry){
         if(name===entry.name)return;
         await api(base+'/entry',{method:'PATCH',query:{name,path,revision:entry.revision},signal:ctx.signal});
       }else await api(base+'/folders',{method:'POST',body:{path:childPath(dir,name)},signal:ctx.signal});
       await refresh();
     }});
 };
}
