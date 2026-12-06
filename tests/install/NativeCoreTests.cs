using System;
using System.IO;
using System.Linq;
namespace AgentBrowser.Installer {
    internal static class NativeCoreTests {
        static void Assert(bool value,string message) { if(!value) throw new Exception(message); }
        public static int Main(string[] args) {
            string root=Path.Combine(Path.GetTempPath(),"AgentBrowser-native-test-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            try {
                var shim=Path.Combine(root,"한글 & space.cmd");
                File.WriteAllText(shim,"@echo off\r\nif not \"%~1\"==\"--version\" exit /b 8\r\necho 1.18.29\r\n",NativeIO.Utf8);
                Assert(Discovery.Version(new OpenCodeCandidate{Kind="windows",Executable=shim})=="1.18.29","cmd version probe failed");
                var shimV2=Path.Combine(root,"opencode-v2.cmd");
                File.WriteAllText(shimV2,"@echo off\r\nif not \"%~1\"==\"--version\" exit /b 8\r\necho opencode v2.4.5\r\n",NativeIO.Utf8);
                Assert(Discovery.Version(new OpenCodeCandidate{Kind="windows",Executable=shimV2})=="2.4.5","cmd v2 version probe failed");
                var v2Edit=Jsonc.Edit("{\"mcp\":{\"servers\":{\"other\":{\"type\":\"local\",\"command\":[\"x\"]}}}}",new {type="local",command=new[]{"b","mcp"},disabled=false});
                Assert(v2Edit.Text.Contains("\"servers\"")&&v2Edit.Text.Contains("\"browser\"")&&v2Edit.Text.Contains("\"other\""),"C# v2 Jsonc merge failed");
                var v2Remove=Jsonc.Edit(v2Edit.Text,null,v2Edit.EntryHash,true,false);
                Assert(!v2Remove.Text.Contains("\"browser\"")&&v2Remove.Text.Contains("\"other\""),"C# v2 Jsonc removal failed");
                Console.WriteLine("PASS native cmd v1/v2 probe and Jsonc v2 merge/remove");
                var found=Discovery.Find();
                Console.WriteLine("DISCOVERY "+NativeIO.Json.Serialize(new {Installs=found.Installs.Count,Distributions=found.Distributions,OpenCode=found.OpenCode.Select(c=>new {c.Kind,c.Distribution,c.User,c.Version,c.Error,SettingsCount=c.Settings.Count}).ToArray(),Notices=found.Notices}));
                if(args.Length>0) {var selected=found.OpenCode.FirstOrDefault(c=>c.Kind=="wsl"&&c.Distribution==args[0]);Assert(selected!=null&&selected.Version==null&&selected.Error==null,"expected unprobed WSL candidate not found");Assert(Discovery.Version(selected)=="1.18.29","explicit selected-candidate version probe failed");}
                Console.WriteLine("PASS native discovery smoke test");
                return 0;
            } catch(Exception error) { Console.Error.WriteLine(error);return 1; }
            finally { foreach(var file in Directory.GetFiles(root)) File.Delete(file); Directory.Delete(root); }
        }
    }
}
