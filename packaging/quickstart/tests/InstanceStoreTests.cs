using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using WhiteLily.Quickstart;

// Compile with InstanceStore.cs, C# 5, System.Web.Extensions and System.IO.Compression.
// The sole argument is an immutable seven-file pack. Never accepts a game directory.
internal static class InstanceStoreTests
{
    static int passed;
    static string root, instance, meta, mods, source;
    const string Version = "{\"id\":\"Fabric\",\"inheritsFrom\":\"1.21.5\",\"mainClass\":\"net.fabricmc.loader.impl.launch.knot.KnotClient\",\"libraries\":[{\"name\":\"net.fabricmc:fabric-loader:0.16.14\"},{\"name\":\"net.fabricmc:intermediary:1.21.5\"}]}";
    static void Check(bool condition,string msg) { if(!condition)throw new Exception(msg);passed++; }
    static void Reject(Action action,string msg)
    {
        try { action(); } catch (Exception) { passed++; return; }
        throw new Exception(msg);
    }
    static GameInstance Pick() { return InstanceStore.Scan(instance).Single(); }
    static void Install(bool avatar) { InstanceStore.Install(Pick(),source,avatar); }
    static void Mod(string file,string id)
    {
        using(var stream=File.Open(file,FileMode.CreateNew))
        using(var zip=new ZipArchive(stream,ZipArchiveMode.Create))
        using(var sw=new StreamWriter(zip.CreateEntry("fabric.mod.json").Open()))
            sw.Write("{\"id\":\""+id+"\",\"version\":\"1.0\"}");
    }
    static void Rollback()
    {
        // Introduce a destination collision after the first successful handle-based rename.
        var types=typeof(InstanceStore).GetNestedTypes(BindingFlags.NonPublic);
        Type entry=types.Single(x=>x.Name=="Artifact"), stage=types.Single(x=>x.Name=="Stage");
        var inputs=new List<object>();
        foreach(string file in new[]{"one.jar","two.jar"})
        {
            object data=Activator.CreateInstance(entry);
            entry.GetField("File").SetValue(data,file);
            entry.GetField("Data").SetValue(data,new byte[]{97,98,99});
            entry.GetField("Digest").SetValue(data,"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
            inputs.Add(Activator.CreateInstance(stage,new object[]{mods,data}));
        }
        string peer=Path.Combine(mods,"two.jar");
        try
        {
            stage.GetMethod("Publish").Invoke(inputs[0],null);
            File.WriteAllText(peer,"peer");
            Reject(()=>stage.GetMethod("Publish").Invoke(inputs[1],null),"rename overwrote peer");
            foreach(object item in inputs)stage.GetMethod("Undo").Invoke(item,null);
        }
        finally { foreach(IDisposable item in inputs)item.Dispose(); }
        Check(Directory.GetFiles(mods).Length==1 && File.ReadAllText(peer)=="peer","rollback altered peer");
        File.Delete(peer);
    }
    static void Main(string[] args)
    {
        source=Path.GetFullPath(args.Single());
        string scratch=Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),"WL-store-"+Guid.NewGuid().ToString("N"))).FullName;
        root=Path.Combine(scratch,".minecraft");
        instance=Directory.CreateDirectory(Path.Combine(root,"versions","Fabric")).FullName;
        meta=Path.Combine(instance,"Fabric.json");
        mods=Directory.CreateDirectory(Path.Combine(instance,"mods")).FullName;
        string basis=Directory.CreateDirectory(Path.Combine(root,"versions","1.21.5")).FullName;
        string profiles=Path.Combine(root,"launcher_profiles.json");
        File.WriteAllText(Path.Combine(basis,"1.21.5.json"),"{\"id\":\"1.21.5\"}");
        File.WriteAllText(meta,Version);
        Check(!Pick().CanInstall,"ambiguous folder");
        string pcl=Path.Combine(Directory.CreateDirectory(Path.Combine(instance,"PCL")).FullName,"Setup.ini");
        File.WriteAllText(pcl,"VersionArgumentIndie:1");
        Check(Pick().CanInstall,Pick().Reason);
        Check(InstanceStore.Scan(root).Count==2,"scan root");
        File.WriteAllText(pcl,"VersionArgumentIndie:1\nVersionArgumentIndieV2:False");
        Check(!Pick().CanInstall,"conflicting PCL isolation");
        File.WriteAllText(pcl,"VersionArgumentIndieV2:True");
        Check(Pick().CanInstall,"PCL V2 isolation");
        File.WriteAllText(meta,Version.Insert(1,"\"arguments\":{\"game\":[\"--gameDir\",\"bad\"]},"));
        Check(!Pick().CanInstall,"gameDir override");
        File.WriteAllText(meta,Version.Insert(1,"\"arguments\":{\"game\":[\"--gameDir\",\"${game_directory}\"]},"));
        Check(Pick().CanInstall,"standard launcher argument");
        foreach(string corrupt in new[]{Version.Replace("0.16.14","0.16.13"),Version.Replace("intermediary:1.21.5","intermediary:1.20.1"),
            Version.Replace("1.21.5","Fabric"),Version.Replace("1.21.5",".."),Version.Replace("\"id\":","\"id\":\"fake\",\"id\":"),Version.Replace("KnotClient","Other")})
        { File.WriteAllText(meta,corrupt);Check(!Pick().CanInstall,"bad metadata accepted"); }
        File.WriteAllText(meta,Version);
        File.Delete(pcl);
        string dir=instance.Replace("\\","\\\\");
        string profile="{\"lastVersionId\":\"Fabric\",\"gameDir\":\""+dir+"\"}";
        File.WriteAllText(profiles,"{\"profiles\":{\"a\":"+profile+",\"b\":"+profile.Replace("Fabric\",","Other\",")+"}}");
        Check(!Pick().CanInstall,"shared gameDir");
        File.WriteAllText(profiles,"{\"profiles\":{\"a\":"+profile+"}}");
        Check(Pick().CanInstall,Pick().Reason);
        Reject(()=>InstanceStore.Scan(Path.Combine(root,"saves")),"unapproved scan");
        if(new[]{"java","javaw","Minecraft.Windows","MinecraftLauncher"}.Any(n=>Process.GetProcessesByName(n).Length>0))
        {
            Reject(()=>Install(true),"running game not blocked");
            Check(!Directory.EnumerateFileSystemEntries(mods).Any(),"busy write");
            Console.WriteLine("Busy guard OK. Scan tests "+passed+". Re-run when Java is idle for write tests.");
            return;
        }
        Rollback();
        var stale=Pick();
        File.WriteAllText(meta,Version+" ");
        Reject(()=>InstanceStore.Install(stale,source,true),"stale metadata");
        var src=Directory.CreateDirectory(Path.Combine(scratch,"pack")).FullName;
        foreach(string file in Directory.GetFiles(source))File.Copy(file,Path.Combine(src,Path.GetFileName(file)));
        File.AppendAllText(Path.Combine(src,"WhiteLily-NOTICE.txt"),"tamper");
        Reject(()=>InstanceStore.Install(Pick(),src,true),"corrupt pack");
        string fake=Path.Combine(mods,"other.jar");
        Mod(fake,"whitelily_bridge");
        Reject(()=>Install(true),"hidden identity");
        File.Delete(fake);
        Mod(fake,"other_mod");
        string copy=Path.Combine(mods,"second.jar");
        File.Copy(fake,copy);
        Reject(()=>Install(true),"duplicate id");
        File.Delete(copy);
        string named=Path.Combine(mods,"whitelily-bridge-fabric-1.21.5-0.4.0.jar");
        File.WriteAllText(named,"foreign");
        Reject(()=>Install(true),"clobber");
        Check(File.ReadAllText(named)=="foreign","peer modified");
        File.Delete(named);
        Install(false);
        Check(Directory.GetFiles(mods).Length==3,"bridge requires API");
        Install(true);Install(true);
        Check(Directory.GetFiles(mods).Length==4,"idempotent");
        foreach(string file in Directory.GetFiles(source,"*.jar"))
            Check(File.ReadAllBytes(file).SequenceEqual(File.ReadAllBytes(Path.Combine(mods,Path.GetFileName(file)))),"byte mismatch");
        Console.WriteLine("PASS "+passed+" isolated checks.");
    }
}
