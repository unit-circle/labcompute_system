using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace LabCompute.Desktop {
    sealed class UpdateFailure : Exception {
        public UpdateFailure(string code) : base(code) {}
    }

    // No release URLs, paths, command-line parameters or hashes come from the WebView.
    sealed class DesktopRelease {
        const string Repo = "unit-circle/labcompute_system";
        public const string Feed = "https://api.github.com/repos/" + Repo + "/releases/latest";
        public const string FileName = "LabCompute-Setup-x64.exe";
        const long MaxBytes = 256 * 1024 * 1024;
        public readonly Version Version;
        public readonly string Digest;
        public readonly string Url;
        public readonly long Size;

        DesktopRelease(Version version, string digest, string url, long size) {
            Version = version; Digest = digest; Url = url; Size = size;
        }
        public bool Available { get { return Version > new Version(AppVersion.Number); } }

        static object Field(object obj, string key) {
            var map = obj as Dictionary<string, object>;
            object value;
            return map != null && map.TryGetValue(key, out value) ? value : null;
        }
        public static DesktopRelease Parse(string json) {
            object release;
            try { release = new JavaScriptSerializer { RecursionLimit=16 }.DeserializeObject(json); }
            catch (ArgumentException) { throw new UpdateFailure("release"); }
            catch (InvalidOperationException) { throw new UpdateFailure("release"); }
            string tag = Field(release, "tag_name") as string;
            var assets = Field(release, "assets") as object[];
            Version version;
            if (!Object.Equals(Field(release, "draft"), false) || !Object.Equals(Field(release, "prerelease"), false) ||
                assets == null || tag == null || !Regex.IsMatch(tag, @"\Av[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}\z") ||
                !System.Version.TryParse(tag.Substring(1), out version) || "v" + version != tag)
                throw new UpdateFailure("release");

            string url = "https://github.com/" + Repo + "/releases/download/" + tag + "/" + FileName;
            DesktopRelease found = null;
            foreach (object asset in assets) {
                if (!Object.Equals(Field(asset, "name"), FileName)) continue;
                string digest = Field(asset, "digest") as string;
                object size = Field(asset, "size");
                if (found != null || !Object.Equals(Field(asset, "state"), "uploaded") ||
                    !Object.Equals(Field(asset, "browser_download_url"), url) || !(size is int) ||
                    (int)size <= 0 || (int)size > MaxBytes ||
                    digest == null || !Regex.IsMatch(digest, @"\Asha256:[0-9a-fA-F]{64}\z"))
                    throw new UpdateFailure("release");
                found = new DesktopRelease(version, digest.Substring(7).ToLowerInvariant(), url, (int)size);
            }
            if (found == null) throw new UpdateFailure("release");
            return found;
        }

        public void Verify(Stream input) {
            if (input.Length != Size) throw new UpdateFailure("integrity");
            input.Position = 0;
            using (var sha = SHA256.Create()) {
                var hash = BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
                if (hash != Digest) throw new UpdateFailure("integrity");
            }
        }
    }

    sealed class DesktopUpdate : IDisposable {
        readonly HttpClient client;
        public DesktopUpdate() : this(new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false }) {}
        internal DesktopUpdate(HttpMessageHandler handler) {
            client = new HttpClient(handler);
            client.DefaultRequestHeaders.UserAgent.ParseAdd("LabComputeDesktop/" + AppVersion.Number);
            client.DefaultRequestHeaders.CacheControl = new System.Net.Http.Headers.CacheControlHeaderValue { NoCache=true };
        }
        public void Dispose() { client.Dispose(); }

        static void CheckStatus(HttpResponseMessage response) {
            if (response.StatusCode == HttpStatusCode.Forbidden || (int)response.StatusCode == 429)
                throw new UpdateFailure("rate");
            if (response.StatusCode != HttpStatusCode.OK) throw new UpdateFailure("network");
        }
        // The release API itself may never redirect. Only the asset endpoint may redirect
        // to GitHub's HTTPS release storage, without API cookies or login credentials.
        static bool AssetHost(Uri target) {
            return target != null && target.IsAbsoluteUri && target.Scheme == "https" && target.IsDefaultPort &&
                target.UserInfo.Length == 0 && target.Fragment.Length == 0 &&
                (target.IdnHost == "release-assets.githubusercontent.com" || target.IdnHost == "objects.githubusercontent.com");
        }
        public async Task<DesktopRelease> Check(CancellationToken token) {
            using (var timeout=CancellationTokenSource.CreateLinkedTokenSource(token)) {
                timeout.CancelAfter(TimeSpan.FromSeconds(20));
                using (var response = await client.GetAsync(DesktopRelease.Feed, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false)) {
                    CheckStatus(response);
                    using (var bytes = new MemoryStream()) {
                        await Copy(response, bytes, 1024*1024, null, timeout.Token).ConfigureAwait(false);
                        return DesktopRelease.Parse(Encoding.UTF8.GetString(bytes.ToArray()));
                    }
                }
            }
        }
        static async Task Copy(HttpResponseMessage response, Stream output, long limit, Action<long> progress, CancellationToken token) {
            if (response.Content.Headers.ContentLength > limit) throw new UpdateFailure("integrity");
            using (var stream = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
            using (token.Register(response.Dispose)) {
                var buf = new byte[65536];
                int n;
                while ((n = await stream.ReadAsync(buf, 0, buf.Length, token).ConfigureAwait(false)) > 0) {
                    if (output.Position + n > limit) throw new UpdateFailure("integrity");
                    await output.WriteAsync(buf, 0, n, token).ConfigureAwait(false);
                    if (progress != null) progress(output.Position);
                }
                token.ThrowIfCancellationRequested();
            }
        }
        internal async Task Download(DesktopRelease release, Stream output, Action<long> progress, CancellationToken token) {
            var url = new Uri(release.Url);
            for (int redirects = 0; redirects <= 3; ++redirects) {
                using (var response=await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false)) {
                    int code=(int)response.StatusCode;
                    if (code==301 || code==302 || code==303 || code==307 || code==308) {
                        url=response.Headers.Location;
                        if (!AssetHost(url)) throw new UpdateFailure("release");
                        continue;
                    }
                    CheckStatus(response);
                    await Copy(response, output, release.Size, progress, token).ConfigureAwait(false);
                    if (output.Position != release.Size) throw new UpdateFailure("integrity");
                    return;
                }
            }
            throw new UpdateFailure("release");
        }

        public async Task Install(DesktopRelease expected, Action<long> progress, Func<Task<bool>> confirm, CancellationToken token) {
            if (expected == null || !expected.Available) throw new UpdateFailure("changed");
            var current = await Check(token);
            if (current.Version != expected.Version || current.Digest != expected.Digest || current.Size != expected.Size)
                throw new UpdateFailure("changed");
            string parent = Path.Combine(InstallLocations.UserData, "Updates", Guid.NewGuid().ToString("N"));
            string setup = Path.Combine(parent, DesktopRelease.FileName);
            Directory.CreateDirectory(parent);
            try {
                using (var timeout=CancellationTokenSource.CreateLinkedTokenSource(token))
                using (var file = new FileStream(setup, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, true)) {
                    timeout.CancelAfter(TimeSpan.FromMinutes(5));
                    await Download(current, file, progress, timeout.Token);
                }
                // Retain a read lock from verification through installer exit.
                using (var file=File.Open(setup,FileMode.Open,FileAccess.Read,FileShare.Read)) {
                    await Task.Run(() => current.Verify(file), token);
                    var info=FileVersionInfo.GetVersionInfo(setup);
                    if (info.ProductName != "LabCompute" || info.ProductVersion != current.Version.ToString())
                        throw new UpdateFailure("integrity");
                    token.ThrowIfCancellationRequested();
                    if (!await confirm()) throw new UpdateFailure("cancelled");
                    token.ThrowIfCancellationRequested();
                    using (var self=Process.GetCurrentProcess()) {
                        var args="--update-from " + self.Id.ToString(CultureInfo.InvariantCulture);
                        using (var process=Process.Start(new ProcessStartInfo(setup,args) {
                            UseShellExecute=false, WorkingDirectory=parent
                        })) {
                            if (process==null) throw new UpdateFailure("local");
                            await Task.Run(() => process.WaitForExit());
                            if (process.ExitCode!=0) throw new UpdateFailure("local");
                        }
                    }
                }
            } finally {
                try { File.Delete(setup); Directory.Delete(parent); }
                catch (IOException) {} catch (UnauthorizedAccessException) {}
            }
        }
    }
}
