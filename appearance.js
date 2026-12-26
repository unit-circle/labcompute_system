const root = document.documentElement;
const key = 'labcompute.appearance.v1';
const stored = (() => {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
})();
export const typefaces = {
  deng: ['等线', 'DengXian'],
  yahei: ['微软雅黑', 'Microsoft YaHei'],
  noto: ['Noto 黑体', 'Noto Sans'],
  serif: ['宋体标题', 'Serif headings']
};
export const prefs = {
  theme: stored.theme === 'light' ? 'light' : 'dark',
  lang: stored.lang === 'en' ? 'en' : 'zh',
  typeface: Object.keys(typefaces).includes(stored.typeface) ? stored.typeface : 'deng'
};

function skyTexture(canvas, depth) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  let seed = 31337 + depth * 701;
  function random() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
  if (depth === 0) {
    // A diagonal band of individually painted dust clouds. Gradients are rasterized only on resize.
    for (let i=0; i<95; i++) {
      const x = random() * width, y = (.83 - x / width * .87 + (random()-.5)*.33) * height;
      const r = (40 + random()*120) * Math.min(1.4, width/720);
      const g = ctx.createRadialGradient(x,y,0,x,y,r);
      g.addColorStop(0, random()>.47 ? 'rgba(176,176,176,.032)' : 'rgba(132,132,132,.023)');
      g.addColorStop(1, 'rgba(150,150,150,0)');
      ctx.fillStyle=g; ctx.fillRect(x-r,y-r,2*r,2*r);
    }
  }
  const count = Math.round(width * height / (depth ? 9700 : 1950));
  for (let i=0;i<count;i++) {
    const x=random()*width, y=random()*height, bright=random();
    const r=(depth ? .46 : .22)+bright*(depth?.87:.52);
    const opacity=(depth?.35:.20)+bright*.52;
    const gray=Math.round(185+bright*70);
    ctx.fillStyle='rgba('+gray+','+gray+','+gray+','+opacity+')';
    ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
    if(depth && bright>.88) {
      const glow=ctx.createRadialGradient(x,y,0,x,y,r*6);glow.addColorStop(0,'rgba(240,240,240,.20)');glow.addColorStop(1,'rgba(240,240,240,0)');
      ctx.fillStyle=glow;ctx.fillRect(x-r*6,y-r*6,r*12,r*12);
      ctx.strokeStyle='rgba(245,245,245,.44)';ctx.lineWidth=.55;ctx.beginPath();ctx.moveTo(x-r*2.6,y);ctx.lineTo(x+r*2.6,y);ctx.moveTo(x,y-r*2.6);ctx.lineTo(x,y+r*2.6);ctx.stroke();
    }
  }
}
const sky=document.querySelector('#night-sky');
const repaint=()=>{if(prefs.theme==='dark')sky.querySelectorAll('canvas').forEach(skyTexture)};
new ResizeObserver(repaint).observe(sky);
document.addEventListener('visibilitychange',()=>sky.classList.toggle('sleep',document.hidden));

export function applyAppearance() {
  root.dataset.theme=prefs.theme;
  root.dataset.typeface=prefs.typeface;
  root.lang=prefs.lang==='en'?'en':'zh-CN';
  document.querySelector('meta[name=theme-color]').content=prefs.theme==='dark'?'#000000':'#edf2f6';
  localStorage.setItem(key,JSON.stringify(prefs));
  repaint();
}
export function appearanceControls() {
  return '<div class="appearance-controls"><button type="button" data-act="theme"></button><button type="button" data-act="language"></button></div>';
}
export function paintControls() {
  const en=prefs.lang==='en', dark=prefs.theme==='dark';
  document.querySelectorAll('[data-act=theme]').forEach(b=>{
    b.setAttribute('aria-label',en?(dark?'Switch to light theme':'Switch to dark theme'):(dark?'切换为亮色':'切换为暗色'));
    b.title=b.getAttribute('aria-label');
    b.innerHTML='<span aria-hidden="true" class="theme-symbol">'+(dark?'☼':'☾')+'</span>';
  });
  document.querySelectorAll('[data-act=language]').forEach(b=>{
    b.setAttribute('translate','no');
    b.setAttribute('aria-label',en?'切换到中文':'Switch to English');
    b.title=b.getAttribute('aria-label');
    b.innerHTML='<span class="lang-code">'+(en?'中文':'EN')+'</span>';
  });
}
applyAppearance();
