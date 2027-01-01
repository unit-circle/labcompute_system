using System;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace LabCompute.Desktop {
    // Only password-enforcing portals need the native vault. No credential or
    // credential target passes through the WebView.
    internal sealed class SystemShutdown {
        enum ShutdownMode { Direct, Password, ConfirmOnly }
        internal sealed class Choice {
            internal DialogResult Result;
            internal bool Remember;
            internal string Password;
        }
        readonly JavaScriptSerializer json=new JavaScriptSerializer();
        readonly HttpClient http;
        readonly Uri origin;
        readonly string profile;
        readonly Func<Task<string>> cookie;
        readonly Func<bool> current;
        internal Func<string,string> Read=ChassisVault.ReadShutdown;
        internal Action<string,string> Save=ChassisVault.SaveShutdown;
        internal Action<string> Forget=ChassisVault.RemoveShutdown;

        internal SystemShutdown(HttpClient http,Uri origin,string profile,Func<Task<string>> cookie,Func<bool> current){
            this.http=http;this.origin=origin;this.profile=profile;this.cookie=cookie;this.current=current;
        }
        static object Field(object value,string name){
            var map=value as System.Collections.Generic.IDictionary<string,object>;
            object result;
            return map!=null && map.TryGetValue(name,out result)?result:null;
        }
        HttpRequestMessage Request(HttpMethod method,string path,string session){
            var req=new HttpRequestMessage(method,new Uri(origin,path));
            req.Headers.Add("Cookie","labcompute_session="+session);
            return req;
        }
        async Task<object> Get(string path,string session){
            if(!current())return null;
            using(var request=Request(HttpMethod.Get,path,session))
            using(var response=await http.SendAsync(request)){
                if(response.StatusCode!=HttpStatusCode.OK || !current())return null;
                return json.DeserializeObject(await response.Content.ReadAsStringAsync());
            }
        }
        async Task<string> Owner(string session){
            var user=Field(await Get("api/auth/me",session),"user");
            return Object.Equals(Field(user,"role"),"owner") && !Object.Equals(Field(user,"must_change_password"),true)
                ? Field(user,"id") as string : null;
        }
        async Task<ShutdownMode?> CheckHost(string session,string expected){
            var ops=await Get("api/ops",session);
            var cap=Field(ops,"capabilities") as System.Collections.Generic.IDictionary<string,object>;
            if(!Object.Equals(Field(cap,"power"),true) || !Object.Equals(Field(Field(ops,"node"),"hostname"),expected))
                return null;
            // Only the server can opt in. Older portals omit this capability.
            object confirmOnly;
            if(cap.TryGetValue("poweroff_confirm_only",out confirmOnly)){
                if(!(confirmOnly is bool))return null;
                if((bool)confirmOnly)return ShutdownMode.ConfirmOnly;
            }
            bool? password=Field(cap,"power_password") as bool?;
            if(!password.HasValue)return null;
            return password.Value?ShutdownMode.Password:ShutdownMode.Direct;
        }
        internal async Task<string> Run(string host,Func<bool,bool,Choice> prompt){
            bool submitted=false;
            try{
                if(!current() || String.IsNullOrWhiteSpace(host) || host.Length>255)return "changed";
                string session=await cookie();
                if(String.IsNullOrEmpty(session))return "changed";
                string owner=await Owner(session);
                if(String.IsNullOrEmpty(owner))return "changed";
                var mode=await CheckHost(session,host);
                if(!mode.HasValue || !current())return "changed";
                bool needsPassword=mode==ShutdownMode.Password;
                string key=needsPassword?ChassisVault.ShutdownKey(profile,owner,host):null;
                string saved=needsPassword?Read(key):null;
                var choice=prompt(needsPassword,saved!=null);
                if(choice.Result==DialogResult.No && saved!=null){
                    Forget(key);
                    return "forgotten";
                }
                if(choice.Result!=DialogResult.OK)return "cancelled";
                string password=needsPassword?saved??choice.Password:null;
                if(needsPassword)ChassisVault.CheckShutdownPassword(password);
                // Only submit to the same owner, host and policy shown in the dialog.
                if(!current() || await cookie()!=session || await Owner(session)!=owner ||
                   await CheckHost(session,host)!=mode || await cookie()!=session || !current() ||
                   (saved!=null && Read(key)!=saved))return "changed";
                using(var req=Request(HttpMethod.Post,"api/ops/power/poweroff",session)){
                    req.Headers.Add("X-LabCompute","1");
                    req.Headers.Add("Origin",origin.GetLeftPart(UriPartial.Authority));
                    string body=mode==ShutdownMode.ConfirmOnly?json.Serialize(new{confirm=host,confirmed=true}):
                        needsPassword?json.Serialize(new{confirm=host,password=password}):json.Serialize(new{confirm=host});
                    req.Content=new StringContent(body,Encoding.UTF8,"application/json");
                    submitted=true;
                    using(var response=await http.SendAsync(req)){
                        if(response.StatusCode==HttpStatusCode.Forbidden)return "denied";
                        if(response.StatusCode!=HttpStatusCode.OK)return "unknown";
                        object receipt=json.DeserializeObject(await response.Content.ReadAsStringAsync());
                        if(!Object.Equals(Field(receipt,"accepted"),true) ||
                           !Object.Equals(Field(receipt,"action"),"poweroff"))return "unknown";
                    }
                }
                if(needsPassword && saved==null && choice.Remember){
                    try{Save(key,password);}catch(Exception){return "unsaved";}
                    return "saved";
                }
                return "accepted";
            }catch(Exception){return submitted?"unknown":"failed";}
        }
    }
}
