import {api,t,esc,title,btn,empty,field,input,select,val,humanBytes,localTime,modal,toast,external,roleName} from './live-base.js';

const canManage=(actor,row)=>actor.id!==row.id&&(actor.role==='owner'&&row.role!=='owner'||actor.role==='admin'&&row.role==='member');
export async function accountsView({user,signal}){
  const {accounts}=await api('/accounts',{signal});
  return title(t('账号管理','Accounts'),t('管理成员的身份、状态和账号目录。','Manage lab membership, account folders and access.'),btn('account-new',t('创建成员账号','Create member'),'',true))+
    '<label class="filterbox"><input data-filter="accounts" type="search" placeholder="'+t('搜索账号或姓名','Search account or name')+'"></label><div class="live-list" id="accounts-list">'+accounts.map(row=>{
      const manage=canManage(user,row);
      return '<article class="live-row" data-search="'+esc((row.id+' '+row.label).toLowerCase())+'"><span class="live-avatar">'+esc(row.id.slice(0,2).toUpperCase())+'</span><div class="row-major"><strong>'+esc(row.label||row.id)+'</strong><small>'+esc(row.id)+'</small></div><span class="live-pill">'+roleName(row.role)+'</span><span class="live-pill '+(row.enabled?'good':'')+'">'+(row.enabled?t('启用','Enabled'):t('停用','Disabled'))+'</span><div class="actions">'+
        (manage?((user.role==='owner'?btn('account-role',row.role==='admin'?t('撤销管理员','Revoke admin'):t('设为管理员','Make admin'),row.id,'','data-role="'+(row.role==='admin'?'member':'admin')+'"'):'')+
          btn('account-state',row.enabled?t('停用','Disable'):t('启用','Enable'),row.id,false,'data-enable="'+(!row.enabled)+'"')+btn('account-delete',t('销户','Delete account'),row.id)):'')+'</div></article>';
    }).join('')+'</div><p data-none="accounts" hidden>'+t('没有匹配的账号','No matching accounts')+'</p>';
}
const textState=v=>v===true?t('已连接','Available'):v===false?t('未配置或不可用','Unavailable'):esc(v?.reason??v?.state??v??'—');
const nodeFact=(k,v)=>'<div><dt>'+esc(k)+'</dt><dd>'+v+'</dd></div>';
function detailValues(fields) {
  if(fields==null)return '—';
  if(typeof fields!=='object')return esc(fields);
  return Object.entries(fields).map(([k,v])=>{
    if(v===null||v===undefined)return '';
    if(typeof v==='object')return '<div><b>'+esc(k)+'</b> '+detailValues(v)+'</div>';
    return '<span class="kv-detail">'+esc(k)+' '+(/bytes/i.test(k)?humanBytes(v):esc(v))+'</span>';
  }).join('')||'—';
}
function auditPanel(items){
  const actions={create:t('已创建','Created'),enable:t('已启用','Enabled'),disable:t('已停用','Disabled'),role:t('已更新','Updated'),password:t('已更新','Updated'),delete:t('已删除','Deleted'),requested:t('已请求','Requested'),accepted:t('已接受','Accepted'),failed:t('失败','Failed'),created:t('已创建','Created'),deleted:t('已删除','Deleted')};
  const rows=items.map(r=>{
    const parts=String(r.action??'').split(/[. :/]/),last=parts.at(-1);
    return '<tr><td>'+esc(localTime(r.created))+'</td><td>'+esc(r.actor)+'</td><td>'+esc(r.action)+'</td><td>'+esc(r.target)+'</td><td>'+esc(actions[last]??'—')+'</td></tr>';
  }).join('');
  return '<details class="live-card live-audit"><summary>'+t('最近的管理操作','Recent administrative operations')+' · '+items.length+'</summary>'+
    (rows?'<div class="table-wrap"><table><thead><tr>'+[t('时间','Time'),t('账号','Actor'),t('操作','Action'),t('对象','Target'),t('结果','Outcome')].map(l=>'<th>'+l+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div>':empty(t('暂无操作记录。','No administrative operations yet.')))+'</details>';
}
export async function opsView({signal}){
  const info=await api('/ops',{signal}),node=info.node??{},cap=info.capabilities??{},links=info.links??{};
  const services=info.services??[],containers=info.containers??[],templates=info.templates??[];
  return title(t('服务器管理','Server management'),node.hostname??'',btn('refresh',t('刷新','Refresh'))) +
    Object.entries(info.errors??{}).map(([key,msg])=>'<p class="live-problem">'+esc(key)+' · '+esc(msg)+'</p>').join('')+'<section class="live-card"><div class="sectionhead"><h2>'+t('主机','Host')+'</h2><div class="actions">'+(links.cockpit?external(links.cockpit,'Cockpit'):'')+(links.grafana?external(links.grafana,'Grafana'):'')+(links.ondemand?external(links.ondemand,'Open OnDemand'):'')+'</div></div>'+
    '<dl class="live-facts">'+nodeFact(t('操作系统','Operating system'),esc(node.platform??'—'))+nodeFact(t('逻辑处理器','Logical processors'),esc(node.cpu_count??'—'))+nodeFact(t('物理内存','Memory'),humanBytes(node.memory_bytes))+
    nodeFact(t('可用内存','Available memory'),humanBytes(node.memory_available_bytes))+nodeFact(t('磁盘占用','Disk usage'),humanBytes(node.disk?.used)+' / '+humanBytes(node.disk?.total))+
    nodeFact(t('网络','Network'),Array.isArray(node.network)?(node.network.map(n=>'<div>'+esc(n.name)+' <small>↓ '+humanBytes(n.received_bytes)+' ↑ '+humanBytes(n.sent_bytes)+'</small></div>').join('')||'—'):detailValues(node.network))+'</dl></section>'+
    '<div class="live-admin-grid"><section class="live-card"><div class="sectionhead"><h2>'+t('系统服务','System services')+'</h2><span class="live-pill">'+textState(cap.systemd)+'</span></div>'+
    (services.length?services.map(s=>'<article class="live-entry"><strong>'+esc(s.unit)+'</strong><small>'+esc(s.state)+'</small><div class="actions">'+(cap.systemd===true?['start','stop','restart'].map((v,i)=>btn('ops-service',[t('启动','Start'),t('停止','Stop'),t('重启','Restart')][i],s.unit,false,'data-operation="'+v+'"')).join(''):'')+'</div></article>').join(''):empty(t('暂无可管理的服务。','No managed services.')))+'</section>'+
    '<section class="live-card"><div class="sectionhead"><h2>'+t('受管容器','Managed containers')+'</h2><span class="live-pill">'+textState(cap.portainer)+'</span></div>'+(cap.portainer&&templates.length?btn('ops-create',t('从模板创建容器','Create from template'),'',true):'')+
    (containers.length?containers.map(c=>'<article class="live-entry"><strong>'+esc(c.name??c.id)+'</strong><small>'+esc(c.image)+' · '+esc(c.state)+'</small><div class="actions">'+(cap.portainer===true?btn('ops-container',String(c.state).toLowerCase()==='running'?t('停止','Stop'):t('启动','Start'),c.id,false,'data-operation="'+(String(c.state).toLowerCase()==='running'?'stop':'start')+'"'):'')+'</div></article>').join(''):empty(t('暂无受管容器。','No managed containers.')))+'</section></div>'+
    '<section class="live-card"><div class="sectionhead"><h2>'+t('主机电源','Host power')+'</h2><span class="live-pill">'+textState(cap.power)+'</span></div>'+
    (cap.power===true?'<div class="actions">'+btn('ops-power',t('重启服务器','Reboot host'),node.hostname,false,'data-operation="reboot"')+btn('ops-power',t('关机','Power off'),node.hostname,false,'data-operation="poweroff"')+'</div>':'')+'</section>'+auditPanel(info.audit??[]);
}
export async function adminAction(action,id,el,{refresh}){
  if(action==='account-new'){
    modal({name:t('创建成员账号','Create member account'),fields:field(t('登录账号','Username'),input('id','','text','required autocomplete="off"'))+
      field(t('显示名称','Display name'),input('label','','text','required'))+field(t('初始密码（10–512 个字符）','Initial password (10–512 characters)'),input('password','','password','required autocomplete="new-password" minlength="10" maxlength="512"')),
      onSave:async f=>{await api('/accounts',{method:'POST',body:{id:val(f,'id').trim(),label:val(f,'label').trim(),password:val(f,'password')}});await refresh()}});return;
  }
  if(action==='account-role'||action==='account-state'||action==='account-delete'){
    const remove=action==='account-delete';
    modal({name:el.textContent,fields:'<p><strong>'+esc(id)+'</strong></p>'+
      (remove?'<p class="live-hint">'+t('销户会移除该账号和项目目录。请再次输入账号名。','Deletion removes this account and its project folder. Re-enter the username.')+'</p>'+field(t('确认账号名','Confirm username'),input('confirm','','text','required autocomplete="off"')):''),
      submit:el.textContent,onSave:async f=>{
        if(remove&&val(f,'confirm')!==id)throw Error(t('账号名不匹配。','The username does not match.'));
        await api('/accounts/'+encodeURIComponent(id),remove?{method:'DELETE',query:{confirm:id}}:{method:'PATCH',body:action==='account-role'?{role:el.dataset.role}:{enabled:el.dataset.enable==='true'}});
        await refresh()}});return;
  }
  if(action==='ops-create'){
    const state=await api('/ops'),templates=state.templates??[];
    modal({name:t('从模板创建容器','Create from template'),fields:field(t('受管模板','Managed template'),select('template',templates.map(v=>[v.id,v.id+' · '+v.image]),templates[0]?.id,'required'))+
      field(t('容器名称','Container name'),input('name','','text','required maxlength="63" autocomplete="off"')),onSave:async f=>{
        await api('/ops/containers',{method:'POST',body:{template:val(f,'template'),name:val(f,'name').trim()}});await refresh()}});return;
  }
  if(action.startsWith('ops-')){
    const operation=el.dataset.operation,power=action==='ops-power';
    const path=power?'/ops/power/'+operation:'/ops/'+(action==='ops-service'?'services':'containers')+'/'+encodeURIComponent(id)+'/'+operation;
    modal({name:el.textContent,fields:'<p class="mono">'+esc(id)+'</p>'+(power?field(t('输入主机名确认','Enter the hostname to confirm'),input('confirm','','text','required autocomplete="off"')):''),
      submit:el.textContent,onSave:async f=>{if(power&&val(f,'confirm')!==id)throw Error(t('主机名不匹配。','The hostname does not match.'));
        await api(path,{method:'POST',body:power?{confirm:id}:undefined});toast(t('操作已提交','Operation submitted'));await refresh()}});
  }
}
