// Exercises the shipped WinForms/WebView2 window. The harness substitutes only
// its profile directory and session-only cookies for disposable test accounts.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

class DesktopEditorWindowTest {
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr GetWindowDpiAwarenessContext(IntPtr window);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool AreDpiAwarenessContextsEqual(IntPtr left,IntPtr right);
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static Form window;
    static WebView2 view;
    static Uri server;
    static Dictionary<string,string> fixture;
    static T Field<T>(object target,string name) {
        return (T)target.GetType().GetField(name,BindingFlags.NonPublic|BindingFlags.Instance).GetValue(target);
    }
    static async Task Wait(string name,Func<Task<bool>> test,int seconds=18) {
        DateTime end=DateTime.UtcNow.AddSeconds(seconds);
        while(DateTime.UtcNow<end){if(await test())return;await Task.Delay(100);}
        throw new Exception("Timed out: "+name);
    }
    static Task<bool> Visible(string expression) {
        return IsTrue(expression);
    }
    static async Task<bool> IsTrue(string expression) {
        return await view.CoreWebView2.ExecuteScriptAsync("Boolean("+expression+")")=="true";
    }
    static async Task Enter(string name) {
        var core=view.CoreWebView2;
        var jar=core.CookieManager;jar.DeleteAllCookies();
        var cookie=jar.CreateCookie("labcompute_session",fixture[name+"Session"],server.Host,"/api");
        cookie.IsHttpOnly=true;jar.AddOrUpdateCookie(cookie);
        // Set a distinct bound document first. Hash-only navigation would retain
        // the previous in-memory portal identity.
        core.Navigate(server.AbsoluteUri+"?qa="+name+"#editor?id="+Uri.EscapeDataString(fixture[name+"Project"])+"&path=main.py");
        if (introduced.Add(name)) {
            Button skip=null;
            await Wait("optional AI setup for "+name,()=>{
                skip=Application.OpenForms.Cast<Form>().Where(f=>f.GetType().Name=="AiSettings")
                    .SelectMany(All).OfType<Button>().FirstOrDefault(b=>b.Text=="跳过，进入工作区");
                return Task.FromResult(skip!=null);
            });
            skip.PerformClick();
        }
        await Wait("Monaco in "+name,()=>Visible("document.querySelector('.monaco-editor .view-lines') && location.search==='?qa="+name+"'"));
        await Wait("native AI bridge for "+name,()=>Visible("document.querySelector('[data-ide=ai]')?.textContent.includes('关闭')"));
    }
    static async Task<Form> Settings(string name) {
        if(Application.OpenForms.Cast<Form>().Any(f=>f.GetType().Name=="AiSettings"))
            throw new Exception("Unexpected repeated first-login prompt");
        await view.CoreWebView2.ExecuteScriptAsync("document.querySelector('[data-ide=ai]').click()");
        Form dialog=null;
        await Wait("native settings for "+name,()=>{
            dialog=Application.OpenForms.Cast<Form>().FirstOrDefault(f=>f.GetType().Name=="AiSettings"&&f.Text.EndsWith(name));
            return Task.FromResult(dialog!=null);
        });
        return dialog;
    }
    static IEnumerable<Control> All(Control parent) {
        foreach(Control c in parent.Controls){yield return c;foreach(var nested in All(c))yield return nested;}
    }
    static readonly HashSet<string> introduced=new HashSet<string>();
    static async Task Test() {
        await Wait("WebView2",()=>Task.FromResult(view.CoreWebView2!=null&&view.Visible),35);
        await Wait("portal login",()=>Visible("document.querySelector('#login-form')"));
        await view.CoreWebView2.ExecuteScriptAsync(@"(async () => {
            const local = await Promise.all(['/', '/live.js', '/ide-assets/editor.worker.js']
                .map(path => fetch(path, {method:'HEAD', cache:'no-store'})));
            const api = await fetch('/api/health', {cache:'no-store'});
            window.desktopAssetCheck = local.every(r => r.ok && r.headers.get('X-LabCompute-Frontend') === 'desktop')
                && api.ok && !api.headers.has('X-LabCompute-Frontend') && (await api.json()).status === 'ok';
        })()");
        await Wait("installed frontend and remote API",()=>Visible("window.desktopAssetCheck === true"));
        await Enter("first");
        var core=view.CoreWebView2;
        await core.ExecuteScriptAsync("(async()=>{const m=await import('/ide-assets/editor.js');const e=m.editor.getEditors()[0];window.qaModel=e.getModel();window.qaOriginal=qaModel.getValue();e.setPosition(qaModel.getPositionAt(qaModel.getValueLength()));e.focus()})()");
        await Wait("ready for keyboard",()=>Visible("window.qaModel"));
        await core.CallDevToolsProtocolMethodAsync("Input.insertText","{\"text\":\"p\"}");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText","{\"text\":\"r\"}");
        await Wait("automatic print suggestion",()=>Visible("document.querySelector('.suggest-widget.visible')?.innerText.includes('print')"));
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent","{\"type\":\"rawKeyDown\",\"key\":\"Tab\",\"code\":\"Tab\",\"windowsVirtualKeyCode\":9}");
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent","{\"type\":\"keyUp\",\"key\":\"Tab\",\"code\":\"Tab\",\"windowsVirtualKeyCode\":9}");
        await Wait("Tab inserts print",()=>Visible("qaModel.getValue().endsWith('print')"));
        await core.ExecuteScriptAsync("qaModel.setValue(qaOriginal)");

