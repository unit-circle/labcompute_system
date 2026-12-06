'use strict';
const query=new URLSearchParams(location.search), token=query.get('token');
const en=query.get('lang')==='en', label=(zh,english)=>en?english:zh;
document.documentElement.lang=en?'en':'zh-CN';
document.querySelector('#title').textContent=label('项目终端','Project terminal');
document.querySelector('#project').textContent=[query.get('project'),query.get('runtime')].filter(Boolean).join(' · ');
history.replaceState(null,'',location.pathname+(en?'?lang=en':''));
const statusLine=document.querySelector('[role=status]'), retry=document.querySelector('button');
retry.textContent=label('重新连接','Reconnect');
const terminal=new Terminal({cursorBlink:true,fontSize:17,fontFamily:'Cascadia Mono, Consolas, monospace',theme:{background:'#141614',foreground:'#eef4e9',cursor:'#bae295'}});
const area=document.querySelector('#console');
terminal.open(area);
let socket;
function fit(){
  const canvas=area.querySelector('.xterm-screen');
  if(!canvas||canvas.clientWidth<=0||canvas.clientHeight<=0)return;
  const cols=Math.max(10,Math.floor((area.clientWidth-40)/(canvas.clientWidth/terminal.cols)));
  const rows=Math.max(3,Math.floor((area.clientHeight-22)/(canvas.clientHeight/terminal.rows)));
  terminal.resize(cols,rows);
  if(socket?.readyState===1)socket.send(JSON.stringify(['set_size',rows,cols,area.clientHeight,area.clientWidth]));
}
new ResizeObserver(fit).observe(area);
terminal.onData(text=>{if(socket?.readyState===1)socket.send(JSON.stringify(['stdin',text]))});
async function connect(){
  retry.hidden=true;statusLine.textContent=label('连接中…','Connecting…');
  try{
    const headers=token?{Authorization:'token '+token}:{'X-XSRFToken':decodeURIComponent(document.cookie.match(/(?:^|; )_xsrf=([^;]+)/)?.[1]??'')};
    const list=await fetch('/api/terminals',{headers});if(!list.ok)throw Error(String(list.status));
    const existing=await list.json();
    let name=sessionStorage.getItem('terminal');
    if(!existing.some(record=>record.name===name)){
      const res=await fetch('/api/terminals',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'});
      if(!res.ok)throw Error(String(res.status));name=(await res.json()).name;sessionStorage.setItem('terminal',name);
    }
    const u=new URL('/terminals/websocket/'+encodeURIComponent(name),location.href);
    u.protocol=location.protocol==='https:'?'wss:':'ws:';if(token)u.searchParams.set('token',token);
    socket=new WebSocket(u);
    socket.onopen=()=>{statusLine.textContent=label('已连接','Connected');fit();terminal.focus()};
    socket.onmessage=e=>{const [kind,value]=JSON.parse(e.data);if(kind==='stdout')terminal.write(value)};
    socket.onclose=()=>{statusLine.textContent=label('连接已关闭','Disconnected');retry.hidden=false};
  }catch(error){statusLine.textContent=label('连接失败','Connection failed')+' · '+error.message;retry.hidden=false}
}
retry.onclick=connect;connect();
