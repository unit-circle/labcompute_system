using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace LabCompute.Desktop {
    // Connections originate on the owner's PC, including while the portal host is off.
    internal sealed class ChassisPower : IDisposable {
        readonly HttpClient client;
        readonly Uri origin;
        readonly Uri configuredSystem;
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        internal sealed class Reading {
            public Uri SystemUri, Reset;
            public bool CanStart, CanShutdown;
            public string Name, State;
        }
        // A missing pin is the original Windows trust policy. Never silently treat a
        // malformed or incomplete pin as permission to use another certificate.
        internal static string NormalizeFingerprint(string value) {
            if(value==null)return null;
            string compact=System.Text.RegularExpressions.Regex.Replace(value, @"[\s:-]", "");
            if(!System.Text.RegularExpressions.Regex.IsMatch(compact, @"\A[0-9a-fA-F]{64}\z"))
                throw new InvalidDataException("请粘贴完整的 SHA-256 证书指纹（64 位十六进制）。");
            return compact.ToUpperInvariant();
        }
        internal static string FingerprintOf(X509Certificate2 leaf) {
            using(var hash=SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(leaf.RawData)).Replace("-","");
        }
        internal static bool MatchesCertificate(Uri expected, Uri actual, string pin, X509Certificate2 leaf,
                                                X509Chain chain, SslPolicyErrors errors) {
            if(actual==null || actual.Scheme!=Uri.UriSchemeHttps || actual.UserInfo.Length!=0 ||
               actual.GetLeftPart(UriPartial.Authority)!=expected.GetLeftPart(UriPartial.Authority) ||
               leaf==null || String.IsNullOrEmpty(pin) ||
               (errors & ~(SslPolicyErrors.RemoteCertificateNameMismatch | SslPolicyErrors.RemoteCertificateChainErrors))!=0)
                return false;
            DateTime now=DateTime.UtcNow;
            if(now<leaf.NotBefore.ToUniversalTime() || now>leaf.NotAfter.ToUniversalTime() ||
               !String.Equals(FingerprintOf(leaf),pin,StringComparison.Ordinal))return false;
            // A locally verified, self-issued leaf may use its factory name and
            // have no trusted root. Continue rejecting all other chain failures.
            if((errors & SslPolicyErrors.RemoteCertificateChainErrors)!=0) {
                if(chain==null || !leaf.SubjectName.RawData.SequenceEqual(leaf.IssuerName.RawData))return false;
                var status=chain.ChainStatus;
                if(!status.Any(item=>item.Status==X509ChainStatusFlags.UntrustedRoot) ||
                   status.Any(item=>(item.Status & ~X509ChainStatusFlags.UntrustedRoot)!=0))return false;
            }
            return true;
        }
        static Uri Endpoint(string address) {
            Uri endpoint;
            if (!Uri.TryCreate(address, UriKind.Absolute, out endpoint) || endpoint.Scheme != "https" ||
                endpoint.UserInfo.Length != 0 || endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0)
                throw new InvalidDataException("请填写管理控制器的 HTTPS 根地址或 Redfish 系统地址。");
            return endpoint;
        }
        static HttpClient DirectClient(Uri origin, string fingerprint, HttpMessageHandler handler) {
            string pin=NormalizeFingerprint(fingerprint);
            if(handler==null) {
                var direct=new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false, UseProxy=false };
                if(pin!=null)
                    direct.ServerCertificateCustomValidationCallback=(request,leaf,chain,errors)=>
                        request!=null && MatchesCertificate(origin,request.RequestUri,pin,leaf,chain,errors);
                handler=direct;
            }else if(pin!=null)throw new InvalidOperationException("指纹验证必须使用直连 HTTPS。");
            var http=new HttpClient(handler){Timeout=TimeSpan.FromSeconds(8),MaxResponseContentBufferSize=1024*1024};
            http.DefaultRequestHeaders.Accept.ParseAdd("application/json");
            return http;
        }
        // No authentication header or cookies during the independent TLS check.
        internal static async Task<string> CheckCertificate(string address,string fingerprint,CancellationToken token) {
            var root=new Uri(Endpoint(address),"/redfish/v1/");
            using(var http=DirectClient(root,fingerprint,null))
            using(var response=await http.GetAsync(root,token)) {
                if(response.StatusCode==System.Net.HttpStatusCode.Unauthorized)
                    return "证书验证通过。控制器需要登录，请查询机箱状态。";
                if(response.StatusCode==System.Net.HttpStatusCode.Forbidden)
                    return "证书验证通过。控制器拒绝匿名访问，请登录后查询机箱状态。";
                Ensure(response);
                var data=new JavaScriptSerializer().DeserializeObject(await response.Content.ReadAsStringAsync());
                string version=Field(data,"RedfishVersion") as string;
                if(version==null || !System.Text.RegularExpressions.Regex.IsMatch(version,@"\A[0-9.]{1,20}\z"))
                    throw new InvalidDataException("证书验证通过，但未识别到 Redfish 服务。请核对管理口地址。");
                return "证书验证通过 · Redfish "+version+" · 尚未登录";
            }
        }
        internal ChassisPower(string address, string user, string password, HttpMessageHandler handler = null,
                              string fingerprint = null) {
            Uri endpoint=Endpoint(address);
            origin = new Uri(endpoint.GetLeftPart(UriPartial.Authority));
            string path = endpoint.AbsolutePath.TrimEnd('/');
            if (path != "" && path != "/redfish/v1" && path != "/redfish/v1/Systems")
                configuredSystem = SystemLink(path);
            if (String.IsNullOrWhiteSpace(user) || user.Contains(":") || String.IsNullOrEmpty(password))
                throw new InvalidDataException("请输入有权管理此机箱的 BMC 账号和密码。");
            client = DirectClient(origin,fingerprint,handler);
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Basic",
                Convert.ToBase64String(Encoding.UTF8.GetBytes(user+":"+password)));
        }
        Uri Link(string value) {
            Uri result;
            if (String.IsNullOrEmpty(value) || !Uri.TryCreate(origin,value,out result) ||
                result.GetLeftPart(UriPartial.Authority) != origin.GetLeftPart(UriPartial.Authority) ||
                result.UserInfo.Length != 0 || result.Query.Length != 0 || result.Fragment.Length != 0)
                throw new InvalidDataException("控制器返回的 Redfish 地址无效。");
            return result;
        }
        Uri SystemLink(string value) {
            var result = Link(value);
            if (!System.Text.RegularExpressions.Regex.IsMatch(result.AbsolutePath, @"^/redfish/v1/Systems/[A-Za-z0-9_.~-]+/?$"))
                throw new InvalidDataException("请填写 /redfish/v1/Systems/ 下的单个系统地址。");
            return result;
        }
        static object Field(object obj,string key) {
            object value;
            var data=obj as IDictionary<string,object>;
            return data!=null && data.TryGetValue(key,out value) ? value : null;
        }
        static void Ensure(HttpResponseMessage res) {
            if (res.IsSuccessStatusCode) return;
            int status=(int)res.StatusCode;
            if(status==401 || status==403) throw new InvalidDataException("管理控制器拒绝授权，请核对 BMC 账号、密码和电源权限。");
            throw new InvalidDataException("管理控制器返回 HTTP "+status+"。");
        }
        async Task<object> Get(Uri url,CancellationToken token) {
            using (var response=await client.GetAsync(url,token)) {
                Ensure(response);
                return json.DeserializeObject(await response.Content.ReadAsStringAsync());
            }
        }
        internal async Task<Reading> Read(CancellationToken token) {
            Uri system=configuredSystem;
            if(system==null) {
                var collection=await Get(Link("/redfish/v1/Systems"),token);
                var members=Field(collection,"Members") as object[];
                if(members==null || members.Length!=1 || Field(collection,"Members@odata.nextLink")!=null)
                    throw new InvalidDataException("请指定目标机箱的完整 Redfish 系统地址。可在管理控制器的 /redfish/v1/Systems 中查看。");
                system=SystemLink(Field(members[0],"@odata.id") as string);
            }
            var info=await Get(system,token);
            var reading=new Reading { SystemUri=system, Name=Field(info,"Name") as string ?? system.AbsolutePath,
                                      State=Field(info,"PowerState") as string ?? "Unknown" };
            var reset=Field(Field(info,"Actions"),"#ComputerSystem.Reset") as IDictionary<string,object>;
            string target=Field(reset,"target") as string;
            const string allowable="ResetType@Redfish.AllowableValues";
            var values=Field(reset,allowable) as object[];
            if(target!=null) {
                var url=Link(target);
                if(url.AbsolutePath != system.AbsolutePath.TrimEnd('/')+"/Actions/ComputerSystem.Reset")
                    throw new InvalidDataException("控制器的电源操作地址与所选机箱不匹配。");
                reading.Reset=url;
                reading.CanStart=values==null || values.Contains("On");
                // Some controllers omit this annotation. A malformed list grants no shutdown capability.
                reading.CanShutdown=!reset.ContainsKey(allowable) ||
                    (values!=null && values.All(value=>value is string) && values.Contains("GracefulShutdown"));
            }
            return reading;
        }
        async Task<Reading> ReadExpected(Uri expected,CancellationToken token){
            var fresh=await Read(token);
            token.ThrowIfCancellationRequested();
            if(expected==null || !expected.IsAbsoluteUri ||
               fresh.SystemUri.AbsoluteUri.TrimEnd('/')!=SystemLink(expected.AbsoluteUri).AbsoluteUri.TrimEnd('/'))
                throw new InvalidDataException("目标机箱已变更，请重新查询。");
            return fresh;
        }
        // Poll only the selected system. An accepted reset and a lost SSH connection
        // are both insufficient evidence of power-off. Never retry the POST.
        internal async Task<string> ObserveShutdown(Uri expected, CancellationToken token,
            Func<bool> current, int intervalMs=6000) {
            for(int i=0;i<12;i++){
                await Task.Delay(intervalMs,token);
                token.ThrowIfCancellationRequested();
                if(!current())return "unverified";
                string state=(await ReadExpected(expected,token)).State;
                if(!current())return "unverified";
                if(state=="Off")return "confirmed-off";
                if(state!="On" && state!="PoweringOff")return "unverified";
                if(i==11 && state=="On")return "still-on";
            }
            return "unverified";
        }
        internal async Task<bool> Start(Uri expected,CancellationToken token) {
            var fresh=await ReadExpected(expected,token);
            if(fresh.State=="On")return false;
            if(fresh.State!="Off" || !fresh.CanStart)throw new InvalidDataException("当前机箱状态或控制器能力不允许开机，请重新查询。");
            using(var body=new StringContent("{\"ResetType\":\"On\"}",Encoding.UTF8,"application/json"))
            using(var response=await client.PostAsync(fresh.Reset,body,token))Ensure(response);
            return true;
        }
        internal async Task<bool> Shutdown(Uri expected,CancellationToken token) {
            var fresh=await ReadExpected(expected,token);
            if(fresh.State=="Off")return false;
            if(fresh.State!="On" || !fresh.CanShutdown)
                throw new InvalidDataException("当前机箱状态或控制器能力不允许正常关机，请重新查询。");
            using(var body=new StringContent("{\"ResetType\":\"GracefulShutdown\"}",Encoding.UTF8,"application/json"))
            using(var response=await client.PostAsync(fresh.Reset,body,token))Ensure(response);
            return true;
        }
        public void Dispose(){client.Dispose();}
    }
}