        var screenshot=Environment.GetEnvironmentVariable("LABCOMPUTE_EDITOR_SCREENSHOT");
        if(!String.IsNullOrEmpty(screenshot)){
            await view.CoreWebView2.ExecuteScriptAsync("document.querySelector('[data-file-path=\"kinematics.py\"]').click()");
            await Wait("second file tab",()=>Visible("location.hash.includes('kinematics.py') && document.querySelector('.monaco-editor')"));
            await view.CoreWebView2.ExecuteScriptAsync("document.querySelector('[data-file-tab=\"0\"]').click()");
            await Wait("screenshot editor",()=>Visible("location.hash.includes('main.py') && document.querySelector('.monaco-editor')"));
            await view.CoreWebView2.ExecuteScriptAsync("(async()=>{const m=await import('/ide-assets/editor.js');const e=m.editor.getEditors()[0], doc=e.getModel();const hit=doc.findMatches('kinematics.target_error',false,false,true,null,false)[0];e.setPosition({lineNumber:hit.range.startLineNumber,column:hit.range.startColumn+14});e.focus();e.trigger('keyboard','editor.action.triggerSuggest',{});})()");
            await Wait("server project completion list",()=>Visible("document.querySelector('.suggest-widget.visible')?.innerText.includes('target_error')"));
            await Task.Delay(150);
            using(var file=new FileStream(screenshot,FileMode.CreateNew))
                await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,file);
            await view.CoreWebView2.ExecuteScriptAsync("document.querySelector('[data-ide=ai]').focus()");
        }
        var dialog=await Settings("nativefirst");
        var key=Field<TextBox>(dialog,"key");
        All(dialog).OfType<Button>().Single(x=>x.Text=="测试 API 补全").PerformClick();
        await Wait("API test requires a personal key",()=>Task.FromResult(All(dialog).OfType<Label>().Any(x=>x.Text=="请填写模型 ID 和个人 API Key。")));
        if(key.Text.Length!=0||!key.UseSystemPasswordChar)throw new Exception("Key masking or initial state");
        Field<TextBox>(dialog,"model").Text="native-qa-personal-model";
        All(dialog).OfType<Button>().Single(x=>x.Text=="保存").PerformClick();
        await Wait("save first profile",()=>Task.FromResult(dialog.IsDisposed||!dialog.Visible));
        await Enter("second");
        var second=await Settings("nativesecond");
        if(Field<TextBox>(second,"model").Text=="native-qa-personal-model"||Field<CheckBox>(second,"enabled").Checked)
            throw new Exception("Account-specific settings leaked");
        All(second).OfType<Button>().Single(x=>x.Text=="取消").PerformClick();
        await Enter("first");
        var again=await Settings("nativefirst");
        if(Field<TextBox>(again,"model").Text!="native-qa-personal-model")throw new Exception("First account model was not retained");
        All(again).OfType<Button>().Single(x=>x.Text=="取消").PerformClick();
        view.CoreWebView2.CookieManager.DeleteAllCookies();
        Console.WriteLine("PASS shipped WinForms/WebView2 window, project Monaco, native AI settings, masked key and isolation between two accounts. No provider calls.");
    }
    [STAThread] static int Main(string[] args) {
        int code=1;
        try{
            fixture=Json.Deserialize<Dictionary<string,string>>(Console.ReadLine());server=new Uri(fixture["server"]);
            if(!server.IsLoopback||!Directory.Exists(args[0]))throw new Exception("Expected an isolated loopback profile");
            Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
            var app=Assembly.LoadFrom(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"LabCompute.exe"));
            var target=app.GetCustomAttribute<System.Runtime.Versioning.TargetFrameworkAttribute>();
            if(target==null || target.FrameworkName!=".NETFramework,Version=v4.8")throw new Exception("Desktop entry point must select the modern Windows TLS defaults");
            window=(Form)Activator.CreateInstance(app.GetType("LabCompute.Desktop.Workspace",true),true);
            var storage=window.GetType().GetField("storage",BindingFlags.Instance|BindingFlags.NonPublic);
            storage.SetValue(window,args[0]);File.WriteAllText(Path.Combine(args[0],"server.txt"),server.AbsoluteUri);
            view=Field<WebView2>(window,"view");
            window.ShowInTaskbar=false;window.StartPosition=FormStartPosition.Manual;window.Location=new Point(-8000,80);
            window.Shown+=async(sender,eventArgs)=>{
                try{
                    if(!AreDpiAwarenessContextsEqual(GetWindowDpiAwarenessContext(window.Handle),new IntPtr(-4)))
                        throw new Exception("Expected PerMonitorV2 awareness");
                    await Test();code=0;
                }catch(Exception ex){Console.Error.WriteLine(ex.Message);}
                finally{window.Close();}
            };
            Application.Run(window);window.Dispose();
        }catch(Exception ex){Console.Error.WriteLine(ex.GetBaseException().Message);}
        return code;
    }
}
