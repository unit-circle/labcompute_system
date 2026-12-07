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
        public string State="Off", Target=SystemPath+"/Actions/ComputerSystem.Reset";
        public bool Multiple, Deny, Supports=true;
        public int Posts;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken token){
            Check(req.RequestUri.Host=="bmc.invalid","unexpected destination");
            Check(req.Headers.Authorization.Scheme=="Basic","expected authentication");
            string path=req.RequestUri.AbsolutePath, body;
            if(Deny)return new HttpResponseMessage(HttpStatusCode.Forbidden);
            if(req.Method==HttpMethod.Post){
                Check(path==Target,"wrong reset target");
                Check(await req.Content.ReadAsStringAsync()=="{\"ResetType\":\"On\"}","unexpected reset type");
                Posts++;State="On";return new HttpResponseMessage(HttpStatusCode.Accepted);
            }
            if(path=="/redfish/v1/Systems")
                body="{\"Members\":[{\"@odata.id\":\""+SystemPath+"\"}"+(Multiple?",{\"@odata.id\":\"/redfish/v1/Systems/other\"}":"")+"]}";
            else {
                Check(path==SystemPath,"wrong system");
                body="{\"Name\":\"Test chassis\",\"PowerState\":\""+State+"\",\"Actions\":{\"#ComputerSystem.Reset\":{\"target\":\""+Target+"\",\"ResetType@Redfish.AllowableValues\":[\""+(Supports?"On":"GracefulRestart")+"\"]}}}";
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
            Check(r.State=="Off","initial state");
            Check(await api.Start(r.SystemUri,token),"request was not submitted");
            Check((await api.Read(token)).State=="On","power state not confirmed");
            Check(!await api.Start(r.SystemUri,token),"already on");
            c.State="PoweringOff";await Rejected(()=>api.Start(r.SystemUri,token));
            c.State="Off";c.Supports=false;await Rejected(()=>api.Start(r.SystemUri,token));
            c.Supports=true;c.Multiple=true;await Rejected(()=>api.Read(token));
            c.Multiple=false;c.Target="https://other.invalid/redfish/v1/Systems/node/Actions/ComputerSystem.Reset";
            await Rejected(()=>api.Read(token));c.Deny=true;await Rejected(()=>api.Read(token));
            Check(c.Posts==1,"unexpected duplicate/mutating request");
        }
        c=new Controller{Multiple=true};
        using(var api=new ChassisPower("https://bmc.invalid"+SystemPath,"operator","fixture",c)){
            Check((await api.Read(token)).SystemUri.AbsolutePath==SystemPath,"explicit system selection failed");
        }
    }
    static void Main(){Run().GetAwaiter().GetResult();Console.WriteLine("PASS Redfish discovery, chassis binding, authorization, state checks and power-on acknowledgment");}
}
