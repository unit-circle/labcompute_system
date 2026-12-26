import {endpoint,esc,field,t,val,modal} from './live-base.js';

const catalogue=[
  ['chip-tray','芯片托盘与吸嘴','Chip tray and vacuum nozzle'],
  ['wafer','晶圆微距','Silicon wafer'],
  ['vision','工业相机检测','Industrial vision'],
  ['robot','精密机械臂','Precision robot arm'],
  ['dual-arm','双臂协同装配','Dual-arm assembly'],
  ['turbine','涡轮叶盘','Turbine blisk'],
  ['optics','光学实验台','Optical bench'],
  ['compute','GPU 计算节点','GPU compute node'],
];
const byType={robot:'robot',chips:'vision',turbine:'turbine',general:'compute'};
const defaults=kind=>byType[kind]??'compute';
const builtinUrl=id=>'/project-covers/'+id+'.webp';
const galleryUrl=id=>endpoint('/gallery/'+encodeURIComponent(id)+'/content');
function artId(cover){
  if(catalogue.some(([id])=>id===cover?.art))return cover.art;
  return byType[cover?.art];
}

export function projectPhoto(project,feature=false){
  const src=project.cover?.image_id?galleryUrl(project.cover.image_id):builtinUrl(artId(project.cover)??defaults(project.kind));
  return '<img class="cover-img" alt="" '+(feature?'fetchpriority="high"':'loading="lazy"')+' src="'+esc(src)+'">';
}

export function builtinGallery(){
  return catalogue.map(([id,zh,en])=>'<article class="live-card cover-tile builtin-cover-tile"><img loading="lazy" alt="" src="'+
    builtinUrl(id)+'"><div><h3>'+esc(t(zh,en))+'</h3></div></article>').join('');
}

export function coverPicker(project,images){
  const art=artId(project.cover);
  const selected=project.cover?.image_id??(art?'art:'+art:'');
  function tile(value,label,src){
    return '<label class="cover-option"><input type="radio" name="cover" value="'+esc(value)+'"'+
      (value===selected?' checked':'')+'><span><img alt="" loading="lazy" src="'+esc(src)+'"><strong>'+esc(label)+'</strong></span></label>';
  }
  const automatic=t('按项目类型自动匹配','Match project type');
  const auto='<label class="cover-auto"><input type="radio" name="cover" value=""'+(selected===''?' checked':'')+'>'+
    '<img alt="" data-auto-cover src="'+builtinUrl(defaults(project.kind))+'"><span>'+automatic+'</span></label>';
  const upload='<label class="cover-upload"><input type="radio" name="cover" value="__upload"><span>'+t('上传自己的图片','Upload a custom image')+'</span></label>';
  return '<fieldset class="cover-picker"><legend>'+t('项目封面','Project cover')+'</legend>'+auto+
    '<div class="cover-options">'+catalogue.map(([id,zh,en])=>tile('art:'+id,t(zh,en),builtinUrl(id))).join('')+'</div>'+
    (images.length?'<div class="cover-uploaded"><h3>'+t('已上传的图片','Uploaded images')+'</h3><div class="cover-options">'+
      images.map(i=>tile(i.id,i.label,galleryUrl(i.id))).join('')+'</div></div>':'')+upload+
    '<div data-custom hidden>'+field(t('图片文件','Image file'),'<input name="custom" type="file" accept="image/jpeg,image/png,image/webp" disabled required>')+'</div></fieldset>';
}

export function updateCoverPicker(form){
  const upload=val(form,'cover')==='__upload';
  form.querySelector('[data-custom]').hidden=!upload;
  form.elements.custom.disabled=!upload;
  if(form.elements.kind)form.querySelector('[data-auto-cover]').src=builtinUrl(defaults(val(form,'kind')));
}

export function selectedCover(value){
  if(!value||value==='__upload')return null;
  return value.startsWith('art:')?{art:value.slice(4)}:{image_id:value};
}

export function mountGallery(shell){
  const tiles=[...shell.querySelectorAll('.cover-tile')];
  for(const [index,tile] of tiles.entries()){
    const image=tile.querySelector('img');
    const open=document.createElement('button');
    open.type='button';open.className='show-cover';
    open.setAttribute('aria-label',t('放大查看 ','Enlarge ')+tile.querySelector('h3').textContent);
    image.replaceWith(open);open.append(image);
    open.addEventListener('click',()=>modal({
      name:t('封面预览','Cover preview'),
      fields:'<div class="cover-view"><img alt=""><footer><button type="button" class="btn" data-step="-1">'+t('上一张','Previous')+'</button><span aria-live="polite"></span><button type="button" class="btn" data-step="1">'+t('下一张','Next')+'</button></footer></div>',
      init(dialog){
        let at=index;
        const viewer=dialog.querySelector('.cover-view');
        function show(step){
          at=(at+step+tiles.length)%tiles.length;
          viewer.querySelector('img').src=tiles[at].querySelector('img').src;
          viewer.querySelector('span').textContent=tiles[at].querySelector('h3').textContent+' · '+(at+1)+' / '+tiles.length;
        }
        viewer.querySelectorAll('button').forEach(button=>{
          button.disabled=tiles.length<2;
          button.onclick=()=>show(Number(button.dataset.step));
        });
        viewer.onkeydown=event=>{
          if(event.key==='ArrowRight'||event.key==='ArrowLeft'){
            event.preventDefault();show(event.key==='ArrowRight'?1:-1);
          }
        };
        show(0);
      }
    }));
  }
}
