using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace AgentBrowser.Installer {
    internal sealed class JsonEdit { public string Text,EntryHash; public bool CreatedMcp,Changed,ReRegistered; }
    internal static class Jsonc {
        sealed class Token { public string Kind,Raw,Value; public int Start,End; }
        sealed class Property { public string Name; public int Key,First,Last,Before=-1,After=-1; }
        static readonly Regex ScalarRegex = new Regex(@"\G(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)", RegexOptions.Compiled);
        static List<Token> Tokens(string text) {
            var list=new List<Token>();int i=0;
            while(i<text.Length) {
                char ch=text[i]; if(Char.IsWhiteSpace(ch)||ch=='\uFEFF') {i++;continue;}
                if(ch=='/'&&i+1<text.Length) {
                    if(text[i+1]=='/') {i+=2;while(i<text.Length&&text[i]!='\n') i++;continue;}
                    if(text[i+1]=='*') {int end=text.IndexOf("*/",i+2,StringComparison.Ordinal);if(end<0) throw new FormatException("Unterminated JSONC comment.");i=end+2;continue;}
                }
                int start=i;
                if(ch=='"') {
                    i++;bool closed=false;
                    while(i<text.Length) {if(text[i]=='\\') {i+=2;continue;}if(text[i++]=='"') {closed=true;break;}}
                    if(!closed) throw new FormatException("Unterminated JSON string.");
                    string raw=text.Substring(start,i-start);
                    list.Add(new Token{Kind="string",Raw=raw,Value=NativeIO.Json.Deserialize<string>(raw),Start=start,End=i});continue;
                }
                if("{}[]:,".IndexOf(ch)>=0) {i++;list.Add(new Token{Kind=ch.ToString(),Raw=ch.ToString(),Start=start,End=i});continue;}
                var match=ScalarRegex.Match(text,i);
                if(!match.Success) throw new FormatException("Invalid JSON token at "+i+".");
                i+=match.Length;list.Add(new Token{Kind="scalar",Raw=match.Value,Start=start,End=i});
            }
            return list;
        }
        public static string Minify(string text) {
            var tokens=Tokens(text);var output=new StringBuilder();
            for(int i=0;i<tokens.Count;i++) {if(tokens[i].Kind==","&&i+1<tokens.Count&&(tokens[i+1].Kind=="}"||tokens[i+1].Kind=="]")) continue;output.Append(tokens[i].Raw);}
            string value=output.ToString();NativeIO.Json.DeserializeObject(value);return value;
        }
        static int Last(List<Token> t,int start) {
            if(start>=t.Count) throw new FormatException("Missing JSON value.");
            if(t[start].Kind!="{"&&t[start].Kind!="[") return start;
            int depth=0;
            for(int i=start;i<t.Count;i++) {if(t[i].Kind=="{"||t[i].Kind=="[") depth++;if(t[i].Kind=="}"||t[i].Kind=="]") {depth--;if(depth==0) return i;}}
            throw new FormatException("Unclosed JSON value.");
        }
        static List<Property> Properties(List<Token> t,int index) {
            if(t[index].Kind!="{") throw new FormatException("Expected a JSON object.");
            var output=new List<Property>();var seen=new HashSet<string>(StringComparer.Ordinal);int i=index+1,previous=-1;
            while(i<t.Count&&t[i].Kind!="}") {
                if(i+2>=t.Count||t[i].Kind!="string"||t[i+1].Kind!=":") throw new FormatException("Invalid JSON object property.");
                if(!seen.Add(t[i].Value)) throw new FormatException("Duplicate JSON property: "+t[i].Value);
                var p=new Property{Name=t[i].Value,Key=i,First=i+2,Last=Last(t,i+2),Before=previous};
                if(p.Last+1>=t.Count) throw new FormatException("Unclosed JSON object.");
                if(t[p.Last+1].Kind==",") p.After=p.Last+1;
                output.Add(p);i=p.Last+1;
                if(p.After>=0) {previous=p.After;i++;}else if(t[i].Kind!="}") throw new FormatException("Missing JSON object comma.");
            }
            return output;
        }
        static string Insert(string text,List<Token> t,int obj,string key,string value) {
            var properties=Properties(t,obj);int end=Last(t,obj);
            string prefix=properties.Count>0&&t[end-1].Kind!=","?",":"",nl=text.Contains("\r\n")?"\r\n":"\n";
            return text.Insert(t[end].Start,prefix+nl+"  "+NativeIO.Json.Serialize(key)+": "+value+nl);
        }
        static string Remove(string text,List<Token> t,Property p) {
            int start=t[p.Key].Start,end=t[p.Last].End;
            if(p.After>=0) end=t[p.After].End;else if(p.Before>=0) start=t[p.Before].Start;
            // Comments do not belong to the owned JSON value. Preserve comments
            // inside a removed browser/mcp span as comments in its parent object.
            string removed=text.Substring(start,end-start);var comments=new StringBuilder();int previous=0;
            foreach(var token in Tokens(removed).Concat(new[]{new Token{Start=removed.Length,End=removed.Length}})) {
                string gap=removed.Substring(previous,token.Start-previous);
                if(gap.Contains("//")||gap.Contains("/*"))comments.Append(gap).Append('\n');
                previous=token.End;
            }
            return text.Substring(0,start)+(comments.Length==0?"":"\n"+comments+"\n")+text.Substring(end);
        }
        public static bool UsesV2Schema(string text) {
            try {
                Minify(text);var t=Tokens(text);if(t.Count==0||t[0].Kind!="{") return false;
                var mcp=Properties(t,0).FirstOrDefault(p=>p.Name=="mcp");if(mcp==null||t[mcp.First].Kind!="{") return false;
                var entries=Properties(t,mcp.First);
                return entries.Any(p=>p.Name=="servers"&&t[p.First].Kind=="{")&&!entries.Any(p=>p.Name=="browser");
            } catch { return false; }
        }
        public static JsonEdit Edit(string text,object entry,string expected=null,bool remove=false,bool removeEmpty=false,bool registerMissing=false,bool v2=false) {
            Minify(text);var t=Tokens(text);if(t.Count==0||t[0].Kind!="{") throw new FormatException("OpenCode settings must be an object.");
            var mcp=Properties(t,0).FirstOrDefault(p=>p.Name=="mcp");
            var entries=mcp==null?new List<Property>():Properties(t,mcp.First);
            var legacyBrowser=entries.FirstOrDefault(p=>p.Name=="browser");
            var servers=entries.FirstOrDefault(p=>p.Name=="servers");
            if(servers!=null&&t[servers.First].Kind!="{") throw new FormatException("OpenCode mcp.servers must be an object.");
            var serverEntries=servers==null?new List<Property>():Properties(t,servers.First);
            var v2Browser=serverEntries.FirstOrDefault(p=>p.Name=="browser");
            if(legacyBrowser!=null&&v2Browser!=null)
                throw new McpConflictException(false,"Both legacy and v2 browser registrations exist. The settings were left unchanged.");
            bool migrateToV2=!remove&&v2&&legacyBrowser!=null;
            bool useV2=migrateToV2||(legacyBrowser==null&&(v2Browser!=null||servers!=null||v2));
            var browser=migrateToV2?legacyBrowser:(useV2?v2Browser:legacyBrowser);string oldHash=null;
            if(browser!=null) {
                oldHash=NativeIO.TextHash(Minify(text.Substring(t[browser.First].Start,t[browser.Last].End-t[browser.First].Start)));
                if(String.IsNullOrEmpty(expected)||oldHash!=expected) throw new McpConflictException(false,"mcp.browser belongs to another installation or was changed. No settings were overwritten.");
            } else if(!remove&&!String.IsNullOrEmpty(expected)&&!registerMissing) throw new McpConflictException(true,"The owned mcp.browser entry was removed. Explicitly register it again.");
            string edited=text;string hash=null;bool created=false;
            if(remove) {
                if(browser!=null) {
                    if(useV2) {
                        if(removeEmpty&&entries.Count==1&&serverEntries.Count==1) edited=Remove(text,t,mcp);
                        else if(removeEmpty&&serverEntries.Count==1) edited=Remove(text,t,servers);
                        else edited=Remove(text,t,browser);
                    } else edited=Remove(text,t,removeEmpty&&entries.Count==1?mcp:browser);
                }
            } else {
                string value=NativeIO.Json.Serialize(entry);hash=NativeIO.TextHash(Minify(value));
                if(migrateToV2) {
                    edited=Remove(text,t,legacyBrowser);
                    var t2=Tokens(edited);var mcp2=Properties(t2,0).FirstOrDefault(p=>p.Name=="mcp");
                    var entries2=mcp2==null?new List<Property>():Properties(t2,mcp2.First);
                    var servers2=entries2.FirstOrDefault(p=>p.Name=="servers");
                    if(servers2!=null) edited=Insert(edited,t2,servers2.First,"browser",value);
                    else if(mcp2!=null) edited=Insert(edited,t2,mcp2.First,"servers","{\"browser\":"+value+"}");
                    else {edited=Insert(edited,t2,0,"mcp","{\"servers\":{\"browser\":"+value+"}}");created=true;}
                }
                else if(browser!=null) {if(oldHash!=hash) edited=text.Substring(0,t[browser.First].Start)+value+text.Substring(t[browser.Last].End);}
                else if(useV2) {
                    if(servers!=null) edited=Insert(text,t,servers.First,"browser",value);
                    else if(mcp!=null) edited=Insert(text,t,mcp.First,"servers","{\"browser\":"+value+"}");
                    else {edited=Insert(text,t,0,"mcp","{\"servers\":{\"browser\":"+value+"}}");created=true;}
                }
                else if(mcp!=null) edited=Insert(text,t,mcp.First,"browser",value);
                else {edited=Insert(text,t,0,"mcp","{\"browser\":"+value+"}");created=true;}
            }
            Minify(edited);return new JsonEdit{Text=edited,EntryHash=hash,CreatedMcp=created,Changed=edited!=text,ReRegistered=browser==null&&!String.IsNullOrEmpty(expected)&&registerMissing};
        }
    }
}

