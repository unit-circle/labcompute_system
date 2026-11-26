// Local illustrations built from projected mechanical geometry. All surfaces use the same camera.
const tau = 2 * Math.PI;
const plus = (a,b) => a.map((x,i)=>x+b[i]);
const minus = (a,b) => a.map((x,i)=>x-b[i]);
const times = (a,n) => a.map(x=>x*n);
const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit = a => times(a,1/(Math.hypot(...a)||1));
const lamp=unit([-0.5,-0.6,1]);
function scene(){
  const faces=[];
  function face(v,c,metal=0){
    const normal=unit(cross(minus(v[1],v[0]),minus(v[2],v[0])));
    faces.push({v,c,n:normal,metal});
  }
  function cylinder(a,b,r1,r2,col,steps=32,metal=0){
    const dir=unit(minus(b,a));const ref=Math.abs(dir[2])>0.8?[1,0,0]:[0,0,1];
    const x=unit(cross(dir,ref)),y=cross(dir,x);
    const ring=(p,r)=>Array.from({length:steps},(_,i)=>plus(p,times(plus(times(x,Math.cos(i*tau/steps)),times(y,Math.sin(i*tau/steps))),r)));
    const one=ring(a,r1),two=ring(b,r2);
    face(one.slice().reverse(),col,metal);face(two,col,metal);
    for(let i=0;i<steps;i++){const j=(i+1)%steps;face([one[i],one[j],two[j],two[i]],col,metal)}
  }
  function box(x,y,z,w,d,h,col){
    const v=[[x,y,z],[x+w,y,z],[x+w,y+d,z],[x,y+d,z]].map(p=>p.slice());
    const top=v.map(p=>plus(p,[0,0,h]));
    face(top,col);face(v.slice().reverse(),col);
    for(let i=0;i<4;i++){const j=(i+1)%4;face([v[i],v[j],top[j],top[i]],col)}
  }
  return {faces,face,cylinder,box};
}
const ivory=[198,207,197],light=[226,232,216],mid=[121,145,141],dark=[48,65,63],rim=[65,85,79],lime=[171,202,119];
function robot(){
  const s=scene(),C=s.cylinder; const z=(h)=>[0,0,h];
  C(z(0),z(.08),.84,.87,dark,48); C(z(.08),z(.18),.82,.79,mid,48);
  C(z(.18),z(.45),.65,.58,ivory,48); C(z(.45),z(.50),.56,.56,dark,48); C(z(.5),z(.89),.5,.42,light,48);
  const joints=[[0,0,.95],[-.90,.05,2.38],[.53,.08,3.12],[1.31,.1,2.6]];
  function link(a,b,r){const delta=minus(b,a),p=t=>plus(a,times(delta,t));
    C(p(.06),p(.19),r*.74,r,ivory,36); C(p(.19),p(.73),r,r*.77,light,36); C(p(.73),p(.95),r*.77,r*.57,ivory,36);
    const r1=times(unit(delta),.032); C(p(.74),plus(p(.74),r1),r*.786,r*.78,mid,36);
  }
  function joint(p,r){
    const a=t=>plus(p,[0,t,0]);
    C(a(-r*.87),a(r*.87),r,r,ivory,40);
    C(a(-r*.96),a(-r*.85),r*.81,r*.85,dark,40);
    C(a(-r*1.03),a(-r*.95),r*.63,r*.70,mid,40);
    C(a(-r*1.07),a(-r*1.03),r*.44,r*.44,dark,36);
    C(a(-r*1.09),a(-r*1.07),r*.30,r*.31,lime,36);
    for(let i=0;i<6;i++){let k=i*tau/6;const q=plus(a(-r*.97),[Math.cos(k)*r*.72,0,Math.sin(k)*r*.72]);C(plus(q,[0,-.013,0]),q,.019,.019,mid,8)}
  }
  link(joints[0],joints[1],.36);link(joints[1],joints[2],.29);link(joints[2],joints[3],.20);
  joints.forEach((p,i)=>joint(p,[.44,.38,.30,.22][i]));
  const [ex,ey,ez]=joints[3],tip=[ex+.25,ey,ez-.29];C(joints[3],tip,.16,.16,dark,28);
  s.box(tip[0]-.13,ey-.23,tip[2]-.13,.34,.46,.18,mid);
  for(const side of [-1,1]){let p=[tip[0]+.09,ey+side*.18,tip[2]-.07],q=plus(p,[.04,side*.04,-.28]);C(p,q,.06,.048,dark,8);C(q,plus(q,[-.02,-side*.09,-.18]),.048,.028,light,8)}
  return s.faces;
}
function turbine(){
  const s=scene(),C=s.cylinder,axis=(y)=>[0,y,0];
  C(axis(-.12),axis(.2),.69,.68,[143,149,181],60,1);
  for(let i=0;i<42;i++){
    const a=tau*i/42;let previous;
    for(let j=0;j<=7;j++){
      const t=j/7,r=.61+1.00*t,twist=a+.42*t-.12*t*t;
      const pos=(o,y)=>[r*Math.cos(twist+o),y,r*Math.sin(twist+o)];
      const strip=[pos(-.036-.03*t,-.2+.23*t),pos(.041+.041*t,.22+.07*t)];
      if(previous)s.face([previous[0],strip[0],strip[1],previous[1]],[169,169,204],1);
      previous=strip;
    }
  }
  C(axis(-.29),axis(-.13),.64,.68,[99,106,141],60,1);C(axis(-.39),axis(-.29),.48,.56,[171,177,206],48,1);
  C(axis(-.47),axis(-.39),.29,.39,[80,89,121],48,1);C(axis(-.49),axis(-.47),.23,.23,[37,39,52],48);
  for(let i=0;i<12;i++){let a=i*tau/12;let p=[.55*Math.cos(a),-.30,.55*Math.sin(a)];C(plus(p,[0,-.025,0]),p,.04,.04,[50,53,77],9)}
  return s.faces;
}
function chips(){
  const s=scene();
  for(let i=0;i<4;i++)for(let j=0;j<3;j++){
    let x=i*.71-1.39,y=j*.74-.96;
    s.box(x,y,0,.58,.60,.085,[155,128,95]);s.box(x+.025,y+.025,.085,.53,.55,.16,[79,70,66]);
    s.box(x+.078,y+.08,.245,.425,.44,.02,[175,140,96]);
    for(let k=0;k<6;k++){let d=k*.081;s.box(x+.06+d,y-.035,.035,.033,.065,.03,[215,169,102]);s.box(x+.06+d,y+.57,.035,.033,.065,.03,[215,169,102])}
    for(let k=0;k<3;k++)s.box(x+.1,y+.13+k*.07,.266,.28-k*.035,.012,.006,[112,93,75]);
  }
  return s.faces;
}
const meshes={robot:robot(),turbine:turbine(),chips:chips()};
function workcell(){
 const bench=scene();
 bench.box(-2.15,-.8,-.22,4.30,1.60,.13,[68,88,76]);
 bench.box(-2.11,-.76,-.09,4.22,1.52,.09,[111,130,115]);
 bench.box(-.30,-.46,0,.61,.55,.23,[89,104,95]);
 bench.cylinder([0,-.18,.23],[0,-.18,.38],.23,.21,lime,28);
 function arm(side){
   const size=side===1?.80:.68;
   return meshes.robot.map(f=>{
     const transform=p=>[p[0]*side*size-side*1.22,p[1]*size+(side===1?.17:-.13),p[2]*size];
     const pts=f.v.map(transform);if(side===-1)pts.reverse();
     return {...f,v:pts,n:unit(cross(minus(pts[1],pts[0]),minus(pts[2],pts[0])))};
   });
 }
 return bench.faces.map((f,i)=>({...f,under:i<12})).concat(arm(1),arm(-1));
}
const twinArms=workcell();
const lightPalette={robot:['#afc5cf','#dce8ec','#5d8396'],turbine:['#c4c0d9','#e5e1eb','#8176a2'],chips:['#dccab8','#eee5d5','#92784f']};
const darkPalette={robot:['#171717','#343434','#a8a8a8'],turbine:['#191919','#363636','#bdbdbd'],chips:['#191919','#303030','#aeaeae']};
const views={robot:[3,-8,3.2],turbine:[3.2,-8,2.6],chips:[4,-6,5]};
function drawArt(c,angle=0){
 const ctx=c.getContext('2d');if(!ctx)return;
 const w=c.clientWidth,h=c.clientHeight;if(!w||!h)return;
 const d=Math.min(window.devicePixelRatio||1,2);c.width=Math.round(w*d);c.height=Math.round(h*d);ctx.setTransform(d,0,0,d,0,0);
 const key=c.dataset.art in meshes?c.dataset.art:'robot',hero=c.hasAttribute('data-feature'),light=document.documentElement.dataset.theme==='light',[base,glow,accent]=(light?lightPalette:darkPalette)[key];
 const g=ctx.createRadialGradient(w*.67,h*.41,5,w*.62,h*.39,w*.93);g.addColorStop(0,glow);g.addColorStop(1,base);ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
 // An isometric bench and concentric registration lines ground the object.
 const camera=views[key],cs=Math.cos(angle),sn=Math.sin(angle);
 const cam=unit([camera[0]*cs-camera[1]*sn,camera[1]*cs+camera[0]*sn,camera[2]]),right=unit(cross([0,0,1],cam)),up=cross(cam,right);
 const project=p=>[dot(p,right),-dot(p,up),dot(p,cam)];
 const mesh=hero&&key==='robot'?twinArms:meshes[key];
 const fs=mesh.map(f=>({...f,p:f.v.map(project)}));
 const all=fs.flatMap(f=>f.p);const xs=all.map(p=>p[0]),ys=all.map(p=>p[1]);
 const minx=Math.min(...xs),maxx=Math.max(...xs),miny=Math.min(...ys),maxy=Math.max(...ys);
 const scale=Math.min((hero?w*.57:w*.80)/(maxx-minx),h*(hero?.92:.85)/(maxy-miny));
 const cx=w*(hero?.71:.5),cy=h*(hero?.53:.50),mx=(maxx+minx)/2,my=(maxy+miny)/2;
 const point=p=>[cx+(p[0]-mx)*scale,cy+(p[1]-my)*scale];
 function line(a,b){ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.stroke()}
 ctx.strokeStyle=accent;ctx.lineWidth=.65;ctx.globalAlpha=.14;
 for(let i=-12;i<13;i++){let off=key==='turbine'?-1.7:0;line(point(project([i*.40,-5,off])),point(project([i*.40,5,off])));line(point(project([-5,i*.40,off])),point(project([5,i*.40,off])))}
 ctx.globalAlpha=.24;for(let i=0;i<3;i++){ctx.beginPath();ctx.ellipse(cx,cy+h*.29,scale*(.85+i*.32),scale*(.22+i*.09),-.10,0,tau);ctx.stroke()}
 ctx.globalAlpha=1;let shadow=ctx.createRadialGradient(cx,cy+h*.28,0,cx,cy+h*.28,w*.24);shadow.addColorStop(0,'#07100c60');shadow.addColorStop(1,'#07100c00');ctx.fillStyle=shadow;ctx.fillRect(0,0,w,h);
 fs.sort((a,b)=>Number(!!b.under)-Number(!!a.under)||a.p.reduce((t,p)=>t+p[2],0)/a.p.length-b.p.reduce((t,p)=>t+p[2],0)/b.p.length);
 for(const f of fs){let n=f.n;if(f.metal&&dot(n,cam)<0)n=times(n,-1);const shade=.55+.41*Math.max(0,dot(n,lamp))+.11*Math.max(0,dot(n,cam));const spec=Math.pow(Math.max(0,dot(n,unit(plus(lamp,cam)))),f.metal?7:18)*(f.metal?62:35);
 const rgb=f.c.map(x=>Math.min(255,Math.round(x*shade+spec)));ctx.fillStyle='rgb('+rgb.join(',')+')';ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=.38;ctx.beginPath();f.p.forEach((v,i)=>i?ctx.lineTo(...point(v)):ctx.moveTo(...point(v)));ctx.closePath();ctx.fill();ctx.stroke()}
 if(hero){const veil=ctx.createLinearGradient(0,0,w*.58,0);const color=light?'#e1eced':'#101010';veil.addColorStop(0,color+'f8');veil.addColorStop(.50,color+'cf');veil.addColorStop(1,color+'00');ctx.fillStyle=veil;ctx.fillRect(0,0,w,h)}
}
const observer=new ResizeObserver(entries=>{for(const e of entries)drawArt(e.target)});
const wired=new WeakSet();
export function mountArt(root){observer.disconnect();root.querySelectorAll('canvas[data-art]').forEach(c=>{
 observer.observe(c);drawArt(c);if(!c.hasAttribute('data-feature')||wired.has(c)||!matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches)return;
 wired.add(c);const host=c.parentElement;let angle=0,target=0,frame=0,last=0;
 function paint(t){if(!c.isConnected){frame=0;return}if(t-last>32){angle+=(target-angle)*.28;last=t;drawArt(c,angle)}
   if(Math.abs(target-angle)>.003)frame=requestAnimationFrame(paint);else{angle=target;drawArt(c,angle);frame=0}}
 function aim(to){target=to;if(!frame)frame=requestAnimationFrame(paint)}
 host.addEventListener('pointermove',e=>{const b=host.getBoundingClientRect();aim(((e.clientX-b.left)/b.width-.5)*.28)});
 host.addEventListener('pointerleave',()=>aim(0));
})}
