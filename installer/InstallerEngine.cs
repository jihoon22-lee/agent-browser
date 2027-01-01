using System.Runtime.InteropServices;
using System.Text;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

namespace AgentBrowser.Installer {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    internal class ShellLink {}
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int count, IntPtr data, uint flags);
        void GetIDList(out IntPtr idList);
        void SetIDList(IntPtr idList);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int count);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int count);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder value, int count);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string value);
        void GetHotkey(out short value);
        void SetHotkey(short value);
        void GetShowCmd(out int value);
        void SetShowCmd(int value);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int count, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr window, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }


    public sealed class OwnedFile { public string Path {get;set;} public string Sha256 {get;set;} }
    public sealed class PackageManifest { public string Product {get;set;} public string Platform {get;set;} public string Version {get;set;} public OwnedFile[] Files {get;set;} }
    public sealed class StartupRecord { public string Path {get;set;} public string Sha256 {get;set;} }
    public sealed class McpRecord {
        public string Path {get;set;} public string Kind {get;set;} public string Distribution {get;set;} public string User {get;set;}
        public string EntryHash {get;set;} public bool CreatedMcp {get;set;} public bool CreatedFile {get;set;} public string[] Backups {get;set;}
        public string Schema {get;set;}
    }
    public sealed class InstallState {
        public string Product {get;set;} public int SchemaVersion {get;set;} public string InstallId {get;set;} public string InstallDir {get;set;}
        public string DataDir {get;set;} public string Version {get;set;} public string CurrentExe {get;set;} public int Port {get;set;}
        public string InstalledAt {get;set;} public string UpdatedAt {get;set;} public StartupRecord Startup {get;set;}
        public McpRecord Mcp {get;set;} public McpRecord[] Mcps {get;set;} public OwnedFile[] OwnedFiles {get;set;} public string SetupExe {get;set;}
    }
    internal sealed class SetupOptions {
        public string Operation="install",PackageDir,InstallDir,StartupDir;
        public int Port=4317;public bool Start=true,Startup=true;
        public readonly List<McpRecord> Registrations=new List<McpRecord>();
    }
    internal sealed class Change { public string Path,Expected,User;public byte[] Bytes; }
    /// A file the user changed. Apply renames it to a kept copy before the installer writes or removes that path.
    internal sealed class KeepItem { public string Path,Sha256,Directory; }
    internal sealed class KeptCopy { public string Path,KeptPath; }
    internal sealed class SkippedItem { public string Item,Reason; }
    /// The result of checking an installation's owned files. Only damage the installer cannot work around throws.
    internal sealed class OwnedCheck { public readonly List<OwnedFile> Modified=new List<OwnedFile>();public bool StartupModified; }
    /// Raised by Jsonc.Edit when the browser entry is not the one this installation wrote.
    internal sealed class McpConflictException : InvalidOperationException {
        public readonly bool Removed;
        public McpConflictException(bool removed,string message):base(message){Removed=removed;}
    }
    internal sealed class InstallPlan {
        public SetupOptions Options;public InstallState Old,Next;public string StateHash,OldStartupHash,NextStartupHash;
        public readonly List<Change> Changes=new List<Change>();
        /// Owned files the new package no longer ships; removed during Apply when unchanged and unused.
        public readonly List<OwnedFile> Prune=new List<OwnedFile>();
        /// Files the user modified: renamed beside the original (or into the installation folder for the
        /// Startup shortcut) during Apply. Never overwritten or deleted.
        public readonly List<KeepItem> Keep=new List<KeepItem>();
        /// A modified Startup shortcut that update leaves exactly as it is.
        public bool LeaveStartup;
        public readonly List<SkippedItem> Skipped=new List<SkippedItem>();
        /// Filled by Apply: where each kept file went. Reset at the start of every Apply.
        public readonly List<KeptCopy> Kept=new List<KeptCopy>();
        public readonly List<string> Summary=new List<string>();
        public string Preview {get{return String.Join(Environment.NewLine,Summary);}}
    }
    internal static class InstallerEngine {
        public const string Product="agent-browser.user-install.v1",StateName=".agent-browser-install.json";
        public static string HashOrMissing(string path) {return File.Exists(path)?NativeIO.FileHash(path):"missing";}
        public static bool Same(string a,string b) {return String.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
        public static string Full(string path) {return Path.GetFullPath(path).TrimEnd('\\','/');}
        /// A process image as a plain path, or null when it cannot be read as one. Windows reports some
        /// images with the \\?\ prefix (a console host, for one); .NET Framework's path handling rejects
        /// that, and it never equals the plain path of the same file.
        public static string ProcessImage(string path) {
            if(String.IsNullOrEmpty(path)) return null;
            if(path.StartsWith(@"\\?\UNC\",StringComparison.OrdinalIgnoreCase)) path=@"\\"+path.Substring(8);
            else if(path.StartsWith(@"\\?\",StringComparison.Ordinal)) path=path.Substring(4);
            try {return Full(path);} catch(ArgumentException) {return null;} catch(NotSupportedException) {return null;} catch(PathTooLongException) {return null;}
        }
        public static string Root(string path) {
            if(String.IsNullOrWhiteSpace(path)||!Path.IsPathRooted(path)) throw new IOException("Choose an absolute dedicated installation folder.");
            string full=Full(path);if(full==Path.GetPathRoot(full).TrimEnd('\\')) throw new IOException("A drive root cannot be an installation folder.");
            foreach(var item in new [] {Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),Environment.GetFolderPath(Environment.SpecialFolder.Windows)}) if(Same(full,Full(item))) throw new IOException("Choose a dedicated subfolder.");
            if(full.StartsWith(@"\\",StringComparison.Ordinal)) throw new IOException("Bridge installation must be on a Windows local disk. WSL settings can use a WSL path.");
            RequireLocalInstallDrive(new DriveInfo(Path.GetPathRoot(full)).DriveType);NativeIO.PlainPath(full);return full;
        }
        public static T Read<T>(string path) {NativeIO.PlainPath(path);return NativeIO.Json.Deserialize<T>(File.ReadAllText(path,NativeIO.Utf8));}
        public static InstallState State(string root) {
            string path=Path.Combine(root,StateName);if(!File.Exists(path)) return null;
            var s=Read<InstallState>(path);
            if(s==null||s.Product!=Product||!Same(Full(s.InstallDir),Full(root))||!Same(Full(s.DataDir),Full(Path.Combine(root,"data")))||!Regex.IsMatch(s.InstallId??"","^[a-fA-F0-9]{32}$")||s.OwnedFiles==null) throw new IOException("Installation ownership marker is invalid.");
            return s;
        }
        /// Counts full ownership verifications (every owned file is read and hashed); tests watch it.
        internal static int OwnedVerifications;
        /// Reads and hashes every owned file. A file the user modified is reported, not refused: update and
        /// uninstall keep it under another name, start and diagnose only report it. An invalid record, an
        /// unsafe path or a folder where an owned file belongs still stops everything.
        public static OwnedCheck Owned(InstallState state) {
            var result=new OwnedCheck();
            if(state==null) return result;Interlocked.Increment(ref OwnedVerifications);var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var f in state.OwnedFiles) {
                if(!seen.Add(f.Path)||!Regex.IsMatch(f.Sha256??"","^[a-fA-F0-9]{64}$")) throw new IOException("Invalid installed file ownership record.");
                string path=NativeIO.SafePath(state.InstallDir,f.Path);
                if(Directory.Exists(path)) throw new IOException("A directory blocks an installed file: "+path);
                if(File.Exists(path)&&!Same(NativeIO.FileHash(path),f.Sha256)) result.Modified.Add(f);
            }
            if(state.Startup!=null) {
                NativeIO.PlainPath(state.Startup.Path);
                if(Directory.Exists(state.Startup.Path)) throw new IOException("A directory blocks the Startup shortcut: "+state.Startup.Path);
                result.StartupModified=File.Exists(state.Startup.Path)&&!Same(NativeIO.FileHash(state.Startup.Path),state.Startup.Sha256);
            }
            return result;
        }
        /// Kept copies are named <name>.user-modified-<UTC yyyyMMdd-HHmmss>[-N]<ext>. A package may not ship
        /// such a name, so a kept copy never collides with a package file.
        public const string KeptTag=".user-modified-";
        static readonly Regex KeptPattern=new Regex(@"\.user-modified-\d{8}-\d{6}(?:-\d+)?(?:\.|$)",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
        public static bool IsKeptName(string path) {return KeptPattern.IsMatch(Path.GetFileName(path.Replace('/','\\')));}
        public static string KeptName(string path,string directory,DateTime utc,int n) {
            string name=Path.GetFileName(path),ext=Path.GetExtension(name),stem=name.Substring(0,name.Length-ext.Length);
            return Path.Combine(directory,stem+KeptTag+utc.ToString("yyyyMMdd-HHmmss",System.Globalization.CultureInfo.InvariantCulture)+(n>0?"-"+n:"")+ext);
        }
        /// The report at the end of update and uninstall: kept copies and skipped items, one per line.
        internal static string Report(InstallPlan p,string root) {
            if(p.Kept.Count==0&&p.Skipped.Count==0) return "";
            Func<string,string> show=path=>{string full=Full(path);return full.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)?full.Substring(root.Length+1):full;};
            var lines=new List<string>();
            if(p.Kept.Count>0) {
                lines.Add("직접 수정한 파일은 이름을 바꿔 보관했습니다:");
                foreach(var k in p.Kept) lines.Add("  "+show(k.Path)+" → "+show(k.KeptPath));
            }
            if(p.Skipped.Count>0) {
                lines.Add("건너뛴 항목:");
                foreach(var s in p.Skipped) lines.Add("  "+show(s.Item)+": "+s.Reason);
            }
            if(p.Next==null&&p.Kept.Count>0) lines.Add("보관한 파일이 있어 설치 폴더를 남겼습니다: "+root);
            return "\r\n\r\n"+String.Join("\r\n",lines);
        }
        internal static void RequireLocalInstallDrive(DriveType type) {if(type!=DriveType.Fixed&&type!=DriveType.Removable&&type!=DriveType.Ram)throw new IOException("Bridge installation requires a writable Windows local disk; mapped network drives are not supported.");}
        internal static byte[] CapturePackageFile(string root,OwnedFile file) {var bytes=File.ReadAllBytes(NativeIO.SafePath(root,file.Path));if(!Same(NativeIO.Hash(bytes),file.Sha256))throw new IOException("Package changed while preparing: "+file.Path);return bytes;}
        static PackageManifest Package(string root) {
            NativeIO.PlainPath(root);var m=Read<PackageManifest>(Path.Combine(root,"package-manifest.json"));
            if(m.Product!="agent-browser"||m.Platform!="windows-x64"||!Regex.IsMatch(m.Version??"",@"^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$")||m.Files==null) throw new IOException("Invalid Windows package manifest.");
            var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var f in m.Files) {
                if(!seen.Add(f.Path)||!Regex.IsMatch(f.Sha256??"","^[a-fA-F0-9]{64}$")) throw new IOException("Invalid package file entry.");
                string relative=f.Path.Replace('\\','/');
                if(relative.StartsWith("data/",StringComparison.OrdinalIgnoreCase)||relative.StartsWith(".",StringComparison.Ordinal)||Same(relative,StateName)||relative.StartsWith("app/",StringComparison.OrdinalIgnoreCase)||IsKeptName(relative)) throw new IOException("Reserved install path in package.");
                string path=NativeIO.SafePath(root,f.Path);if(!File.Exists(path)||!Same(NativeIO.FileHash(path),f.Sha256)) throw new IOException("Package checksum mismatch: "+f.Path);
            }
            foreach(var required in new [] {"browser-bridge.exe","extension/manifest.json","AgentBrowser-Setup.exe","README-install.md","LICENSE"}) if(!seen.Contains(required)) throw new IOException("Extract the complete GUI package; missing "+required+".");
            var bytes=File.ReadAllBytes(Path.Combine(root,"browser-bridge.exe"));int offset=bytes.Length>=64?BitConverter.ToInt32(bytes,60):-1;
            if(bytes.Length<128||bytes[0]!=77||bytes[1]!=90||offset<0||offset>bytes.Length-6||BitConverter.ToUInt32(bytes,offset)!=17744||BitConverter.ToUInt16(bytes,offset+4)!=34404) throw new IOException("Bridge is not a Windows x64 executable.");
            var extension=NativeIO.Json.Deserialize<Dictionary<string,object>>(NativeIO.Utf8.GetString(CapturePackageFile(root,m.Files.Single(f=>Same(f.Path.Replace('\\','/'),"extension/manifest.json")))));
            object mv,key,version;
            if(!extension.TryGetValue("manifest_version",out mv)||!(mv is int)||(int)mv!=3||!extension.TryGetValue("key",out key)||String.IsNullOrEmpty(key as string))throw new IOException("A keyed Manifest V3 extension is required.");
            if(!extension.TryGetValue("version",out version)||!String.Equals(version as string,m.Version,StringComparison.Ordinal))throw new IOException("Extension version does not match the package version.");
            return m;
        }
        static void Add(InstallPlan p,string path,byte[] bytes,string user=null,bool trackMissing=false) {
            if(p.Changes.Any(c=>Same(c.Path,path))) throw new IOException("Two planned changes target the same file: "+path);
            NativeIO.PlainPath(path);if(Directory.Exists(path)) throw new IOException("A directory blocks a file: "+path);
            var expected=HashOrMissing(path);if(bytes!=null&&NativeIO.Hash(bytes)==expected) return;
            if(bytes==null&&expected=="missing"&&!trackMissing) return;
            p.Changes.Add(new Change{Path=path,Expected=expected,Bytes=bytes,User=user});
        }
        static List<McpRecord> Registrations(InstallState state) {
            var list=new List<McpRecord>();if(state==null) return list;
            if(state.Mcps!=null) list.AddRange(state.Mcps);if(state.Mcp!=null&&!list.Any(x=>Same(x.Path,state.Mcp.Path))) list.Add(state.Mcp);return list;
        }
        static string BackupSettings(InstallPlan plan,string data,string source,byte[] bytes) {
            string backup=Path.Combine(data,"settings-backups",Guid.NewGuid().ToString("N")+".bak");
            Add(plan,backup,bytes);
            Add(plan,backup+".json",NativeIO.Utf8.GetBytes(NativeIO.Json.Serialize(new {Path=source,Sha256=NativeIO.Hash(bytes)})));
            return backup;
        }
        static object Entry(InstallState state,McpRecord registration) {
            string exe=state.CurrentExe;
            var environment=new Dictionary<string,string>{{"AGENT_BROWSER_HOME",state.DataDir},{"AGENT_BROWSER_PORT",state.Port.ToString()}};
            if(registration.Kind=="wsl") {
                if(String.IsNullOrWhiteSpace(registration.Distribution)) throw new IOException("Select a WSL distribution.");
                exe=NativeIO.RunChecked(NativeIO.WslExe,new [] {"--distribution",registration.Distribution,"--exec","wslpath","-u",exe});
                if(!exe.StartsWith("/")) throw new IOException("WSL executable path conversion failed.");
                environment.Add("WSLENV","AGENT_BROWSER_HOME/w:AGENT_BROWSER_PORT/w");
            } else if(registration.Kind!="windows") throw new IOException("Select Windows or WSL.");
            // Native tools, not Code Mode: there OpenCode v2 describes a server named `browser` as its own desktop-app browser.
            if(registration.Schema=="v2") return new Dictionary<string,object>{{"type","local"},{"command",new [] {exe,"mcp"}},{"disabled",false},{"codemode",false},{"environment",environment}};
            return new Dictionary<string,object>{{"type","local"},{"command",new [] {exe,"mcp"}},{"enabled",true},{"environment",environment}};
        }
        static void Keep(InstallPlan p,string path,string directory) {p.Keep.Add(new KeepItem{Path=path,Sha256=NativeIO.FileHash(path),Directory=directory});}
        const string McpModified="직접 수정한 browser MCP 항목이라 그대로 두었습니다.",McpRemoved="등록했던 browser MCP 항목이 삭제되어 다시 만들지 않았습니다. 다시 등록하려면 고급 설정에서 이 파일을 추가하세요.",StartupModified="직접 수정한 자동 실행 바로 가기라 그대로 두었습니다.";
        public static InstallPlan Prepare(SetupOptions options) {
            string root=Root(options.InstallDir);options.InstallDir=root;
            var p=new InstallPlan{Options=options,Old=State(root),StateHash=HashOrMissing(Path.Combine(root,StateName))};var check=Owned(p.Old);
            if(p.Old!=null&&p.Old.Startup!=null)p.OldStartupHash=HashOrMissing(p.Old.Startup.Path);
            var modified=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var f in check.Modified) modified.Add(NativeIO.SafePath(root,f.Path));
            bool uninstall=options.Operation=="uninstall";
            if((options.Operation=="update"||uninstall)&&p.Old==null) throw new IOException("No owned installation was found in the selected folder.");
            if(uninstall) {
                p.Summary.Add("제거 대상: "+root+"\r\n버전: "+p.Old.Version+"\r\n페어링·프로필·사용자 데이터는 보존합니다.");
                foreach(var record in Registrations(p.Old)) {
                    if(!File.Exists(record.Path)) {if(NativeIO.MapWsl(record.Path)==null) Add(p,record.Path,null,record.User,true);continue;}
                    byte[] original=File.ReadAllBytes(record.Path);JsonEdit edit;
                    try {edit=Jsonc.Edit(NativeIO.Utf8.GetString(original),null,record.EntryHash,true,record.CreatedMcp,v2:record.Schema=="v2");}
                    catch(McpConflictException) {p.Skipped.Add(new SkippedItem{Item=record.Path,Reason=McpModified});p.Summary.Add("건너뜀: "+record.Path+" (직접 수정한 browser MCP 항목)");continue;}
                    // Comments are user content too: only remove a whitespace-only empty object.
                    if(edit.Changed) {
                        BackupSettings(p,p.Old.DataDir,record.Path,original);
                        Add(p,record.Path,record.CreatedFile&&Regex.IsMatch(edit.Text.TrimStart('\uFEFF'),@"^\s*\{\s*\}\s*$")?null:NativeIO.Utf8.GetBytes(edit.Text),record.User);
                        if(HashOrMissing(record.Path)!=NativeIO.Hash(original))throw new IOException("Settings changed during preview. Preview it again.");
                    }
                    p.Summary.Add("소유한 browser MCP 등록 제거: "+record.Path);
                }
                foreach(var file in p.Old.OwnedFiles) {string path=NativeIO.SafePath(root,file.Path);if(modified.Contains(path))Keep(p,path,null);else Add(p,path,null);}
                // Everything in the Startup folder runs at logon: a modified shortcut is kept in the installation folder instead.
                if(p.Old.Startup!=null) {if(check.StartupModified)Keep(p,p.Old.Startup.Path,root);else Add(p,p.Old.Startup.Path,null);}
                if(p.Keep.Count>0) p.Summary.Add("직접 수정한 파일 "+p.Keep.Count+"개는 지우지 않고 이름을 바꿔 보관합니다."+(check.StartupModified?" 수정한 자동 실행 바로 가기는 설치 폴더로 옮깁니다.":""));
                Add(p,Path.Combine(root,StateName),null);return p;
            }
            if(options.Operation!="install"&&options.Operation!="update") throw new IOException("Unknown operation.");
            if(options.Port<1||options.Port>65535) throw new IOException("Port must be between 1 and 65535.");
            string package=Full(options.PackageDir);if(Same(package,root)||package.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)) throw new IOException("Extract the package outside the destination installation.");
            var manifest=Package(package);string id=p.Old==null?Guid.NewGuid().ToString("N"):p.Old.InstallId,data=Path.Combine(root,"data"),ownerPath=Path.Combine(data,".agent-browser-data-owner.json");
            if(Directory.Exists(data)&&p.Old==null) {
                if(File.Exists(ownerPath)) {var owner=Read<Dictionary<string,string>>(ownerPath);if(owner["Product"]!=Product||!Regex.IsMatch(owner["InstallId"],"^[a-fA-F0-9]{32}$")) throw new IOException("Existing data ownership is invalid.");id=owner["InstallId"];}
                else if(Directory.GetFileSystemEntries(data).Length>0) throw new IOException("Existing unowned data will not be changed.");
            }
            string tag=manifest.Version+"-"+manifest.Files.First(f=>f.Path=="browser-bridge.exe").Sha256.Substring(0,12);
            var next=new InstallState{Product=Product,SchemaVersion=1,InstallId=id,InstallDir=root,DataDir=data,Version=manifest.Version,CurrentExe=NativeIO.SafePath(root,"app/"+tag+"/browser-bridge.exe"),SetupExe=NativeIO.SafePath(root,"app/"+tag+"/AgentBrowser-Setup.exe"),Port=options.Port,InstalledAt=p.Old==null?DateTime.UtcNow.ToString("o"):p.Old.InstalledAt,UpdatedAt=DateTime.UtcNow.ToString("o")};p.Next=next;
            var owned=p.Old==null?new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase):p.Old.OwnedFiles.ToDictionary(x=>x.Path,x=>x.Sha256,StringComparer.OrdinalIgnoreCase);
            var shipped=new HashSet<string>(StringComparer.OrdinalIgnoreCase);var written=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var file in manifest.Files) {
                string relative=file.Path;if(relative=="browser-bridge.exe"||relative=="AgentBrowser-Setup.exe") relative="app/"+tag+"/"+relative;
                string dest=NativeIO.SafePath(root,relative);
                // A setup that was cut off leaves its own files without a record: the very bytes this run would write are not foreign.
                if(File.Exists(dest)&&!owned.ContainsKey(relative)&&!Same(NativeIO.FileHash(dest),file.Sha256)) throw new IOException("An unowned file blocks installation: "+dest);
                var bytes=CapturePackageFile(package,file);
                // The user's version moves aside; the package version takes its place.
                if(modified.Contains(dest)&&NativeIO.Hash(bytes)!=HashOrMissing(dest)) Keep(p,dest,null);
                Add(p,dest,bytes);owned[relative]=file.Sha256.ToLowerInvariant();shipped.Add(relative.Replace('\\','/'));written.Add(dest);
            }
            if(p.Old!=null) {
                // A modified owned file the package does not write again is kept too and is no longer owned:
                // its name stays free, and a later update or uninstall never touches the kept copy.
                foreach(var file in p.Old.OwnedFiles) {
                    string path=NativeIO.SafePath(root,file.Path);
                    if(!modified.Contains(path)||written.Contains(path)) continue;
                    Keep(p,path,null);owned.Remove(file.Path);
                }
                if(p.Keep.Count>0) p.Summary.Add("직접 수정한 파일 "+p.Keep.Count+"개는 이름을 바꿔 옆에 보관합니다.");
            }
            if(p.Old!=null) {
                // Outside app\ only data such as old hashed extension assets is cleaned up; executables and the
                // script-generated MCP examples stay. Under app\ the current and the previous version stay: a
                // managed OpenCode or a hand-copied MCP entry may still point at the previous executable.
                bool versionChanged=String.IsNullOrEmpty(p.Old.CurrentExe)||!Same(Full(p.Old.CurrentExe),next.CurrentExe);
                var kept=new HashSet<string>(StringComparer.OrdinalIgnoreCase);var previous=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                kept.Add(Path.GetDirectoryName(next.CurrentExe));
                foreach(string exe in new[]{p.Old.CurrentExe,p.Old.SetupExe}) if(!String.IsNullOrEmpty(exe)) {previous.Add(Full(exe));kept.Add(Path.GetDirectoryName(Full(exe)));}
                foreach(var file in p.Old.OwnedFiles) {
                    string relative=file.Path.Replace('\\','/');
                    if(shipped.Contains(relative)||Same(relative,"examples/mcp-windows.json")||Same(relative,"examples/mcp-wsl.json")) continue;
                    string path=NativeIO.SafePath(root,file.Path);if(previous.Contains(path)||modified.Contains(path)) continue;
                    if(relative.StartsWith("app/",StringComparison.OrdinalIgnoreCase)) {if(!versionChanged||kept.Contains(Path.GetDirectoryName(path))) continue;}
                    else if(relative.EndsWith(".exe",StringComparison.OrdinalIgnoreCase)) continue;
                    p.Prune.Add(file);
                }
                if(p.Prune.Count>0) p.Summary.Add("새 버전에 없는 이전 파일 "+p.Prune.Count+"개를 정리합니다. 사용 중이거나 직접 수정한 파일은 그대로 둡니다.");
            }
            var oldRecords=Registrations(p.Old);var requested=new List<McpRecord>(oldRecords);
            var explicitPaths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach(var r in options.Registrations) {r.Path=Full(r.Path);explicitPaths.Add(r.Path);int index=requested.FindIndex(x=>Same(x.Path,r.Path));if(index<0)requested.Add(r);else requested[index]=r;}
            var records=new List<McpRecord>();
            foreach(var record in requested) {
                var wslTarget=NativeIO.MapWsl(record.Path);
                if(wslTarget!=null&&(record.Kind!="wsl"||!Same(wslTarget.Distribution,record.Distribution)))throw new IOException("The selected WSL settings path and distribution do not match.");
                var previous=oldRecords.FirstOrDefault(x=>Same(x.Path,record.Path));
                bool existed=File.Exists(record.Path);byte[] originalBytes=existed?File.ReadAllBytes(record.Path):NativeIO.Utf8.GetBytes("{}");string original=NativeIO.Utf8.GetString(originalBytes);
                bool useV2=record.Schema=="v2"||(previous!=null&&previous.Schema=="v2")||(previous==null&&Jsonc.UsesV2Schema(original));
                var effective=new McpRecord{Path=record.Path,Kind=record.Kind,Distribution=record.Distribution,User=record.User,Schema=useV2?"v2":null};
                JsonEdit edit;
                try {edit=Jsonc.Edit(original,Entry(next,effective),previous==null?null:previous.EntryHash,registerMissing:explicitPaths.Contains(record.Path),v2:useV2);}
                catch(McpConflictException conflict) {
                    // An entry that was never this installation's is still refused. One it wrote and the user then
                    // changed or deleted is left as it is; the old record keeps it recognisable next time.
                    if(previous==null||String.IsNullOrEmpty(previous.EntryHash)) throw;
                    records.Add(previous);
                    p.Skipped.Add(new SkippedItem{Item=record.Path,Reason=conflict.Removed?McpRemoved:McpModified});
                    p.Summary.Add("건너뜀: "+record.Path+(conflict.Removed?" (삭제된 browser MCP 항목)":" (직접 수정한 browser MCP 항목)"));
                    continue;
                }
                bool retainCreation=previous!=null&&!edit.ReRegistered;
                var updated=new McpRecord{Path=record.Path,Kind=record.Kind,Distribution=record.Distribution,User=record.User,Schema=effective.Schema,EntryHash=edit.EntryHash,CreatedMcp=edit.CreatedMcp||(retainCreation&&previous.CreatedMcp),CreatedFile=!existed||(retainCreation&&previous.CreatedFile),Backups=previous==null?new string[0]:previous.Backups};
                records.Add(updated);if(edit.Changed) {
                    if(existed) {
                        // Durable backups inherit the private data directory ACL and survive uninstall.
                        string backup=BackupSettings(p,data,record.Path,originalBytes);
                        updated.Backups=(updated.Backups??new string[0]).Concat(new[]{backup}).ToArray();
                    }
                    Add(p,record.Path,NativeIO.Utf8.GetBytes(edit.Text),record.User);
                    if(HashOrMissing(record.Path)!=(existed?NativeIO.Hash(originalBytes):"missing"))throw new IOException("Settings changed during preview. Preview it again.");
                }
                p.Summary.Add("일반 CLI용 browser MCP "+(previous==null?"등록: ":"갱신: ")+record.Path);
            }
            next.Mcps=records.ToArray();next.Mcp=records.Count==1?records[0]:null;
            next.OwnedFiles=owned.Select(x=>new OwnedFile{Path=x.Key,Sha256=x.Value}).ToArray();
            if(options.Startup) {
                if(String.IsNullOrEmpty(options.StartupDir)) throw new IOException("Select a Startup folder.");
                string shortcut=Path.Combine(Full(options.StartupDir),"AgentBrowser.lnk");NativeIO.PlainPath(shortcut);
                if(File.Exists(shortcut)&&(p.Old==null||p.Old.Startup==null||!Same(p.Old.Startup.Path,shortcut))) throw new IOException("이 설치가 소유하지 않은 Startup 바로가기가 있습니다. 기존 바로가기를 유지하려면 [Windows 로그인 시 자동 실행]을 해제한 뒤 다시 진행하세요.");
                if(p.Old!=null&&p.Old.Startup!=null&&Same(p.Old.Startup.Path,shortcut)&&check.StartupModified) {
                    // Left exactly as it is. The old record stays, so the next run still sees "modified, leave alone".
                    p.LeaveStartup=true;next.Startup=new StartupRecord{Path=p.Old.Startup.Path,Sha256=p.Old.Startup.Sha256};
                    p.Skipped.Add(new SkippedItem{Item=shortcut,Reason=StartupModified});p.Summary.Add("건너뜀: "+shortcut+" (직접 수정한 자동 실행 바로 가기)");
                } else {next.Startup=new StartupRecord{Path=shortcut};p.NextStartupHash=HashOrMissing(shortcut);p.Summary.Add("로그인 시 Bridge 시작: "+shortcut);}
            }
            // An owned shortcut this update no longer writes is removed; one the user changed is kept in the
            // installation folder instead, never in the Startup folder (everything there runs at logon).
            if(p.Old!=null&&p.Old.Startup!=null&&check.StartupModified&&(next.Startup==null||!Same(p.Old.Startup.Path,next.Startup.Path))) {
                Keep(p,p.Old.Startup.Path,root);p.Summary.Add("직접 수정한 자동 실행 바로 가기는 설치 폴더로 옮겨 보관합니다: "+p.Old.Startup.Path);
            }
            p.Summary.Insert(0,(p.Old==null?"설치: ":"업데이트: ")+manifest.Version+"\r\n대상: "+root+"\r\n데이터: "+data+"\r\nBridge 포트: "+next.Port);
            p.Summary.Add(options.Start?"적용 후 Bridge를 시작합니다.":"파일 설치 후 Bridge 시작은 보류합니다.");
            p.Summary.Add("관리 OpenCode 서버는 Chrome 페어링과 프로필 설정 후 시작합니다. 일반 CLI MCP 등록과 별도입니다.");
            return p;
        }
        /// Narrows a product folder to this user, SYSTEM and Administrators where Windows allows it.
        /// An organization folder may refuse permission changes while files can still be created and
        /// replaced there: the folder then keeps the permissions it inherits and installation goes on.
        /// Only real file work decides whether a location is usable. False when nothing was narrowed.
        public static bool PrivateDirectory(string path) {
            NativeIO.PlainPath(path);Directory.CreateDirectory(path);
            try {var acl=PrivateAcl(Directory.GetAccessControl(path,AccessControlSections.Access|AccessControlSections.Owner));Directory.SetAccessControl(path,acl);return true;}
            catch(UnauthorizedAccessException) {return false;}
            // A volume without permissions (FAT, exFAT) has nothing to narrow.
            catch(IOException) {return false;} catch(InvalidOperationException) {return false;} catch(NotSupportedException) {return false;}
        }
        internal static DirectorySecurity PrivateAcl(DirectorySecurity acl) {
            acl.SetAccessRuleProtection(true,false);
            foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,false,typeof(SecurityIdentifier))) acl.RemoveAccessRuleAll(rule);
            foreach(var sid in new [] {WindowsIdentity.GetCurrent().User,new SecurityIdentifier("S-1-5-18"),new SecurityIdentifier("S-1-5-32-544")}) acl.AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
            return acl;
        }
        static byte[] Shortcut(string stage,string target,string root) {
            string path=Path.Combine(stage,"startup.lnk");object shortcut=new ShellLink();
            try {
                var link=(IShellLinkW)shortcut;link.SetPath(target);link.SetArguments("--start "+NativeIO.Quote(root));link.SetWorkingDirectory(root);link.SetShowCmd(7);
                ((System.Runtime.InteropServices.ComTypes.IPersistFile)shortcut).Save(path,true);return File.ReadAllBytes(path);
            } finally {System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shortcut);if(File.Exists(path)) File.Delete(path);}
        }
        /// Removes obsolete owned files through the transaction, so a later failure restores them.
        /// A file that changed, is in use or cannot be judged stays on disk and in the ownership record.
        static List<string> PruneObsolete(InstallPlan p,FileTransaction transaction,string root,out OwnedFile[] updatedOwned) {
            var removed=new List<string>();var dropped=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            HashSet<string> referenced=null;bool resolved=false;
            foreach(var file in p.Prune) {
                string path=NativeIO.SafePath(root,file.Path);
                if(file.Path.Replace('\\','/').StartsWith("app/",StringComparison.OrdinalIgnoreCase)) {
                    if(!resolved) {referenced=BridgeControl.ReferencedAppDirectories(p.Old);resolved=true;}
                    if(referenced==null||referenced.Contains(Path.GetDirectoryName(path))) continue;
                }
                if(Directory.Exists(path)) continue;
                if(File.Exists(path)) {
                    try {
                        if(!Same(NativeIO.FileHash(path),file.Sha256)) continue;
                        transaction.Write(new Change{Path=path,Expected=file.Sha256.ToLowerInvariant()});
                    } catch(IOException) {continue;} catch(UnauthorizedAccessException) {continue;}
                    removed.Add(path);
                }
                dropped.Add(file.Path);
            }
            updatedOwned=dropped.Count>0?p.Next.OwnedFiles.Where(f=>!dropped.Contains(f.Path)).ToArray():p.Next.OwnedFiles;
            return removed;
        }
        static void RemoveEmptiedDirectories(string root,List<string> removed) {
            foreach(string file in removed) {
                try {
                    for(string directory=Path.GetDirectoryName(file);!String.IsNullOrEmpty(directory)&&directory.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)&&Directory.Exists(directory)&&Directory.GetFileSystemEntries(directory).Length==0;directory=Path.GetDirectoryName(directory)) {
                        NativeIO.PlainPath(directory);Directory.Delete(directory);
                    }
                } catch(IOException) {} catch(UnauthorizedAccessException) {}
            }
        }
        public static string Apply(InstallPlan p,CancellationToken cancel,Action<string> progress) {
            string root=Root(p.Options.InstallDir),lockPath=Path.Combine(root,".agent-browser-install.lock");cancel.ThrowIfCancellationRequested();Directory.CreateDirectory(root);
            bool restartOld=false,newStarted=false;var stoppedProfiles=new List<string>();FileTransaction transaction=null;bool complete=false;var pruned=new List<string>();
            FileStream fileLock=null;
            try {
                try { fileLock=new FileStream(lockPath,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None); }
                catch(IOException) { throw new IOException("Another installer is using this folder. Wait for it to finish."); }
                var originalOwned=p.Next!=null?p.Next.OwnedFiles:null;
                var originalStartupSha=p.Next!=null&&p.Next.Startup!=null?p.Next.Startup.Sha256:null;
                p.Kept.Clear();var keptPaths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                try {
                    if(HashOrMissing(Path.Combine(root,StateName))!=p.StateHash) throw new IOException("Installation changed after preview. Preview it again.");
                    Owned(p.Old);
                    if(p.Old!=null)BridgeControl.RequireIdleHarness(p.Old);
                    if(p.Old!=null) {var ownerRecord=Read<Dictionary<string,string>>(Path.Combine(p.Old.DataDir,".agent-browser-data-owner.json"));if(ownerRecord["Product"]!=Product||ownerRecord["InstallId"]!=p.Old.InstallId)throw new IOException("Existing data ownership changed. No process or data was changed.");}
                    foreach(var change in p.Changes) if(HashOrMissing(change.Path)!=change.Expected) throw new IOException("A file changed after preview: "+change.Path);
                    foreach(var keep in p.Keep) if(HashOrMissing(keep.Path)!=keep.Sha256) throw new IOException("A file changed after preview: "+keep.Path);
                    cancel.ThrowIfCancellationRequested();transaction=new FileTransaction(root);
                    if(p.Old!=null) {
                        if(p.Next==null||!Same(p.Old.CurrentExe,p.Next.CurrentExe)||p.Old.Port!=p.Next.Port) {
                            if(p.Next!=null) BridgeControl.RequireIdleRuntimes(p.Old);
                            BridgeControl.StopRuntimes(p.Old,stoppedProfiles);
                        }
                        restartOld=BridgeControl.Stop(p.Old);
                    }
                    if(p.Next!=null) {
                        string existingOwner=Path.Combine(p.Next.DataDir,".agent-browser-data-owner.json");
                        if(File.Exists(existingOwner)) {var ownerRecord=Read<Dictionary<string,string>>(existingOwner);if(ownerRecord["Product"]!=Product||ownerRecord["InstallId"]!=p.Next.InstallId)throw new IOException("Existing data ownership changed. No data permissions were changed.");}
                        else if(Directory.Exists(p.Next.DataDir)&&Directory.GetFileSystemEntries(p.Next.DataDir).Length>0)throw new IOException("Existing data has no verified ownership marker.");
                        PrivateDirectory(p.Next.DataDir);
                        string owner=Path.Combine(p.Next.DataDir,".agent-browser-data-owner.json");
                        // Startup can create pairing data before it fails. Keep
                        // its ownership marker so a retry can reuse that data.
                        if(!File.Exists(owner)) NativeIO.WriteText(owner,NativeIO.Json.Serialize(new {Product=Product,InstallId=p.Next.InstallId}),"missing");
                    }
                    // Modified files are renamed first, inside the transaction: a rollback renames them back.
                    foreach(var keep in p.Keep) {cancel.ThrowIfCancellationRequested();string target=transaction.Keep(keep.Path,keep.Sha256,keep.Directory);keptPaths.Add(keep.Path);p.Kept.Add(new KeptCopy{Path=keep.Path,KeptPath=target});}
                    int n=0;foreach(var change in p.Changes) {
                        cancel.ThrowIfCancellationRequested();progress("파일 적용 "+(++n)+" / "+p.Changes.Count);
                        // The plan is reused after a failure, so it is not changed: the path is empty now that its file was kept.
                        transaction.Write(keptPaths.Contains(change.Path)?new Change{Path=change.Path,Expected="missing",Bytes=change.Bytes,User=change.User}:change);
                    }
                    if(p.Next!=null) {
                        OwnedFile[] nextOwned=p.Next.OwnedFiles;
                        if(p.Old!=null&&p.Prune.Count>0) pruned=PruneObsolete(p,transaction,root,out nextOwned);
                        p.Next.OwnedFiles=nextOwned;
                        if(p.Old!=null&&p.Old.Startup!=null&&(p.Next.Startup==null||!Same(p.Old.Startup.Path,p.Next.Startup.Path))&&!keptPaths.Contains(p.Old.Startup.Path)) transaction.Write(new Change{Path=p.Old.Startup.Path,Expected=p.OldStartupHash});
                        if(p.Next.Startup!=null&&!p.LeaveStartup) {var bytes=Shortcut(transaction.Stage,p.Next.SetupExe,root);transaction.Write(new Change{Path=p.Next.Startup.Path,Expected=p.NextStartupHash,Bytes=bytes});p.Next.Startup.Sha256=NativeIO.Hash(bytes);}
                        cancel.ThrowIfCancellationRequested();
                        transaction.Write(new Change{Path=Path.Combine(root,StateName),Expected=p.StateHash,Bytes=NativeIO.Utf8.GetBytes(NativeIO.Json.Serialize(p.Next))});
                        if(p.Options.Start) {progress("Bridge 시작 확인 중");BridgeControl.Start(p.Next);newStarted=true;}
                    } else transaction.Write(new Change{Path=Path.Combine(p.Old.DataDir,".installer-bridge-process.json"),Expected=HashOrMissing(Path.Combine(p.Old.DataDir,".installer-bridge-process.json"))});
                    cancel.ThrowIfCancellationRequested();
                    complete=true;string warning="";
                    RemoveEmptiedDirectories(root,p.Next==null?p.Old.OwnedFiles.Select(f=>NativeIO.SafePath(root,f.Path)).ToList():pruned);
                    // Files are committed before starting the new runtime overlay.
                    // A restart failure must not roll back files under a new MCP process.
                    if(p.Next!=null&&p.Options.Start&&stoppedProfiles.Count>0)try{RestartProfiles(p.Next,stoppedProfiles);}
                    catch(Exception restartError) {warning="\r\n경고: 업데이트는 완료됐지만 일부 OpenCode 프로필을 다시 시작하지 못했습니다("+String.Join(", ",stoppedProfiles)+"). 진단에서 확인하고 프로필을 다시 시작하세요. ("+restartError.Message+")";progress(warning);}
                    try {transaction.Cleanup();}catch(Exception) {warning+="\r\n경고: 설치 변경은 완료됐지만 임시 복구 파일 정리는 실패했습니다. 보존된 경로: "+transaction.Stage;progress(warning);}
                    try {using(var registry=Registry.CurrentUser.CreateSubKey(@"Software\AgentBrowser\Installations")) {if(p.Next==null) registry.DeleteSubKey(p.Old.InstallId,false);else using(var item=registry.CreateSubKey(p.Next.InstallId)) item.SetValue("Path",root);}} catch(Exception) {string registryWarning="\r\n경고: 파일 변경은 완료됐지만 설치 위치 등록 또는 제거가 실패했습니다. 다음 실행에서 폴더를 직접 선택할 수 있습니다.";warning+=registryWarning;progress(registryWarning);}
                    return (p.Next==null?"제거 완료. 페어링·프로필 데이터와 OpenCode 설정의 다른 항목을 보존했습니다.":"설치 완료: "+p.Next.Version+"\r\nChrome 확장 폴더: "+Path.Combine(root,"extension")+"\r\nChrome에서 확장을 로드 또는 새로고침하고 페어링하세요.")+Report(p,root)+warning;
                } catch(Exception error) {
                    if(!complete) p.Kept.Clear();
                    if(p.Next!=null&&!complete) {p.Next.OwnedFiles=originalOwned;if(p.Next.Startup!=null)p.Next.Startup.Sha256=originalStartupSha;}
                    if(transaction!=null&&!complete) {
                        var rollbackErrors=new List<string>();
                        if(newStarted) try {BridgeControl.Stop(p.Next);} catch(Exception e) {rollbackErrors.Add("새 Bridge 중지 실패: "+e.Message);}
                        try {transaction.Rollback();} catch(Exception e) {rollbackErrors.Add("파일 복구 실패: "+e.Message);}
                        if(restartOld) try {BridgeControl.Start(p.Old);} catch(Exception e) {rollbackErrors.Add("기존 Bridge 재시작 실패: "+e.Message);}
                        if(stoppedProfiles.Count>0) try {RestartProfiles(p.Old,stoppedProfiles);} catch(Exception e) {rollbackErrors.Add("관리 프로필 재시작 실패: "+e.Message);}
                        if(rollbackErrors.Count==0) {try {transaction.Cleanup();} catch(Exception e) {rollbackErrors.Add("임시 복구 폴더 정리 실패: "+e.Message);}}
                        if(rollbackErrors.Count>0) throw new IOException(error.Message+"\r\n일부 복구가 필요합니다. 복구 파일: "+transaction.Stage+"\r\n"+String.Join("; ",rollbackErrors),error);
                    }
                    throw;
                }
            } finally {
                if(fileLock!=null) {
                    fileLock.Dispose();
                    try { if(File.Exists(lockPath)) File.Delete(lockPath); } catch(IOException) {} catch(UnauthorizedAccessException) {}
                }
            }
        }
        static void RestartProfiles(InstallState state,List<string> profiles) {
            var errors=new List<string>();foreach(var id in profiles)try{BridgeControl.Invoke(state,new[]{"runtime","start","--profile",id},BridgeControl.RuntimeStartMs);}catch(Exception error){errors.Add(id+": "+error.Message);}
            if(errors.Count>0)throw new IOException("Managed profile recovery failures: "+String.Join("; ",errors));
        }
    }
}
