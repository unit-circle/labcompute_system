using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using Microsoft.Web.WebView2.Core;

namespace LabCompute.Desktop {
    internal sealed class DesktopFrontend : IDisposable {
        const string Filter = "*";
        const string SecurityHeaders =
            "X-LabCompute-Frontend: desktop\r\nX-Content-Type-Options: nosniff\r\n" +
            "Referrer-Policy: no-referrer\r\nCache-Control: no-store\r\n" +
            "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
            "img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; " +
            "form-action 'self'; frame-ancestors 'none'";

        readonly CoreWebView2 core;
        readonly Func<Uri> server;
        readonly Dictionary<string,ZipArchiveEntry> files = new Dictionary<string,ZipArchiveEntry>(StringComparer.Ordinal);
        readonly ZipArchive archive;
        bool disposed;

        internal static DesktopFrontend Attach(CoreWebView2 core, Func<Uri> server, string zipPath) {
            return new DesktopFrontend(core, server, zipPath);
        }

        DesktopFrontend(CoreWebView2 core, Func<Uri> server, string zipPath) {
            if (core == null || server == null) throw new ArgumentNullException(core == null ? "core" : "server");
            this.core = core;
            this.server = server;
            var stream = File.OpenRead(zipPath);
            try {
                archive = new ZipArchive(stream, ZipArchiveMode.Read);
                foreach (ZipArchiveEntry entry in archive.Entries) {
                    if (entry.Name.Length == 0) continue;
                    if (!SafePath(entry.FullName) || !FrontendPath(entry.FullName) || files.ContainsKey(entry.FullName))
                        throw new InvalidDataException("工作台界面包包含无效或重复的资源路径。");
                    files.Add(entry.FullName, entry);
                }
                if (!files.ContainsKey("live.html")) throw new InvalidDataException("工作台界面包缺少 live.html。");
                core.WebResourceRequested += OnRequest;
                try {
                    core.AddWebResourceRequestedFilter(Filter, CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
                } catch {
                    core.WebResourceRequested -= OnRequest;
                    throw;
                }
            } catch {
                if (archive != null) archive.Dispose();
                else stream.Dispose();
                throw;
            }
        }

        // Only these static URL namespaces belong to the desktop distribution.
        // File downloads, notebook connections and all API routes stay on the server.
        static bool FrontendPath(string path) {
            if (path.StartsWith("ide-assets/", StringComparison.Ordinal) ||
                path.StartsWith("package-icons/", StringComparison.Ordinal)) return true;
            if (path.IndexOf('/') >= 0) return false;
            return path == "live.html" || path == "favicon.ico" || path.EndsWith(".js", StringComparison.Ordinal) ||
                   path.EndsWith(".css", StringComparison.Ordinal);
        }
        static bool SafePath(string path) {
            if (path.Length == 0 || path.IndexOfAny(new[] { '\\', ':', '%', '?', '#' }) >= 0) return false;
            foreach (char ch in path) if (char.IsControl(ch)) return false;
            foreach (string part in path.Split('/')) if (part.Length == 0 || part == "." || part == "..") return false;
            return true;
        }

        static string ContentType(string path) {
            switch (Path.GetExtension(path).ToLowerInvariant()) {
            case ".html": return "text/html; charset=utf-8";
            case ".js": case ".mjs": return "text/javascript; charset=utf-8";
            case ".css": return "text/css; charset=utf-8";
            case ".json": case ".map": return "application/json";
            case ".svg": return "image/svg+xml";
            case ".png": return "image/png";
            case ".webp": return "image/webp";
            case ".jpg": case ".jpeg": return "image/jpeg";
            case ".ico": return "image/x-icon";
            case ".ttf": return "font/ttf";
            case ".woff": return "font/woff";
            case ".woff2": return "font/woff2";
            case ".wasm": return "application/wasm";
            case ".txt": case ".md": return "text/plain; charset=utf-8";
            default: return "application/octet-stream";
            }
        }
        void OnRequest(object sender, CoreWebView2WebResourceRequestedEventArgs e) {
            string method = e.Request.Method;
            if (disposed || (method != "GET" && method != "HEAD")) return;
            Uri endpoint = server(), uri;
            if (endpoint == null || !Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out uri) ||
                uri.UserInfo.Length != 0 || uri.Scheme != endpoint.Scheme || uri.Port != endpoint.Port ||
                !String.Equals(uri.IdnHost, endpoint.IdnHost, StringComparison.OrdinalIgnoreCase)) return;
            string escaped = uri.AbsolutePath.Substring(1);
            string path = escaped.Length == 0 ? "live.html" : Uri.UnescapeDataString(escaped);
            if (!FrontendPath(path)) return;
            ZipArchiveEntry entry;
            if (!SafePath(path) || escaped.IndexOf("%2f", StringComparison.OrdinalIgnoreCase) >= 0 ||
                !files.TryGetValue(path, out entry)) {
                e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", SecurityHeaders);
                return;
            }
            MemoryStream body = null;
            try {
                if (method == "GET") {
                    // WebView reads response streams asynchronously after this handler returns.
                    // Give each request a seekable stream independent of the archive's lifetime.
                    body = new MemoryStream();
                    using (var source = entry.Open()) source.CopyTo(body);
                    body.Position = 0;
                }
                string headers = SecurityHeaders + "\r\nContent-Type: " + ContentType(path) +
                    "\r\nContent-Length: " + entry.Length.ToString(CultureInfo.InvariantCulture);
                e.Response = core.Environment.CreateWebResourceResponse(body, 200, "OK", headers);
            } catch (Exception ex) {
                if (body != null) body.Dispose();
                if (!(ex is IOException) && !(ex is InvalidDataException)) throw;
                e.Response = core.Environment.CreateWebResourceResponse(null, 503, "Service Unavailable", SecurityHeaders);
            }
        }
        public void Dispose() {
            if (disposed) return;
            disposed = true;
            try {
                core.WebResourceRequested -= OnRequest;
                core.RemoveWebResourceRequestedFilter(Filter, CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            } finally {
                archive.Dispose();
            }
        }
    }
}
