using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using LabCompute.Desktop;

// All requests terminate in this handler. The three vault delegates are
// replaced before Run, including in cancellation and failure scenarios.
static class DesktopSystemShutdownTest {
    const string Host="node-1.invalid", Owner="owner-id", Session="fixture-session";
    const string Receipt="{\"accepted\":true,\"action\":\"poweroff\"}";
    static readonly Uri Origin=new Uri("https://portal.invalid:9443/");
    static readonly string Profile=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"test","chassis.json");
    static readonly string Key=ChassisVault.ShutdownKey(Profile,Owner,Host);
    static int cases;

    sealed class Portal : HttpMessageHandler {
        internal string Hostname=Host, UserId=Owner, Role="owner", Cookie=Session, Saved, Reply=Receipt;
        internal bool Current=true, Power=true, FailSave, LostReply, MustChange;
        internal bool? NeedsPassword=true;
        internal object ConfirmOnly;
        internal HttpStatusCode Status=HttpStatusCode.OK;
        internal Action<Portal> DuringPrompt, AfterRecheck;
        internal SystemShutdown.Choice Choice=new SystemShutdown.Choice {
            Result=DialogResult.OK, Remember=true, Password="manual-fixture"
        };
        readonly JavaScriptSerializer json=new JavaScriptSerializer();
        int posts, saves, forgets, prompts, reads, accounts, hosts;
        string error, expectedPassword;
        bool acknowledged;

        // SystemShutdown handles exceptions, so assert captured errors outside Run.
        void Expect(bool ok,string message) { if(!ok && error==null)error=message; }
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken token) {
            Expect(req.RequestUri.GetLeftPart(UriPartial.Authority)==Origin.GetLeftPart(UriPartial.Authority),"destination");
            Expect(req.Headers.Contains("Cookie") && req.Headers.GetValues("Cookie").Single()=="labcompute_session="+Session,"session");
            string path=req.RequestUri.PathAndQuery, body;
            if(req.Method==HttpMethod.Get && path=="/api/auth/me") {
                accounts++;
                body=json.Serialize(new {user=new {role=Role,id=UserId,must_change_password=MustChange}});
            } else if(req.Method==HttpMethod.Get && path=="/api/ops") {
                hosts++;
                var capabilities=new Dictionary<string,object>{{"power",Power},{"power_password",NeedsPassword}};
                if(ConfirmOnly!=null)capabilities.Add("poweroff_confirm_only",ConfirmOnly);
                body=json.Serialize(new {node=new {hostname=Hostname},capabilities=capabilities});
                if(hosts==2 && AfterRecheck!=null)AfterRecheck(this);
            } else {
                posts++;
                Expect(req.Method==HttpMethod.Post && path=="/api/ops/power/poweroff","unexpected operation");
                Expect(accounts==2 && hosts==2 && prompts==1 && saves==0,"submission order");
                Expect(req.Headers.Contains("X-LabCompute") && req.Headers.GetValues("X-LabCompute").Single()=="1","request marker");
                Expect(req.Headers.Contains("Origin") && req.Headers.GetValues("Origin").Single()==Origin.GetLeftPart(UriPartial.Authority),"origin");
                Expect(req.Content.Headers.ContentType.MediaType=="application/json","content type");
                var data=json.Deserialize<Dictionary<string,object>>(await req.Content.ReadAsStringAsync());
                Expect(data.ContainsKey("confirm") && Object.Equals(data["confirm"],Host),"confirmation");
                if(Object.Equals(ConfirmOnly,true)){
                    Expect(data.Count==2 && data.ContainsKey("confirmed") && Object.Equals(data["confirmed"],true),
                           "explicit confirmation without credentials");
                }else{
                    Expect(expectedPassword==null ? data.Count==1 :
                           data.Count==2 && data.ContainsKey("password") && Object.Equals(data["password"],expectedPassword),
                           "password selection");
                }
                if(LostReply)throw new HttpRequestException("simulated disconnect");
                acknowledged=Status==HttpStatusCode.OK && Reply==Receipt;
                return Response(Status,Reply);
            }
            return Response(HttpStatusCode.OK,body);
        }
        static HttpResponseMessage Response(HttpStatusCode code,string body) {
            return new HttpResponseMessage(code){Content=new StringContent(body,Encoding.UTF8,"application/json")};
        }
        internal async Task Verify(string expected,int submit=0,int save=0,int forget=0,int prompt=1) {
            int id=++cases;
            bool proof=!Object.Equals(ConfirmOnly,true) && NeedsPassword==true, remembered=proof && Saved!=null;
            expectedPassword=proof?Saved??Choice.Password:null;
            using(var http=new HttpClient(this)) {
                var flow=new SystemShutdown(http,Origin,Profile,()=>Task.FromResult(Cookie),()=>Current);
                flow.Read=key=>{
                    reads++;
                    Expect(key==Key && proof && accounts>0 && hosts>0,"credential read scope");
                    return Saved;
                };
                flow.Save=(key,password)=>{
                    saves++;
                    Expect(key==Key && acknowledged && Choice.Remember && !remembered && proof &&
                           password==expectedPassword,"credential write scope or timing");
                    if(FailSave)throw new IOException("simulated vault failure");
                    Saved=password;
                };
                flow.Forget=key=>{
                    forgets++;
                    Expect(key==Key && remembered && Choice.Result==DialogResult.No,"credential removal");
                    Saved=null;
                };
                string result=await flow.Run(Host,(required,hasSaved)=>{
                    prompts++;
                    Expect(required==proof && hasSaved==remembered,"dialog state");
                    if(DuringPrompt!=null)DuringPrompt(this);
                    return Choice;
                });
                Expect(result==expected,"expected "+expected+", got "+result);
                Expect(posts==submit && saves==save && forgets==forget && prompts==prompt,"request or vault counts");
                Expect(proof && prompt>0 ? reads>0 : reads==0,"unexpected credential access");
                if(error!=null)throw new Exception("Shutdown case "+id+" failed: "+error);
            }
        }
    }

    static async Task Run() {
        await new Portal{ConfirmOnly=true}.Verify("accepted",1);
        await new Portal{ConfirmOnly=true,Saved="unused"}.Verify("accepted",1);
        await new Portal{ConfirmOnly=true,NeedsPassword=false}.Verify("accepted",1);
        await new Portal{ConfirmOnly=true,Role="member"}.Verify("changed",prompt:0);
        await new Portal{ConfirmOnly=true,Power=false}.Verify("changed",prompt:0);
        await new Portal{ConfirmOnly="true"}.Verify("changed",prompt:0);
        var decline=new Portal{ConfirmOnly=true,Saved="unused"};
        decline.Choice.Result=DialogResult.Cancel;
        await decline.Verify("cancelled");
        foreach(var change in new Action<Portal>[] {
            p=>p.Hostname="other.invalid",p=>p.UserId="other-owner",p=>p.Role="member",p=>p.MustChange=true,
            p=>p.Cookie="new-session",p=>p.Current=false,p=>p.Power=false,p=>p.ConfirmOnly=false,p=>p.ConfirmOnly=null
        })await new Portal{ConfirmOnly=true,DuringPrompt=change}.Verify("changed");
        await new Portal{ConfirmOnly=true,LostReply=true}.Verify("unknown",1);
        await new Portal{ConfirmOnly=true,Status=HttpStatusCode.Forbidden}.Verify("denied",1);
        await new Portal{ConfirmOnly=false,Saved="stored-fixture"}.Verify("accepted",1);
        await new Portal{ConfirmOnly=false,DuringPrompt=p=>p.ConfirmOnly=true}.Verify("changed");
        await new Portal{NeedsPassword=false,DuringPrompt=p=>p.ConfirmOnly=true}.Verify("changed");
        await new Portal().Verify("saved",1,1);
        var once=new Portal();
        once.Choice.Remember=false;
        await once.Verify("accepted",1);
        await new Portal{NeedsPassword=false,Saved="unused"}.Verify("accepted",1);
        await new Portal{Saved="stored-fixture"}.Verify("accepted",1);
        var cancel=new Portal{Saved="stored-fixture"};
        cancel.Choice.Result=DialogResult.Cancel;
        await cancel.Verify("cancelled");
        var forget=new Portal{Saved="stored-fixture"};
        forget.Choice.Result=DialogResult.No;
        await forget.Verify("forgotten",forget:1);
        await new Portal{Role="member"}.Verify("changed",prompt:0);
        await new Portal{MustChange=true}.Verify("changed",prompt:0);
        await new Portal{Hostname="other.invalid"}.Verify("changed",prompt:0);
        await new Portal{NeedsPassword=null}.Verify("changed",prompt:0);
        foreach(var change in new Action<Portal>[] {
            p=>p.Hostname="other.invalid",p=>p.UserId="other-owner",p=>p.Role="member",
            p=>p.Cookie="new-session",p=>p.Current=false,p=>p.Power=false,p=>p.NeedsPassword=false,
            p=>p.NeedsPassword=null,p=>p.Saved=null,p=>p.Saved="replacement"
        })await new Portal{Saved="stored-fixture",DuringPrompt=change}.Verify("changed");
        await new Portal{AfterRecheck=p=>p.Cookie="new-session"}.Verify("changed");
        await new Portal{NeedsPassword=false,DuringPrompt=p=>p.NeedsPassword=true}.Verify("changed");
        await new Portal{Status=HttpStatusCode.Forbidden}.Verify("denied",1);
        await new Portal{Status=HttpStatusCode.BadGateway}.Verify("unknown",1);
        await new Portal{LostReply=true}.Verify("unknown",1);
        foreach(string reply in new [] {"","{","{}","{\"accepted\":false,\"action\":\"poweroff\"}",
                                      "{\"accepted\":true,\"action\":\"reboot\"}"})
            await new Portal{Reply=reply}.Verify("unknown",1);
        await new Portal{FailSave=true}.Verify("unsaved",1,1);
    }
    static void Main() {
        Run().GetAwaiter().GetResult();
        Console.WriteLine("PASS "+cases+" offline shutdown cases: authorization, scope, receipts, no retries and vault choices");
    }
}
