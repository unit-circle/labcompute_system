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
    static async Task Enter(string name,bool enabled=false) {
        var core=view.CoreWebView2;
        var jar=core.CookieManager;jar.DeleteAllCookies();
        var cookie=jar.CreateCookie("labcompute_session",fixture[name+"Session"],server.Host,"/api");
        cookie.IsHttpOnly=true;jar.AddOrUpdateCookie(cookie);
        // Set a distinct bound document first. Hash-only navigation would retain
        // the previous in-memory portal identity.
        core.Navigate(server.AbsoluteUri+"?qa="+name+"#editor?id="+Uri.EscapeDataString(fixture[name+"Project"])+"&path=main.py");
        await Wait("Monaco in "+name,()=>Visible("document.querySelector('.monaco-editor .view-lines') && location.search==='?qa="+name+"'"));
        await Wait("native AI bridge for "+name,()=>Visible("document.querySelector('[data-ide=ai]')?.textContent.includes('"+(enabled?"开启":"关闭")+"')"));
    }
    static async Task CheckInlineCompletion() {
        var core=view.CoreWebView2;
        var endpoint=new Uri(fixture["ai"]);
        if(endpoint.Host!="127.0.0.1" || endpoint.Scheme!="http")throw new Exception("Loopback AI fixture required");
        await core.ExecuteScriptAsync(@"{
            const f=document.querySelector('.ai-inline'),input=f.elements.endpoint;
            f.elements.provider.value='deepseek';
            f.elements.provider.dispatchEvent(new Event('change'));
            input.value="+Json.Serialize(endpoint.AbsoluteUri)+@";
            input.dispatchEvent(new Event('input',{bubbles:true}));
            f.elements.model.value='loopback-test';
            f.querySelector('[data-secret]').value='disposable-local-probe';
            f.elements.enabled.checked=true;
            f.querySelector('[data-probe]').click();
        }");
        await Wait("local provider response",()=>Visible("document.querySelector('.ai-inline [role=status]')?.textContent.includes('测试通过')"));
        await core.ExecuteScriptAsync("document.querySelector('.ai-inline').requestSubmit()");
        await Wait("save loopback test settings",()=>Visible("document.querySelector('.ai-inline [role=status]')?.textContent.includes('已保存')"));
        await Enter("first",true);
        await core.ExecuteScriptAsync(@"(async()=>{
            const m=await import('/ide-assets/editor.js'),e=m.editor.getEditors()[0];
            const doc=e.getModel();window.probeEditor=e;window.probeOriginal=doc.getValue();
            doc.setValue(probeOriginal+'# local probe ');
            e.setPosition(doc.getPositionAt(doc.getValueLength()));
            e.revealPositionInCenter(e.getPosition());
            e.focus();
            document.querySelector('[data-ide=ai-trigger]').click();
        })()");
        bool timedOut=false;
        try {
            await Wait("native inline suggestion",()=>Visible("document.querySelector('.ghost-text-decoration') && document.querySelector('[data-ide=ai]').dataset.state==='ready'"),7);
        }catch{timedOut=true;}
        if(timedOut){
            Console.Error.WriteLine(await core.ExecuteScriptAsync("JSON.stringify({status:document.querySelector('[data-ide=ai]')?.textContent,state:document.querySelector('[data-ide=ai]')?.dataset.state,focus:window.probeEditor?.hasTextFocus(),suggestion:!!document.querySelector('.ghost-text-decoration')})"));
            throw new Exception("Native inline suggestion timed out.");
        }
        await core.ExecuteScriptAsync("probeEditor.trigger('keyboard','editor.action.inlineSuggest.commit',{})");
        await Wait("native completion accepted",()=>Visible("probeEditor.getValue().endsWith('# local probe NATIVE_COMPLETION')"));
        await core.ExecuteScriptAsync("probeEditor.getModel().setValue(probeOriginal)");
        await Settings();
        await core.ExecuteScriptAsync("document.querySelector('.ai-inline').elements.erase.click();document.querySelector('.ai-inline').requestSubmit()");
        await Wait("remove loopback key",()=>Visible("document.querySelector('.ai-inline').elements.erase.parentElement.hidden"));
        Console.WriteLine("PASS local AI provider: settings test, native WebView2 request, rendered Monaco suggestion and acceptance.");
    }
    static async Task Settings() {
        await view.CoreWebView2.ExecuteScriptAsync("document.querySelector('[data-ide=ai]').click()");
        await Wait("inline AI settings",()=>Visible("document.querySelector('.ai-inline input[type=password]') && location.hash==='#personalai'"));
        if(Application.OpenForms.Cast<Form>().Any(f=>f.GetType().Name=="AiSettings"))throw new Exception("Native dialog opened");
    }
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
        await Settings();
        await core.ExecuteScriptAsync("document.querySelector('[data-probe]').click()");
        await Wait("blank test without key",()=>Visible("document.querySelector('.ai-inline [role=status]')?.textContent.includes('API Key')"));
        await core.ExecuteScriptAsync(@"{
            const form=document.querySelector('.ai-inline');
            form.elements.model.value='native-qa-personal-model';
            form.querySelector('[data-secret]').value='disposable-test-value';
            form.requestSubmit();
        }");
        await Wait("save settings",()=>Visible("document.querySelector('.ai-inline [role=status]')?.textContent.includes('已保存')"));
        await Enter("second");await Settings();
        if(await IsTrue("document.querySelector('.ai-inline').elements.model.value==='native-qa-personal-model' || !document.querySelector('.ai-inline').elements.erase.parentElement.hidden"))
            throw new Exception("Settings leaked between profiles");
        await Enter("first");await Settings();
        if(!await IsTrue("document.querySelector('.ai-inline').elements.model.value==='native-qa-personal-model' && !document.querySelector('.ai-inline').elements.erase.parentElement.hidden && !document.querySelector('[data-secret]').value"))
            throw new Exception("First profile model or masked key status lost");
        await core.ExecuteScriptAsync("document.querySelector('.ai-inline').elements.erase.click();document.querySelector('.ai-inline').requestSubmit()");
        await Wait("removed disposable key",()=>Visible("document.querySelector('.ai-inline').elements.erase.parentElement.hidden"));
        await CheckInlineCompletion();
        await core.ExecuteScriptAsync("location.hash='explorer'");
        await Wait("native file explorer",()=>Visible("document.querySelector('.file-browser tbody')?.innerText.includes('main.py')"));
        await core.ExecuteScriptAsync("document.querySelector('.file-browser tbody a[href*=main]').click()");
        await Wait("explorer to Monaco",()=>Visible("location.hash.includes('from=explorer') && document.querySelector('.monaco-editor .view-lines')"));
        await core.ExecuteScriptAsync("document.querySelector('[data-act=editorback]').click()");
        await Wait("Monaco to explorer",()=>Visible("document.querySelector('.file-browser tbody')?.innerText.includes('main.py')"));
        await core.ExecuteScriptAsync("location.hash='appearance'");
        await Wait("interface typeface",()=>Visible("document.querySelector('.font-chooser [value=deng]:checked')"));
        await core.ExecuteScriptAsync("document.querySelector('.font-chooser [value=serif]').click()");
        await Wait("heading preview",()=>Visible("getComputedStyle(document.querySelector('main h1')).fontFamily.includes('Noto Serif')"));
        Console.WriteLine("PASS packaged WebView2 font selection and live heading preview.");
        // Use the version of the actual application loaded from Setup. This test
        // runs outside a registered installation and must never offer to install.
        var version=window.GetType().Assembly.GetName().Version.ToString(3);
        await core.ExecuteScriptAsync("location.hash='updates'");
        await Wait("native update bridge",()=>Visible(
            "document.querySelector('[data-update-panel] [data-current]')?.textContent==="+Json.Serialize("v"+version)+
            " && document.querySelector('[data-check]:enabled') && document.querySelector('[data-manual]')?.hidden===false"+
            " && document.querySelector('[data-install]')?.hidden===true"));
        Console.WriteLine("PASS packaged WebView2 read LabCompute v"+version+" with portable update guard. No downloads.");
        view.CoreWebView2.CookieManager.DeleteAllCookies();
        Console.WriteLine("PASS shipped WinForms/WebView2 window, project Monaco, file explorer, inline AI settings, masked key and isolation between two accounts. No external provider calls.");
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
