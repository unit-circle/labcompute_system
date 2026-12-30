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
        void RefreshWake(){
            var path=PowerPath(null);
            var p=ReadPower(path);
            bool bound=p!=null && p.Enabled && !String.IsNullOrWhiteSpace(p.Address);
            wake.Visible=bound || (path!=null && path==verifiedOwnerPath);
            wake.Text=bound?"远程开机…":"远程开机 · 未配置";
        }
        void SetPowerAccess(string path,string owner){
            verifiedOwnerPath=owner!=null?path:null;
            var p=ReadPower(path);if(p==null){RefreshWake();return;}
            bool enabled=owner!=null && p.Owner==owner;
            if(p.Enabled!=enabled){p.Enabled=enabled;NetworkOptions.Save(path,p);}
            RefreshWake();
        }
        int powerEpoch;
        async Task SyncPowerAccess(Uri origin){
            int epoch=++powerEpoch;
            string path=PowerPath(origin);
            verifiedOwnerPath=null;
            string owner=await Account(origin,true);
            if(epoch==powerEpoch && origin==server && view.Visible)SetPowerAccess(path,owner);
        }
        // Readiness only. The web page never receives the BMC address or credentials.
        async Task ChassisMessage(Uri origin,string type,string id,Action<object> reply){
            string path=PowerPath(origin);
            int epoch=powerEpoch;
            var owner=await Account(origin,true);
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
            }else if(type=="power-open" && !configuringChassis){
                configuringChassis=true;
                try{using(var dialog=new ChassisPowerDialog(profile.Address,false,profile.CertificateSha256))dialog.ShowDialog(this);}
                finally{configuringChassis=false;}
            }
            if(epoch==powerEpoch)reply(new{type="power-result",id=id,configured=bound});
        }
        async Task ConfigureChassis(Uri origin){
            if(configuringChassis)return;
            configuringChassis=true;
            try{
                string path=PowerPath(origin),owner=await Account(origin,true);
                if(owner==null || server!=origin || !view.Visible)return;
                var profile=ReadPower(path);
                if(profile!=null && profile.Owner!=owner)profile=null;
                using(var dialog=new ChassisPowerDialog(profile==null?"":profile.Address,true,
                                                       profile==null?null:profile.CertificateSha256)){
                    if(dialog.ShowDialog(this)!=DialogResult.OK)return;
                    if(await Account(origin,true)!=owner || server!=origin || !view.Visible || PowerPath(origin)!=path)return;
                    NetworkOptions.Save(path,new ChassisProfile{Address=dialog.Address,Owner=owner,Enabled=true,
                                                              CertificateSha256=dialog.CertificateSha256});
                    RefreshWake();MessageBox.Show(this,"此电脑的连接页已启用“远程开机”。","远程开机");
                }
            }finally{configuringChassis=false;}
        }
        void OpenChassis(){
            var p=ReadPower(PowerPath(null));
            if(view.Visible)return;
            if(p==null||!p.Enabled||String.IsNullOrWhiteSpace(p.Address)){
                if(verifiedOwnerPath!=null && verifiedOwnerPath==PowerPath(null))
                    MessageBox.Show(this,"此电脑尚未绑定机箱。请在服务器在线时用群主登录，打开“服务器管理 → 电源 → 配置 BMC”。","远程开机");
                return;
            }
            using(var dialog=new ChassisPowerDialog(p.Address,false,p.CertificateSha256))dialog.ShowDialog(this);
        }
    }
}
