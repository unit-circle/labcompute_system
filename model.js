import {sessionForGpu} from './jupyter-state.js';
import {opsGpuAllocation} from './ops-state.js';
import {defaultGallery} from './covers.js';
const storeKey='labcompute.workspace.v1';
export const sessionKey='labcompute.identity.v1';
export const roles={owner:'群主',admin:'管理员',member:'成员'};
export const kinds={robot:'机器人仿真',turbine:'机械装配',chips:'视觉识别'};
export const packages=[
 {id:'torch',name:'PyTorch',symbol:'Pt',color:'coral',category:'深度学习',versions:['2.6.0','2.5.1','2.4.1']},
 {id:'numpy',name:'NumPy',symbol:'Np',color:'blue',category:'科学计算',versions:['2.2.3','2.1.3','1.26.4']},
 {id:'opencv',name:'OpenCV',symbol:'Cv',color:'mint',category:'计算机视觉',versions:['4.11.0','4.10.0']},
 {id:'scipy',name:'SciPy',symbol:'Sp',color:'violet',category:'科学计算',versions:['1.15.2','1.14.1']},
 {id:'pandas',name:'pandas',symbol:'Pd',color:'gold',category:'数据分析',versions:['2.2.3','2.1.4']},
 {id:'matplotlib',name:'Matplotlib',symbol:'Mp',color:'blue',category:'可视化',versions:['3.10.1','3.9.4']}
];
export const makeId=()=>crypto.randomUUID();
export const pathOf=u=>'/data/users/'+u;
export function makeProject(owner,name,kind,gpu,version){
 const now=Date.now();
 return {id:makeId(),owner,name,kind,gpu,env:{torch:version},privateEnv:false,created:now,opened:now,files:[],task:null};
}
export function canManage(actor,target){
 return !!actor&&!!target&&actor.id!==target.id&&(actor.role==='owner'&&target.role!=='owner'||actor.role==='admin'&&target.role==='member');
}
export function active(p){return p.task?.status==='running'}
function seed(){
 let users=[['felix','Felix Xin','member'],['owner','实验室负责人','owner'],['admin','实验室管理员','admin'],['lin','林同学','member']].map(([id,label,role])=>({id,label,role,enabled:true}));
 let projects=[['felix','双臂协同装配','robot',0],['felix','叶片与轮盘装配','turbine',2],['felix','芯片托盘视觉分拣','chips',2],['lin','数值计算实验','turbine',1]].map(([owner,name,kind,gpu],i)=>{
    const p=makeProject(owner,name,kind,gpu,i===1?'2.5.1':'2.6.0');
    p.opened-=i*86400000;
    p.files=[{id:makeId(),name:'train.py',kind:'file',content:'# '+name+'\nimport torch\n\nprint(torch.__version__)\n'},
             {id:makeId(),name:'results',kind:'folder',children:[]}];
    if(i===0||i===3)p.task={name:'train.py',status:'running',start:Date.now()-((i?37:18)*60+24)*1000,log:['项目环境已就绪','已绑定 GPU 0'+gpu,'模拟任务已开始']};
    return p;
 });
 return {users,projects,gallery:defaultGallery(),library:{torch:['2.6.0','2.5.1'],numpy:['2.2.3'],opencv:['4.11.0']}};
}
export function readState(){
 const raw=localStorage.getItem(storeKey);
 if(raw){
   const data=JSON.parse(raw);
   data.gallery??=defaultGallery();
   const legacy=data.projects.map(p=>p.jupyter).filter(s=>s&&'expiresAt' in s);
   for(const session of legacy){
     if(session.status==='running'&&session.expiresAt<=Date.now()){
       session.status='stopped';
       session.stoppedAt=session.expiresAt;
     }
     delete session.expiresAt;
   }
   if(legacy.length)saveState(data);
   return data;
 }
 const data=seed();saveState(data);return data;
}
export function saveState(data){localStorage.setItem(storeKey,JSON.stringify(data))}
export function isStateEvent(e){return e.key===storeKey}
export function gpuState(data,i){
 let p=data.projects.find(p=>active(p)&&p.gpu===i);
 if(!p){
   const session=sessionForGpu(data,i);
   if(session)return {id:i,busy:true,used:0,util:0,user:session.owner,project:session.id};
   return opsGpuAllocation(data,i)??{id:i,busy:false,used:0,util:0};
 }
 const used=i===0?48:i===1?29:35;return {id:i,busy:true,used,util:i===0?72:i===1?43:57,user:p.owner,project:p.id};
}
export async function digest(pw,salt){
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(pw),'PBKDF2',false,['deriveBits']);
 const data=await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode(salt),iterations:120000,hash:'SHA-256'},key,256);
 return Array.from(new Uint8Array(data),v=>v.toString(16).padStart(2,'0')).join('');
}
