# WhiteLily Bloom 1.1.1

这是白百合的可选客户端外观扩展，适用于 Minecraft Java 1.21.5、Java 21、Fabric Loader 0.16.14 与 WhiteLily Avatar 0.1.1。保留 Avatar、Bridge 和 Fabric API。服务器和其他玩家无需安装。

![同一 Minecraft 客户端内的原版皮肤、新模型正面、行走和背面](client-comparison.png)

从左到右是用于对照的普通皮肤、白百合正面、行走和背面。新版沿用[桌面立绘](../assets/bloom/white-lily.png)中的银白长发、绿眼睛、无嘴表情、百合花和白绿长裙。桌面的 **3D 预览** 直接读取游戏所用的 `bloom.json` 和 `bloom.png`。预览使用固定的站姿，游戏内的动作由玩家骨架驱动。

1.1.1 去掉了固定在躯干上的两束胸前长发，露出领口和胸花。下图展示了身体朝前、头部向两侧各转 50° 时的效果。

![白百合左右转头和正面](head-turn.png)

## 安装与回退

在 `subprojects/whitelily-avatar` 下运行下列命令。请将 `JAVA_HOME` 指向 JDK 21。首次构建需要能获取依赖，已有完整缓存时可在 Gradle 命令后加 `--offline`。Gradle 会按 Bridge、Avatar、Bloom 的依赖顺序构建，无需手动准备开发包。模型和纹理从 [Bloom 资源目录](../assets/bloom/README.md) 打包。

```powershell
node assets/bloom/verify.mjs
.\gradlew.bat :bloom-fabric:test :bloom-fabric:remapJar
```

关闭游戏，先将旧版 Bloom 移出 `mods` 并备份。把 `bloom-fabric/build/libs/whitelily-bloom-fabric-1.21.5-1.1.1.jar` 放到目标客户端实例的 `mods` 文件夹，然后重新启动游戏。开发用的 `devlibs` 文件仅适用于命名开发环境。不要把它放进 `mods`。在白百合桌面选择内置角色。已有存档无需转换。

回退时关闭游戏，将单独的 Bloom JAR 移出 `mods` 后再启动即可。导入的外部皮肤、旁观模式和其他角色沿用原有渲染。桌面端的标准组件包含原来的 Avatar 和 Bridge，Bloom 随本目录单独构建与安装。

## 验证记录

对照图来自独立的 Minecraft 1.21.5 Fabric 开发客户端，使用原版 `PlayerRenderer` 和人工提供的渲染状态。它在未进入存档的界面中绘制，光照与野外有所不同。Bloom 回调安排在 Avatar 之后运行。

两次完整构建的发行包逐字节一致。与 1.1.0 相比，全身图中的普通皮肤和背面像素完全相同。白百合每个姿态绘制 13,872 个顶点，对应 135 个部件中的 578 个长方体，共用 192 个 UV 区域。六种内置装备主题都能选择新外观，旁观者及对照皮肤不会被替换。单元测试还覆盖了宽臂和细臂、UV 边界、异常尺寸与骨架姿态恢复。

客户端的替换只作用于身体绘制，原版的装备、手持物、隐身与受击颜色仍由游戏处理。联机身份链、实际装备遮挡、骑乘与游泳时的布料穿插需另做存档实测。
