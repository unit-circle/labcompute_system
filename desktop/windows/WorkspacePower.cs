using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace LabCompute.Desktop {
    sealed partial class Workspace {
        readonly Button wake=new Button {Text="远程开机…",Visible=false,AutoSize=true,FlatStyle=FlatStyle.Flat,ForeColor=System.Drawing.Color.WhiteSmoke};
        bool configuringChassis;
        public sealed class ChassisProfile {
            public string Address {get;set;}
            public string CertificateSha256 {get;set;}
            public string Owner {get;set;}
            public bool Enabled {get;set;}
            public bool QuickPower {get;set;}
            internal string VaultKey(string path){
                return ChassisVault.Key(path,Owner,Address,CertificateSha256);
            }
        }
        string PowerPath(Uri origin) {
            if(settingsRoot==null)return null;
            if(ssh!=null)return Path.Combine(settingsRoot,"SSH",ssh.ProfileId,"chassis.json");
            if(origin==null && !Program.AcceptAddress(address.Text.Trim(),out origin))return null;
            using(var hash=SHA256.Create()){
                string id=BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(origin.AbsoluteUri))).Replace("-","");
                return Path.Combine(settingsRoot,"HTTPS",id,"chassis.json");
            }
        }
        ChassisProfile ReadPower(string path){
            try{return path!=null && File.Exists(path)?codec.Deserialize<ChassisProfile>(File.ReadAllText(path)):null;}
            catch(IOException){return null;}catch(UnauthorizedAccessException){return null;}
            catch(ArgumentException){return null;}catch(InvalidOperationException){return null;}
        }
        string verifiedOwnerPath;
        bool RefreshWake(){
            var path=PowerPath(null);
            var p=ReadPower(path);
            bool bound=p!=null && p.Enabled && !String.IsNullOrWhiteSpace(p.Address);
            bool quick=bound && p.QuickPower;
            wake.Visible=bound || (path!=null && path==verifiedOwnerPath);
            // A connection attempt blocks quick power. Never queue a click for later.
            wake.Enabled=quickRequest==null && !(quick && connecting);
            wake.Text=quick?(connecting?"一键开机（连接中）":"一键开机"):
                bound?"远程开机…":"远程开机 · 未配置";
            return quick;
        }
        void SetPowerAccess(string path,string owner){
            verifiedOwnerPath=owner!=null?path:null;
            var p=ReadPower(path);if(p==null){HideQuickPower();RefreshWake();return;}
            bool enabled=owner!=null && p.Owner==owner;
            if(!enabled || !p.QuickPower)HideQuickPower();
            if(p.Enabled!=enabled){p.Enabled=enabled;NetworkOptions.Save(path,p);}
            RefreshWake();
        }
        int powerEpoch;
        async Task<string> PowerOwner(Uri origin,string path,int epoch){
            if(path==null || closing || epoch!=powerEpoch || origin!=server || !view.Visible)return null;
            string owner=null;
            try{owner=await Account(origin,true);}
            finally{
                if(!closing && epoch==powerEpoch && origin==server && view.Visible && path==PowerPath(origin))
                    SetPowerAccess(path,owner);
            }
            return owner;
        }
        async Task SyncPowerAccess(Uri origin){
            int epoch=++powerEpoch;
            string path=PowerPath(origin);
            verifiedOwnerPath=null;
            await PowerOwner(origin,path,epoch);
        }
        // Readiness only. The web page never receives the BMC address or credentials.
        async Task ChassisMessage(Uri origin,string type,string id,Action<object> reply){
            string path=PowerPath(origin);
            int epoch=powerEpoch;
            var owner=await PowerOwner(origin,path,epoch);
            if(path==null || owner==null || epoch!=powerEpoch || origin!=server || !view.Visible || path!=PowerPath(origin)){
                reply(new{type="power-result",id=id,error="session"});return;
            }
            var profile=ReadPower(path);
            bool bound=profile!=null && profile.Owner==owner && !String.IsNullOrWhiteSpace(profile.Address);
            if(type=="power-setup" || (type=="power-open" && !bound)){
                await ConfigureChassis(origin);
                if(epoch!=powerEpoch || origin!=server || !view.Visible || path!=PowerPath(origin))return;
                profile=ReadPower(path);
                bound=profile!=null && profile.Owner==owner && !String.IsNullOrWhiteSpace(profile.Address);
            }else if(type=="power-open" && !profile.QuickPower && !configuringChassis){
                configuringChassis=true;
                try{using(var dialog=new ChassisPowerDialog(profile.Address,false,profile.CertificateSha256))dialog.ShowDialog(this);}
                finally{configuringChassis=false;}
            }
            if(epoch==powerEpoch && origin==server && view.Visible && path==PowerPath(origin)){
                bool quick=bound && profile.Enabled && profile.QuickPower && IsPowerPage(origin);
                if(quick)ShowQuickPower(profile,path);else HideQuickPower();
                reply(new{type="power-result",id=id,configured=bound,quick=quick,phase=quick?quickPhase:null,left=quick?quickLeft:0});
            }
        }
        async Task ConfigureChassis(Uri origin){
            if(configuringChassis || quickRequest!=null || systemShutdownBusy)return;
            configuringChassis=true;
            try{
                int epoch=powerEpoch;
                string path=PowerPath(origin),owner=await PowerOwner(origin,path,epoch);
                if(path==null || owner==null || server!=origin || !view.Visible || epoch!=powerEpoch || path!=PowerPath(origin))return;
                var profile=ReadPower(path);
                if(profile!=null && profile.Owner!=owner)profile=null;
                using(var dialog=new ChassisPowerDialog(profile==null?"":profile.Address,true,
                                                       profile==null?null:profile.CertificateSha256)){
                    bool hadQuick=profile!=null && profile.QuickPower;
                    if(hadQuick)dialog.ShowRemembered();
                    var result=dialog.ShowDialog(this);
                    if(result!=DialogResult.OK && !(hadQuick && result==DialogResult.No))return;
                    if(await PowerOwner(origin,path,epoch)!=owner || epoch!=powerEpoch || server!=origin || !view.Visible || PowerPath(origin)!=path)return;
                    string oldKey=hadQuick?profile.VaultKey(path):null;
                    var next=result==DialogResult.No?profile:new ChassisProfile{
                        Address=dialog.Address,Owner=owner,Enabled=true,CertificateSha256=dialog.CertificateSha256};
                    var login=dialog.SavedLogin;
                    next.QuickPower=login!=null;
                    string newKey=next.QuickPower?next.VaultKey(path):null;
                    if(newKey!=null)ChassisVault.Save(newKey,login.UserName,login.Password);
                    try{NetworkOptions.Save(path,next);}
                    catch{
                        if(newKey!=null && newKey!=oldKey)ChassisVault.Remove(newKey);
                        throw;
                    }
                    RefreshWake();
                    if(oldKey!=null && oldKey!=newKey)ChassisVault.Remove(oldKey);
                }
            }catch(InvalidDataException ex){
                if(!closing)MessageBox.Show(this,ex.Message,"BMC 设置");
            }finally{configuringChassis=false;}
        }
        async void OpenChassis(){
            var p=ReadPower(PowerPath(null));
            if(view.Visible)return;
            if(p==null||!p.Enabled||String.IsNullOrWhiteSpace(p.Address)){
                if(verifiedOwnerPath!=null && verifiedOwnerPath==PowerPath(null))
                    MessageBox.Show(this,"此电脑尚未绑定机箱。请在服务器在线时用群主登录，打开“服务器管理 → 电源 → 配置 BMC”。","远程开机");
                else OfflineBindingChanged();
                return;
            }
            if(p.QuickPower){await RunQuickPower(true,true);return;}
            using(var dialog=new ChassisPowerDialog(p.Address,false,p.CertificateSha256))dialog.ShowDialog(this);
        }
        void OfflineBindingChanged(){
            note.Text="本机的机箱配置已变更或无法读取。请核对工作区和 BMC 设置，未发送开机请求。";
            RefreshWake();
        }

        bool systemShutdownBusy;
        async Task SystemShutdownGesture(Uri origin,object msg,Action<object> reply){
            if(systemShutdownBusy || quickRequest!=null || configuringChassis || !IsPowerPage(origin) ||
               String.IsNullOrEmpty(quickProof) || !Object.Equals(Completion.Field(msg,"proof"),quickProof))return;
            var host=Completion.Field(msg,"host") as string;
            var workload=Completion.Field(msg,"workload") as string;
            bool english=Object.Equals(Completion.Field(msg,"english"),true);
            bool dark=Object.Equals(Completion.Field(msg,"dark"),true);
            var path=PowerPath(origin);
            var browser=view.CoreWebView2;
            int epoch=powerEpoch,generation=quickGeneration;
            Func<bool> current=()=>path!=null && !closing && !updating && !connecting &&
                powerEpoch==epoch && generation==quickGeneration && IsPowerPage(origin) &&
                view.CoreWebView2==browser && path==PowerPath(origin) &&
                (ssh==null || (ssh.Endpoint==origin && ssh.IsReady()));
            systemShutdownBusy=true;
            try{
                // Return from the WebView callback before showing modal Windows UI.
                await Task.Yield();
                if(!current())return;
                reply(new{type="system-shutdown-result",state="checking"});
                var command=new SystemShutdown(accountsClient,origin,path,()=>SessionCookie(origin),current);
                string result=await command.Run(host,(needsPassword,remembered)=>{
                    using(var dialog=new SystemShutdownDialog(host,needsPassword,remembered,english,workload,dark)){
                        var answer=dialog.ShowDialog(this);
                        return new SystemShutdown.Choice {Result=answer,Remember=dialog.Remember,Password=dialog.Password};
                    }
                });
                if(!closing && view.CoreWebView2==browser && epoch==powerEpoch)
                    reply(new{type="system-shutdown-result",state=result});
            }finally{systemShutdownBusy=false;}
        }
    }
}
