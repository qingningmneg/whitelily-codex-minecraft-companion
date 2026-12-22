# WhiteLily Bloom 1.2.0

这是白百合的可选客户端外观扩展，适用于 Minecraft Java 1.21.5、Java 21、Fabric Loader 0.16.14 与 WhiteLily Avatar 0.1.1。保留 Avatar、Bridge 和 Fabric API。服务器和其他玩家无需安装。

新版沿用[桌面立绘](../assets/bloom/white-lily.png)中的银白长发、绿眼睛、无嘴表情、百合花和白绿长裙。桌面的 **3D 预览** 直接读取游戏所用的 `bloom.json` 和 `bloom.png`。预览使用固定的站姿，游戏内的动作由玩家骨架驱动。

1.2.0 新增牵手姿势。使用 Bridge 0.4.0 并开始牵手带路后，双方靠近且正常行走时会显示手臂动作。潜行、游泳或使用物品时会暂时恢复正常姿势。模型和纹理沿用上一版。

1.1.1 去掉了固定在躯干上的两束胸前长发，露出领口和胸花。

## 安装与回退

在 `subprojects/whitelily-avatar` 下运行下列命令。请将 `JAVA_HOME` 指向 JDK 21。首次构建需要能获取依赖，已有完整缓存时可在 Gradle 命令后加 `--offline`。Gradle 会按 Bridge、Avatar、Bloom 的依赖顺序构建，无需手动准备开发包。模型和纹理从 [Bloom 资源目录](../assets/bloom/README.md) 打包。

```powershell
node assets/bloom/verify.mjs
.\gradlew.bat :bloom-fabric:test :bloom-fabric:remapJar
```

关闭游戏，先将旧版 Bloom 移出 `mods` 并备份。把 `bloom-fabric/build/libs/whitelily-bloom-fabric-1.21.5-1.2.0.jar` 放到目标客户端实例的 `mods` 文件夹，然后重新启动游戏。开发用的 `devlibs` 文件仅适用于命名开发环境。不要把它放进 `mods`。在白百合桌面选择内置角色。已有存档无需转换。

回退时关闭游戏，将单独的 Bloom JAR 移出 `mods` 后再启动即可。导入的外部皮肤、旁观模式和其他角色沿用原有渲染。桌面端的标准组件包含原来的 Avatar 和 Bridge，Bloom 随本目录单独构建与安装。
