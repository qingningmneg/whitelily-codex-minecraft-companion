using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

namespace WhiteLily.Quickstart
{
    public sealed class GameInstance
    {
        public string Name { get; internal set; }
        public string Version { get; internal set; }
        public string LoaderVersion { get; internal set; }
        public string DirectoryPath { get; internal set; }
        public string ModsPath { get; internal set; }
        public string Reason { get; internal set; }
        public bool CanInstall { get; internal set; }
        internal string Root, Stamp, MetadataStamp;
        internal GameInstance() { }
        public override string ToString()
        {
            return Name + "  ·  " + (Version ?? "未知版本") + (LoaderVersion == null ? "" : "  ·  Fabric " + LoaderVersion)
                + (CanInstall ? "" : "  ·  " + Reason);
        }
    }

    public static class InstanceStore
    {
        const string MC = "1.21.5";
        const string Manifest = "minecraft-components-manifest.json";
        const string ManifestHash = "7121fcc99ecfaea52812e8a104c91dab9bbb54e9de16f27f337564aa34f5f84f";
        static readonly StringComparer Eq = StringComparer.OrdinalIgnoreCase;
        static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        static readonly string[] Ids = { "whitelily_bridge", "fabric-api", "whitelily_avatar" };
        static readonly object Gate = new object();
        static void Require(bool ok, string reason) { if (!ok) throw new InvalidOperationException(reason); }
        static string Hash(byte[] b) { using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(b)).Replace("-", "").ToLowerInvariant(); }
        static string Local(string input)
        {
            Require(!String.IsNullOrEmpty(input) && Regex.IsMatch(input, @"^[a-zA-Z]:[\\/]") && input.IndexOf(':', 2) < 0, "仅支持本地绝对路径。");
            string path = Path.GetFullPath(input).TrimEnd('\\');
            Require(path.Length > 3 && Eq.Equals(path, input.Replace('/', '\\').TrimEnd('\\')) && new DriveInfo(path.Substring(0, 3)).DriveType == DriveType.Fixed, "请选择本地普通目录。");
            foreach (string part in path.Substring(3).Split('\\'))
                Require(part.Length > 0 && part.TrimEnd(' ', '.') == part && !Regex.IsMatch(part, @"^(con|aux|prn|nul|com[0-9]|lpt[0-9])(\.|$)", RegexOptions.IgnoreCase), "路径包含不安全的名称。");
            return path;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct Info
        {
            public uint Attr, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh, Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFile(string file, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint size, uint flags);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetFileInformationByHandle(SafeFileHandle handle, int kind, byte[] data, uint size);
        static string Identity(SafeFileHandle handle, string path, bool dir)
        {
            Info i; var b = new StringBuilder(1024);
            Require(!handle.IsInvalid, "打开文件失败，请检查权限及占用。");
            bool ok = GetFileInformationByHandle(handle, out i);
            uint n = GetFinalPathNameByHandle(handle, b, 1024, 0);
            Require(ok && n > 0 && n < 1024 && Eq.Equals(b.ToString(), @"\\?\" + path) &&
                (i.Attr & 0x410) == (dir ? 16u : 0u) && (dir || i.Links == 1), "拒绝重定向、链接或标识异常的文件。");
            return i.Volume + "." + i.IndexHigh + "." + i.IndexLow;
        }

        // Pin the directory chain against rename, and hold every inspected input read-only until completion.
        sealed class Snapshot : IDisposable
        {
            readonly List<IDisposable> handles = new List<IDisposable>();
            readonly Dictionary<string,string> dirs = new Dictionary<string,string>(Eq);
            readonly List<string> evidence = new List<string>();
            public void Dispose() { for (int i = handles.Count - 1; i >= 0; i--) handles[i].Dispose(); }
            public string Stamp() { return Hash(Utf8.GetBytes(String.Join("\n", evidence.OrderBy(x => x, StringComparer.Ordinal)))); }
            public void Lock(string path)
            {
                path = Local(path);
                if (dirs.ContainsKey(path)) return;
                string parent = Path.GetDirectoryName(path);
                if (parent.Length > 3) Lock(parent);
                var h = CreateFile(path, 0x80, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
                handles.Add(h);
                string id = Identity(h, path, true);
                dirs.Add(path, id);
                evidence.Add(path + "|" + id);
            }
            public string[] Entries(string path, int limit)
            {
                Lock(path);
                string[] paths = Directory.EnumerateFileSystemEntries(path).Take(limit + 1).ToArray();
                Require(paths.Length <= limit && paths.Distinct(Eq).Count() == paths.Length, "目录内容过多或存在重名。");
                return paths;
            }
            public byte[] Read(string path, int max)
            {
                Local(path);
                Lock(Path.GetDirectoryName(path));
                var h = CreateFile(path, 0x80000000, 1, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
                handles.Add(h);
                string id = Identity(h, path, false);
                var f = new FileStream(h, FileAccess.Read);
                handles.Add(f);
                Require(f.Length > 0 && f.Length <= max, "文件大小超出安全范围。");
                byte[] data = new byte[(int)f.Length];
                for (int pos=0; pos<data.Length;) { int read=f.Read(data,pos,data.Length-pos); Require(read>0,"文件读取不完整。"); pos+=read; }
                evidence.Add(path + "|" + id + "|" + Hash(data));
                return data;
            }
            public Dictionary<string,object> Json(string file) { return Parse(Read(file, 4*1024*1024)); }
        }

        static Dictionary<string,object> Parse(byte[] data)
        {
            string text = Utf8.GetString(data).TrimStart('\ufeff');
            var parser = new JavaScriptSerializer { RecursionLimit=64, MaxJsonLength=4194304 };
            // JavaScriptSerializer otherwise silently overwrites duplicate keys, including escaped spellings.
            var keys = new Stack<HashSet<string>>();
            for (int i=0; i<text.Length; i++)
            {
                char ch=text[i];
                if (ch=='{') { Require(keys.Count<64,"JSON 嵌套过深。"); keys.Push(new HashSet<string>(Eq)); }
                else if (ch=='}') keys.Pop();
                else if (ch=='"')
                {
                    int start=i++;
                    while (i<text.Length && text[i]!='"') { if(text[i]=='\\') i++; i++; }
                    Require(i<text.Length, "JSON 字符串错误。");
                    int j=i+1; while(j<text.Length && Char.IsWhiteSpace(text[j])) j++;
                    if (j<text.Length && text[j]==':')
                    {
                        string key=parser.Deserialize<string>(text.Substring(start,i-start+1));
                        i=j; Require(key!="__type" && keys.Peek().Add(key),"JSON 字段重复或类型不安全。");
                    }
                }
                else if (ch==':' || ch=='\'') Require(false,"JSON 键必须使用双引号。");
            }
            return Map(parser.DeserializeObject(text));
        }
        static Dictionary<string,object> Map(object o)
        {
            var m=o as Dictionary<string,object>; Require(m!=null,"JSON 对象无效。"); return m;
        }
        static string Str(Dictionary<string,object> m,string key)
        {
            object v; if(!m.TryGetValue(key,out v)) return null;
            Require(v is string && !String.IsNullOrWhiteSpace((string)v),"元数据字段无效。"); return (string)v;
        }
        static object[] ArrayOf(Dictionary<string,object> m,string key)
        {
            object v; if(!m.TryGetValue(key,out v)) return new object[0];
            Require(v is object[],"元数据列表无效。"); return (object[])v;
        }
        static bool Exists(string path)
        {
            try { File.GetAttributes(path); return true; }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
        }
        static string[] Versions(Snapshot s,string root)
        {
            string v=Path.Combine(root,"versions");
            return s.Entries(v,1024).Where(Directory.Exists).OrderBy(p=>p,Eq).ToArray();
        }
        public static List<GameInstance> Scan(string folder)
        {
            string path=Local(String.IsNullOrWhiteSpace(folder) ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),".minecraft") : folder);
            bool full=Eq.Equals(Path.GetFileName(path),".minecraft");
            string root=full ? path : Path.GetDirectoryName(Path.GetDirectoryName(path));
            Require(full || (Eq.Equals(Path.GetFileName(Path.GetDirectoryName(path)),"versions") && Eq.Equals(Path.GetFileName(root),".minecraft")), "请选择 .minecraft 或 versions 下的一个实例。");
            var result=new List<GameInstance>();
            if(!Exists(Path.Combine(root,"versions"))) return result;
            using(var index=new Snapshot())
            {
                string[] all=Versions(index,root);
                foreach(string dir in all)
                {
                    if(!full && !Eq.Equals(path,dir)) continue;
                    var game=new GameInstance { Root=root, Name=Path.GetFileName(dir), DirectoryPath=dir };
                    try { using(var s=new Snapshot()) Identify(game,s,all); }
                    catch(Exception ex) { game.CanInstall=false; game.Reason=ex is InvalidOperationException ? ex.Message : "实例元数据、目录或权限无法验证。"; }
                    result.Add(game);
                }
            }
            return result;
        }

        static void Identify(GameInstance game,Snapshot s,string[] all)
        {
            string root=game.Root, dir=Path.Combine(root,"versions",game.Name), current=game.Name;
            string main=null, loader=null, version=null;
            var visited=new HashSet<string>(Eq);
            while(current!=null)
            {
                Require(visited.Add(current) && visited.Count<=8 && Path.GetFileName(current)==current && current!="." && current!="..","版本继承路径或循环无效。");
                string target=Path.Combine(root,"versions",current);
                Require(all.Contains(target,Eq),"找不到被继承的版本。");
                var m=s.Json(Path.Combine(target,current+".json"));
                Require(Str(m,"id")==current,"版本元数据与目录不符。");
                main=main??Str(m,"mainClass");
                game.Version=game.Version??Str(m,"clientVersion");
                string parent=Str(m,"inheritsFrom");
                Require(!m.ContainsKey("gameDir") && !m.ContainsKey("modsDir"),"版本包含额外的游戏目录设置。");
                if(m.ContainsKey("arguments"))
                {
                    var arguments=Map(m["arguments"]);
                    CheckArguments(ArrayOf(arguments,"game"));
                    CheckArguments(ArrayOf(arguments,"jvm"));
                }
                string legacy=Str(m,"minecraftArguments");
                if(legacy!=null) CheckArguments(legacy.Split(new[]{' '},StringSplitOptions.RemoveEmptyEntries));
                var versions=new List<string> { Str(m,"clientVersion"),Str(m,"minecraftVersion"),Str(m,"jar") };
                if(parent==null && Regex.IsMatch(current,@"^\d+\.\d+(\.\d+)?$")) versions.Add(current);
                foreach(object l in ArrayOf(m,"libraries"))
                {
                    var lib=Map(l); string name=Str(lib,"name");
                    Require(name!=null && !Regex.IsMatch(name,@"^(net\.minecraftforge|net\.neoforged|org\.quiltmc):",RegexOptions.IgnoreCase),"不支持混合加载器。");
                    if(name.StartsWith("net.fabricmc:fabric-loader:",StringComparison.Ordinal))
                    {
                        Require(loader==null && name.Split(':').Length==3 && !lib.ContainsKey("rules"),"Fabric Loader 重复或有条件限制。");
                        loader=name.Split(':').Last();
                    }
                    if(name.StartsWith("net.fabricmc:intermediary:",StringComparison.Ordinal))
                    {
                        Require(name.Split(':').Length==3 && !lib.ContainsKey("rules"),"映射版本声明无效。");
                        versions.Add(name.Split(':').Last());
                    }
                }
                foreach(string v in versions.Where(x=>x!=null))
                {
                    Require(version==null || version==v,"Minecraft 版本声明冲突。");
                    version=v;
                }
                current=parent;
            }
            game.Version=version; game.LoaderVersion=loader;
            Require(version==MC,"组件仅适配 Minecraft Java 1.21.5。");
            Version parsed;
            Require(main=="net.fabricmc.loader.impl.launch.knot.KnotClient" && loader!=null && Regex.IsMatch(loader,@"^\d+\.\d+\.\d+$") && Version.TryParse(loader,out parsed) && parsed>=new Version(0,16,14),"需要 Fabric Loader 0.16.14 或更高版本。");
            string dest=Location(s,root,dir,game.Name,all);
            s.Lock(dest);
            game.ModsPath=Path.Combine(dest,"mods");
            game.MetadataStamp=s.Stamp();
            if(Exists(game.ModsPath)) s.Lock(game.ModsPath);
            game.Stamp=s.Stamp(); game.Reason="可安装"; game.CanInstall=true;
        }

        static void CheckArguments(object[] values)
        {
            for(int i=0; i<values.Length; i++)
            {
                var value=values[i] as string;
                if(value==null)
                {
                    var entry=Map(values[i]);
                    object v=entry["value"];
                    CheckArguments(v as object[] ?? new[]{v}); continue;
                }
                if(Eq.Equals(value,"--gameDir"))
                {
                    Require(i+1<values.Length && values[++i] as string=="${game_directory}","游戏目录被启动参数覆盖。");
                    continue;
                }
                Require(!Regex.IsMatch(value,@"--gameDir|--modsDir|fabric\.(modsFolder|addMods|gameJarPath)",RegexOptions.IgnoreCase),"存在额外的游戏路径参数。");
            }
        }

        static void Revalidate(GameInstance selected)
        {
            using(var s=new Snapshot())
            {
                var now=new GameInstance {Root=selected.Root,Name=selected.Name,DirectoryPath=selected.DirectoryPath};
                Identify(now,s,Versions(s,selected.Root));
                Require(now.MetadataStamp==selected.MetadataStamp && Eq.Equals(now.ModsPath,selected.ModsPath),"启动器设置已改变，请重新扫描。");
            }
        }

        static string Location(Snapshot s,string root,string dir,string id,string[] all)
        {
            var matches=new HashSet<string>(Eq);
            var owners=new List<KeyValuePair<string,string>>();
            foreach(string file in new[]{"launcher_profiles.json","launcher_profiles_microsoft_store.json"})
            {
                string p=Path.Combine(root,file);
                if(!Exists(p)) continue;
                var profiles=Map(s.Json(p)["profiles"]);
                foreach(object profile in profiles.Values)
                {
                    var entry=Map(profile);
                    string owner=Str(entry,"lastVersionId");
                    string gameDir=Local(Str(entry,"gameDir")??root);
                    owners.Add(new KeyValuePair<string,string>(owner,gameDir));
                    if(owner==id) matches.Add(gameDir);
                }
            }
            string ini=Path.Combine(dir,"PCL","Setup.ini");
            if(Exists(ini))
            {
                string text=Utf8.GetString(s.Read(ini,128*1024)).TrimStart('\ufeff');
                var settings=Regex.Matches(text,@"(?im)^[ \t]*VersionArgumentIndie[ \t]*[:=][ \t]*([^\r\n]*)");
                var current=Regex.Matches(text,@"(?im)^[ \t]*VersionArgumentIndieV2[ \t]*[:=][ \t]*([^\r\n]*)");
                Require(current.Count<=1 && settings.Count<=1 && current.Count+settings.Count>0 &&
                    (current.Count==0 || Eq.Equals(current[0].Groups[1].Value.Trim(),"True")) &&
                    (settings.Count==0 || settings[0].Groups[1].Value.Trim()=="1"),"请在 PCL 中明确开启该版本的独立游戏目录。");
                matches.Add(dir);
            }
            Require(matches.Count==1,"无法确定唯一的游戏目录。请检查启动器档案或版本隔离设置。");
            string dest=matches.Single();
            Require(!owners.Any(pair=>Eq.Equals(pair.Value,dest) && pair.Key!=id),"多个启动配置共用此目录，已停止写入。");
            if(Eq.Equals(dest,root)) Require(all.Length==1 && !Exists(Path.Combine(dir,"mods")),"共享 mods 位置有歧义，请使用独立目录。");
            else if(!Eq.Equals(dest,dir))
            {
                Require(Eq.Equals(Path.GetDirectoryName(dest),Path.Combine(root,"instances")) &&
                    !Exists(Path.Combine(dir,"mods")) && Directory.Exists(Path.Combine(dest,"mods")),
                    "自定义 gameDir 需指向此 .minecraft 下独立的 instances 子目录并已有 mods。");
            }
            return dest;
        }

        sealed class Artifact
        {
            public string Id, File, Digest;
            public byte[] Data;
        }
        static List<Artifact> LoadPack(Snapshot s,string source)
        {
            string[] files=s.Entries(source,7);
            byte[] manifest=s.Read(Path.Combine(source,Manifest),3232);
            Require(files.Length==7 && Hash(manifest)==ManifestHash,"组件清单与发行版不符。");
            var doc=Parse(manifest);
            var items=new List<Artifact>();
            foreach(object item in ArrayOf(doc,"artifacts").Concat(ArrayOf(doc,"licenses")))
            {
                var m=Map(item);
                string name=Str(m,"fileName"), digest=Str(m,"sha256"), file=Path.Combine(source,name);
                Require(files.Contains(file,StringComparer.OrdinalIgnoreCase),"缺少组件或许可文件。");
                byte[] data=s.Read(file,(int)m["bytes"]);
                Require(data.Length==(int)m["bytes"] && Hash(data)==digest,"组件文件哈希不匹配。");
                if(m.ContainsKey("modId")) items.Add(new Artifact{File=name, Id=Str(m,"modId"), Digest=digest,Data=data});
            }
            Require(items.Count==3 && Ids.All(id=>items.Any(a=>a.Id==id)),"组件身份无效。");
            return items;
        }
        static byte[] Unzip(ZipArchiveEntry entry,int max)
        {
            Require(entry.Length>0 && entry.Length<=max,"模组元数据过大。");
            using(var input=entry.Open())
            {
                byte[] data=new byte[(int)entry.Length];
                for(int i=0;i<data.Length;) { int n=input.Read(data,i,data.Length-i); Require(n>0,"模组内文件不完整。"); i+=n; }
                Require(input.ReadByte()==-1,"模组内文件大小不符。"); return data;
            }
        }
        static void InspectJar(byte[] data,HashSet<string> top,int depth,ref int budget)
        {
            Require(depth<=4,"嵌套模组过深。");
            using(var zip=new ZipArchive(new MemoryStream(data,false),ZipArchiveMode.Read))
            {
                Require(zip.Entries.Count<=30000,"模组文件条目过多。");
                var names=new HashSet<string>(Eq);
                foreach(var e in zip.Entries)
                    Require(names.Add(e.FullName) && !e.FullName.Contains("\\") && !e.FullName.StartsWith("/") &&
                            !e.FullName.Split('/').Any(x=>x=="." || x==".."),"模组内部路径不唯一或不安全。");
                var entry=zip.GetEntry("fabric.mod.json");
                Require(entry!=null,"存在无法核对身份的非 Fabric 模组。");
                var m=Parse(Unzip(entry,512*1024));
                string id=Str(m,"id");
                Require(id!=null && Regex.IsMatch(id,@"^[a-z][a-z0-9_-]{1,63}$") && Str(m,"version")!=null,"无效的 Fabric 模组身份。");
                foreach(string token in new[]{id}.Concat(ArrayOf(m,"provides").Select(x=>x as string)))
                {
                    Require(!String.IsNullOrWhiteSpace(token) && !Ids.Contains(token,Eq) && !Eq.Equals(token,"fabric"),
                        "现有模组声明了 WhiteLily 或 Fabric API 的身份。请先手动核实冲突。");
                    if(depth==0) Require(top.Add(token),"发现重复 Fabric 模组 ID。");
                }
                foreach(object jar in ArrayOf(m,"jars"))
                {
                    var child=zip.GetEntry(Str(Map(jar),"file"));
                    Require(child!=null,"模组嵌套声明缺失。");
                    byte[] nested=Unzip(child,Math.Min(budget,16*1024*1024));
                    budget-=nested.Length;
                    InspectJar(nested,top,depth+1,ref budget);
                }
            }
        }
        static List<Artifact> CheckMods(Snapshot s,string mods,List<Artifact> pack,bool avatar,out HashSet<string> inventory)
        {
            inventory=new HashSet<string>(s.Entries(mods,1024),Eq);
            var existing=new HashSet<string>(Eq);
            var ids=new HashSet<string>(Eq);
            int budget=512*1024*1024;
            foreach(string path in inventory)
            {
                Local(path);
                string name=Path.GetFileName(path);
                var attr=File.GetAttributes(path);
                Require((attr & (FileAttributes.Directory|FileAttributes.ReparsePoint))==0,"mods 包含子目录或链接，无法安全核实。");
                if(!name.EndsWith(".jar",StringComparison.OrdinalIgnoreCase))
                {
                    Require(!Regex.IsMatch(name,@"(whitelily|fabric[-_]?api|\.jar|\.zip|^\.wl-)",RegexOptions.IgnoreCase),"存在待处理组件、压缩包或可疑文件名。");
                    continue;
                }
                byte[] data=s.Read(path,Math.Min(budget,96*1024*1024));
                budget-=data.Length;
                var match=pack.FirstOrDefault(a=>Eq.Equals(name,a.File));
                if(match!=null)
                {
                    Require(name==match.File && Hash(data)==match.Digest,"同名模组内容或大小写不同，未覆盖。");
                    existing.Add(match.Id); continue;
                }
                Require(!Regex.IsMatch(name,@"(whitelily|fabric[-_]?api)",RegexOptions.IgnoreCase),"发现旧版或改名组件，未覆盖。");
                InspectJar(data,ids,0,ref budget);
            }
            return pack.Where(a=>(avatar || a.Id!="whitelily_avatar") && !existing.Contains(a.Id)).ToList();
        }

        static void Idle()
        {
            foreach(string exe in new[]{"java","javaw","Minecraft.Windows","MinecraftLauncher"})
            {
                var running=Process.GetProcessesByName(exe);
                foreach(var process in running) process.Dispose();
                Require(running.Length==0,"检测到 Java、Minecraft 或启动器进程，请完全退出后重试。");
            }
        }
        static void VerifyInventory(string dir,HashSet<string> expected)
        {
            var found=Directory.EnumerateFileSystemEntries(dir).Take(expected.Count+1).ToArray();
            Require(found.Length==expected.Count && expected.SetEquals(found),"安装期间 mods 内容发生变化。");
        }

        // Publish by handle on the same volume, without replacing anything. Rollback operates on
        // the original handles only, so even a late destination collision cannot delete a peer.
        sealed class Stage : IDisposable
        {
            public string PathNow;
            public readonly string Target;
            readonly FileStream stream;
            readonly SafeFileHandle h;
            public Stage(string mods,Artifact a)
            {
                PathNow=Path.Combine(mods,".wl-"+Guid.NewGuid().ToString("N")+".tmp");
                Target=Path.Combine(mods,a.File);
                h=CreateFile(PathNow,0xc0010000,1,IntPtr.Zero,1,0x80,IntPtr.Zero);
                Require(!h.IsInvalid,"无法在 mods 中安全创建临时文件。");
                try
                {
                    Identity(h,PathNow,false);
                    stream=new FileStream(h,FileAccess.ReadWrite);
                    stream.Write(a.Data,0,a.Data.Length);
                    stream.Flush(true);
                    stream.Position=0;
                    using(var sha=SHA256.Create())
                        Require(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==a.Digest,"写入校验失败。");
                }
                catch { try { Undo(); } finally { Dispose(); } throw; }
            }
            public void Publish()
            {
                byte[] name=Encoding.Unicode.GetBytes(Target);
                int offset=IntPtr.Size*2;
                byte[] bytes=new byte[offset+4+name.Length+2];
                BitConverter.GetBytes(name.Length).CopyTo(bytes,offset);
                name.CopyTo(bytes,offset+4);
                Require(SetFileInformationByHandle(h,3,bytes,(uint)bytes.Length),"目标已存在或无法安全发布，已停止。");
                PathNow=Target;
                Identity(h,Target,false);
            }
            public void Undo() { Require(SetFileInformationByHandle(h,4,new byte[]{1,0,0,0},4),"临时文件回滚失败，请检查 mods。"); }
            public void Dispose() { try { if(stream!=null)stream.Dispose(); } finally { h.Dispose(); } }
        }

        public static string Install(GameInstance selected,string componentSource,bool includeAvatar)
        {
            lock(Gate)
            using(var s=new Snapshot())
            {
                Require(selected!=null && selected.CanInstall,"请选择已验证的 Fabric 实例。");
                Idle();
                var check=new GameInstance{Root=selected.Root,Name=selected.Name,DirectoryPath=selected.DirectoryPath};
                string[] all=Versions(s,selected.Root);
                Identify(check,s,all);
                Require(check.Stamp==selected.Stamp && Eq.Equals(check.ModsPath,selected.ModsPath),"实例在扫描后发生变化，请重新扫描。");
                string mods=check.ModsPath;
                var pack=LoadPack(s,Local(componentSource));
                Idle();
                if(!Exists(mods)) Directory.CreateDirectory(mods);
                s.Lock(mods);
                HashSet<string> inventory;
                var missing=CheckMods(s,mods,pack,includeAvatar,out inventory);
                if(missing.Count==0) return "所选组件均已安装，文件哈希一致。";
                var staged=new List<Stage>();
                try
                {
                    foreach(var item in missing)
                    {
                        Idle(); VerifyInventory(mods,inventory);
                        var next=new Stage(mods,item);
                        staged.Add(next); inventory.Add(next.PathNow);
                    }
                    Revalidate(selected);
                    foreach(var entry in staged)
                    {
                        Idle(); VerifyInventory(mods,inventory);
                        inventory.Remove(entry.PathNow); entry.Publish(); inventory.Add(entry.PathNow);
                    }
                    Revalidate(selected);
                    Idle(); VerifyInventory(mods,inventory);
                }
                catch
                {
                    bool failed=false;
                    foreach(var file in staged) try { file.Undo(); } catch { failed=true; }
                    Require(!failed,"部分文件回滚失败，请检查 mods 后再试。");
                    throw;
                }
                finally { foreach(var file in staged) file.Dispose(); }
                return "已安装 "+staged.Count+" 个组件。请用选中的 Fabric 实例启动游戏。";
            }
        }
    }
}
