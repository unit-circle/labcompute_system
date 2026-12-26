import {api,endpoint,projectPath,runtimeCatalog,runtimeLabel,t,esc,title,btn,empty,field,input,select,val,humanBytes,modal,toast,external,canManageLab} from './live-base.js';
import {computeAction} from './live-compute.js';
import {builtinGallery,coverPicker,selectedCover,updateCoverPicker} from './live-project-covers.js';
import {packageMark} from './package-marks.js';
import {downloadsView} from './live-transfers.js';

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
  return '<label class="catalog-search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="M16 16l5 5"/></svg><input type="search" data-filter="'+key+'" aria-label="'+label+'" title="'+label+'" placeholder="'+t('搜索软件包','Find a package')+'"></label>';
}
const downloadIcon='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5"/></svg>';
const deleteIcon='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18 M6 6l1 15h10l1-15 M9 6V3h6v3 M10 10v7m4-7v7"/></svg>';
// Categories are a browsing aid only. Package compatibility is checked by the server.
const categories=[
  ['ai','机器学习','Machine learning',/^(torch|pytorch|tensorflow|tensorboard|jax|keras|triton|nvidia-|scikit-learn|sklearn|xgboost|lightgbm|accelerate|transformers|tokenizers|safetensors|huggingface|diffusers|onnx|openai|langchain|llama|peft|gym|stable-baselines|ultralytics|timm)/],
  ['vision','视觉与绘图','Vision & plots',/^(opencv|pillow|pil$|seaborn|matplotlib|plotly|bokeh|imageio|scikit-image|open3d|pyvista|vtk|albumentations|cairosvg|contourpy|fonttools|cycler)/],
  ['data','科学计算','Scientific',/^(numpy|pandas|scipy|h5py|sympy|polars|pyarrow|networkx|numba|statsmodels|mpmath|dask|xarray|llvmlite|cupy|einops|numexpr|openpyxl|pybullet|mujoco|robotics|casadi)/],
  ['dev','开发工具','Development',/^(pip|setuptools|wheel|packaging|pytest|jupyter|ipython|ipykernel|notebook|debugpy|jedi|black|ruff|mypy|virtualenv|uv$|tqdm|rich|click|typer|cython|build|sphinx|pygments|poetry|cmake|ninja)/],
  ['web','网络与服务','Web & APIs',/^(requests|http|fastapi|flask|django|starlette|uvicorn|websocket|aiohttp|urllib|certifi|idna|beautifulsoup|pydantic|tornado|jinja|sqlalchemy|grpc|redis|gunicorn|werkzeug)/],
  ['other','其他','Other',/.*/]
];
const categoryFor=name=>categories.find(c=>c[3].test(name.toLowerCase().replaceAll('_','-')))[0];
const indexOf=name=>/^[a-z]/i.test(name)?name[0].toUpperCase():'#';
const normalizeName=name=>name.toLowerCase().replace(/[-_.]+/g,'-');
const categoryLabel=key=>{const [,zh,en]=categories.find(c=>c[0]===key);return t(zh,en)};
const catalogState=new WeakMap();
const icons={
  all:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  ai:'M12 3 4 8v8l8 5 8-5V8zM4 8l8 5 8-5M12 13v8M12 3v5m-4 8 4-3 4 3',
  vision:'M3 7V4h4m10 0h4v3M3 17v3h4m10 0h4v-3M5 12q7-10 14 0-7 10-14 0ZM14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  data:'M3 4v16h18M6 15l4-6 4 4 6-9M16 4h4v4',
  dev:'m8 7-5 5 5 5m8-10 5 5-5 5M14 4l-4 16',
  web:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18',
  other:'M12 2 3 7l9 5 9-5zM3 12l9 5 9-5M3 17l9 5 9-5',
  compare:'M3 8h18l-5-5M21 16H3l5 5',
  chevron:'m6 9 6 6 6-6',
  compact:'M3 5h7M3 12h7M3 19h7M14 5h7M14 12h7M14 19h7',
  details:'M3 5h18M3 12h18M3 19h18'
};
const pict=key=>'<svg class="pkg-symbol" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="'+icons[key]+'"/></svg>';
const logo=name=>{const mark=packageMark(name);return mark.includes('package-brand')?mark:''};
function buildTarget(torch){
  if(torch?.status==='cuda'&&torch.cuda)return 'CUDA '+torch.cuda;
  return ({cpu:'CPU',rocm:'ROCm',no_cuda:t('无 CUDA','No CUDA')})[torch?.status]||'';
}
function dependencyLinks(packages,torch){
  const names=new Map(packages.map(p=>[normalizeName(p.name),p]));
  const preferred=[
    ['PyTorch','torch','pytorch'],['NumPy','numpy'],['pandas','pandas'],
    ['OpenCV','opencv-python','opencv-python-headless','opencv-contrib-python','opencv-contrib-python-headless','opencv'],
    ['Jupyter','jupyterlab','jupyter'],['SciPy','scipy'],['Matplotlib','matplotlib']
  ];
  const links=preferred.flatMap(([label,...ids])=>{
    const pkg=ids.map(id=>names.get(id)).find(Boolean);if(!pkg)return [];
    const target=label==='PyTorch'?buildTarget(torch):'';
    return ['<button type="button" data-pin="'+esc(pkg.name)+'" aria-pressed="false">'+logo(pkg.name)+
      '<span><strong>'+label+'</strong><small>'+esc(pkg.version+(target?' · '+target:''))+'</small></span></button>'];
  }).slice(0,5);
  return links.length?'<div class="pkg-pins" role="group" aria-label="'+t('定位常用包','Find a common package')+'">'+links.join('')+'</div>':'';
}
function toolbar(key,options=''){
  const density=(value,label)=>'<button type="button" data-density="'+value+'" aria-label="'+label+'" title="'+label+'" aria-pressed="'+(value==='compact')+'">'+pict(value)+'</button>';
  return '<div class="pkg-tools">'+options+searchField(key)+
    '<button type="button" data-clear hidden>'+t('重置','Reset')+'</button><span role="status" data-total></span>'+
    '<div class="pkg-density" role="group" aria-label="'+t('列表视图','List view')+'">'+density('compact',t('双列紧凑','Compact columns'))+density('details',t('详细列表','Detailed list'))+'</div></div>';
}
function noMatches(key){
  return '<p class="pkg-empty" hidden data-none="'+key+'">'+t('没有匹配的软件包。','No matching packages.')+'</p>';
}
function kindMenu(names){
  const counts=new Map();
  for(const name of names){
    const group=categoryFor(name);
    counts.set(group,(counts.get(group)||0)+1);
  }
  const choice=(key,label,count)=>'<button type="button" data-category="'+key+'" aria-pressed="'+(!key)+'">'+
    pict(key||'all')+'<span>'+esc(label)+'</span><small>'+count+'</small></button>';
  const choices=[['',t('全部软件包','All packages')],...categories.filter(c=>counts.has(c[0])).map(c=>[c[0],t(c[1],c[2])+' · '+counts.get(c[0])])];
  return select('catalog-kind',choices,'','data-kind-picker aria-label="'+t('按用途筛选','Filter by use')+'"')+
    '<div class="pkg-groups" role="group" aria-label="'+t('按用途筛选','Filter by use')+'">'+
    choice('',t('全部软件包','All packages'),names.length)+categories.map(([id,zh,en])=>counts.has(id)?choice(id,t(zh,en),counts.get(id)):'').join('')+'</div>';
}
function initialMenu(names){
  if(names.length<=24)return '';
  const chars=[...new Set(names.map(indexOf))].sort();
  const label=t('首字母','Initial');
  return select('catalog-initial',[['',label],...chars.map(c=>[c,c])],'','data-initial aria-label="'+label+'"');
}
function wheelInfo(p){
  if(!p.filename.endsWith('.whl'))return t('源码包','Source');
  const [tag,abi,platform]=p.filename.slice(0,-4).split('-').slice(-3);
  if(!tag||!platform)return 'Wheel';
  const py=tag.replace(/^cp(\d)(\d+)$/,'CPython $1.$2').replace(/^py3$/,'Python 3');
  return [py,abi==='abi3'?'abi3':'',platform==='any'?t('通用','Universal'):platform.replace(/^manylinux[^_]*(?:_\d+_\d+)?_/,'Linux ')].filter(Boolean).join(' · ');
}
function closeBuild(state){
  if(!state.current)return;
  state.current.querySelector('[data-inspect]').setAttribute('aria-expanded','false');
  state.pane.remove();
  state.current=null;
}
function showBuild(state,row,build){
  const {canSelect,admin}=state,items=state.available.get(row);
  const p=items.find(item=>item.id===build)||items.find(item=>item.selected)||items[0];
  const scope=item=>item.scope==='shared'?t('公共库','Shared'):t('项目私有','Project');
  const versions=items.map(item=>'<button type="button" data-build="'+esc(item.id)+'" aria-pressed="'+(item===p)+'">'+
    '<strong>'+esc(item.version)+'</strong><small>'+esc(wheelInfo(item))+'</small><span>'+(item.selected?t('已选用','In use'):scope(item))+'</span></button>').join('');
  const apply=p.selected?btn('pkg-remove',t('取消选用','Deselect'),p.id):canSelect?
    btn('pkg-select',t('选用此版本','Use this version'),p.id,true,p.project_id?'data-private-project="'+esc(p.project_id)+'"':''):'';
  const download='<a class="btn" href="'+esc(endpoint('/packages/'+encodeURIComponent(p.id)+'/download'))+'" download title="'+esc(p.filename)+'">'+downloadIcon+t('下载','Download')+'</a>';
  const del=admin||p.scope==='project'?'<button type="button" class="btn" data-action="pkg-delete" data-id="'+esc(p.id)+'" data-filename="'+esc(p.filename)+'" aria-label="'+t('删除此版本','Delete this version')+'" title="'+t('删除此版本','Delete this version')+'">'+deleteIcon+'</button>':'';
  if(state.current!==row){
    closeBuild(state);state.current=row;
    row.querySelector('[data-inspect]').setAttribute('aria-expanded','true');
    state.pane=document.createElement('div');
    state.pane.className='pkg-detail';
    row.after(state.pane);
  }
  const pane=state.pane;
  pane.innerHTML='<div class="pkg-builds"><strong>'+esc(p.name)+'</strong>'+versions+'</div><div class="pkg-file" data-archive="'+esc(p.id)+'">'+
    '<code>'+esc(p.filename)+'</code><small>'+scope(p)+' · '+humanBytes(p.size)+'</small><div class="pkg-controls">'+apply+download+del+'</div></div>';
  if(build)pane.querySelector('[aria-pressed=true]').focus({preventScroll:true});
  updateArchive(row,p);
}
function updateArchive(row,item){
  row.querySelector('[data-version]').textContent=item.version;
  row.querySelector('[data-tag]').textContent=wheelInfo(item);
  row.querySelector('[data-size]').textContent=humanBytes(item.size);
}
function installedRows(list,base,other){
  const grouped=new Map(base.map(item=>[normalizeName(item.name),{item}]));
  for(const alt of other||[]){
    const key=normalizeName(alt.name);
    if(grouped.has(key))grouped.get(key).alt=alt;
    else grouped.set(key,{alt});
  }
  const labels={base:t('基础解释器','Base interpreter'),selected:t('直接选用','Selected'),dependency:t('间接依赖','Dependency')};
  const diffs={changed:t('版本不同','Version differs'),added:t('仅对比','Only B'),removed:t('仅当前','Only A'),same:t('版本相同','Same version')};
  const counts={changed:0,added:0,removed:0,same:0};
  const records=[...grouped.values()].map(({item,alt})=>{
    const diff=!item?'added':!alt?'removed':item.version===alt.version?'same':'changed';
    const {name}=item||alt;
    const brand=logo(name);
    const weight=other?['changed','added','removed','same'].indexOf(diff):item?.source==='selected'?0:1;
    counts[diff]++;
    return {name,item,alt,brand,diff,weight};
  }).sort((a,b)=>a.weight-b.weight||Boolean(b.brand)-Boolean(a.brand)||a.name.localeCompare(b.name));
  const project=list.closest('[data-env-panel]');
  list.innerHTML=records.map(({name,item,alt,brand,diff})=>{
    const group=categoryFor(name);
    const label=other?diffs[diff]:project?(labels[item.source]||item.source||'—'):categoryLabel(group);
    return '<div class="pkg-installed" data-kind="'+group+'" data-name="'+esc(name.toLowerCase())+'" data-search="'+
      searchText(name,(item?.version||'')+' '+(alt?.version||''))+'" data-source="'+esc(item?.source||'')+'" data-result="'+(other?diff:'')+'">'+
      '<strong>'+brand+esc(name)+'</strong><b>'+esc(item?.version??'—')+'</b>'+(other?'<b>'+esc(alt?.version??'—')+'</b>':'')+
      '<span>'+esc(label)+'</span></div>';
  }).join('');
  const root=list.closest('.pkg-browser');
  root.toggleAttribute('data-comparing',Boolean(other));
  const options=root.querySelector('[data-diff-options]');
  if(options)options.innerHTML=other?['',...Object.keys(diffs)].map(key=>'<button type="button" data-diff="'+key+'" aria-pressed="'+(!key)+'">'+
    (diffs[key]||t('全部','All'))+' <small>'+(key?counts[key]:records.length)+'</small></button>').join(''):'';
}
async function compareRuntime(state,select){
  const {list,root}=state,id=select.value,message=root.querySelector('[data-compare-status]');
  state.request?.abort();
  const request=state.request=new AbortController();
  message.textContent=id?t('读取对比环境…','Reading comparison…'):'';
  state.diff='';
  installedRows(list,state.base,null);
  state.rows=[...list.children];
  filterCatalog('installed',0,true);
  if(!id)return;
  try{
    const data=await api('/runtimes/'+encodeURIComponent(id)+'/packages',{signal:request.signal});
    if(!root.isConnected||request.signal.aborted)return;
    if(data.base_status!=='ready'||!Array.isArray(data.packages))throw Error();
    installedRows(list,state.base,data.packages);
    state.rows=[...list.children];
    message.textContent=[data.python?'Python '+data.python:'',buildTarget(data.torch_build),data.packages.length+' '+t('个依赖','packages')].filter(Boolean).join(' · ');
    filterCatalog('installed',0,true);
  }catch{
    if(request.signal.aborted||!root.isConnected)return;
    message.textContent=t('无法读取对比环境，当前依赖列表已保留。','Comparison unavailable. Showing the current inventory.');
    select.value='';
  }
}
function setupCatalog(list,key){
  const root=list.closest('.pkg-browser');
  const state={root,list,category:'',diff:'',all:new Map(),available:new Map(),query:root.querySelector('[data-filter]'),
    admin:list.hasAttribute('data-admin'),canSelect:list.hasAttribute('data-can-select')};
  if(key==='packages'){
    for(const row of list.children){
      const items=JSON.parse(row.dataset.builds);
      row.removeAttribute('data-builds');
      for(const item of items)item.search=[item.name,aliases[item.name.toLowerCase()]||'',item.version,item.filename].join(' ').toLowerCase();
      state.all.set(row,items);
    }
    const project=root.closest('[data-project-env]');
    if(project)project.querySelector('[data-env-views]').onclick=e=>{
      const button=e.target.closest('[data-env-view]');if(!button)return;
      for(const b of project.querySelectorAll('[data-env-view]'))b.setAttribute('aria-pressed',String(b===button));
      for(const panel of project.querySelectorAll('[data-env-panel]'))panel.hidden=panel.dataset.envPanel!==button.dataset.envView;
    };
  }else{
    state.base=JSON.parse(list.dataset.inventory);
    list.removeAttribute('data-inventory');
    installedRows(list,state.base,null);
    const compare=root.querySelector('[data-compare-runtime]');
    if(compare)compare.onchange=()=>compareRuntime(state,compare);
  }
  state.rows=[...list.children];
  state.selected=root.querySelector('[data-selected-only]');
  state.initial=root.querySelector('[data-initial]');
  state.source=root.querySelector('[data-source-filter]');
  state.kind=root.querySelector('[data-kind-picker]');
  if(state.kind)state.kind.onchange=()=>{
    state.category=state.kind.value;
    if(state.initial)state.initial.value='';
    filterCatalog(key,0,true);
  };
  for(const el of [state.selected,state.initial,state.source])if(el)el.onchange=()=>filterCatalog(key,0,true);
  root.addEventListener('click',event=>{
    const b=event.target.closest('button');if(!b)return;
    if(b.hasAttribute('data-density')){
      root.dataset.layout=b.dataset.density;
      for(const mode of root.querySelectorAll('[data-density]'))mode.setAttribute('aria-pressed',String(mode===b));
      if(root.getBoundingClientRect().top<0)list.parentElement.scrollIntoView({block:'start',behavior:'instant'});
      return;
    }
    if(b.hasAttribute('data-inspect')){
      const row=b.closest('article');
      if(row===state.current)closeBuild(state);
      else showBuild(state,row);
      return;
    }
    if(b.hasAttribute('data-build')){showBuild(state,state.current,b.dataset.build);return}
    if(b.hasAttribute('data-pin')||b.hasAttribute('data-clear')){
      state.query.value=b.dataset.pin&&state.query.value!==b.dataset.pin?b.dataset.pin:'';
      state.category=state.diff='';
      if(state.selected)state.selected.checked=false;
      if(state.initial)state.initial.value='';
      if(state.source)state.source.value='';
      if(b.hasAttribute('data-clear'))state.query.focus();
    }else if(b.hasAttribute('data-category')){
      state.category=b.dataset.category;
      if(state.initial)state.initial.value='';
    }else if(b.hasAttribute('data-diff'))state.diff=b.dataset.diff;
    else return;
    filterCatalog(key,0,true);
    if(key==='packages'&&b.hasAttribute('data-pin')&&state.query.value){
      const first=list.querySelector('article:not([hidden])');
      if(first)showBuild(state,first);
    }
  });
  catalogState.set(list,state);
  return state;
}
export function filterCatalog(key,offset=0,reset=false){
  const list=document.getElementById(key+'-list');
  if(!list)return;
  const state=catalogState.get(list)||setupCatalog(list,key);
  const {root,query,category,diff,rows,available}=state;
  const terms=query.value.trim().toLowerCase().split(/\s+/).filter(Boolean),selected=state.selected?.checked;
  const initial=state.initial?.value,source=state.source?.value;
  const rank=row=>{
    const name=row.dataset.name;
    return name===terms[0]||aliases[name]?.split(' ').includes(terms[0])?0:name.startsWith(terms[0])?1:2;
  };
  const matches=[];
  closeBuild(state);
  for(const row of rows){
    const d=row.dataset;
    let ok=(!category||category===d.kind)&&(!diff||diff===d.result)&&(!source||source===d.source)&&
      (!initial||initial===indexOf(d.name))&&terms.every(term=>d.search.includes(term));
    if(ok&&key==='packages'){
      const items=state.all.get(row);
      const builds=terms.length||selected?items.filter(item=>(!selected||item.selected)&&terms.every(term=>item.search.includes(term))):items;
      available.set(row,builds);
      ok=builds.length>0;
      if(ok&&(reset||terms.length))updateArchive(row,builds.find(item=>item.selected)||builds[0]);
    }
    row.hidden=!ok;
    if(ok)matches.push(row);
  }
  if(terms.length){
    matches.sort((a,b)=>rank(a)-rank(b));
    list.prepend(...matches);
  }else if(state.ranked)list.append(...rows);
  state.ranked=terms.length>0;
  for(const b of root.querySelectorAll('[data-category]'))b.setAttribute('aria-pressed',String(b.dataset.category===category));
  if(state.kind)state.kind.value=category;
  for(const b of root.querySelectorAll('[data-diff]'))b.setAttribute('aria-pressed',String(b.dataset.diff===diff));
  for(const b of root.querySelectorAll('[data-pin]'))b.setAttribute('aria-pressed',String(b.dataset.pin===query.value&&!category&&!initial&&!source&&!diff));
  root.querySelector('[data-total]').textContent=matches.length+' '+t('个软件包',matches.length===1?'package':'packages');
  root.querySelector('[data-clear]').hidden=!(initial||terms.length||category||selected||source||diff);
  root.querySelector('[data-none]').hidden=matches.length>0;
  list.parentElement.hidden=!matches.length;
  if(reset&&root.getBoundingClientRect().top<0){
    (matches.length?list.parentElement:root.querySelector('[data-none]')).scrollIntoView({block:'start',behavior:'instant'});
  }
}
function installedPanel(data,summary,project=false){
  const packages=(data?.packages??[]).map(({name,version,source})=>({name,version,source}));
  const names=packages.map(p=>p.name);
  const direct=packages.filter(p=>p.source==='selected').length;
  const dependencies=packages.filter(p=>p.source==='dependency').length;
  let notice='';
  if(!data||data.base_status!=='ready')notice=t('暂未读取到基础解释器的包清单。','Base interpreter inventory unavailable.');
  if(data?.project_status&&data.project_status!=='ready')notice=t('项目依赖清单暂不可用。','Project dependency inventory unavailable.');
  const warning=notice?'<p role="status" class="live-hint">'+esc(notice)+'</p>':'';
  const sourceFilter=project?select('pkg-source',[
    ['',t('全部来源','All sources')],['selected',t('直接选用','Selected')+' · '+direct],
    ['dependency',t('间接依赖','Dependencies')+' · '+dependencies],['base',t('基础解释器','Base interpreter')]
  ],'','data-source-filter aria-label="'+t('依赖来源','Package source')+'"'):'';
  const heading='<div class="pkg-columns"><span>'+t('软件包','Package')+'</span><span class="version-label">'+t('版本','Version')+'</span>'+
    '<span class="compare-label">'+t('当前环境 A','Current A')+'</span><span class="compare-label">'+t('对比环境 B','Comparison B')+'</span>'+
    '<span class="compare-label">'+t('差异','Difference')+'</span><span class="version-label">'+(project?t('来源','Source'):t('分类','Category'))+'</span></div>';
  const tools=toolbar('installed',sourceFilter+initialMenu(names));
  const pins=dependencyLinks(packages,data?.torch_build);
  const body=tools+'<div class="pkg-body">'+heading+'<div id="installed-list" data-inventory="'+esc(JSON.stringify(packages))+'"></div></div>'+noMatches('installed');
  return '<section class="pkg-browser pkg-inventory" data-layout="compact">'+summary+pins+warning+
    (project?'<details open><summary>'+t('已安装的依赖','Installed dependencies')+' · '+packages.length+'</summary>'+body+'</details>':
      '<div data-diff-options role="group" aria-label="'+t('筛选差异','Filter differences')+'"></div>'+body)+'</section>';
}
function runtimeCompare(catalog,chosen,data){
  const current=catalog.runtimes.find(r=>r.id===chosen),other=catalog.runtimes.filter(r=>r.id!==chosen);
  const selection=select('catalog-runtime',catalog.runtimes.map(r=>[r.id,runtimeLabel(r)]),chosen,
    'data-change="catalog-runtime" aria-label="'+t('服务器解释器','Server interpreter')+'"');
  const compare=select('compare-runtime',[['',other.length?t('选择另一个解释器','Select another interpreter'):t('暂无其他解释器','No other interpreter')],...other.map(r=>[r.id,runtimeLabel(r)])],
    '','data-compare-runtime aria-label="'+t('对比解释器','Compare with')+'"'+(!other.length?' disabled':''));
  const info=['Python '+(data.python||current?.python||'—'),buildTarget(data.torch_build),data.packages.length+' '+t('个依赖','packages')].filter(Boolean);
  return '<div class="pkg-compare"><div class="pkg-interpreter">'+logo('python')+'<div><label>'+t('当前环境 A','Current environment A')+selection+
    '</label><small>'+esc(info.join(' · '))+'</small></div></div><span>'+pict('compare')+'</span>'+
    '<div class="pkg-target"><div><label>'+t('对比环境 B','Compare with B')+compare+
    '</label><small role="status" data-compare-status></small></div></div></div>';
}
function archiveGroups(packages,selected){
  const groups=new Map();
  for(const {name,id,version,scope,filename,size,project_id} of packages){
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name).push({name,id,version,scope,filename,size,project_id,selected:selected.has(id)});
  }
  const names=[...groups.keys()].sort((a,b)=>a.localeCompare(b)),activeItems=[];
  const html=names.map(name=>{
    const items=groups.get(name),active=items.find(p=>p.selected),current=active||items[0];
    activeItems.push(current);
    const search=items.map(p=>p.version+' '+p.filename).join(' ');
    const mark=active?'<i>'+t('已选用','In use')+'</i>':'';
    const versions=items.length>1?items.length+' '+t('个构建','builds'):'';
    const kind=categoryFor(name);
    const symbol=logo(name)||'<span class="pkg-type" title="'+esc(categoryLabel(kind))+'">'+pict(kind)+'</span>';
    return '<article data-kind="'+categoryFor(name)+'" data-name="'+esc(name.toLowerCase())+'" data-search="'+searchText(name,search)+'" data-builds="'+esc(JSON.stringify(items))+'">'+
      '<button type="button" data-inspect aria-expanded="false" title="'+esc(t('展开或收起 ','Expand or collapse ')+name)+'"><strong>'+symbol+esc(name)+mark+'</strong>'+
      '<b data-version>'+esc(current.version)+'</b><span data-tag>'+esc(wheelInfo(current))+'</span><span data-size>'+humanBytes(current.size)+'</span>'+
      '<span class="pkg-open">'+versions+pict('chevron')+'</span></button></article>';
  }).join('');
  return {names,html,activeItems};
}
function libraryView(packages,selected,manager,hasProject,selectTarget,selectedFilter,capacity){
  const {names,html,activeItems}=archiveGroups(packages,selected);
  const top=names.length?dependencyLinks(activeItems):'';
  const headers='<div class="pkg-columns"><span>'+t('软件包','Package')+'</span><span>'+t('版本','Version')+'</span><span>'+t('构建目标','Build target')+'</span><span>'+t('大小','Size')+'</span><span></span></div>';
  return '<section class="pkg-browser pkg-library" data-layout="compact">'+top+
    '<div class="pkg-layout"><aside>'+selectTarget+kindMenu(names)+capacity+'</aside><div>'+
    toolbar('packages',selectedFilter+initialMenu(names))+'<div class="pkg-body">'+headers+
    '<div id="packages-list" aria-label="'+t('软件包列表','Package list')+'"'+(manager?' data-admin':'')+(hasProject?' data-can-select':'')+'>'+html+'</div></div>'+
    (names.length?noMatches('packages'):'<p class="pkg-empty" data-none>'+t('这个范围内还没有安装包。','There are no packages in this scope.')+'</p>')+
    '</div></div></section>';
}
export async function packageView(ctx,project){
  const {user,route,signal}=ctx,projects=ctx.projects??[];
  const target=project?.id??route.p.get('target')??'';
  if(!project&&route.view==='downloads'){
    return downloadsView();
  }
  if(!project&&route.view==='runtimes'){
    const catalog=await runtimeCatalog(signal),chosen=route.p.get('runtime')||catalog.default||'default';
    const inventory=await api('/runtimes/'+encodeURIComponent(chosen)+'/packages',{signal});
    return title(t('解释器与依赖','Interpreters & dependencies'),'',btn('refresh',t('重新读取','Refresh')))+
      installedPanel(inventory,runtimeCompare(catalog,chosen,inventory));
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
  const sharedCommand=!target&&manager;
  const commandButton=sharedCommand?btn('pkg-shared-command',t('公共库命令行安装','Install to shared library'),'',true):hasProject?btn('pkg-terminal',t('项目命令行安装','Project terminal'),target):'';
  const addButton=manager||hasProject?btn('pkg-import',t('导入安装包','Import package'),target,!sharedCommand):btn('project-new',t('创建项目','Create project'),'',true);
  const actions=sharedCommand?addButton+commandButton:commandButton+addButton;
  const selectTarget=project?'':field(t('查看范围','Scope'),select('catalog-target',[['',shared()],...projects.map(p=>[p.id,p.name])],target,'data-change="catalog-target"'));
  const usage=response.storage;
  const full=usage?.quota>0&&Number.isFinite(usage.bytes)?Math.max(0,Math.min(100,usage.bytes*100/usage.quota)):null;
  const capacity=usage?.quota&&!project?'<footer class="pkg-quota"><strong>'+t('公共库存储','Library storage')+'</strong>'+
    (full==null?'':'<span class="pkg-capacity" role="img" aria-label="'+t('公共库已用 ','Shared storage used ')+Math.round(full)+'%">'+
      '<svg aria-hidden="true" viewBox="0 0 44 44"><circle cx="22" cy="22" r="19"/><circle cx="22" cy="22" r="19" pathLength="100" stroke-dasharray="'+full+' 100"/></svg>'+Math.round(full)+'%</span>')+
    '<span>'+humanBytes(usage.bytes)+' '+t('共 ','of ')+humanBytes(usage.quota)+'</span><small>'+t('磁盘可用','Disk free')+' '+humanBytes(usage.free)+'</small></footer>':'';
  const selectedFilter=target&&selected.size?'<label class="catalog-selected"><input type="checkbox" data-selected-only>'+t('仅看已选','Selected only')+'</label>':'';
  const library=libraryView(packages,selected,manager,hasProject,selectTarget,selectedFilter,capacity);
  if(!project)return title(t('公共软件库','Package library'),'',actions)+library;
  const switcher='<div data-env-views role="group" aria-label="'+t('项目环境','Project environment')+'">'+
    '<button type="button" data-env-view="current" aria-pressed="true">'+t('当前环境','Current environment')+'</button>'+
    '<button type="button" data-env-view="available" aria-pressed="false">'+t('可选软件包','Available packages')+'</button></div>';
  const version=inventory?.python||project.runtime_python;
  const selectedCount=inventory?.packages?.some(p=>p.source)&&inventory.project_status!=='unavailable'?
    inventory.packages.filter(p=>p.source==='selected').length:selected.size;
  const extraLabel=version&&interpreterText!=='Python '+version;
  const summary='<div class="pkg-project-runtime">'+logo('python')+'<div><strong'+(extraLabel?'':' data-project-interpreter')+'>'+esc(version?'Python '+version:interpreterText)+'</strong>'+
    (extraLabel?'<small data-project-interpreter>'+esc(interpreterText)+'</small>':'')+'</div>'+
    '<span>'+t('直接选用','Selected')+' <b>'+selectedCount+'</b></span>'+btn('pkg-runtime',t('切换解释器','Switch interpreter'))+'</div>';
  const warning=runtimeWarning?'<p class="live-problem" role="status">'+esc(runtimeWarning)+'</p>':'';
  const fallback=!inventory&&project.env?'<p class="live-hint">'+esc(Object.entries(project.env).map(([k,v])=>k+' '+v).join(' · '))+'</p>':'';
  return '<section data-project-env><header>'+switcher+'<div class="actions">'+actions+'</div></header>'+warning+
    '<div data-env-panel="current">'+installedPanel(inventory,summary+fallback,true)+'</div>'+
    '<div data-env-panel="available" hidden>'+library+'</div></section>';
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
    modal({name:t('删除软件包版本','Delete package version'),fields:'<p class="destructive-target">'+esc(filename)+'</p>',submit:t('确认删除此版本','Delete this version'),onSave:async()=>{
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
    modal({name:t('更换项目封面','Change project cover'),fields:coverPicker(project,images),onChange:updateCoverPicker,onSave:async f=>{
      let choice=val(f,'cover');
      if(choice==='__upload'){
        const file=f.elements.custom.files[0],item=await api('/gallery/upload',{method:'POST',query:{scope:'project',project_id:project.id,filename:file.name,label:file.name},raw:file});
        choice=(item.image??item).id;
        if(!choice)throw Error(t('服务器未返回图片编号。','The image ID was not returned.'));
      }
      await api(projectPath(project.id),{method:'PATCH',body:{cover:selectedCover(choice)}});await refresh()}});
  }
}
export async function galleryView(ctx){
  const {user,route,projects,signal}=ctx,target=route.p.get('target')??'',response=await api('/gallery',{query:optionalProject(target),signal});
  const images=(response.images??[]).filter(item=>target||item.scope==='shared');
  return title(t('图片库','Image library'),t('为项目选择公共图片或保存自己的封面。','Choose a shared image or store a private project cover.'),canManageLab(user)||projects.length?btn('gallery-upload',canManageLab(user)?t('添加图片','Add image'):t('添加项目封面','Add project cover'),'',true):'')+
    '<div class="live-filters">'+field(t('查看范围','Show images for'),select('gallery-target',[['',t('公共图库','Shared gallery')],...projects.map(p=>[p.id,p.name])],target,'data-change="gallery-target"'))+'</div>'+
    (target?'':'<h2 class="gallery-section-title">'+t('内置封面','Built-in covers')+'</h2><div class="live-tiles">'+builtinGallery()+'</div>')+
    (!target&&images.length?'<h2 class="gallery-section-title">'+t('已上传的图片','Uploaded images')+'</h2>':'')+
    (images?.length?'<div class="live-tiles">'+images.map(i=>'<article class="live-card cover-tile"><img loading="lazy" alt="" src="'+esc(imageUrl(i))+'"><div><h3>'+esc(i.label)+'</h3><p>'+esc(i.scope==='shared'?t('公共图片','Shared image'):privateScope())+'</p>'+
      ((i.scope==='shared'?canManageLab(user):projects.some(p=>p.id===i.project_id))?'<div class="actions">'+btn('gallery-edit',t('重命名','Rename'),i.id)+btn('gallery-remove',t('移除','Remove'),i.id)+'</div>':'')+'</div></article>').join('')+'</div>':target?empty(t('这个范围内还没有图片。','There are no images in this scope.')):'');
}
