using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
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
            public bool CanStart;
            public string Name, State;
        }
        internal ChassisPower(string address, string user, string password, HttpMessageHandler handler = null) {
            Uri endpoint;
            if (!Uri.TryCreate(address, UriKind.Absolute, out endpoint) || endpoint.Scheme != "https" ||
                endpoint.UserInfo.Length != 0 || endpoint.Query.Length != 0 || endpoint.Fragment.Length != 0)
                throw new InvalidDataException("请填写管理控制器的 HTTPS 根地址或 Redfish 系统地址。");
            origin = new Uri(endpoint.GetLeftPart(UriPartial.Authority));
            string path = endpoint.AbsolutePath.TrimEnd('/');
            if (path != "" && path != "/redfish/v1" && path != "/redfish/v1/Systems")
                configuredSystem = SystemLink(path);
            if (String.IsNullOrWhiteSpace(user) || user.Contains(":") || String.IsNullOrEmpty(password))
                throw new InvalidDataException("请输入有权管理此机箱的 BMC 账号和密码。");
            client = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false, UseProxy=false });
            client.Timeout = TimeSpan.FromSeconds(8);
            client.MaxResponseContentBufferSize = 1024*1024;
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Basic",
                Convert.ToBase64String(Encoding.UTF8.GetBytes(user+":"+password)));
            client.DefaultRequestHeaders.Accept.ParseAdd("application/json");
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
            var reset=Field(Field(info,"Actions"),"#ComputerSystem.Reset");
            string target=Field(reset,"target") as string;
            var values=Field(reset,"ResetType@Redfish.AllowableValues") as object[];
            if(target!=null) {
                var url=Link(target);
                if(url.AbsolutePath != system.AbsolutePath.TrimEnd('/')+"/Actions/ComputerSystem.Reset")
                    throw new InvalidDataException("控制器的电源操作地址与所选机箱不匹配。");
                reading.Reset=url;
                reading.CanStart=values==null || values.Contains("On");
            }
            return reading;
        }
        internal async Task<bool> Start(Uri expected,CancellationToken token) {
            var fresh=await Read(token);
            if(fresh.SystemUri!=expected) throw new InvalidDataException("目标机箱已变更，请重新查询。");
            if(fresh.State=="On")return false;
            if(fresh.State!="Off" || !fresh.CanStart)throw new InvalidDataException("当前机箱状态或控制器能力不允许开机，请重新查询。");
            using(var body=new StringContent("{\"ResetType\":\"On\"}",Encoding.UTF8,"application/json"))
            using(var response=await client.PostAsync(fresh.Reset,body,token))Ensure(response);
            return true;
        }
        public void Dispose(){client.Dispose();}
    }
}
