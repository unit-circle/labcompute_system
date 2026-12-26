using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using LabCompute.Desktop;

class DesktopCompletionTest {
    static void Require(bool value,string message){if(!value)throw new Exception(message);}
    sealed class Fixture : HttpMessageHandler {
        internal Vendor vendor;
        internal string key;
        internal HttpStatusCode status=HttpStatusCode.OK;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage msg,CancellationToken token){
            Require(msg.RequestUri.AbsoluteUri==vendor.Endpoint,"Endpoint changed");
            Require(msg.RequestUri.Scheme=="https"&&msg.Method==HttpMethod.Post,"Transport");
            string body=await msg.Content.ReadAsStringAsync();
            Require(body.Contains("before_cursor")||vendor.Id=="deepseek","Missing cursor context");
            Require(body.Contains("return ")&&body.Contains("test-model"),"Missing code/model");
            Require(!body.Contains(key),"Key in request body");
            if(vendor.Id=="anthropic"){
                Require(msg.Headers.GetValues("x-api-key").Single()==key,"Anthropic key");
                Require(msg.Headers.Contains("anthropic-version"),"Anthropic API version");
            }else Require(msg.Headers.Authorization.Parameter==key&&msg.Headers.Authorization.Scheme=="Bearer","Bearer");
            if(vendor.Chat)Require(body.Contains("messages")&&!body.Contains("max_output_tokens")&&!body.Contains("thinking"),"Chat payload");
            if(vendor.Id=="openai"&&!vendor.Chat)Require(body.Contains("input")&&body.Contains("max_output_tokens"),"Responses payload");
            string result=vendor.Id=="openai"&&!vendor.Chat?"{\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"answer\"}]}]}":
                vendor.Id=="anthropic"?"{\"content\":[{\"type\":\"text\",\"text\":\"answer\"}]}":
                vendor.Id=="deepseek"?"{\"choices\":[{\"text\":\"answer\"}]}":"{\"choices\":[{\"message\":{\"content\":\"answer\"}}]}";
            return new HttpResponseMessage(status){Content=new StringContent(result)};
        }
    }
    static void Main(){
        var handshake=new HttpRequestException("Transport failed",new WebException("TLS",WebExceptionStatus.SecureChannelFailure));
        Require(Completion.IsTlsFailure(handshake),"Nested TLS handshake error");
        Require(!Completion.IsTlsFailure(new WebException("DNS",WebExceptionStatus.NameResolutionFailure)),"DNS misclassified as TLS");
        var parser=new JavaScriptSerializer();
        var responses=Vendor.Find("openai");
        var fenced=parser.DeserializeObject("{\"output_text\":\"  ~~~py\\r\\n    return a + b\\r\\n~~~\\n\"}");
        Require(Completion.Extract(responses,fenced)=="    return a + b","Code fence or indentation");
        foreach(var invalid in new[]{"{\"output_text\":\"~~~py\\npartial\"}","{\"error\":{\"message\":\"not code\"}}"}) {
            try{Completion.Extract(responses,parser.DeserializeObject(invalid));throw new Exception("Invalid response accepted");}
            catch(InvalidDataException){}
        }
        var wrongShape=parser.DeserializeObject("{\"choices\":[{\"message\":{\"content\":{\"untrusted\":\"text\"}}}]}");
        Require(Completion.Extract(Vendor.Find("glm"),wrongShape)=="","Non-text object used as suggestion");
        string tmp=Path.Combine(Path.GetTempPath(),"LabCompute-ai-qa-"+Guid.NewGuid().ToString("N"));
        string synthetic=Guid.NewGuid().ToString("N");
        try{
            var origin=new Uri("https://qa.invalid");
            var a=new PersonalAi(tmp,origin,"first");var b=new PersonalAi(tmp,origin,"second");
            var other=new PersonalAi(tmp,new Uri("https://other.invalid"),"first");var v=Vendor.All[0];
            var prefs=a.Read();Require(!prefs.Enabled,"AI must require opt-in");
            prefs.Provider=v.Id;prefs.Enabled=true;prefs.Models[v.Id]="test-model";a.Save(prefs,v,synthetic,false);
            Require(a.Key(v)==synthetic&&!b.Read().Enabled&&b.Key(v)==""&&other.Key(v)=="","Account or origin isolation");
            foreach(string file in Directory.GetFiles(tmp,"*",SearchOption.AllDirectories))
                Require(!Encoding.UTF8.GetString(File.ReadAllBytes(file)).Contains(synthetic),"Cleartext credential");
            var openai=Vendor.Find("openai");
            var gateway=openai.At("https://gateway.invalid/custom/chat/completions",true);
            a.Save(prefs,openai,synthetic,false);
            string customKey=Guid.NewGuid().ToString("N");
            Require(!a.HasKey(gateway)&&a.Key(gateway)=="","Original key reused at new host");
            prefs.Endpoints["openai"]=gateway.Endpoint;prefs.OpenAiChat=true;
            a.Save(prefs,gateway,customKey,false);
            var reopened=a.Read().Target(openai);
            Require(reopened.Endpoint==gateway.Endpoint&&reopened.Chat&&a.Key(reopened)==customKey,"Custom settings did not persist");
            Require(a.Key(openai)==synthetic&&!b.HasKey(gateway),"Origin scope");
            Require(!a.HasKey(openai.At("https://gateway.invalid:8443/completions",true)),"Port scope");
            a.Save(prefs,gateway,"",true);Require(!a.HasKey(gateway)&&a.HasKey(openai),"Origin-only deletion");
            foreach(var vendor in Vendor.All.Concat(new[]{gateway,openai.At("https://gateway.invalid/tenant/responses",false)})){
                using(var handler=new Fixture{vendor=vendor,key=synthetic})using(var client=new HttpClient(handler)){
                    string received=Completion.Send(client,vendor,"test-model",synthetic,"python","return "," + 1",CancellationToken.None).GetAwaiter().GetResult();
                    Require(received=="answer","Wrong suggestion: "+vendor.Id);
                    handler.status=HttpStatusCode.Unauthorized;
                    try{Completion.Send(client,vendor,"test-model",synthetic,"python","return ","",CancellationToken.None).GetAwaiter().GetResult();throw new Exception("401 accepted");}
                    catch(ProviderHttpError ex){Require(ex.Describe(false).Contains("401")&&ex.Describe(true).Contains("Authentication failed")&&!ex.Message.Contains(synthetic)&&!Completion.IsTlsFailure(ex),"Authentication error");}
                }
            }
            prefs.Enabled=false;a.Save(prefs,v,"",true);Require(a.Key(v)==""&&!a.Read().Enabled,"Key removal");
            Console.WriteLine("PASS: 5 provider protocols, errors, Windows credential protection, account/origin isolation, removal. No external requests.");
        }finally{if(Directory.Exists(tmp))Directory.Delete(tmp,true);}
    }
}
