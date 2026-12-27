# 白百合 · Bloom 1.1.1

[桌面立绘](white-lily.png)是 1024 × 1536 的透明 PNG。内置白百合默认显示这张全身像。切换到 **3D 预览** 可以查看与游戏共用模型和贴图的 Bloom。拖动旋转，滚轮缩放，双击复位。聚焦模型卡片后也可以按左右方向键旋转，按 0 复位。桌面使用固定姿势和独立灯光，切换预览不会更改游戏中的外观。

[游戏里的白百合](../../bloom-fabric/client-comparison.png)用立体方块还原了立绘中的分层银白长发、双花发饰、钟袖和白绿长裙。浅绿色眼睛配方形高光，脸上没有画嘴。每朵百合有六片花瓣。两侧发梢、花蕊、裙褶和金色吊坠都有独立的几何结构。

[左右转头与正面](../../bloom-fabric/head-turn.png) · [摆姿预览](portrait-render.png) · [正面、斜侧、侧面和背面](turntable.png) · [约两格与三格的视距对照](distance.png) · [可编辑 Blender 工程](Bloom.blend)

预览由 Blender 4.5 LTS 读取游戏使用的 `bloom.json` 和 `bloom.png` 后渲染。视距图采用 1.62 格眼高、70° 垂直视野，两个模型沿观察方向分别相距 2 格和 3 格。预览使用摄影棚光照，实际客户端的着色、装备覆盖与动作效果需在游戏内确认。

## 更新模型

在本目录运行以下命令。模型与像素贴图只使用 Node.js 内置模块，建议使用 Node.js 22 或更新版本。

```sh
node build.mjs
node verify.mjs
```

- 1.1.1 默认去掉了固定在躯干上的两束胸前长发，保留跟随头部转动的短鬓发、花饰和背后的长发。需要复现旧造型时，在单独的副本中运行 `node build.mjs --with-front-locks` 和 `node verify.mjs --with-front-locks`。这两个命令不会更改模组版本号。
- `sculpt.mjs` 定义造型和关节。每个部件可以包含多个共享局部变换的长方体。
- `palette.mjs` 绘制六面纹理，`build.mjs` 将同材质同尺寸的长方体合并使用同一个 UV 区域。
- `skin.mjs` 单独绘制 64 × 64 的原版细手臂皮肤 `skin.png`。它可以在只支持原版皮肤的场合使用，无法显示立体饰件。
- `verify.mjs` 检查六个关节、部件名称、尺寸精度、UV 越界与重叠、可见表面和原版皮肤内层的不透明度，也检查发饰花瓣、绿眼睛和脸部下方的留白。
- `white-lily.png` 为根据用户提供的参考图生成的定稿，重建游戏模型或渲染预览时不会改动它。

## 游戏接入

`bloom-fabric` 使用 `bloom.json` 和 `bloom.png`。模型含 135 个部件、578 个长方体，使用 192 个 UV 区域。1024 × 512 的贴图保留全部 199 个区域，保证其他部件的纹理和坐标与 1.1.0 一致。

- 长度单位是 1/16 格，+X 指向角色左侧，+Y 向下，−Z 朝向角色正前方。
- 头和躯干的基准点均为 (0, 0, 0)。左右臂分别为 (5, 2.5, 0) 和 (−5, 2.5, 0)，左右腿分别为 (1.9, 12, 0) 和 (−1.9, 12, 0)。
- `pivot` 相对父关节，`origin` 相对部件枢轴。局部旋转按 X、Y、Z 存储弧度，组合矩阵为 Rz × Ry × Rx。
- `uv` 使用原版 `ModelPart.Cube` 的左上角像素坐标。烘焙时将枢轴、原点和尺寸乘以 8，绘制部件前统一缩放至 1/8。UV 坐标和旋转保持原值。
- `hair_`、`sleeve_`、`skirt_`、`drop_`、`bow_` 前缀供游戏端施加轻微摆动。衣料和头发使用刚性骨骼，极端动作可能穿插。

## 重建预览

```sh
blender --background --factory-startup -P studio.py -- final
blender --background --factory-startup -P studio.py -- sheet final
blender --background --factory-startup -P studio.py -- distance final
```

第一条命令会重建带有内嵌贴图、六个主关节和 135 根部件骨骼的 `Bloom.blend`，同时输出摆姿预览。其余两条分别生成四视图和视距图。省略 `final` 可以快速试渲染。工程中的手动修改不会回写到游戏文件，再次运行第一条命令之前请另存手动修改的版本。
