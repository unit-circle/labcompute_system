using System;
using System.Drawing;
using System.Windows.Forms;
namespace LabCompute.Desktop {
    sealed class AiSettings : Form {
        readonly ComboBox vendors=new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Dock=DockStyle.Fill};
        readonly TextBox endpoint=new TextBox{ReadOnly=true,Dock=DockStyle.Fill};
        readonly TextBox model=new TextBox{Dock=DockStyle.Fill,MaxLength=160};
        readonly TextBox key=new TextBox{Dock=DockStyle.Fill,UseSystemPasswordChar=true,MaxLength=1024};
        readonly CheckBox enabled=new CheckBox{AutoSize=true,Text="为这个账号开启 AI 行内补全"};
        readonly CheckBox erase=new CheckBox{AutoSize=true,Text="移除此厂商已保存的密钥"};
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
            MinimumSize=new Size(555,580);Size=new Size(620,665);Font=new Font("Microsoft YaHei UI",10);
            Controls.Add(panel);
            LabelText(member+"  ·  "+server);
            if(introduction) LabelText(L("需要写代码时，可以用自己的 API Key 开启 AI 补全。稍后也可从「工作区 → 个人 AI 补全」设置。",
                "Add your own API key for inline code suggestions, or set it up later from Workspace → Personal AI suggestions."));
            enabled.Text=L("为这个账号开启 AI 行内补全","Enable inline AI suggestions for this account");
            erase.Text=L("移除此厂商已保存的密钥","Remove the saved key for this provider");
            Add(enabled);LabelText(L("厂商","Provider"));Add(vendors);LabelText(L("官方 API 地址","Official API endpoint"));Add(endpoint);
            LabelText(L("模型 ID","Model ID"));Add(model);LabelText(L("个人 API Key","Personal API key"));Add(key);Add(hint);Add(erase);
            var disclosure=new Label{AutoSize=true,MaximumSize=new Size(490,0),Margin=new Padding(3,12,3,8),
                Text=L("开启后，桌面端会把当前文件光标前最多 3,000 个字符、后最多 1,000 个字符发给所选厂商。调用使用你自己的额度。密钥使用 Windows 账户加密保存在本机。","When enabled, the desktop app sends up to 3,000 characters before the cursor and 1,000 after it to the selected provider. Requests use your own quota. Your key is encrypted on this PC using your Windows account.")};
            Add(disclosure);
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
            endpoint.Text=v.Endpoint;model.Text=prefs.Models.TryGetValue(v.Id,out value)?value:v.DefaultModel;
            key.Clear();erase.Checked=false;
            hint.Text=store.HasKey(v)?L("已保存密钥。留空继续使用，输入新值可替换。","Key saved. Leave blank to keep it or enter a replacement."):L("此账号尚未保存该厂商密钥。","No key saved for this provider.");
        }
        void SaveSelection(){
            try{
                var v=(Vendor)vendors.SelectedItem;string replacement=key.Text.Trim(),id=model.Text.Trim();
                if(id.Length==0 || System.Text.RegularExpressions.Regex.IsMatch(id,@"[\s\p{C}]"))throw new ArgumentException("请填写有效的模型 ID。");
                if(System.Text.RegularExpressions.Regex.IsMatch(replacement,@"[\s\p{C}]"))throw new ArgumentException("API Key 中不能有空白字符。");
                bool active=enabled.Checked&&!erase.Checked;
                if(active && replacement.Length==0 && String.IsNullOrEmpty(store.Key(v)))throw new ArgumentException("开启补全前，请填写自己的 API Key。");
                prefs.Provider=v.Id;prefs.Enabled=active;prefs.Models[v.Id]=id;
                store.Save(prefs,v,replacement,erase.Checked);key.Clear();DialogResult=DialogResult.OK;Close();
            }catch(Exception ex){MessageBox.Show(this,ex.Message,"AI 设置");}
        }
    }
}
