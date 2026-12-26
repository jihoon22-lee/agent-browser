using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;
namespace AgentBrowser.Installer {
    internal static class NativeCoreTests {
        static void Assert(bool value,string message) { if(!value) throw new Exception(message); }
        static void TestRequireIdleRuntimes(string root) {
            // Serve one-shot HTTP responses on loopback and verify both v2 (/api/session/active) and v1 (/session/status).
            Func<string, string, string, Action<InstallState>, bool> probe = (expectedPath, body, apiVersion, check) => {
                var listener = new TcpListener(IPAddress.Loopback, 0);
                listener.Start();
                int port = ((IPEndPoint)listener.LocalEndpoint).Port;
                string seenPath = null;
                var server = Task.Run(() => {
                    using(var client = listener.AcceptTcpClient())
                    using(var stream = client.GetStream()) {
                        var buf = new byte[4096];
                        int n = stream.Read(buf, 0, buf.Length);
                        var firstLine = Encoding.ASCII.GetString(buf, 0, n).Split('\n')[0];
                        var parts = firstLine.Split(' ');
                        seenPath = parts.Length > 1 ? parts[1] : "";
                        var payload = Encoding.UTF8.GetBytes(body);
                        var header = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + payload.Length + "\r\nConnection: close\r\n\r\n");
                        stream.Write(header, 0, header.Length);
                        stream.Write(payload, 0, payload.Length);
                    }
                    listener.Stop();
                });
                string dataDir = Path.Combine(root, "idle-data-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dataDir);
                var runtimeJson = new Dictionary<string, object> {
                    { "version", 1 },
                    { "profiles", new Dictionary<string, object> {
                        { "p1", new Dictionary<string, object> { { "id", "p1" }, { "kind", "windows" }, { "directory", root } } }
                    } },
                    { "runtimes", new Dictionary<string, object> {
                        { "p1", new Dictionary<string, object> {
                            { "profileId", "p1" },
                            { "baseUrl", "http://127.0.0.1:" + port },
                            { "username", "opencode" },
                            { "password", "synthetic-test-pw" },
                            { "apiVersion", apiVersion }
                        } }
                    } }
                };
                File.WriteAllText(Path.Combine(dataDir, "runtime.json"), NativeIO.Json.Serialize(runtimeJson), NativeIO.Utf8);
                var state = new InstallState { DataDir = dataDir };
                bool threw = false;
                try { check(state); } catch(IOException) { threw = true; }
                server.Wait(5000);
                Assert(seenPath == expectedPath, "expected " + expectedPath + " for " + apiVersion + ", got " + seenPath);
                return !threw;
            };
            Assert(probe("/api/session/active", "{\"data\":{}}", "v2", BridgeControl.RequireIdleRuntimes), "v2 idle empty map should pass");
            Assert(probe("/api/session/active", "{\"data\":{\"s1\":{\"type\":\"idle\"}}}", "v2", BridgeControl.RequireIdleRuntimes), "v2 idle session should pass");
            Assert(!probe("/api/session/active", "{\"data\":{\"s1\":{\"type\":\"busy\"}}}", "v2", BridgeControl.RequireIdleRuntimes), "v2 busy session must block update");
            Assert(probe("/session/status", "{\"s1\":{\"type\":\"idle\"}}", "v1", BridgeControl.RequireIdleRuntimes), "v1 idle session should pass");
            Assert(!probe("/session/status", "{\"s1\":{\"type\":\"busy\"}}", "v1", BridgeControl.RequireIdleRuntimes), "v1 busy session must block update");
            Console.WriteLine("PASS RequireIdleRuntimes handles both OpenCode v1 (/session/status) and v2 (/api/session/active)");
        }
        public static int Main(string[] args) {
            string root=Path.Combine(Path.GetTempPath(),"AgentBrowser-native-test-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            try {
                var shim=Path.Combine(root,"한글 & space.cmd");
                File.WriteAllText(shim,"@echo off\r\nif not \"%~1\"==\"--version\" exit /b 8\r\necho opencode v2.6.7\r\n",NativeIO.Utf8);
                Assert(Discovery.Version(new OpenCodeCandidate{Kind="windows",Executable=shim})=="2.6.7","cmd version probe failed");
                var shimV1=Path.Combine(root,"opencode-v1.cmd");
                File.WriteAllText(shimV1,"@echo off\r\nif not \"%~1\"==\"--version\" exit /b 8\r\necho 1.18.29\r\n",NativeIO.Utf8);
                bool rejectedV1=false;
                try { Discovery.Version(new OpenCodeCandidate{Kind="windows",Executable=shimV1}); }
                catch(IOException ex) { rejectedV1=ex.Message.Contains("v2.2"); }
                Assert(rejectedV1,"OpenCode v1 must be rejected with v2.2+ upgrade guidance");
                var shimV3=Path.Combine(root,"opencode-v3.cmd");
                File.WriteAllText(shimV3,"@echo off\r\nif not \"%~1\"==\"--version\" exit /b 8\r\necho opencode v3.0.0\r\n",NativeIO.Utf8);
                Assert(Discovery.Version(new OpenCodeCandidate{Kind="windows",Executable=shimV3})=="3.0.0","cmd v3 version probe failed");
                var shimPi=Path.Combine(root,"pi.cmd");
                File.WriteAllText(shimPi,"@echo off\r\necho 1.8.0\r\n",NativeIO.Utf8);
                Assert(Discovery.Version(new OpenCodeCandidate{Harness="pi",Kind="windows",Executable=shimPi})=="1.8.0","Pi 1.8.0 baseline probe failed");
                var shimOmp=Path.Combine(root,"omp.cmd");
                File.WriteAllText(shimOmp,"@echo off\r\necho omp/20.1.0\r\n",NativeIO.Utf8);
                Assert(Discovery.Version(new OpenCodeCandidate{Harness="omp",Kind="windows",Executable=shimOmp})=="20.1.0","OMP 20.x continuous version probe failed");
                var shimV2=Path.Combine(root,"opencode-v2.cmd");
                File.WriteAllText(shimV2,"@echo off\r\nif not \"%~1\"==\"--version\" exit /b 8\r\necho opencode v2.4.5\r\n",NativeIO.Utf8);
                Assert(Discovery.Version(new OpenCodeCandidate{Kind="windows",Executable=shimV2})=="2.4.5","cmd v2 version probe failed");
                var v2Edit=Jsonc.Edit("{\"mcp\":{\"servers\":{\"other\":{\"type\":\"local\",\"command\":[\"x\"]}}}}",new {type="local",command=new[]{"b","mcp"},disabled=false});
                Assert(v2Edit.Text.Contains("\"servers\"")&&v2Edit.Text.Contains("\"browser\"")&&v2Edit.Text.Contains("\"other\""),"C# v2 Jsonc merge failed");
                var v2Remove=Jsonc.Edit(v2Edit.Text,null,v2Edit.EntryHash,true,false);
                Assert(!v2Remove.Text.Contains("\"browser\"")&&v2Remove.Text.Contains("\"other\""),"C# v2 Jsonc removal failed");
                var oldEdit=Jsonc.Edit("{}",new {type="local",command=new[]{"legacy","mcp"},enabled=true});
                var migrated=Jsonc.Edit(oldEdit.Text,new {type="local",command=new[]{"current","mcp"},disabled=false,codemode=false},oldEdit.EntryHash,v2:true);
                Assert(Jsonc.UsesV2Schema(migrated.Text)&&!migrated.Text.Contains("legacy"),"C# migration retained the legacy entry");
                string mixed=oldEdit.Text.Replace("\"browser\":","\"servers\":{\"browser\":{}},\"browser\":");
                bool conflicted=false;
                try { Jsonc.Edit(mixed,new {type="local",command=new[]{"current","mcp"}},oldEdit.EntryHash,v2:true); }
                catch(McpConflictException) { conflicted=true; }
                Assert(conflicted,"C# migration accepted simultaneous browser entries");
                Console.WriteLine("PASS native cmd v1/v2 probe and Jsonc v2 merge/remove");
                // In Code Mode, OpenCode v2 describes a server named `browser` as its own desktop-app browser.
                var entry=typeof(InstallerEngine).GetMethod("Entry",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Static);
                var fixture=new InstallState{CurrentExe=Path.Combine(root,"browser-bridge.exe"),DataDir=Path.Combine(root,"data"),Port=4317};
                string v2Entry=NativeIO.Json.Serialize(entry.Invoke(null,new object[]{fixture,new McpRecord{Kind="windows",Schema="v2"}}));
                Assert(v2Entry.Contains("\"codemode\":false")&&v2Entry.Contains("\"disabled\":false"),"a v2 registration must offer the browser tools natively: "+v2Entry);
                string v1Entry=NativeIO.Json.Serialize(entry.Invoke(null,new object[]{fixture,new McpRecord{Kind="windows"}}));
                Assert(!v1Entry.Contains("codemode")&&v1Entry.Contains("\"enabled\":true"),"a v1 registration has no Code Mode option: "+v1Entry);
                Console.WriteLine("PASS v2 registration turns Code Mode off");
                TestRequireIdleRuntimes(root);
                var found=Discovery.Find();
                Console.WriteLine("DISCOVERY "+NativeIO.Json.Serialize(new {
                    Installs=found.Installs.Count, Distributions=found.Distributions.Count,
                    Candidates=found.OpenCode.Count, Notices=found.Notices.Count
                }));
                if (args.Length > 0) {
                    Assert(args.Length==1 || args.Length==2 || args.Length==4,
                        "Usage: distribution [opencode-version [pi-version omp-version]]");
                    string[] names={"opencode","pi","omp"};
                    for (int i=0; i<Math.Max(args.Length-1,1); i++) {
                        string name=names[i], expected=args.Length==1?"2.6.7":args[i+1];
                        var results=i==0?found:Discovery.Find(name);
                        var selected=results.OpenCode.FirstOrDefault(c=>c.Kind=="wsl" && c.Distribution==args[0] && c.Harness==name);
                        Assert(selected!=null && selected.Version==null && selected.Error==null,
                            "Expected an unprobed WSL "+name+" candidate");
                        Assert(Discovery.Version(selected)==expected,
                            "Explicit selected-candidate version probe failed for "+name);
                        Console.WriteLine("PASS selected WSL "+name+" "+expected);
                    }
                }
                Console.WriteLine("PASS native discovery smoke test");
                return 0;
            } catch(Exception error) { Console.Error.WriteLine(error);return 1; }
            finally { if(Directory.Exists(root)) Directory.Delete(root, true); }
        }
    }
}
