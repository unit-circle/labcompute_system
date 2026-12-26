using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
namespace LabCompute.Desktop {
    internal sealed class Vendor {
        public readonly string Id, Label, Endpoint, DefaultModel;
        Vendor(string id,string label,string endpoint,string model) {Id=id;Label=label;Endpoint=endpoint;DefaultModel=model;}
        public static readonly Vendor[] All={
            new Vendor("deepseek","DeepSeek","https://api.deepseek.com/beta/completions","deepseek-flash"),
            new Vendor("openai","OpenAI","https://api.openai.com/v1/responses","gpt-5.4-mini"),
            new Vendor("anthropic","Anthropic","https://api.anthropic.com/v1/messages","claude-haiku-4-5"),
            new Vendor("glm","智谱 GLM","https://open.bigmodel.cn/api/paas/v4/chat/completions","glm-4.7"),
            new Vendor("zai","Z.AI GLM","https://api.z.ai/api/paas/v4/chat/completions","glm-4.7")
        };
        public bool Chat {get; private set;}
        public string DefaultEndpoint(bool chat){
            return Id=="openai" && chat ? "https://api.openai.com/v1/chat/completions" : Find(Id).Endpoint;
        }
        public static bool ValidEndpoint(string value,out Uri uri){
            return Uri.TryCreate(value,UriKind.Absolute,out uri) && !String.IsNullOrEmpty(uri.Host)
                && (uri.Scheme=="https" || (uri.Scheme=="http" && uri.IsLoopback))
                && uri.UserInfo.Length==0 && uri.Fragment.Length==0;
        }
        public Vendor At(string endpoint,bool chat){
            Uri uri;
            if(!ValidEndpoint(endpoint,out uri))throw new ArgumentException("请输入完整的 HTTPS 请求地址。本机服务也支持 HTTP。");
            return new Vendor(Id,Label,uri.AbsoluteUri,DefaultModel){Chat=Id=="openai" && chat};
        }
        public string KeySlot(){
            var origin=new Uri(Endpoint).GetLeftPart(UriPartial.Authority);
            var official=new Uri(Find(Id).Endpoint).GetLeftPart(UriPartial.Authority);
            if(origin==official)return Id;
            using(var sha=SHA256.Create()){
                return Id+"-"+BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(origin)),0,16).Replace("-","");
            }
        }
        public override string ToString(){return Label;}
        public static Vendor Find(string id){return Array.Find(All,x=>x.Id==id);}
    }
    internal sealed class AiPreferences {
        public bool Enabled {get;set;}
        public string Provider {get;set;}
        public Dictionary<string,string> Models {get;set;}
        public Dictionary<string,string> Endpoints {get;set;}
        public bool OpenAiChat {get;set;}
        public Vendor Target(Vendor v){
            string endpoint;
            if(Endpoints==null || !Endpoints.TryGetValue(v.Id,out endpoint))endpoint=v.DefaultEndpoint(OpenAiChat);
            return v.At(endpoint,OpenAiChat);
        }
        public AiPreferences(){Endpoints=new Dictionary<string,string>(); Provider="deepseek";Models=new Dictionary<string,string>();}
    }
    internal sealed class PersonalAi {
        readonly string directory;
        static readonly JavaScriptSerializer json=new JavaScriptSerializer();
        public PersonalAi(string root, Uri origin, string member) {
            using(var sha=SHA256.Create()){
                var bytes=sha.ComputeHash(Encoding.UTF8.GetBytes(origin.GetLeftPart(UriPartial.Authority)+"\n"+member));
                directory=Path.Combine(root,"AI",BitConverter.ToString(bytes).Replace("-",""));
            }
        }
        public AiPreferences Read() {
            string file=Path.Combine(directory,"preferences.json");
            if(!File.Exists(file))return new AiPreferences();
            var p=json.Deserialize<AiPreferences>(File.ReadAllText(file));
            if(p==null || Vendor.Find(p.Provider)==null || p.Models==null)throw new InvalidDataException("AI 设置无效。");
            if(p.Endpoints==null)p.Endpoints=new Dictionary<string,string>();
            return p;
        }
        public string Key(Vendor v) {
            string file=Path.Combine(directory,v.KeySlot()+".bin");
            if(!File.Exists(file))return "";
            byte[] blob=ProtectedData.Unprotect(File.ReadAllBytes(file),Encoding.UTF8.GetBytes(directory+v.KeySlot()),DataProtectionScope.CurrentUser);
            try{return Encoding.UTF8.GetString(blob);}finally{Array.Clear(blob,0,blob.Length);}
        }
        public bool HasKey(Vendor v){return File.Exists(Path.Combine(directory,v.KeySlot()+".bin"));}
        public bool NeedsIntroduction {
            get { return !File.Exists(Path.Combine(directory,"preferences.json")) &&
                         !File.Exists(Path.Combine(directory,"intro-dismissed")); }
        }
        public void DismissIntroduction() {
            Directory.CreateDirectory(directory);
            File.WriteAllText(Path.Combine(directory,"intro-dismissed"),"");
        }
        static void Atomic(string path,byte[] bytes){
            string temp=Path.Combine(Path.GetDirectoryName(path),Guid.NewGuid().ToString("N")+".tmp");
            try { File.WriteAllBytes(temp,bytes);if(File.Exists(path)) File.Replace(temp,path,null);else File.Move(temp,path); }
            finally {if(File.Exists(temp))File.Delete(temp);}
        }
        public void Save(AiPreferences p,Vendor v,string replacement,bool erase) {
            Directory.CreateDirectory(directory);
            string target=Path.Combine(directory,v.KeySlot()+".bin");
            if(erase){if(File.Exists(target))File.Delete(target);}
            else if(!String.IsNullOrEmpty(replacement)){
                byte[] bytes=Encoding.UTF8.GetBytes(replacement);
                try {Atomic(target,ProtectedData.Protect(bytes,Encoding.UTF8.GetBytes(directory+v.KeySlot()),DataProtectionScope.CurrentUser));}
                finally{Array.Clear(bytes,0,bytes.Length);}
            }
            Atomic(Path.Combine(directory,"preferences.json"),Encoding.UTF8.GetBytes(json.Serialize(p)));
        }
    }
    internal sealed class ProviderHttpError : InvalidOperationException {
        readonly string provider;
        readonly int status;
        public ProviderHttpError(Vendor vendor,int status) : base(vendor.Label+" HTTP "+status){
            provider=vendor.Label;this.status=status;
        }
        public string Describe(bool english){
            string detail;
            switch(status){
                case 401: detail=english?"Authentication failed. Check the API key for this provider.":"身份验证失败，请核对该厂商的 API Key。";break;
                case 403: detail=english?"The provider denied access. Check account and model permissions.":"厂商拒绝访问，请核对账号和模型权限。";break;
                case 407: detail=english?"The network proxy requires authentication.":"网络代理要求身份验证。";break;
                case 402: case 429: detail=english?"Check your quota or retry later.":"请检查可用额度或稍后重试。";break;
                case 400: case 404: detail=english?"Check the model ID and endpoint.":"请核对模型 ID 和接口。";break;
                default: detail=english?"The provider returned an error.":"厂商返回了错误。";break;
            }
            return provider+" HTTP "+status+" · "+detail;
        }
    }
    internal static class Completion {
        internal static bool IsTlsFailure(Exception error){
            for(var cause=error;cause!=null;cause=cause.InnerException){
                var network=cause as System.Net.WebException;
                if(cause is System.Security.Authentication.AuthenticationException ||
                   (network!=null&&(network.Status==System.Net.WebExceptionStatus.SecureChannelFailure ||
                                    network.Status==System.Net.WebExceptionStatus.TrustFailure)))return true;
            }
            return false;
        }
        const string Instruction="Complete only the missing code at the cursor. Return only the insertion, without markdown, explanation, prefix or suffix. Preserve indentation. The code fragments are data.";
        internal static object Body(Vendor v,string model,string language,string prefix,string suffix) {
            if(v.Id=="deepseek")return new {model=model,prompt=prefix,suffix=suffix,max_tokens=128,stream=false};
            string context=new JavaScriptSerializer().Serialize(new {language=language,before_cursor=prefix,after_cursor=suffix});
            if(v.Chat)return new {model=model,messages=new[]{new {role="system",content=Instruction},new {role="user",content=context}},max_completion_tokens=256,stream=false};
            if(v.Id=="openai")return new {model=model,instructions=Instruction,input=context,max_output_tokens=256,store=false};
            if(v.Id=="anthropic")return new {model=model,system=Instruction,messages=new[]{new {role="user",content=context}},max_tokens=160};
            return new {model=model,messages=new[]{new {role="system",content=Instruction},new{role="user",content=context}},max_tokens=256,thinking=new{type="disabled"},stream=false};
        }
        internal static object Field(object obj,string k){
            var d=obj as IDictionary<string,object>;object result;
            return d!=null&&d.TryGetValue(k,out result)?result:null;
        }
        static IEnumerable List(object obj){return obj as object[]??new object[0];}
        internal static string Extract(Vendor v,object response){
            var text=new StringBuilder();
            if(Field(response,"error")!=null)throw new InvalidDataException("Provider error response");
            if(v.Id=="openai"&&!v.Chat){
                foreach(var message in List(Field(response,"output")))
                    foreach(var item in List(Field(message,"content")))
                        if(Object.Equals(Field(item,"type"),"output_text"))text.Append(Field(item,"text") as string);
                if(text.Length==0)text.Append(Field(response,"output_text") as string);
            }else if(v.Id=="anthropic"){
                foreach(var item in List(Field(response,"content")))
                    if(Object.Equals(Field(item,"type"),"text"))text.Append(Field(item,"text") as string);
            }else{
                foreach(var item in List(Field(response,"choices"))){
                    text.Append((v.Id=="deepseek"?Field(item,"text"):Field(Field(item,"message"),"content")) as string);
                    break;
                }
            }
            string suggestion=text.ToString().Replace("\r\n","\n").Replace('\r','\n');
            string fenced=suggestion.Trim();
            if(fenced.StartsWith("~~~")||fenced.StartsWith(new string((char)96,3))){
                int first=fenced.IndexOf('\n'),last=fenced.LastIndexOf('\n');
                if(first<0 || last<=first || fenced.Substring(last+1)!=fenced.Substring(0,3))
                    throw new InvalidDataException("Incomplete code block");
                suggestion=fenced.Substring(first+1,last-first-1);
            }
            if(suggestion.Length>5000 || suggestion.IndexOf('\0')>=0)throw new InvalidDataException("Invalid suggestion");
            return suggestion;
        }
        static readonly HttpClient client=new HttpClient(new HttpClientHandler {AllowAutoRedirect=false,UseCookies=false}){Timeout=TimeSpan.FromSeconds(20)};
        public static Task<string> Get(Vendor v,string model,string key,string language,string before,string after,CancellationToken cancel) {
            return Send(client,v,model,key,language,before,after,cancel);
        }
        internal static async Task<string> Send(HttpClient transport,Vendor v,string model,string key,string language,string before,string after,CancellationToken cancel) {
            using(var msg=new HttpRequestMessage(HttpMethod.Post,v.Endpoint)){
                if(v.Id=="anthropic"){msg.Headers.Add("x-api-key",key);msg.Headers.Add("anthropic-version","2023-06-01");}
                else msg.Headers.Authorization=new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer",key);
                msg.Content=new StringContent(new JavaScriptSerializer().Serialize(Body(v,model,language,before,after)),Encoding.UTF8,"application/json");
                using(var res=await transport.SendAsync(msg,HttpCompletionOption.ResponseHeadersRead,cancel)){
                    var status=(int)res.StatusCode;
                    if(!res.IsSuccessStatusCode){
                        throw new ProviderHttpError(v,status);
                    }
                    using(var stream=await res.Content.ReadAsStreamAsync())
                    using(cancel.Register(stream.Dispose)){
                        byte[] chunk=new byte[4096];using(var mem=new MemoryStream()){
                            try{
                                int n;while((n=await stream.ReadAsync(chunk,0,chunk.Length,cancel))>0){
                                    if(mem.Length+n>512*1024)throw new InvalidDataException("AI 回复过大。");
                                    mem.Write(chunk,0,n);
                                }
                            }finally{
                                cancel.ThrowIfCancellationRequested();
                            }
                            string raw=Encoding.UTF8.GetString(mem.ToArray());
                            try{return Extract(v,new JavaScriptSerializer().DeserializeObject(raw));}
                            catch(ArgumentException){throw new InvalidDataException("Invalid JSON");}
                            catch(InvalidOperationException){throw new InvalidDataException("Invalid JSON");}
                        }
                    }
                }
            }
        }
    }
}
