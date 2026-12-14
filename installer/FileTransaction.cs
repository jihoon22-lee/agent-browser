using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Text;
using System.Threading;

namespace AgentBrowser.Installer {
    internal sealed class FileTransaction {
        internal sealed class Saved { public string Path,Backup,Written,User,Moved,MovedHash;public bool Existed; }
        public readonly string Stage;readonly List<Saved> saved=new List<Saved>();
        public FileTransaction(string root) {Stage=Path.Combine(root,".transaction-"+Guid.NewGuid().ToString("N"));InstallerEngine.PrivateDirectory(Stage);}
        public void Write(Change change) {
            NativeIO.PlainPath(change.Path);if(InstallerEngine.HashOrMissing(change.Path)!=change.Expected) throw new IOException("A file changed before applying: "+change.Path);
            // A unique name: a write that fails after its backup must not block the next backup.
            var entry=new Saved{Path=change.Path,Existed=File.Exists(change.Path),Backup=Path.Combine(Stage,Guid.NewGuid().ToString("N")+".backup"),User=change.User};
            if(entry.Existed) File.Copy(change.Path,entry.Backup,false);
            if(change.Bytes==null) {NativeIO.DeleteExpected(change.Path,change.Expected,change.User);}else NativeIO.WriteAtomic(change.Path,change.Bytes,change.Expected,change.User);
            entry.Written=change.Bytes==null?"missing":NativeIO.Hash(change.Bytes);saved.Add(entry);
            File.WriteAllText(Path.Combine(Stage,"journal.json"),NativeIO.Json.Serialize(saved),NativeIO.Utf8);
        }
        /// Renames a modified file to a kept copy in the same folder (or in `directory`) and returns its path.
        /// File.Move never replaces a file, so an earlier kept copy is never overwritten: a taken name moves on to -1, -2, ...
        public string Keep(string path,string expected,string directory=null) {
            NativeIO.PlainPath(path);if(InstallerEngine.HashOrMissing(path)!=expected) throw new IOException("A file changed before applying: "+path);
            string folder=directory??Path.GetDirectoryName(path);var now=DateTime.UtcNow;
            for(int n=0;n<1000;n++) {
                string target=InstallerEngine.KeptName(path,folder,now,n);NativeIO.PlainPath(target);
                if(File.Exists(target)||Directory.Exists(target)) continue;
                try {File.Move(path,target);}
                catch(IOException) {if(File.Exists(target)||Directory.Exists(target)) continue;throw;}
                // Whatever was moved is what a rollback moves back.
                string actual=InstallerEngine.HashOrMissing(target);
                saved.Add(new Saved{Path=path,Existed=true,Written="missing",Moved=target,MovedHash=actual});
                File.WriteAllText(Path.Combine(Stage,"journal.json"),NativeIO.Json.Serialize(saved),NativeIO.Utf8);
                if(actual!=expected) throw new IOException("A file changed before applying: "+path);
                return target;
            }
            throw new IOException("No free name was found to keep a modified file: "+path);
        }
        public void Rollback() {
            var errors=new List<string>();
            for(int i=saved.Count-1;i>=0;i--) {
                var e=saved[i];try {NativeIO.PlainPath(e.Path);
                if(e.Moved!=null) {
                    NativeIO.PlainPath(e.Moved);
                    if(File.Exists(e.Path)||Directory.Exists(e.Path)) throw new IOException("A file appeared where a kept file belongs; both were preserved: "+e.Moved);
                    if(InstallerEngine.HashOrMissing(e.Moved)!=e.MovedHash) throw new IOException("A kept file changed; it was preserved: "+e.Moved);
                    File.Move(e.Moved,e.Path);continue;
                }
                if(InstallerEngine.HashOrMissing(e.Path)!=e.Written) throw new IOException("A concurrently changed file was preserved: "+e.Path);
                if(e.Existed) NativeIO.WriteAtomic(e.Path,File.ReadAllBytes(e.Backup),e.Written,e.User);else NativeIO.DeleteExpected(e.Path,e.Written,e.User);
                }catch(Exception error){errors.Add(e.Path+": "+error.Message);}
            }
            if(errors.Count>0)throw new IOException("Some files require recovery; other files were restored. "+String.Join("; ",errors));
        }
        public void Cleanup() {NativeIO.PlainPath(Stage);foreach(var file in Directory.GetFiles(Stage)) {NativeIO.PlainPath(file);File.Delete(file);}Directory.Delete(Stage);}
    }
}
