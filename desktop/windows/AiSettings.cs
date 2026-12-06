using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
namespace LabCompute.Desktop {
    sealed class AiSettings : Form {
        readonly ComboBox vendors=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Dock=DockStyle.Fill};
        readonly TextBox endpoint=new TextBox{Dock=DockStyle.Fill,MaxLength=2048};
        readonly ComboBox protocol=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Dock=DockStyle.Fill};
        readonly Label protocolLabel=new Label{AutoSize=true,Margin=new Padding(3,6,3,3)};
        bool loading;
        string keyOrigin;
        readonly TextBox model=new TextBox{Dock=DockStyle.Fill,MaxLength=160};
        readonly TextBox key=new TextBox{Dock=DockStyle.Fill,UseSystemPasswordChar=true,MaxLength=1024};
        readonly CheckBox enabled=new CheckBox{AutoSize=true,Text="为这个账号开启 AI 行内补全"};
        readonly CheckBox erase=new CheckBox{AutoSize=true,Text="移除此地址已保存的密钥"};
        readonly Button probe=new Button{AutoSize=true};
        readonly Label result=new Label{AutoSize=true,MaximumSize=new Size(490,0)};
        CancellationTokenSource testing;
        readonly Label hint=new Label{AutoSize=true};
        readonly PersonalAi store;
        readonly bool english;
        string L(string zh,string en){return english?en:zh;}
        readonly AiPreferences prefs;
        readonly TableLayoutPanel panel=new TableLayoutPanel{Dock=DockStyle.Fill,AutoScroll=true,ColumnCount=1,Padding=new Padding(20)};
        public AiSettings(PersonalAi store,string member,string server) : this(store,member,server,false) {}
        public AiSettings(PersonalAi store,string member,string server,bool english,bool introduction=false) {
            this.english=english;
            this.store=store;prefs=store.Read();
            AutoScaleMode=AutoScaleMode.Dpi;Text=L("个人 AI 补全","Personal AI suggestions")+" · "+member;StartPosition=FormStartPosition.CenterParent;
            MinimumSize=new Size(555,580);Size=new Size(640,775);Font=new Font("Microsoft YaHei UI",10);
            Controls.Add(panel);
            LabelText(member+"  ·  "+server);
            if(introduction) LabelText(L("需要写代码时，可以用自己的 API Key 开启 AI 补全。稍后也可从「设置 → 个人 AI 补全」设置。",
                "Add your own API key for inline code suggestions, or set it up later from Settings → Personal AI completion."));
            enabled.Text=L("为这个账号开启 AI 行内补全","Enable inline AI suggestions for this account");
            erase.Text=L("移除此地址已保存的密钥","Remove the saved key for this host");
            Add(enabled);LabelText(L("厂商","Provider"));Add(vendors);
            protocolLabel.Text=L("接口格式","API format");Add(protocolLabel);
            protocol.Items.AddRange(new object[]{"Responses","Chat Completions"});Add(protocol);
            LabelText(L("API 请求地址","API request URL"));Add(endpoint);
            var restore=new Button{Text=L("恢复官方地址","Restore official URL"),AutoSize=true};
            restore.Click+=(s,e)=>{var v=(Vendor)vendors.SelectedItem;if(v!=null)endpoint.Text=v.DefaultEndpoint(protocol.SelectedIndex==1);};Add(restore);
            protocol.SelectedIndexChanged+=(s,e)=>{
                if(loading)return;
                var v=(Vendor)vendors.SelectedItem;
                if(v!=null && endpoint.Text==v.DefaultEndpoint(protocol.SelectedIndex!=1))endpoint.Text=v.DefaultEndpoint(protocol.SelectedIndex==1);
                ResetProbe();
            };
            endpoint.TextChanged+=(s,e)=>{if(!loading)UpdateDestination();};
            endpoint.AccessibleName=L("API 请求地址","API request URL");protocol.AccessibleName=protocolLabel.Text;
            LabelText(L("模型 ID","Model ID"));Add(model);LabelText(L("个人 API Key","Personal API key"));Add(key);Add(hint);Add(erase);
            var disclosure=new Label{AutoSize=true,MaximumSize=new Size(490,0),Margin=new Padding(3,12,3,8),
                Text=L("开启后，桌面端会把当前文件光标前最多 3,000 个字符、后最多 1,000 个字符发往上方的请求地址。调用使用你自己的额度。密钥使用 Windows 账户加密保存在本机。","When enabled, the desktop app sends up to 3,000 characters before the cursor and 1,000 after it to the API request URL above. Requests use your own quota. Your key is encrypted on this PC using your Windows account.")};
            Add(disclosure);
            probe.Text=L("测试 API 补全","Test API completion");Add(probe);Add(result);
            probe.Click+=async(s,e)=>await Probe();
            model.TextChanged+=(s,e)=>ResetProbe();key.TextChanged+=(s,e)=>ResetProbe();
            erase.CheckedChanged+=(s,e)=>ResetProbe();vendors.SelectedIndexChanged+=(s,e)=>ResetProbe();
            FormClosed+=(s,e)=>ResetProbe();
            var buttons=new FlowLayoutPanel{Dock=DockStyle.Fill,AutoSize=true,FlowDirection=FlowDirection.RightToLeft};
            var save=new Button{Text=L("保存","Save"),AutoSize=true};
            var cancel=new Button{Text=introduction?L("跳过，进入工作区","Skip for now"):L("取消","Cancel"),AutoSize=true,DialogResult=DialogResult.Cancel};
            buttons.Controls.Add(save);buttons.Controls.Add(cancel);Add(buttons);AcceptButton=save;CancelButton=cancel;
            enabled.Checked=prefs.Enabled;
            foreach(var v in Vendor.All)vendors.Items.Add(v);
            vendors.SelectedIndexChanged+=(s,e)=>LoadProvider();vendors.SelectedItem=Vendor.Find(prefs.Provider);
            erase.CheckedChanged+=(s,e)=>key.Enabled=!erase.Checked;
            save.Click+=(s,e)=>SaveSelection();
        }
        void Add(Control c){panel.RowStyles.Add(new RowStyle(SizeType.AutoSize));panel.Controls.Add(c,0,panel.RowCount++);}
        void LabelText(string text){Add(new Label{AutoSize=true,Text=text,Margin=new Padding(3,6,3,3)});}
        void LoadProvider(){
            var v=(Vendor)vendors.SelectedItem;string value;
            loading=true;
            try{
                var target=prefs.Target(v);
                protocol.Visible=protocolLabel.Visible=v.Id=="openai";protocol.SelectedIndex=target.Chat?1:0;
                endpoint.Text=target.Endpoint;model.Text=prefs.Models.TryGetValue(v.Id,out value)?value:v.DefaultModel;
            }finally{loading=false;}
            keyOrigin=null;key.Clear();erase.Checked=false;UpdateDestination();
        }
        void UpdateDestination(){
            ResetProbe();
            Uri uri;
            var v=(Vendor)vendors.SelectedItem;
            bool valid=Vendor.ValidEndpoint(endpoint.Text.Trim(),out uri);
            string origin=valid?uri.GetLeftPart(UriPartial.Authority):null;
            if(keyOrigin!=origin){key.Clear();erase.Checked=false;}
            keyOrigin=origin;
            bool saved=valid && v!=null && store.HasKey(v.At(endpoint.Text.Trim(),protocol.SelectedIndex==1));
            erase.Enabled=saved;
            hint.Text=!valid?L("请填写完整的 HTTPS 请求地址，本机服务可使用 HTTP。","Enter a full HTTPS URL, or HTTP for a local service."):
                saved?L("此地址已保存密钥，留空继续使用。","A key is saved for this host. Leave blank to keep it."):
                L("请填写用于此地址的 API Key。","Enter an API key for this host.");
        }
        void ResetProbe(){
            var previous=testing;testing=null;if(previous!=null)previous.Cancel();
            if(!IsDisposed){probe.Enabled=true;result.Text="";}
        }
        async System.Threading.Tasks.Task Probe(){
            var vendor=(Vendor)vendors.SelectedItem;
            if(vendor==null)return;
            var request=new CancellationTokenSource(TimeSpan.FromSeconds(20));
            testing=request;probe.Enabled=false;
            try{
                Uri uri;
                if(!Vendor.ValidEndpoint(endpoint.Text.Trim(),out uri)){result.Text=hint.Text;return;}
                vendor=vendor.At(uri.AbsoluteUri,protocol.SelectedIndex==1);
                string secret=key.Text.Trim(), id=model.Text.Trim();
                if(secret.Length==0&&!erase.Checked)secret=store.Key(vendor);
                if(erase.Checked||String.IsNullOrEmpty(secret)||String.IsNullOrEmpty(id)){
                    result.Text=L("请填写模型 ID 和个人 API Key。","Enter a model ID and a personal API key.");return;
                }
                result.Text=L("正在用一行示例代码测试模型…","Testing the model with a sample line…");
                var watch=System.Diagnostics.Stopwatch.StartNew();
                string sample=await Completion.Get(vendor,id,secret,"python","def add(a, b):\n    return ","\n",request.Token);
                if(!request.IsCancellationRequested)result.Text=String.IsNullOrWhiteSpace(sample)?
                    L("已收到响应，但模型没有返回补全内容。","Connected, but the model returned no completion."):
                    L("测试通过，已收到代码补全","Code completion received")+" · "+watch.ElapsedMilliseconds+" ms";
            }catch(OperationCanceledException){
                if(!IsDisposed&&testing==request)result.Text=L("请求已取消或超时。","The request was canceled or timed out.");
            }catch(ProviderHttpError ex){
                if(!IsDisposed&&testing==request)result.Text=ex.Describe(english);
            }catch(Exception ex){
                if(!IsDisposed&&testing==request)result.Text=Completion.IsTlsFailure(ex)?
                    L("TLS 安全连接失败，请检查 Windows 或代理的证书设置。","TLS negotiation failed. Check the Windows or proxy certificate settings."):
                    L("请求未完成，请检查网络、代理或厂商服务。","The request did not complete. Check the network, proxy or provider.");
            }finally{
                if(testing==request){testing=null;if(!IsDisposed)probe.Enabled=true;}request.Dispose();
            }
        }
        void SaveSelection(){
            try{
                var v=((Vendor)vendors.SelectedItem).At(endpoint.Text.Trim(),protocol.SelectedIndex==1);string replacement=key.Text.Trim(),id=model.Text.Trim();
                if(id.Length==0 || System.Text.RegularExpressions.Regex.IsMatch(id,@"[\s\p{C}]"))throw new ArgumentException("请填写有效的模型 ID。");
                if(System.Text.RegularExpressions.Regex.IsMatch(replacement,@"[\s\p{C}]"))throw new ArgumentException("API Key 中不能有空白字符。");
                bool active=enabled.Checked&&!erase.Checked;
                if(active && replacement.Length==0 && String.IsNullOrEmpty(store.Key(v)))throw new ArgumentException("开启补全前，请填写自己的 API Key。");
                if(v.Id=="openai")prefs.OpenAiChat=v.Chat;
                prefs.Endpoints[v.Id]=v.Endpoint;prefs.Provider=v.Id;prefs.Enabled=active;prefs.Models[v.Id]=id;
                store.Save(prefs,v,replacement,erase.Checked);key.Clear();DialogResult=DialogResult.OK;Close();
            }catch(Exception ex){MessageBox.Show(this,ex.Message,"AI 设置");}
        }
    }
}
