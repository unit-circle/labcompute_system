using System;
using System.Net;
using System.Net.Http;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
namespace LabCompute.Desktop {
    sealed partial class Workspace {
        readonly JavaScriptSerializer codec=new JavaScriptSerializer();
        readonly HttpClient accountsClient=new HttpClient(new HttpClientHandler{UseCookies=false,AllowAutoRedirect=false}){Timeout=TimeSpan.FromSeconds(5)};
        CancellationTokenSource pendingAi;
        string pendingId;
        DateTime lastCompletion=DateTime.MinValue;
        void CancelAi(){if(pendingAi!=null)pendingAi.Cancel();}
        async Task<string> SessionCookie(Uri origin){
            if(origin==null || !view.Visible || view.CoreWebView2==null)return null;
            var identity=new Uri(origin,"api/auth/me");
            var cookies=await view.CoreWebView2.CookieManager.GetCookiesAsync(identity.AbsoluteUri);
            var session=Array.Find(new List<CoreWebView2Cookie>(cookies).ToArray(),c=>c.Name=="labcompute_session");
            return session==null?null:session.Value;
        }
        async Task<string> Account(Uri origin,bool ownerOnly=false){
            var session=await SessionCookie(origin);
            if(String.IsNullOrEmpty(session) || server!=origin)return null;
            var identity=new Uri(origin,"api/auth/me");
            using(var req=new HttpRequestMessage(HttpMethod.Get,identity)){
                req.Headers.Add("Cookie","labcompute_session="+session);
                using(var res=await accountsClient.SendAsync(req)){
                    if(!res.IsSuccessStatusCode || server!=origin)return null;
                    object result=codec.DeserializeObject(await res.Content.ReadAsStringAsync());
                    object user=Completion.Field(result,"user");
                    if(Object.Equals(Completion.Field(user,"must_change_password"),true) ||
                        (ownerOnly && !Object.Equals(Completion.Field(user,"role"),"owner")))return null;
                    return Completion.Field(user,"id") as string;
                }
            }
        }
        async void AiMessage(object sender,CoreWebView2WebMessageReceivedEventArgs e){
            Uri from;Uri origin=server;
            if(origin==null || !Uri.TryCreate(e.Source,UriKind.Absolute,out from) || !view.Visible ||
                !String.Equals(origin.GetLeftPart(UriPartial.Authority),from.GetLeftPart(UriPartial.Authority),StringComparison.OrdinalIgnoreCase)
                || from.AbsolutePath!="/")return;
            string type=null,id=null;
            CancellationTokenSource job=null;
            Action<object> reply=value=>{if(!IsDisposed&&view.Visible&&server==origin&&view.CoreWebView2!=null)view.CoreWebView2.PostWebMessageAsJson(codec.Serialize(value));};
            try{
                string payload=e.WebMessageAsJson;if(payload.Length>32000)return;
                var msg=codec.DeserializeObject(payload);
                type=Completion.Field(msg,"type") as string;id=Completion.Field(msg,"id") as string;
                if(type=="update-read" || type=="update-check" || type=="update-install"){
                    await UpdateMessage(sender,origin,type,msg,reply);return;
                }
                if(type=="power-read" || type=="power-open" || type=="power-setup"){
                    await ChassisMessage(origin,type,id,reply);return;
                }
                if(type=="system-shutdown"){
                    if(sender==view.CoreWebView2)
                        await SystemShutdownGesture(origin,msg,reply);
                    return;
                }
                if(type=="power-gesture"){
                    if(sender==view.CoreWebView2)
                        await QuickPowerGesture(Completion.Field(msg,"proof") as string,Completion.Field(msg,"action") as string);
                    return;
                }
                if(type=="power-session"){await SyncPowerAccess(origin);return;}
                if(type=="power-signout"){CancelAi();powerEpoch++;SetPowerAccess(PowerPath(origin),null);return;}
                if(type=="project-link-close"){
                    ReleaseLink();if(ssh!=null)ssh.CloseNotebooks();
                    foreach(Form tool in OwnedForms)tool.Close();return;
                }
                if(type=="workspace-settings"){
                    switch(Completion.Field(msg,"action") as string){
                        case "connection": ConnectionSettings(); break;
                        case "mode": ConnectionSettings(); break;
                        case "switch": ConfigureSsh(true); break;
                        case "import": await ImportInvitation(); break;
                        case "ai": reply(new{type="open-ai-settings"}); break;
                        case "fullscreen": Fullscreen(); break;
                        case "exit":
                            if(MessageBox.Show(this,"退出 LabCompute 工作台？","LabCompute",MessageBoxButtons.OKCancel)==DialogResult.OK)Close();
                            break;
                    }
                    return;
                }
                if(type=="ai-settings"){reply(new{type="open-ai-settings"});return;}
                if(String.IsNullOrEmpty(id)||id.Length>120)return;
                if(type=="ai-form-read"||type=="ai-form-save"||type=="ai-form-test"||type=="ai-form-key"){
                    await AiPreferencesMessage(origin,sender,msg,type,id,reply);return;
                }
                if(type=="network-read"||type=="network-save"){
                    var target=ssh;
                    Action<string> fail=code=>reply(new{type="network-result",id=id,error=code});
                    if(target==null){fail("no-ssh");return;}
                    if(frontend==null||sender!=view.CoreWebView2||connecting||await Account(origin)==null||
                       closing||server!=origin||ssh!=target||sender!=view.CoreWebView2||!view.Visible){
                        fail("session");return;
                    }
                    if(type=="network-save"){
                        NetworkOptions next;
                        try{next=NetworkOptions.FromEditor(Completion.Field(msg,"options"));}
                        catch(System.IO.InvalidDataException){fail("invalid");return;}
                        if(next.ConflictsWith(target.Endpoint.Port)){fail("reserved");return;}
                        SaveMode(target,next);
                    }
                    reply(new{type="network-result",id=id,options=new{
                        network.Mode,network.Protocol,network.ProxyPort,network.ProjectPort,network.BrowserPort,network.ServicePort
                    }});
                    return;
                }
                if(type=="notebook-forward"){
                    int epoch=linkEpoch;
                    if(ssh==null || await Account(origin)==null || epoch!=linkEpoch)throw new InvalidOperationException();
                    var port=await ProjectPort(Completion.Field(msg,"socket") as string,Completion.Field(msg,"token") as string);
                    reply(new{type="notebook-port",id=id,port=port,browserPort=network.Forward?network.BrowserPort:0,mode=network.Mode});return;
                }
                if(type=="ai-cancel"){if(id==pendingId)CancelAi();return;}
                if(type!="ai-complete" && type!="ai-status")return;
                if(frontend==null || closing || sender!=view.CoreWebView2)return;
                if(type=="ai-complete"){
                    CancelAi();job=new CancellationTokenSource(TimeSpan.FromSeconds(22));pendingAi=job;pendingId=id;
                }
                string member=await Account(origin);
                if(closing || server!=origin || sender!=view.CoreWebView2 || !view.Visible)return;
                PersonalAi config=member==null?null:new PersonalAi(storage,origin,member);
                var settings=config==null?new AiPreferences():config.Read();
                if(type=="ai-status"){reply(new{type="ai-status",id=id,enabled=settings.Enabled,account=member});return;}
                job.Token.ThrowIfCancellationRequested();
                string memberClaim=Completion.Field(msg,"account") as string;
                if(member==null || memberClaim!=member){reply(new{type="ai-result",id=id,text="",error="session"});return;}
                if(!settings.Enabled){reply(new{type="ai-result",id=id,text="",error="config"});return;}
                string prefix=Completion.Field(msg,"prefix") as string,suffix=Completion.Field(msg,"suffix") as string,lang=Completion.Field(msg,"language") as string;
                if(String.IsNullOrWhiteSpace(prefix)||suffix==null || prefix.Length>3000 || suffix.Length>1000 || lang==null || lang.Length>60){
                    reply(new{type="ai-result",id=id,text="",error="invalid"});return;
                }
                int delay=(int)(550-(DateTime.UtcNow-lastCompletion).TotalMilliseconds);
                if(delay>0&&delay<=550)await System.Threading.Tasks.Task.Delay(delay,job.Token);
                var vendor=settings.Target(Vendor.Find(settings.Provider));var key=config.Key(vendor);string model;
                if(String.IsNullOrEmpty(key)||!settings.Models.TryGetValue(vendor.Id,out model)||String.IsNullOrWhiteSpace(model)){
                    reply(new{type="ai-result",id=id,text="",error="config"});return;
                }
                lastCompletion=DateTime.UtcNow;
                string text=await Completion.Get(vendor,model,key,lang,prefix,suffix,job.Token);
                job.Token.ThrowIfCancellationRequested();
                bool sameAccount=member==await Account(origin);
                job.Token.ThrowIfCancellationRequested();
                if(sameAccount)reply(new{type="ai-result",id=id,text=text});
                else reply(new{type="ai-result",id=id,text="",error="session"});
            }catch(OperationCanceledException){
                if(type=="ai-complete")reply(new{type="ai-result",id=id,text="",error="timeout"});
                if(type=="ai-status")reply(new{type="ai-status",id=id,enabled=false,error="timeout"});
                if(type!=null&&type.StartsWith("ai-form-",StringComparison.Ordinal))reply(new{type="ai-form-result",id=id,error="request"});
            }
            catch(Exception ex){
                if(type!=null&&type.StartsWith("ai-form-",StringComparison.Ordinal))reply(new{type="ai-form-result",id=id,error="local"});
                if(type=="network-read"||type=="network-save")reply(new{type="network-result",id=id,error="io"});
                if(type=="power-setup" || type=="power-open" || type=="power-read"){
                    reply(new{type="power-result",id=id,error="local"});
                    if(type=="power-setup" && !closing)MessageBox.Show(this,"远程开机配置失败，请核对工作区连接和本机设置目录权限。","远程开机");
                }
                if(type=="notebook-forward")reply(new{type="notebook-port",id=id,port=0,error=ex is System.IO.IOException?ex.Message:"项目转发未建立。请检查服务器版本、项目会话和端口是否被占用。"});
                // Never send exception details from JSON parsers or network libraries into the page.
                if(type=="ai-complete")reply(new{type="ai-result",id=id,text="",error=Completion.IsTlsFailure(ex)?"TLS":
                    ex is ProviderHttpError?ex.Message:ex is System.IO.InvalidDataException?"invalid":"request"});
                if(type=="ai-status")reply(new{type="ai-status",id=id,enabled=false,account=(string)null,error="config"});
            }finally{if(job!=null){if(job==pendingAi){pendingAi=null;pendingId=null;} job.Dispose();}}
        }
    }
}
