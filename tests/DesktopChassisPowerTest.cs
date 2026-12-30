using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using LabCompute.Desktop;

class DesktopChassisPowerTest {
    const string SystemPath="/redfish/v1/Systems/node";
    sealed class Controller : HttpMessageHandler {
        public string State="Off", Member=SystemPath, Target=SystemPath+"/Actions/ComputerSystem.Reset";
        public string Allowed="[\"On\"]", ExpectedReset="On";
        public bool Multiple, Deny, DenyPost;
        public int Posts,Reads;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken token){
            Check(req.RequestUri.GetLeftPart(UriPartial.Authority)=="https://bmc.invalid","unexpected destination");
            Check(req.Headers.Authorization.Scheme=="Basic","expected authentication");
            string path=req.RequestUri.AbsolutePath, body;
            if(Deny)return new HttpResponseMessage(HttpStatusCode.Forbidden);
            if(req.Method==HttpMethod.Post){
                Posts++;
                Check(path==Target,"wrong reset target");
                Check(await req.Content.ReadAsStringAsync()=="{\"ResetType\":\""+ExpectedReset+"\"}","unexpected reset type");
                if(DenyPost)return new HttpResponseMessage(HttpStatusCode.Forbidden);
                State=ExpectedReset=="On"?"On":"Off";return new HttpResponseMessage(HttpStatusCode.Accepted);
            }
            if(path=="/redfish/v1/Systems")
                body="{\"Members\":[{\"@odata.id\":\""+Member+"\"}"+(Multiple?",{\"@odata.id\":\"/redfish/v1/Systems/other\"}":"")+"]}";
            else {
                Reads++;
                Check(path==Member,"wrong system");
                body="{\"Name\":\"Test chassis\",\"PowerState\":\""+State+"\",\"Actions\":{\"#ComputerSystem.Reset\":{"+
                     "\"target\":"+(Target==null?"null":"\""+Target+"\"")+
                     (Allowed==null?"":",\"ResetType@Redfish.AllowableValues\":"+Allowed)+"}}}";
            }
            return new HttpResponseMessage(HttpStatusCode.OK){Content=new StringContent(body,Encoding.UTF8,"application/json")};
        }
    }
    static void Check(bool test,string message){if(!test)throw new Exception(message);}
    static async Task Rejected(Func<Task> f){try{await f();}catch(InvalidDataException){return;}throw new Exception("expected rejection");}
    static async Task Run(){
        var c=new Controller();var token=CancellationToken.None;
        using(var api=new ChassisPower("https://bmc.invalid","operator","fixture",c)){
            var r=await api.Read(token);
            Check(r.State=="Off" && r.CanStart && !r.CanShutdown,"initial state");
            Check(await api.Start(r.SystemUri,token),"request was not submitted");
            Check((await api.Read(token)).State=="On","power state not confirmed");
            Check(!await api.Start(r.SystemUri,token),"already on");
            c.State="PoweringOff";await Rejected(()=>api.Start(r.SystemUri,token));
            c.State="Off";c.Allowed="[\"GracefulRestart\"]";await Rejected(()=>api.Start(r.SystemUri,token));
            c.Allowed="[\"On\"]";c.Multiple=true;await Rejected(()=>api.Read(token));
            c.Multiple=false;c.Target="https://other.invalid/redfish/v1/Systems/node/Actions/ComputerSystem.Reset";
            await Rejected(()=>api.Read(token));c.Deny=true;await Rejected(()=>api.Read(token));
            Check(c.Posts==1,"unexpected duplicate/mutating request");
        }
        c=new Controller{Multiple=true};
        using(var api=new ChassisPower("https://bmc.invalid"+SystemPath,"operator","fixture",c)){
            Check((await api.Read(token)).SystemUri.AbsolutePath==SystemPath,"explicit system selection failed");
            await Rejected(()=>api.Start(new Uri("https://bmc.invalid"+SystemPath+"2/"),token));
            Check(await api.Start(new Uri("https://bmc.invalid"+SystemPath+"/"),token),"bound system trailing slash");
            Check(c.Posts==1,"only bound system must receive start");
        }
        c=new Controller{State="On",Allowed="[\"GracefulShutdown\",\"ForceOff\"]",ExpectedReset="GracefulShutdown"};
        using(var api=new ChassisPower("https://bmc.invalid","operator","fixture",c)){
            var r=await api.Read(token);
            Check(r.CanShutdown && !r.CanStart,"graceful shutdown capability");
            Check(await api.Shutdown(r.SystemUri,token),"shutdown was not submitted");
            Check(await api.ObserveShutdown(r.SystemUri,token,()=>true,0)=="confirmed-off","missed power off");
            c.State="On";int before=c.Reads;
            Check(await api.ObserveShutdown(r.SystemUri,token,()=>true,0)=="still-on","accepted treated as off");
            Check(c.Reads-before==12 && c.Posts==1,"unbounded check or duplicate shutdown");
            c.State="PoweringOff";
            Check(await api.ObserveShutdown(r.SystemUri,token,()=>true,0)=="unverified","transition treated as off");
            c.State="Unknown";
            Check(await api.ObserveShutdown(r.SystemUri,token,()=>true,0)=="unverified","unknown treated as off");
            before=c.Reads;
            Check(await api.ObserveShutdown(r.SystemUri,token,()=>false,0)=="unverified" && before==c.Reads,"read after workspace switch");
            var cancelled=new CancellationToken(true);
            try{await api.ObserveShutdown(r.SystemUri,cancelled,()=>true,0);throw new Exception("missed cancellation");}
            catch(OperationCanceledException){}
            c.State="Off";int bound=0;
            Check(await api.ObserveShutdown(r.SystemUri,token,()=>++bound==1,0)=="unverified","reported after binding change");
            c.Deny=true;
            await Rejected(()=>api.ObserveShutdown(r.SystemUri,token,()=>true,0));
            c.Deny=false;
            Check(c.Posts==1,"confirmation sent another mutation");
            Check(!await api.Shutdown(r.SystemUri,token),"already off");
            foreach(string state in new[]{"PoweringOn","PoweringOff","Unknown","StandbyOffline"}){
                c.State=state;await Rejected(()=>api.Shutdown(r.SystemUri,token));
            }
            c.State="On";
            foreach(string allowed in new[]{"[\"ForceOff\",\"GracefulRestart\",\"On\"]","[]","null",
                                             "\"GracefulShutdown\"","[null,\"GracefulShutdown\"]"}){
                c.Allowed=allowed;
                Check(!(await api.Read(token)).CanShutdown,"unexpected shutdown capability");
                await Rejected(()=>api.Shutdown(r.SystemUri,token));
            }
            c.Allowed=null;
            await Rejected(()=>api.Shutdown(new Uri("https://other.invalid"+SystemPath),token));
            c.Target=null;await Rejected(()=>api.Shutdown(r.SystemUri,token));
            c.Target="/redfish/v1/Systems/other/Actions/ComputerSystem.Reset";
            await Rejected(()=>api.Shutdown(r.SystemUri,token));
            c.Member="/redfish/v1/Systems/other";
            await Rejected(()=>api.Shutdown(r.SystemUri,token));
            Check(c.Posts==1,"invalid or duplicate shutdown request");
            c.Member=SystemPath+"/";c.Target=SystemPath+"/Actions/ComputerSystem.Reset";
            Check(await api.Shutdown(r.SystemUri,token),"omitted capabilities or trailing slash rejected");
            c.State="On";c.DenyPost=true;
            await Rejected(()=>api.Shutdown(r.SystemUri,token));
            Check(c.Posts==3 && c.State=="On","shutdown rejection retried or ignored");
        }
    }
    static void Main(){Run().GetAwaiter().GetResult();Console.WriteLine("PASS Redfish discovery, chassis binding, authorization, state checks, power-on and graceful shutdown");}
}
