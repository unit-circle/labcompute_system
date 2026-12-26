using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using LabCompute.Desktop;

// Match the desktop process TLS defaults.
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

// Compile this test without InstallLocations.cs: neither the test nor its simulated
// installer may touch the user's installation, AppData, desktop or start menu.
namespace LabCompute.Desktop {
    static class InstallLocations {
        public static string UserData { get { return AppDomain.CurrentDomain.BaseDirectory; } }
    }
}
static class DesktopUpdateTest {
    sealed class Host : HttpMessageHandler {
        public string Feed;
        public byte[] Package;
        public string Redirect="https://release-assets.githubusercontent.com/asset?sig=placeholder";
        public int Status=200;
        public int Requests;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken token) {
            Requests++;
            Ensure(req.Method==HttpMethod.Get && req.Headers.Authorization==null && !req.Headers.Contains("Cookie"),"unexpected credentials");
            string url=req.RequestUri.AbsoluteUri;
            if(url==DesktopRelease.Feed) return Task.FromResult(new HttpResponseMessage((HttpStatusCode)Status){Content=new StringContent(Feed)});
            if(url=="https://github.com/unit-circle/labcompute_system/releases/download/v10.0.0/LabCompute-Setup-x64.exe") {
                var response=new HttpResponseMessage(HttpStatusCode.Redirect);
                response.Headers.Location=new Uri(Redirect);
                return Task.FromResult(response);
            }
            Ensure(url==Redirect,"unexpected download path");
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK){Content=new ByteArrayContent(Package)});
        }
    }
    static void Ensure(bool ok,string message) { if(!ok)throw new Exception(message); }
    static void Reject(string code,Action action) {
        try {action();} catch(UpdateFailure ex) {Ensure(ex.Message==code,"expected "+code+", got "+ex.Message);return;}
        throw new Exception("expected rejection: "+code);
    }
    static string Metadata(byte[] bytes,string version) {
        string hash;
        using(var sha=SHA256.Create()) hash=BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
        return new JavaScriptSerializer().Serialize(new{
            tag_name="v"+version, draft=false, prerelease=false, assets=new[]{
                new {name=DesktopRelease.FileName,state="uploaded",digest="sha256:"+hash,size=bytes.Length,
                    browser_download_url="https://github.com/unit-circle/labcompute_system/releases/download/v"+version+"/"+DesktopRelease.FileName}
            }
        });
    }
    static int Main(string[] args) {
        var token=CancellationToken.None;
        if(args.Length==1 && args[0]=="--feed-only") {
            using(var client=new DesktopUpdate()){
                var stable=client.Check(token).GetAwaiter().GetResult();
                Console.WriteLine("Official stable release: "+stable.Version+" size="+stable.Size+" update="+stable.Available);
            }
            return 0;
        }
        var raw=File.ReadAllBytes(Path.Combine(InstallLocations.UserData,"InstallerStub.exe"));
        string metadata=Metadata(raw,"10.0.0");
        Ensure(!DesktopRelease.Parse(Metadata(raw,AppVersion.Number)).Available,"current version");
        Ensure(!DesktopRelease.Parse(Metadata(raw,"0.0.9")).Available,"downgrade");
        foreach(string invalid in new[]{metadata.Replace("false","true"),metadata.Replace("sha256:",""),
            metadata.Replace("uploaded","pending"),metadata.Replace("10.0.0","10.0.0-rc1"),
            metadata.Replace("unit-circle","fork"),metadata.Replace("https://","http://"),
            metadata.Replace("LabCompute-Setup-x64.exe","Setup.exe"),"{}", "invalid"}) {
            Reject("release",()=>DesktopRelease.Parse(invalid));
        }
        var host=new Host{Feed=metadata,Package=raw};
        using(var client=new DesktopUpdate(host)) {
            var release=client.Check(token).GetAwaiter().GetResult();
            Ensure(release.Available && release.Size==raw.Length,"stable release");
            int confirmations=0;
            long bytes=0;
            Action<bool> install=accept=>client.Install(release,n=>bytes=n,()=>{confirmations++;return Task.FromResult(accept);},token).GetAwaiter().GetResult();
            host.Status=429;
            Reject("rate",()=>install(true));
            host.Status=302;
            Reject("network",()=>install(true));
            host.Status=200;
            host.Feed=Metadata(raw,"11.0.0");
            Reject("changed",()=>install(true));
            host.Feed=metadata;
            string good=host.Redirect;
            foreach(string invalid in new[]{"http://release-assets.githubusercontent.com/a","https://objects.githubusercontent.com.evil.invalid/a",
                "https://a@objects.githubusercontent.com/a","https://objects.githubusercontent.com:9443/a","https://localhost/path"}) {
                host.Redirect=invalid;
                Reject("release",()=>install(true));
            }
            host.Redirect=good;
            foreach(byte[] bytesInvalid in new[]{new byte[raw.Length],new byte[raw.Length-1],new byte[raw.Length+1]}) {
                host.Package=bytesInvalid;
                Reject("integrity",()=>install(true));
            }
            host.Package=raw;
            Ensure(confirmations==0,"invalid installers reached confirmation");
            Reject("cancelled",()=>install(false));
            Ensure(confirmations==1 && bytes==raw.Length,"progress and cancellation");
            install(true); // the only executable launched here is our isolated fixture
            Ensure(confirmations==2,"missing final confirmation");
            Ensure(Directory.GetFileSystemEntries(Path.Combine(InstallLocations.UserData,"Updates")).Length==0,"download cleanup");
        }
        Console.WriteLine("PASS desktop updates: versions, origin, redirects, SHA-256, limits, progress, cancel, handoff, cleanup");
        return 0;
    }
}
