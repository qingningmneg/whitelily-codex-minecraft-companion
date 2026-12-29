type IconKind =
  | "pack"
  | "box"
  | "block"
  | "wood"
  | "wheat"
  | "plant"
  | "bread"
  | "food"
  | "fish"
  | "gem"
  | "metal"
  | "tool"
  | "torch"
  | "vial"
  | "gear"
  | "other";
type Locale = "zh-CN" | "en";

type Labels = Record<string, string>;
type Entry = [labels: Labels, icon: IconKind, zh: string, en: string];

const guides = new Map<string, { label: string; icon: IconKind; zh: string; en: string }>();

// The Java 1.21.5 registry has fewer stair and wall variants than slabs.
const wallMaterials = new Set([
  "tuff",
  "polished_tuff",
  "tuff_brick",
  "resin_brick",
  "cobblestone",
  "mossy_cobblestone",
  "brick",
  "prismarine",
  "red_sandstone",
  "mossy_stone_brick",
  "granite",
  "stone_brick",
  "mud_brick",
  "nether_brick",
  "andesite",
  "red_nether_brick",
  "sandstone",
  "end_stone_brick",
  "diorite",
  "blackstone",
  "polished_blackstone",
  "polished_blackstone_brick",
  "cobbled_deepslate",
  "polished_deepslate",
  "deepslate_brick",
  "deepslate_tile",
]);
const slabOnly = new Set(["smooth_stone", "cut_sandstone", "petrified_oak", "cut_red_sandstone"]);

// Expand shared uses once, without sending item names to a translation or model service.
function register(rows: Entry[], prefixes: Labels = { "": "" }) {
  for (const [prefix, stem] of Object.entries(prefixes)) {
    for (const [labels, icon, zh, en] of rows) {
      for (const [suffix, ending] of Object.entries(labels)) {
        if (suffix === "wall" && !wallMaterials.has(prefix)) continue;
        if (suffix === "stairs" && slabOnly.has(prefix)) continue;
        if (suffix === "button" && prefix.endsWith("_weighted")) continue;
        if (suffix === "sapling" && prefix === "mangrove") continue;
        const id = prefix ? prefix + "_" + suffix : suffix;
        const label = id === "bamboo_planks" ? "竹板" : (stem + ending).replace(/木木$/u, "木");
        guides.set(id, { label, icon, zh, en });
      }
    }
  }
}

// Java 1.21.5 identifiers follow PrismarineJS minecraft-data (MIT, see NOTICE).
// Keep each bilingual entry on a single line for review.
// prettier-ignore
register([
  [{wheat: "小麦"}, "wheat", "成熟小麦的收成。把 3 个小麦横排合成面包，也可以喂牛羊。", "A harvested crop. Line up 3 wheat to make bread, or feed it to cows and sheep."],
  [{bread: "面包"}, "bread", "由 3 个小麦做成的主食。直接食用可恢复 5 点饥饿值。", "A staple made from 3 wheat. Eat it to restore 5 hunger points."],
  [{wheat_seeds: "小麦种子"}, "plant", "在耕地上播种可种出小麦，也能用来喂鸡。", "Sow on farmland to grow wheat, or feed to chickens."],
  [{hay_block: "干草捆"}, "wheat", "压紧的麦秆。可拆成 9 个小麦，也可喂马。", "A bale of straw. Unpack it into 9 wheat or feed it to horses."],
  [{carrot: "胡萝卜"}, "food", "可直接食用，也能种在耕地上、喂猪或合成金胡萝卜。", "Eat it, plant it on farmland, feed pigs or craft a golden carrot."],
  [{potato: "马铃薯"}, "food", "能种在耕地上的块茎。放入熔炉烤熟后更能充饥。", "A tuber for planting on farmland. Bake it first to restore more hunger."],
  [{baked_potato: "烤马铃薯"}, "food", "烤熟的马铃薯。直接食用可恢复 5 点饥饿值。", "A baked potato restores 5 hunger points when eaten."],
  [{poisonous_potato: "毒马铃薯", spider_eye: "蜘蛛眼"}, "food", "吃下可能中毒，随身携带时注意与普通食物分开。", "Eating this can cause poisoning. Store it separately from normal food."],
  [{beetroot: "甜菜根"}, "food", "可直接吃，也可以做成甜菜汤或红色染料。", "Eat it raw or turn it into beetroot soup or red dye."],
  [{beetroot_seeds: "甜菜种子", pumpkin_seeds: "南瓜种子", melon_seeds: "西瓜种子", torchflower_seeds: "火把花种子", pitcher_pod: "瓶子草荚果"}, "plant", "种在有光照的耕地上，等作物成熟后收获。", "Sow on well-lit farmland and harvest the mature crop."],
  [{apple: "苹果"}, "food", "树叶中偶尔掉落的水果。吃下恢复 4 点饥饿值，也能用金锭围成金苹果。", "A fruit from leaves. Eat for 4 hunger points or surround it with gold ingots to craft a golden apple."],
  [{golden_apple: "金苹果"}, "food", "吃下后短时回复生命并获得额外生命。也能配合虚弱效果治愈僵尸村民。", "Eat for regeneration and absorption, or use on a weakened zombie villager to cure it."],
  [{enchanted_golden_apple: "附魔金苹果"}, "food", "宝箱中罕见的食物。吃下可短时获得生命恢复、伤害吸收和抗火等效果。", "Rare loot that grants regeneration, absorption and fire resistance when eaten."],
  [{golden_carrot: "金胡萝卜"}, "food", "饱和度很高的食物，也能用于酿造夜视药水。", "A filling food and the brewing ingredient for night vision."],
  [{cooked_beef: "牛排", cooked_porkchop: "熟猪排"}, "food", "烹熟的肉类，适合远行。每份恢复 8 点饥饿值。", "Cooked meat for long trips. Each serving restores 8 hunger points."],
  [{cooked_chicken: "熟鸡肉", cooked_mutton: "熟羊肉", cooked_rabbit: "熟兔肉"}, "food", "烹熟的肉类。可直接食用恢复饥饿值，也可以喂狼。", "Cooked meat. Eat it to restore hunger or feed it to a wolf."],
  [{beef: "生牛肉", porkchop: "生猪排", chicken: "生鸡肉", mutton: "生羊肉", rabbit: "生兔肉"}, "food", "未经烹调的肉。可在熔炉、烟熏炉或营火上烤熟，吃熟肉更能充饥。", "Raw meat. Cook it in a furnace, smoker or on a campfire for a more filling meal."],
  [{cod: "生鳕鱼", salmon: "生鲑鱼"}, "fish", "新鲜渔获。可以驯服猫，也可以在烟熏炉、熔炉或营火上烤熟。", "Fresh fish. Use it to tame a cat or cook it in a smoker, furnace or on a campfire."],
  [{cooked_cod: "熟鳕鱼"}, "fish", "烤好的鳕鱼。直接食用可恢复 5 点饥饿值。", "Cooked cod restores 5 hunger points when eaten."],
  [{cooked_salmon: "熟鲑鱼"}, "fish", "烤好的鲑鱼。直接食用可恢复 6 点饥饿值。", "Cooked salmon restores 6 hunger points when eaten."],
  [{pufferfish: "河豚"}, "fish", "可酿造水肺药水。直接食用会中毒，还会引起饥饿和反胃。", "Brew a water breathing potion. Eating it causes poison, hunger and nausea."],
  [{tropical_fish: "热带鱼"}, "fish", "温暖水域的渔获。可直接吃，但只恢复少量饥饿值，无法烤熟。", "A warm-water catch. Eat it raw to restore a little hunger. It cannot be cooked."],
  [{egg: "鸡蛋", blue_egg: "蓝色鸡蛋", brown_egg: "棕色鸡蛋"}, "food", "鸡下的蛋。可制作蛋糕和南瓜派，投掷时也有机会孵出小鸡。", "An egg laid by a chicken. Bake a cake or pumpkin pie, or throw it for a chance to hatch a chick."],
  [{milk_bucket: "奶桶"}, "vial", "装满奶的桶。喝下可清除状态效果，包括有益效果，也可制作蛋糕。", "Drink to clear all status effects, including beneficial ones, or use it to bake a cake."],
  [{melon: "西瓜", pumpkin: "南瓜"}, "plant", "可放置的瓜果。能制成种子，在耕地上种植并留出相邻的结果空间。", "A placeable crop. Craft seeds and plant on farmland with space beside the stem for fruit."],
  [{melon_slice: "西瓜片"}, "food", "西瓜切片可直接吃，也能制成西瓜种子。", "Eat a fresh slice or craft it into melon seeds."],
  [{cake: "蛋糕"}, "food", "需要放在方块上的甜点。可以分 7 次吃完，适合多人分享。", "Place on a block and eat by the slice. One cake serves 7 slices."],
  [{cookie: "曲奇", pumpkin_pie: "南瓜派", sweet_berries: "甜浆果", glow_berries: "发光浆果", dried_kelp: "干海带"}, "food", "可随身携带的食物。饥饿时直接食用，无需再烹调。", "A ready-to-eat food. Eat when hungry without further cooking."],
  [{mushroom_stew: "蘑菇煲", rabbit_stew: "兔肉煲", beetroot_soup: "甜菜汤"}, "food", "盛在碗里的食物。吃完后可以重复使用空碗。", "A prepared meal. Reuse the empty bowl after eating."],
  [{suspicious_stew: "谜之炖菜"}, "food", "会附带短暂状态效果的炖菜。效果由所用的花决定，也可能有害。", "A stew with a brief effect based on its flower ingredient. The effect may be harmful."],
  [{rotten_flesh: "腐肉"}, "food", "僵尸常掉落的肉。可喂狼或与牧师交易，直接吃很容易引起饥饿。", "A common zombie drop. Feed wolves or trade with a cleric. Eating it often causes Hunger."],
  [{bowl: "碗"}, "wood", "盛汤的木制容器。和两种蘑菇一起合成蘑菇煲。", "A wooden soup container. Combine with both mushroom colors to make stew."],
  [{sugar_cane: "甘蔗"}, "plant", "种在紧邻水的泥土或沙子上，可加工成纸或糖。", "Plant on dirt or sand beside water, then process into paper or sugar."],
  [{sugar: "糖"}, "food", "甘蔗制成的甜味原料，可做蛋糕、南瓜派或酿造迅捷药水。", "A sweet ingredient for cakes, pumpkin pie and swiftness potions."],
  [{cocoa_beans: "可可豆"}, "plant", "可以种在丛林原木侧面，也可制作曲奇或棕色染料。", "Grow on the side of a jungle log, or craft cookies and brown dye."],
  [{honey_bottle: "蜂蜜瓶"}, "vial", "从蜂巢或蜂箱采集。喝下可解毒，4 瓶可以合成蜂蜜块。", "Collected from nests or hives. Drink to cure poison, or combine 4 bottles into a honey block."],
  [{honeycomb: "蜜脾"}, "other", "用剪刀从装满蜂蜜的蜂巢取得。可给铜块涂蜡，也能制作蜂箱。", "Shear a full nest or hive. Use to wax copper or craft a beehive."],
  [{stick: "木棍"}, "wood", "基础手柄材料。把两块木板竖排可制成 4 根木棍，用来做工具和火把。", "A basic handle. Stack two planks vertically to make 4 sticks for tools and torches."],
  [{crafting_table: "工作台"}, "wood", "放下并打开即可使用 3 × 3 合成格，制作工具、熔炉等物品。", "Place and open to use a 3 × 3 crafting grid for tools, furnaces and other recipes."],
  [{furnace: "熔炉"}, "block", "用 8 块圆石即可制作。上格放矿物或食物，下格放燃料，等待烧炼完成。", "Craft from 8 cobblestone. Place ore or food above fuel and wait for it to smelt."],
  [{blast_furnace: "高炉"}, "block", "专门处理矿石、粗金属和金属装备，烧炼速度是普通熔炉的两倍。", "Smelts ores, raw metals and metal gear twice as fast as a regular furnace."],
  [{smoker: "烟熏炉"}, "block", "专门烹调食物，速度是普通熔炉的两倍。", "A dedicated cooker that prepares food twice as fast as a regular furnace."],
  [{chest: "箱子"}, "box", "可存放 27 格物品。两个箱子并排放置可以组成大箱子。", "Stores 27 slots of items. Place two chests side by side to form a large chest."],
  [{barrel: "木桶"}, "box", "提供 27 格储物空间。上方被方块挡住也能打开。", "Stores 27 slots of items and opens even with a block directly above it."],
  [{ender_chest: "末影箱"}, "box", "个人储物空间。打开不同位置的末影箱能取用同一批物品。", "Personal storage. Open an ender chest elsewhere to access the same items."],
  [{torch: "火把"}, "torch", "便携光源。用煤炭或木炭与木棍合成，插在地上或墙上照亮矿道。", "Portable lighting made from a stick and coal or charcoal. Place on floors or walls to light tunnels."],
  [{coal: "煤炭", charcoal: "木炭"}, "block", "熔炉燃料，每个可烧炼 8 件物品。和木棍一起还能做出 4 支火把。", "Furnace fuel for 8 items apiece. Combine one with a stick to make 4 torches."],
  [{iron_ingot: "铁锭"}, "metal", "烧炼粗铁得到的金属。可做铁镐、盔甲或盾牌，3 块还能做一个桶。", "Metal smelted from raw iron. Craft pickaxes, armor and shields, or use 3 ingots to make a bucket."],
  [{gold_ingot: "金锭"}, "metal", "贵金属。可制作金苹果，也能与成年猪灵以物易物。", "A precious metal. Use it to craft golden apples or barter with adult piglins."],
  [{copper_ingot: "铜锭"}, "metal", "烧炼粗铜得到的金属。可做避雷针、望远镜或铜块。", "Smelted copper for lightning rods, spyglasses and copper blocks."],
  [{raw_iron: "粗铁", raw_gold: "粗金", raw_copper: "粗铜"}, "metal", "开采矿石获得的原料。用熔炉或高炉烧成金属锭，再用于合成。", "A raw metal from mining. Smelt it in a furnace or blast furnace to make an ingot."],
  [{iron_nugget: "铁粒", gold_nugget: "金粒"}, "metal", "金属小颗粒。将 9 粒同种金属合成为一块锭。", "Small pieces of metal. Combine 9 matching nuggets to make one ingot."],
  [{diamond: "钻石"}, "gem", "地下深处的稀有宝石。可做耐用的工具和盔甲，3 颗钻石配 2 根木棍能做钻石镐。", "A rare gem for durable tools and armor. Combine 3 diamonds and 2 sticks for a diamond pickaxe."],
  [{emerald: "绿宝石"}, "gem", "村民交易使用的货币，可换取物品或给信标选择效果。", "Currency for villager trades. Buy items or pay to activate a beacon effect."],
  [{lapis_lazuli: "青金石"}, "gem", "深蓝色矿物。可在附魔台附魔或制成蓝色染料。", "A blue mineral. Spend it at an enchanting table or craft blue dye."],
  [{quartz: "下界石英"}, "gem", "下界出产的矿物，可制作比较器、侦测器和石英建筑材料。", "A Nether mineral used in comparators, observers and quartz building blocks."],
  [{amethyst_shard: "紫水晶碎片"}, "gem", "开采成熟紫水晶簇得到。可合成望远镜或遮光玻璃。", "Mined from mature amethyst clusters. Craft spyglasses or tinted glass."],
  [{ancient_debris: "远古残骸"}, "block", "下界深处的稀有矿藏。用钻石镐或更好的镐挖取，烧炼成下界合金碎片。", "Rare Nether ore. Mine with a diamond or netherite pickaxe and smelt into netherite scrap."],
  [{netherite_scrap: "下界合金碎片"}, "metal", "烧炼远古残骸获得。4 片配 4 块金锭可制成下界合金锭。", "Smelted from ancient debris. Combine 4 scraps with 4 gold ingots to make a netherite ingot."],
  [{netherite_ingot: "下界合金锭", netherite_upgrade_smithing_template: "下界合金升级锻造模板"}, "metal", "在锻造台放入升级模板、钻石装备和下界合金锭，即可升级装备。", "At a smithing table, combine an upgrade template, diamond gear and a netherite ingot to upgrade the gear."],

  [{fishing_rod: "钓鱼竿"}, "tool", "用木棍和线制作。把浮标抛进水中，浮标下沉时收竿即可钓鱼。", "Made from sticks and string. Cast into water and reel in when the bobber dips."],
  [{bucket: "桶"}, "metal", "铁制容器。可以装水源、熔岩源、细雪，也能给牛挤奶。", "An iron container. Scoop up water, lava or powder snow, or milk a cow."],
  [{water_bucket: "水桶"}, "vial", "装有一格水源。可以灌溉耕地、熄火或帮助攀爬，水在下界会蒸发。", "A water source for irrigation, extinguishing fires or climbing. Water evaporates in the Nether."],
  [{lava_bucket: "熔岩桶"}, "vial", "装着熔岩的桶。可作为熔炉燃料烧炼 100 件物品，倒出时注意防火。", "A bucket of lava fuels 100 furnace operations. Poured lava poses a fire risk."],
  [{powder_snow_bucket: "细雪桶"}, "vial", "可放置一格细雪。走入其中会下沉，穿皮革靴子可站在表面。", "Places powder snow. Leather boots let you stand on it instead of sinking."],
  [{pufferfish_bucket: "河豚桶", salmon_bucket: "鲑鱼桶", cod_bucket: "鳕鱼桶", tropical_fish_bucket: "热带鱼桶", axolotl_bucket: "美西螈桶", tadpole_bucket: "蝌蚪桶"}, "vial", "装有活体水生动物的水桶。对目标位置使用即可放归水中。", "A live aquatic creature in water. Use the bucket to release it into a pool."],
  [{shears: "剪刀"}, "tool", "能给羊剪毛，也可完整采集树叶、藤蔓和蜘蛛网。", "Shear wool from sheep or collect leaves, vines and cobwebs intact."],
  [{flint_and_steel: "打火石", fire_charge: "火焰弹"}, "torch", "点火用具。可点燃营火或激活下界传送门，注意远离易燃建筑。", "Ignites campfires and Nether portals. Keep away from flammable buildings."],
  [{flint: "燧石"}, "block", "挖掘沙砾时有机会掉落。可制作箭或打火石。", "Sometimes drops from gravel. Craft arrows or flint and steel."],
  [{shield: "盾牌"}, "gear", "举起后可抵挡正面的许多攻击，适合防御骷髅的箭。", "Raise to block many frontal attacks, including skeleton arrows."],
  [{bow: "弓", crossbow: "弩"}, "gear", "使用箭的远程武器。拉弓或装填后瞄准远处目标发射。", "A ranged weapon. Load or draw it and fire arrows at distant targets."],
  [{arrow: "箭", tipped_arrow: "药箭", spectral_arrow: "光灵箭"}, "gear", "弓和弩的弹药。装在背包中即可供射击时消耗。", "Ammunition for bows and crossbows. Keep arrows in your inventory to fire them."],
  [{trident: "三叉戟"}, "gear", "溺尸有机会掉落的武器，可以近战或投掷。投出后记得回收。", "A rare drowned drop. Strike up close or throw it and retrieve it afterward."],
  [{mace: "重锤"}, "gear", "用沉重核心和旋风棒制作。下落时命中目标可发动粉碎攻击。", "Crafted from a heavy core and breeze rod. Hit a target while falling for a smash attack."],
  [{heavy_core: "沉重核心", breeze_rod: "旋风棒"}, "gear", "试炼密室的战利品。沉重核心和旋风棒组合可制成重锤。", "Trial chamber loot. Combine a heavy core with a breeze rod to craft a mace."],
  [{turtle_helmet: "海龟壳"}, "gear", "穿戴在头部，入水时可以短暂获得水下呼吸效果。", "Wear on the head for a short water breathing effect when diving."],
  [{wolf_armor: "狼铠", armadillo_scute: "犰狳鳞甲"}, "gear", "犰狳鳞甲能制作和修补狼铠，用于保护驯服的狼。", "Armadillo scutes craft and repair wolf armor to protect a tamed wolf."],
  [{turtle_scute: "海龟鳞甲"}, "gear", "幼年海龟长大时掉落。5 片可以合成能戴在头上的海龟壳。", "Dropped by a turtle growing up. Use 5 to craft a wearable turtle shell."],
  [{elytra: "鞘翅"}, "gear", "穿在胸甲栏的滑翔装备。下落时展开滑翔，可以用烟花火箭加速。", "Wear in the chest slot. Glide while falling and boost with firework rockets."],
  [{phantom_membrane: "幻翼膜"}, "gear", "幻翼掉落的材料。可修复鞘翅，也能酿造缓降药水。", "A phantom drop for repairing elytra or brewing slow falling potions."],
  [{totem_of_undying: "不死图腾"}, "gear", "拿在主手或副手时可挡下一次通常会致命的伤害，触发后消耗。", "Hold in either hand to survive most fatal hits. Consumed on activation."],
  [{saddle: "鞍"}, "gear", "装在可骑乘的动物身上，便于骑行。例如给驯服的马装鞍后即可控制方向。", "Equip a rideable animal. A saddled, tamed horse can be steered."],
  [{carrot_on_a_stick: "胡萝卜钓竿", warped_fungus_on_a_stick: "诡异菌钓竿"}, "tool", "骑乘时的引导工具。胡萝卜引导猪，诡异菌引导炽足兽。", "A steering tool for riders. Carrots guide pigs and warped fungi guide striders."],
  [{lead: "拴绳"}, "other", "可牵引多种动物，或把它们拴在栅栏上。", "Lead many kinds of animals or tether them to a fence."],
  [{name_tag: "命名牌"}, "other", "在铁砧上写好名字后，对生物使用即可命名。", "Rename at an anvil, then use it on a creature to give it a name."],
  [{book: "书"}, "other", "由纸和皮革制成。可做书架、附魔台，也能直接在附魔台上附魔。", "Craft from paper and leather. Make bookshelves or enchanting tables, or enchant the book itself."],
  [{enchanted_book: "附魔书"}, "other", "存有附魔的书。放入铁砧，将附魔转移到兼容的工具、武器或盔甲上。", "Stores enchantments. Use an anvil to apply them to compatible tools, weapons or armor."],
  [{writable_book: "书与笔", written_book: "成书"}, "other", "可记录和分享文字。书与笔签名后成为成书，内容不再能编辑。", "Record and share text. Signing a book and quill makes a finished book that can no longer be edited."],
  [{paper: "纸"}, "other", "把 3 根甘蔗横排合成。可用于制作书、地图和烟花火箭。", "Line up 3 sugar cane to make paper for books, maps and firework rockets."],
  [{leather: "皮革", rabbit_hide: "兔子皮"}, "other", "4 张兔子皮可以合成 1 张皮革。皮革可用来做书或皮革装备。", "Combine 4 rabbit hides for one leather. Use leather for books and leather gear."],
  [{map: "空地图", filled_map: "地图"}, "other", "记录走过的地形。先使用空地图，再拿着地图探索，就能逐步填充画面。", "Use an empty map to start it, then hold the map as you travel to chart terrain."],
  [{compass: "指南针"}, "other", "普通指南针在主世界指向世界出生点。对磁石使用可绑定新的方向。", "Normally points to world spawn in the Overworld. Use on a lodestone to bind it to that location."],
  [{recovery_compass: "追溯指针"}, "other", "指向持有者上次死亡的位置。处在其他维度时指针会乱转。", "Points to the holder’s last death location. Spins if it is in a different dimension."],
  [{clock: "时钟"}, "other", "显示主世界的昼夜变化，在地下也能判断天色。", "Shows the Overworld day and night cycle, even underground."],
  [{spyglass: "望远镜"}, "tool", "由铜锭和紫水晶碎片制作，举起后放大远处的景物。", "Made of copper and amethyst. Hold it up to zoom in on distant scenery."],
  [{composter: "堆肥桶", bone_meal: "骨粉"}, "plant", "把植物投入堆肥桶可获得骨粉，用在作物或树苗上能加快生长。", "Compost plants to produce bone meal. Apply it to crops or saplings to speed growth."],
  [{bone: "骨头"}, "other", "骷髅常掉落的材料，可驯服狼或拆成 3 份骨粉。", "A common skeleton drop. Tame wolves or craft 3 bone meal."],
  [{string: "线"}, "other", "蜘蛛常掉落的纤维。可做钓鱼竿、弓或羊毛，也可铺成绊线。", "A common spider drop. Craft fishing rods, bows or wool, or place as tripwire."],
  [{feather: "羽毛"}, "other", "鸡常掉落的材料。可做箭，也可以和墨囊、书一起制作书与笔。", "A chicken drop for arrows or for making a book and quill with an ink sac and a book."],
  [{slime_ball: "黏液球"}, "other", "史莱姆掉落的黏性材料。可做黏性活塞、拴绳或黏液块。", "A sticky slime drop for sticky pistons, leads and slime blocks."],
  [{ender_pearl: "末影珍珠"}, "gem", "末影人可能掉落。投掷后会传送到落点并受伤，也能用来合成末影之眼。", "An enderman drop. Throw to teleport to the impact point at a health cost, or craft an eye of ender."],
  [{ender_eye: "末影之眼"}, "gem", "抛出可指示要塞的方向，放入末地传送门框架可以激活传送门。", "Throw to locate a stronghold or insert into an End portal frame to activate the portal."],
  [{blaze_rod: "烈焰棒", blaze_powder: "烈焰粉"}, "torch", "一根烈焰棒可制成 2 份烈焰粉，用于酿造台供能或合成末影之眼。", "One blaze rod makes 2 blaze powder. Fuel a brewing stand or craft eyes of ender."],
  [{potion: "药水"}, "vial", "可以饮用的瓶装药水。具体功效和持续时间请查看游戏内的物品提示。", "A drinkable potion. Check its in-game tooltip for the exact effect and duration."],
  [{splash_potion: "喷溅药水", lingering_potion: "滞留药水"}, "vial", "投掷后能影响附近生物的药水。使用前先在游戏内核对具体效果。", "A throwable potion affecting nearby creatures. Check the exact effect in game before use."],
  [{glass_bottle: "玻璃瓶"}, "vial", "空瓶。可装水用于酿造，也可采集蜂蜜或龙息。", "An empty bottle. Collect water for brewing, honey or dragon’s breath."],
  [{brewing_stand: "酿造台", nether_wart: "下界疣"}, "vial", "以烈焰粉为燃料，在酿造台用下界疣和水瓶制作粗制的药水，再加入效果原料。", "Fuel a brewing stand with blaze powder. Add nether wart to water bottles for awkward potions, then brew an effect."],
  [{ghast_tear: "恶魂之泪", fermented_spider_eye: "发酵蛛眼", magma_cream: "岩浆膏", glistering_melon_slice: "闪烁的西瓜片", rabbit_foot: "兔子脚", glowstone_dust: "荧石粉", dragon_breath: "龙息"}, "vial", "酿造原料。放到酿造台上格，与下方合适的药水搭配，改变药水的效果或形式。", "A brewing ingredient. Place above compatible potions in a brewing stand to change their effect or form."],
  [{gunpowder: "火药"}, "other", "可合成烟花火箭和 TNT，也能将普通药水酿成喷溅药水。", "Craft rockets or TNT, or brew a regular potion into a splash potion."],
  [{firework_rocket: "烟花火箭", firework_star: "烟火之星"}, "torch", "烟花火箭能为鞘翅滑翔加速。含烟火之星的火箭会爆炸，可能伤到使用者。", "Rockets boost elytra flight. Adding a firework star causes an explosion that can hurt the user."],
  [{chorus_fruit: "紫颂果"}, "food", "来自末地的果实。吃下会随机传送一小段距离，也可烧制成爆裂紫颂果。", "An End fruit that teleports the eater a short distance. Smelt to get popped chorus fruit."],
  [{popped_chorus_fruit: "爆裂紫颂果"}, "other", "紫颂果烧制后的材料，用来制作紫珀块或末地烛。", "Smelted chorus fruit for crafting purpur blocks or end rods."],
  [{nautilus_shell: "鹦鹉螺壳", heart_of_the_sea: "海洋之心", conduit: "潮涌核心"}, "gem", "用 8 个鹦鹉螺壳围住海洋之心合成潮涌核心。在水下用海晶石框架激活，可辅助呼吸和采掘。", "Surround a heart of the sea with 8 nautilus shells to make a conduit. Activate underwater with a prismarine frame for breathing and faster mining."],
  [{shulker_shell: "潜影壳"}, "other", "潜影贝掉落的外壳。把箱子夹在两个潜影壳之间，制成便携潜影盒。", "A shulker drop. Place a chest between two shells to make a portable shulker box."],
  [{nether_star: "下界之星", beacon: "信标"}, "gem", "下界之星可合成信标。将信标放在矿物块金字塔顶部，为附近玩家提供效果。", "Craft a beacon with a Nether star. Place the beacon on a mineral block pyramid to grant nearby effects."],
  [{brush: "刷子", suspicious_sand: "可疑的沙子", suspicious_gravel: "可疑的沙砾"}, "tool", "对可疑的沙子或沙砾持续使用刷子，可以取出埋藏的物品。直接挖碎会损失藏品。", "Keep brushing suspicious sand or gravel to uncover buried items. Breaking it destroys the find."],
  [{trial_key: "试炼钥匙", ominous_trial_key: "不祥试炼钥匙", vault: "宝库"}, "metal", "试炼密室的奖励机制。普通和不祥钥匙分别开启对应的宝库，每人每座宝库限一次。", "Trial keys open matching regular or ominous vaults in trial chambers. Each player can unlock each vault once."],
  [{echo_shard: "回响碎片"}, "gem", "远古城市宝箱中的材料。8 片围住指南针即可合成追溯指针。", "Ancient city loot. Surround a compass with 8 shards to craft a recovery compass."],
  [{disc_fragment_5: "唱片残片 5"}, "other", "远古城市中找到的碎片。集齐 9 片可以合成音乐唱片 5。", "A fragment from an ancient city. Combine 9 to craft music disc 5."],
  [{wind_charge: "风弹"}, "other", "投出后产生风爆，可击退生物或辅助向上跳跃。", "Throw to burst a gust of wind that pushes creatures or boosts a jump."],
  [{experience_bottle: "附魔之瓶"}, "vial", "投向地面会释放经验球，可用来积累附魔所需的经验。", "Throw at the ground to release experience orbs for enchanting."],
  [{ominous_bottle: "不祥之瓶"}, "vial", "喝下获得不祥之兆，进入村庄或靠近试炼刷怪笼可能触发战斗。", "Drinking grants Bad Omen. Entering a village or approaching a trial spawner may trigger combat."],
  [{goat_horn: "山羊角"}, "other", "可吹响的号角。声音能传到远处，适合发出集结信号。", "Blow a horn heard from afar to signal a group."],

  [{stone: "石头"}, "block", "天然岩层中常见的方块。可烧成平滑石头，也能切成石砖、楼梯和台阶。", "Common natural rock. Smelt into smooth stone or cut into stone bricks, stairs and slabs."],
  [{cobblestone: "圆石"}, "block", "用镐挖石头常见的掉落物。可做石制工具，8 块围一圈还能合成熔炉。", "A common drop from mining stone. Craft stone tools or arrange 8 in a ring for a furnace."],
  [{dirt: "泥土", grass_block: "草方块", coarse_dirt: "砂土", rooted_dirt: "缠根泥土", podzol: "灰化土", mycelium: "菌丝", dirt_path: "土径"}, "block", "地表土壤，适合平整地面、铺设步道或填补坑洞。用锹挖掘更快。", "Surface soil for landscaping, paths and filling gaps. Dig faster with a shovel."],
  [{farmland: "耕地"}, "plant", "用锄整理土壤获得。附近放水保持湿润，再播种小麦等作物。", "Till soil with a hoe. Keep water nearby to hydrate it and plant crops such as wheat."],
  [{sand: "沙子", red_sand: "红沙"}, "block", "会下落的沙粒方块。可烧成玻璃，也能合成对应的砂岩。", "A falling block. Smelt into glass or combine into matching sandstone."],
  [{gravel: "沙砾"}, "block", "会下落的松散方块。挖掘有机会取得燧石，也可混合沙子和染料制作混凝土粉末。", "A falling block. Dig for flint or mix with sand and dye to make concrete powder."],
  [{mud: "泥巴", packed_mud: "泥坯", mud_bricks: "泥砖"}, "block", "用泥巴和小麦做成泥坯，再用 4 个泥坯合成泥砖，用于墙面和地面。", "Mix mud and wheat for packed mud. Craft 4 packed mud into mud bricks for floors and walls."],
  [{clay: "黏土块", clay_ball: "黏土球", brick: "红砖"}, "block", "挖黏土块可得黏土球，烧成红砖后能做花盆和砖块。", "Dig clay for clay balls. Smelt the balls into bricks for flower pots and brick blocks."],
  [{obsidian: "黑曜石"}, "block", "水触及熔岩源可形成黑曜石。用钻石镐或下界合金镐采集，可建下界传送门。", "Water touching a lava source can form obsidian. Mine with a diamond or netherite pickaxe to build Nether portals."],
  [{crying_obsidian: "哭泣的黑曜石", respawn_anchor: "重生锚"}, "block", "哭泣的黑曜石和荧石可合成重生锚。在下界充能并设置重生点，在其他维度使用会爆炸。", "Craft a respawn anchor from crying obsidian and glowstone. Use it in the Nether to set spawn. Using it elsewhere causes an explosion."],
  [{ice: "冰", packed_ice: "浮冰", blue_ice: "蓝冰"}, "block", "表面光滑的方块，可铺设冰道让船快速滑行。普通冰靠近热光源会融化。", "Slippery blocks for fast boat tracks. Ordinary ice melts near bright light sources."],
  [{snow: "雪层", snow_block: "雪块", snowball: "雪球"}, "block", "用锹收集雪可得到雪球。雪球可以投掷，4 个还能做成一块雪块。", "Collect snow with a shovel for snowballs. Throw them or combine 4 into a snow block."],
  [{sponge: "海绵", wet_sponge: "湿海绵"}, "block", "干海绵可吸收周围的水，湿海绵可以在熔炉中烘干再用。", "Dry sponges absorb nearby water. Dry wet sponges in a furnace for reuse."],
  [{glass: "玻璃", glass_pane: "玻璃板", tinted_glass: "遮光玻璃"}, "block", "透明建材，适合做窗户和观察室。遮光玻璃还能阻挡光线。", "Transparent material for windows and viewing rooms. Tinted glass also blocks light."],
  [{lantern: "灯笼", soul_lantern: "灵魂灯笼", soul_torch: "灵魂火把", sea_lantern: "海晶灯", jack_o_lantern: "南瓜灯", glowstone: "荧石", end_rod: "末地烛", shroomlight: "菌光体", ochre_froglight: "赭黄蛙明灯", verdant_froglight: "青翠蛙明灯", pearlescent_froglight: "珠光蛙明灯", light: "光源方块"}, "torch", "放置后持续发光的光源。可照亮室内、道路或标记入口。", "A steady light source for interiors, paths and marking entrances."],
  [{campfire: "营火", soul_campfire: "灵魂营火"}, "torch", "点燃后可同时烹调最多 4 份食物，也可以用烟雾安抚蜜蜂。", "Cook up to 4 foods at once on a lit fire or calm bees with smoke."],
  [{ladder: "梯子", scaffolding: "脚手架"}, "wood", "可攀爬的建筑构件，适合在不同楼层之间上下移动。", "A climbable structure for moving between floors or reaching a build."],
  [{bookshelf: "书架"}, "wood", "把书架与附魔台间隔一格摆放，可提高附魔等级。最多需要 15 个书架。", "Leave a one-block gap around an enchanting table and add up to 15 bookshelves for stronger enchantments."],
  [{chiseled_bookshelf: "雕纹书架", lectern: "讲台"}, "wood", "用于存放书籍的家具。雕纹书架可收纳 6 本书，讲台则可展示一本打开的书。", "Furniture for books. Chiseled shelves hold 6 books and lecterns display one open book."],
  [{enchanting_table: "附魔台"}, "other", "消耗经验和青金石为装备或书附魔。周围放置书架可以提高可选等级。", "Spend experience and lapis lazuli to enchant gear or books. Nearby bookshelves unlock higher levels."],
  [{anvil: "铁砧", chipped_anvil: "开裂的铁砧", damaged_anvil: "损坏的铁砧"}, "metal", "消耗经验修复装备、合并附魔或给物品改名。多次使用后可能损坏。", "Spend experience to repair, combine or rename gear. Anvils wear down with use."],
  [{loom: "织布机"}, "wood", "把旗帜和染料放入织布机，在旗面添加图案。", "Combine a banner with dye in a loom to add patterns."],
  [{cartography_table: "制图台"}, "wood", "可用纸扩大地图范围，也能复制地图或用玻璃板锁定地图。", "Expand a map with paper, duplicate it or lock it with a glass pane."],
  [{grindstone: "砂轮"}, "block", "修复成对的同类装备或移除普通附魔。诅咒无法用砂轮清除。", "Combine matching equipment to repair it or remove non-curse enchantments."],
  [{smithing_table: "锻造台"}, "metal", "搭配锻造模板升级钻石装备，或为盔甲添加纹饰。", "Use smithing templates to upgrade diamond gear or decorate armor."],
  [{stonecutter: "切石机"}, "block", "把单块石材直接切成台阶、楼梯或装饰变种，便于按需加工。", "Cut one stone block at a time into slabs, stairs or decorative variants."],
  [{fletching_table: "制箭台"}, "wood", "村民的工作站点。可供符合条件的失业村民成为制箭师。", "A job site that lets an eligible unemployed villager become a fletcher."],
  [{cauldron: "炼药锅"}, "metal", "能储存水、熔岩或细雪。装水后还可清洗染色的皮革装备。", "Holds water, lava or powder snow. Water can also wash dye out of leather gear."],
  [{bee_nest: "蜂巢", beehive: "蜂箱"}, "box", "蜜蜂的住所。装满蜂蜜后，可在下方放营火，再用瓶子或剪刀采集。", "A home for bees. When full, calm bees with a campfire below and collect with a bottle or shears."],
  [{bell: "钟"}, "metal", "村庄的集结点。敲响后可提醒附近村民躲入室内。", "A village meeting point. Ring it to warn nearby villagers to take shelter."],
  [{lodestone: "磁石"}, "block", "对磁石使用指南针，可让指针在同一维度内指向这里。", "Use a compass on the lodestone to make it point here while in the same dimension."],
  [{armor_stand: "盔甲架", painting: "画", item_frame: "物品展示框", glow_item_frame: "荧光物品展示框", flower_pot: "花盆"}, "wood", "陈设用的装饰品，适合布置居室、展示区或收藏室。", "A furnishing for decorating rooms, displays and collections."],
  [{jukebox: "唱片机"}, "wood", "放入音乐唱片即可播放，再次使用可以取出唱片。", "Insert a music disc to play it. Use again to eject the disc."],
  [{redstone: "红石粉"}, "other", "可铺在方块上连接红石电路。信号每传一格衰减一级，可用中继器延长。", "Lay as redstone wire. Signal strength drops one level per block. Add a repeater to extend the line."],
  [{redstone_torch: "红石火把", redstone_block: "红石块", lever: "拉杆"}, "torch", "红石信号源。放在机关或红石线旁，可为相邻电路供电。", "A redstone power source. Place beside a mechanism or wire to power a nearby circuit."],
  [{redstone_lamp: "红石灯"}, "torch", "接入红石信号就能点亮的灯，可用拉杆控制照明。", "Lights up when powered. Use a lever to switch the light on and off."],
  [{piston: "活塞", sticky_piston: "黏性活塞"}, "block", "通电后推动方块。黏性活塞缩回时还能拉回前方的方块。", "Pushes blocks when powered. A sticky piston can pull a block back as it retracts."],
  [{repeater: "红石中继器", comparator: "红石比较器"}, "other", "红石电路元件。中继器延时并增强信号，比较器可读取容器的装满程度。", "Repeaters delay and refresh signals. Comparators can measure how full a container is."],
  [{daylight_detector: "阳光探测器", observer: "侦测器", target: "标靶", tripwire_hook: "绊线钩", sculk_sensor: "幽匿感测体", calibrated_sculk_sensor: "校频幽匿感测体", trapped_chest: "陷阱箱"}, "other", "感应装置，触发时能输出红石信号，用来控制门、灯或提示机关。", "A sensor that outputs a redstone signal when triggered. Connect it to a door, lamp or alarm."],
  [{hopper: "漏斗"}, "metal", "从上方吸入物品，再传给出口指向的容器，可搭建自动收集装置。", "Collects items from above and moves them into the container at its outlet for automatic storage."],
  [{dispenser: "发射器", dropper: "投掷器", crafter: "合成器"}, "block", "由红石脉冲触发的容器。发射器可使用部分物品，投掷器输出物品，合成器按配方制作。", "A pulse-driven container. Dispensers use some items, droppers eject them and crafters craft a recipe."],
  [{note_block: "音符盒"}, "wood", "收到红石脉冲会发出音符。可调音高，底下的方块决定音色。", "Plays a note on a redstone pulse. Tune the pitch and change the block beneath for different instruments."],
  [{lightning_rod: "避雷针"}, "metal", "能把附近的雷击引向自身。可放在远离易燃物的高处保护建筑。", "Attracts nearby lightning. Mount high and away from flammable blocks to protect a build."],
  [{tnt: "TNT 炸药"}, "block", "能被火或红石信号点燃的爆炸物，会伤害周围生物并破坏方块。", "An explosive primed by fire or redstone. Its blast damages nearby creatures and blocks."],
  [{slime_block: "黏液块", honey_block: "蜂蜜块"}, "block", "可随活塞带动相邻方块，适合制作移动平台或机械门。", "Can move adjacent blocks with a piston. Useful in moving platforms and mechanical doors."],
  [{rail: "铁轨", powered_rail: "动力铁轨", detector_rail: "探测铁轨", activator_rail: "激活铁轨"}, "metal", "矿车行驶的轨道。可搭配动力铁轨加速，也能用探测铁轨感应矿车。", "A track for minecarts. Add powered rails for speed or detector rails to sense passing carts."],
  [{minecart: "矿车", chest_minecart: "运输矿车", hopper_minecart: "漏斗矿车", furnace_minecart: "动力矿车", tnt_minecart: "TNT 矿车", command_block_minecart: "命令方块矿车"}, "metal", "放在铁轨上行驶的载具。普通矿车可以载人，特殊矿车则承载容器或机关。", "A vehicle for rails. Regular carts carry riders and special carts carry containers or mechanisms."],
  [{ink_sac: "墨囊", glow_ink_sac: "荧光墨囊"}, "other", "用于调整告示牌文字。荧光墨囊让文字发亮，普通墨囊可取消发光。", "Use on signs. Glow ink makes lettering glow and ordinary ink removes that glow."],
  [{bone_block: "骨块", dried_kelp_block: "干海带块", honeycomb_block: "蜜脾块", resin_block: "树脂块", amethyst_block: "紫水晶块"}, "block", "紧密拼合的材质方块，适合铺设有纹理的墙面、地板或装饰边框。", "A textured material block for walls, patterned floors or trim."],
  [{coal_block: "煤炭块", raw_iron_block: "粗铁块", raw_gold_block: "粗金块", raw_copper_block: "粗铜块", iron_block: "铁块", gold_block: "金块", diamond_block: "钻石块", netherite_block: "下界合金块", emerald_block: "绿宝石块", lapis_block: "青金石块"}, "block", "由 9 份同类原料压成的储存方块。需要时放入合成格即可拆回原料。", "A storage block made of 9 matching materials. Place in the crafting grid to unpack it."],

  [{granite:"花岗岩", diorite:"闪长岩", andesite:"安山岩", deepslate:"深板岩", cobbled_deepslate:"深板岩圆石", tuff:"凝灰岩", blackstone:"黑石", sandstone:"砂岩", red_sandstone:"红砂岩", end_stone:"末地石", basalt:"玄武岩", calcite:"方解石", bedrock:"基岩", reinforced_deepslate:"强化深板岩"}, "block", "质地坚硬的岩石方块。适合铺设路面、地基和石质墙面。", "A hard rock block for paths, foundations and stone walls."],
  [{polished_granite:"磨制花岗岩", polished_diorite:"磨制闪长岩", polished_andesite:"磨制安山岩", polished_deepslate:"磨制深板岩", chiseled_tuff:"雕纹凝灰岩", polished_tuff:"磨制凝灰岩", tuff_bricks:"凝灰岩砖", chiseled_tuff_bricks:"雕纹凝灰岩砖", chiseled_sandstone:"雕纹砂岩", cut_sandstone:"切制砂岩", smooth_red_sandstone:"平滑红砂岩", smooth_sandstone:"平滑砂岩", smooth_stone:"平滑石头", bricks:"红砖块", mossy_cobblestone:"苔石", polished_basalt:"磨制玄武岩", smooth_basalt:"平滑玄武岩", stone_bricks:"石砖", mossy_stone_bricks:"苔石砖", cracked_stone_bricks:"裂纹石砖", chiseled_stone_bricks:"雕纹石砖", deepslate_bricks:"深板岩砖", cracked_deepslate_bricks:"裂纹深板岩砖", deepslate_tiles:"深板岩瓦", cracked_deepslate_tiles:"裂纹深板岩瓦", chiseled_deepslate:"雕纹深板岩", end_stone_bricks:"末地石砖", chiseled_red_sandstone:"雕纹红砂岩", cut_red_sandstone:"切制红砂岩", gilded_blackstone:"镶金黑石", polished_blackstone:"磨制黑石", chiseled_polished_blackstone:"雕纹磨制黑石", polished_blackstone_bricks:"磨制黑石砖", cracked_polished_blackstone_bricks:"裂纹磨制黑石砖"}, "block", "有特定纹理的石质建材。与原石交替铺设，可给墙面、路面和柱子增加层次。", "Textured masonry. Alternate with plain stone for patterned walls, paths or pillars."],
  [{terracotta:"陶瓦"}, "block", "烧炼黏土块获得。可以配合染料制成各色陶瓦，适合铺地和装饰墙面。", "Smelt clay and combine the result with dye to create colored terracotta for floors and walls."],
  [{quartz_block:"石英块", smooth_quartz:"平滑石英块", chiseled_quartz_block:"雕纹石英块", quartz_bricks:"石英砖", quartz_pillar:"石英柱", purpur_block:"紫珀块", purpur_pillar:"紫珀柱"}, "block", "色泽明亮的建筑材料，适合装饰柱面、门框和室内墙面。", "A bright building material for columns, door frames and interior walls."],
  [{netherrack:"下界岩", nether_brick:"下界砖", nether_bricks:"下界砖块",cracked_nether_bricks:"裂纹下界砖块", chiseled_nether_bricks:"雕纹下界砖块", nether_brick_fence:"下界砖栅栏", red_nether_bricks:"红色下界砖块"}, "block", "下界风格的建筑材料。可先烧炼下界岩得到下界砖，再制成砖块或围栏。", "Nether masonry. Smelt netherrack for bricks, then craft brick blocks or fencing."],
  [{resin_clump:"树脂团",resin_brick:"树脂砖",resin_bricks:"树脂砖块",chiseled_resin_bricks:"雕纹树脂砖块"}, "block", "苍白之园的建筑材料。可烧炼树脂团获得树脂砖，用来制作橙色砖块。", "A pale garden building material. Smelt resin clumps into bricks for orange masonry."],
  [{prismarine:"海晶石", prismarine_bricks:"海晶石砖",dark_prismarine:"暗海晶石",prismarine_shard:"海晶碎片",prismarine_crystals:"海晶砂粒"}, "gem", "与海底神殿有关的材料。海晶碎片可制成海晶石，与海晶砂粒搭配还能制作海晶灯。", "Ocean monument material. Shards make prismarine and combine with crystals to make sea lanterns."],
  [{infested_stone:"虫蚀石头",infested_cobblestone:"虫蚀圆石",infested_stone_bricks:"虫蚀石砖",infested_mossy_stone_bricks:"虫蚀苔石砖",infested_cracked_stone_bricks:"虫蚀裂纹石砖",infested_chiseled_stone_bricks:"虫蚀雕纹石砖",infested_deepslate:"虫蚀深板岩"}, "block", "藏有蠹虫的仿石方块。可以用于机关，普通挖掘可能释放蠹虫。", "A stone lookalike hiding silverfish. Use in traps. Mining it can release the insects."],
  [{budding_amethyst:"紫水晶母岩",small_amethyst_bud:"小型紫晶芽",medium_amethyst_bud:"中型紫晶芽",large_amethyst_bud:"大型紫晶芽",amethyst_cluster:"紫水晶簇"}, "gem", "紫晶芽在母岩表面生长。等它长成紫水晶簇再采集，才能取得紫水晶碎片。", "Buds grow on budding amethyst. Wait for a mature cluster before harvesting shards."],
  [{pointed_dripstone:"滴水石锥",dripstone_block:"滴水石块"}, "block", "洞穴中的石质材料。悬挂的滴水石锥可用于向下方炼药锅收集水或熔岩。", "A cave formation. Hang pointed dripstone over a cauldron to collect water or lava from a source above."],
  [{soul_sand:"灵魂沙",soul_soil:"灵魂土"}, "block", "下界土壤。可以点燃蓝色灵魂火，也可配合木棍和煤炭制作灵魂火把。", "Nether soil for blue soul fire. Combine with a stick and coal to craft soul torches."],
  [{magma_block:"岩浆块"}, "block", "会灼伤站在上方生物的方块。在水下可形成向下的气泡柱。", "A hot block that hurts creatures standing on it. Creates a downward bubble column underwater."],
  [{bamboo:"竹子",bamboo_block:"竹块",stripped_bamboo_block:"去皮竹块",bamboo_mosaic:"竹马赛克"}, "wood", "生长很快的竹材。9 根竹子合成竹块，可继续加工成竹板和竹马赛克。", "Fast-growing timber. Craft 9 bamboo into a bamboo block and process into planks or mosaic."],
  [{crimson_stem:"绯红菌柄",warped_stem:"诡异菌柄",stripped_crimson_stem:"去皮绯红菌柄",stripped_warped_stem:"去皮诡异菌柄",stripped_crimson_hyphae:"去皮绯红菌核",stripped_warped_hyphae:"去皮诡异菌核",crimson_hyphae:"绯红菌核",warped_hyphae:"诡异菌核"}, "wood", "来自下界的木质材料。可加工成不会燃烧的木板，适合靠近火源的建筑。", "Nether timber. Turn it into fireproof planks for building near fire."],
  [{mangrove_propagule:"红树胎生苗"}, "plant", "可种在合适的土壤或水下泥土中，长成红树。", "Plant in suitable soil or underwater dirt to grow a mangrove tree."],
  [{dandelion:"蒲公英",open_eyeblossom:"张开的眼眸花",closed_eyeblossom:"闭合的眼眸花",poppy:"虞美人",blue_orchid:"兰花",allium:"绒球葱",azure_bluet:"蓝花美耳草",red_tulip:"红色郁金香",orange_tulip:"橙色郁金香",white_tulip:"白色郁金香",pink_tulip:"粉红色郁金香",oxeye_daisy:"滨菊",cornflower:"矢车菊",lily_of_the_valley:"铃兰",torchflower:"火把花",pitcher_plant:"瓶子草",sunflower:"向日葵",lilac:"丁香",rose_bush:"玫瑰丛",peony:"牡丹",pink_petals:"粉红色花簇",wildflowers:"野花",cactus_flower:"仙人掌花"}, "plant", "可种植的花卉。用于布置花园，也可以放入合成格制作染料。", "A flower for decorating gardens. Put it in a crafting grid to obtain dye."],
  [{wither_rose:"凋灵玫瑰"}, "plant", "可以制成黑色染料。接触花朵会受到凋零伤害，布置时应远离通道。", "A source of black dye. Contact can inflict Wither, so keep away from paths."],
  [{azalea_leaves:"杜鹃树叶",flowering_azalea_leaves:"盛开的杜鹃树叶",short_grass:"矮草丛",fern:"蕨",bush:"灌木丛",azalea:"杜鹃花丛",flowering_azalea:"盛开的杜鹃花丛",dead_bush:"枯萎的灌木",firefly_bush:"萤火虫灌木丛",short_dry_grass:"矮枯草丛",tall_dry_grass:"高枯草丛",spore_blossom:"孢子花",leaf_litter:"落叶",moss_carpet:"苔藓地毯",moss_block:"苔藓块",pale_moss_carpet:"苍白苔藓地毯",pale_hanging_moss:"垂根苍白苔藓",pale_moss_block:"苍白苔藓块",hanging_roots:"垂根",big_dripleaf:"大型垂滴叶",small_dripleaf:"小型垂滴叶",mangrove_roots:"红树根",muddy_mangrove_roots:"沾泥的红树根",tall_grass:"高草丛",large_fern:"大型蕨",glow_lichen:"发光地衣"}, "plant", "自然景观装饰。可在合适的表面摆放，为花园、洞穴或小径增添植被。", "Natural decoration. Place on a suitable surface to add greenery to gardens, caves and trails."],
  [{brown_mushroom:"棕色蘑菇",red_mushroom:"红色蘑菇"}, "plant", "喜欢阴暗处的菌类。把红色蘑菇、棕色蘑菇和碗放进合成格可做蘑菇煲。", "Grows in the shade. Craft a red mushroom, a brown mushroom and a bowl into mushroom stew."],
  [{brown_mushroom_block:"棕色蘑菇方块",red_mushroom_block:"红色蘑菇方块",mushroom_stem:"蘑菇柄"}, "block", "巨型蘑菇的一部分。可用精准采集工具取得，搭建带斑点或条纹的建筑。", "Part of a giant mushroom. Harvest with Silk Touch for spotted or striped builds."],
  [{seagrass:"海草",sea_pickle:"海泡菜",lily_pad:"睡莲"}, "plant", "水生景观植物，可用于布置池塘和水族箱。", "Aquatic decoration for ponds and aquariums."],
  [{kelp:"海带"}, "plant", "水下生长的植物，可烧成干海带食用，干海带块也能用作燃料。", "An underwater plant. Smelt into edible dried kelp or make dried kelp blocks for fuel."],
  [{cactus:"仙人掌"}, "plant", "在沙地生长，触碰会受到伤害。可在熔炉中烧成绿色染料。", "Grows on sand and hurts on contact. Smelt into green dye."],
  [{chorus_plant:"紫颂植物",chorus_flower:"紫颂花"}, "plant", "来自末地的植物。把紫颂花种在末地石上，可培育紫颂植物并收获紫颂果。", "Plant a chorus flower on end stone to grow chorus plants and harvest chorus fruit."],
  [{crimson_nylium:"绯红菌岩",warped_nylium:"诡异菌岩",crimson_fungus:"绯红菌",warped_fungus:"诡异菌",crimson_roots:"绯红菌索",warped_roots:"诡异菌索",nether_sprouts:"下界苗",nether_wart_block:"下界疣块",warped_wart_block:"诡异疣块"}, "plant", "下界菌林的景观材料。将菌种在对应的菌岩上并使用骨粉，可培育巨型菌。", "Nether forest material. Plant the corresponding fungus on matching nylium and apply bone meal to grow a huge fungus."],
  [{vine:"藤蔓",weeping_vines:"垂泪藤",twisting_vines:"缠怨藤"}, "plant", "能攀爬的藤类植物。可用来布置垂直通道或装饰高墙。", "A climbable vine for vertical routes or decorating tall walls."],
  [{cobweb:"蜘蛛网"}, "other", "能减慢穿过它的生物。用剪刀收集蜘蛛网，或用剑破坏取得线。", "Slows creatures passing through. Use shears to collect the web or a sword to get string."],
  [{iron_bars:"铁栏杆",chain:"锁链"}, "metal", "细长的金属建筑构件，适合布置围栏、吊灯或桥梁。", "Thin metal building material for railings, hanging fixtures or bridges."],
  [{carved_pumpkin:"雕刻南瓜",skeleton_skull:"骷髅头颅",wither_skeleton_skull:"凋灵骷髅头颅",player_head:"玩家头颅",zombie_head:"僵尸的头",creeper_head:"苦力怕的头",dragon_head:"龙首",piglin_head:"猪灵的头"}, "gear", "可以放在方块上展示，也能戴在头部作为装扮。", "Display it on a block or wear it in the head slot as a costume."],
  [{sculk:"幽匿块",sculk_vein:"幽匿脉络",sculk_catalyst:"幽匿催发体",sculk_shrieker:"幽匿尖啸体"}, "block", "深暗之域的方块，适合暗色装饰。自然生成的尖啸体被触发后可能引来监守者。", "A deep dark block for dark decoration. Triggering natural shriekers can attract a warden."],
  [{spawner:"刷怪笼",trial_spawner:"试炼刷怪笼",creaking_heart:"嘎枝之心"}, "block", "满足环境条件时能生成生物的特殊方块。靠近时先留意周围的敌对生物。", "A special block that can spawn creatures under the right conditions. Watch for hostiles nearby."],
  [{turtle_egg:"海龟蛋",sniffer_egg:"嗅探兽蛋",frogspawn:"青蛙卵"}, "plant", "会孵化幼体。海龟蛋需要沙地，嗅探兽蛋放在苔藓块上孵化更快，青蛙卵则需要水面。", "Hatches young creatures. Turtle eggs need sand, sniffer eggs hatch faster on moss and frogspawn needs water."],
  [{end_portal_frame:"末地传送门框架"}, "block", "末地传送门的边框。在要塞找到完整框架，补齐末影之眼即可开启。", "The rim of an End portal. Find a full frame in a stronghold and insert the missing eyes of ender."],
  [{dragon_egg:"龙蛋"}, "block", "首次击败末影龙后出现的纪念品，可以陈列。触碰时可能瞬移。", "A trophy from defeating the Ender Dragon. Display it carefully as it teleports when touched."],
  [{end_crystal:"末地水晶"}, "gem", "与末影龙相关的水晶。放置于黑曜石或基岩上，受击时会猛烈爆炸。", "A crystal linked to the Ender Dragon. Place on obsidian or bedrock. It explodes violently when hit."],
  [{air:"空气",barrier:"屏障",structure_void:"结构空位",structure_block:"结构方块",jigsaw:"拼图方块",test_block:"测试方块",test_instance_block:"测试实例方块",command_block:"命令方块",repeating_command_block:"循环型命令方块",chain_command_block:"连锁型命令方块",knowledge_book:"知识之书",debug_stick:"调试棒"}, "other", "特殊地图制作或测试用途的物品，通常无法在普通生存模式中取得。", "A special item for maps or testing. Usually unavailable during ordinary survival play."],
  [{decorated_pot:"饰纹陶罐"}, "box", "可存放一组物品的装饰容器，陶片可为罐身添加不同图案。", "A decorative container for a stack of items. Pottery sherds add designs to its sides."],
]);

const logs = {
  oak: "橡木",
  spruce: "云杉",
  birch: "白桦",
  jungle: "丛林",
  acacia: "金合欢",
  cherry: "樱花",
  dark_oak: "深色橡木",
  pale_oak: "苍白橡木",
  mangrove: "红树",
};
const planks = { ...logs, bamboo: "竹", crimson: "绯红", warped: "诡异" };
const colors = {
  white: "白色",
  orange: "橙色",
  magenta: "品红色",
  light_blue: "淡蓝色",
  yellow: "黄色",
  lime: "黄绿色",
  pink: "粉红色",
  gray: "灰色",
  light_gray: "淡灰色",
  cyan: "青色",
  purple: "紫色",
  blue: "蓝色",
  brown: "棕色",
  green: "绿色",
  red: "红色",
  black: "黑色",
};
const minerals = {
  stone: "石",
  smooth_stone: "平滑石",
  sandstone: "砂岩",
  cut_sandstone: "切制砂岩",
  petrified_oak: "石化橡木",
  cobblestone: "圆石",
  brick: "红砖",
  stone_brick: "石砖",
  mud_brick: "泥砖",
  nether_brick: "下界砖",
  quartz: "石英",
  red_sandstone: "红砂岩",
  cut_red_sandstone: "切制红砂岩",
  purpur: "紫珀",
  prismarine: "海晶石",
  prismarine_brick: "海晶石砖",
  dark_prismarine: "暗海晶石",
  resin_brick: "树脂砖",
  polished_granite: "磨制花岗岩",
  smooth_red_sandstone: "平滑红砂岩",
  mossy_stone_brick: "苔石砖",
  polished_diorite: "磨制闪长岩",
  mossy_cobblestone: "苔石",
  end_stone_brick: "末地石砖",
  smooth_sandstone: "平滑砂岩",
  smooth_quartz: "平滑石英",
  granite: "花岗岩",
  andesite: "安山岩",
  red_nether_brick: "红色下界砖",
  diorite: "闪长岩",
  polished_andesite: "磨制安山岩",
  cobbled_deepslate: "深板岩圆石",
  polished_deepslate: "磨制深板岩",
  deepslate_brick: "深板岩砖",
  deepslate_tile: "深板岩瓦",
  blackstone: "黑石",
  polished_blackstone: "磨制黑石",
  polished_blackstone_brick: "磨制黑石砖",
  tuff: "凝灰岩",
  polished_tuff: "磨制凝灰岩",
  tuff_brick: "凝灰岩砖",
};
const toolMaterials = {
  wooden: "木",
  stone: "石",
  iron: "铁",
  golden: "金",
  diamond: "钻石",
  netherite: "下界合金",
};
const armorMaterials = {
  leather: "皮革",
  chainmail: "锁链",
  iron: "铁",
  golden: "金",
  diamond: "钻石",
  netherite: "下界合金",
};

// prettier-ignore
register([
  [{log:"原木", wood:"木"}, "wood", "砍树获得的木材。每块可以合成 4 块木板，也可以烧成木炭。", "Timber from a tree. Each crafts into 4 planks or smelts into charcoal."],
  [{leaves:"树叶"}, "plant", "树冠上的叶子。可用剪刀完整采集，用作树篱和庭院装饰。", "Foliage from trees. Collect intact with shears for hedges and garden decorations."],
  [{sapling:"树苗"}, "plant", "种在土壤上，留出足够空间和光照，可以长成新的树木。", "Plant in soil with enough space and light to grow a new tree."],
  [{boat:"船", chest_boat:"运输船"}, "wood", "在水面行驶的载具。普通船有两个座位，运输船用其中一个位置存放物品。", "A watercraft. Regular boats seat two and chest boats trade one seat for storage."],
], logs);
for (const [id, label] of Object.entries(logs)) {
  register([
    [
      {
        ["stripped_" + id + "_log"]: "去皮" + label + "原木",
        ["stripped_" + id + "_wood"]: "去皮" + label + "木",
      },
      "wood",
      "用斧子剥去树皮的木材，可做木板或用平滑的侧面装饰建筑。",
      "Timber stripped with an axe. Make planks or use the smooth sides in a build.",
    ],
  ]);
}

// prettier-ignore
register([
  [{planks:"木板"}, "wood", "基础木材。可用 4 块制作工作台，或用 8 块围一圈做箱子。", "Basic lumber. Use 4 for a crafting table or arrange 8 in a ring to make a chest."],
  [{fence:"栅栏", fence_gate:"栅栏门"}, "wood", "围栏构件，可围出牧场或庭院。栅栏门能手动开关，让人和动物通过。", "Use to enclose a yard or pasture. Open a fence gate to let people or animals through."],
  [{sign:"告示牌", hanging_sign:"悬挂式告示牌"}, "wood", "放置后可以写字，用来标注储物区、道路或建筑入口。", "Write on it after placing to label storage, roads or building entrances."],
], planks);

// prettier-ignore
register([
  [{door:"门", trapdoor:"活板门"}, "wood", "可开关的出入口。木质门能手动操作，铁门和铁活板门需要红石信号。", "A hinged entrance. Wooden doors open by hand, while iron doors and trapdoors need redstone."],
], {...planks, iron:"铁"});

// prettier-ignore
register([
  [{button:"按钮",pressure_plate:"压力板"}, "other", "短程红石开关，可连到门或灯。按钮提供脉冲，压力板可感应踩踏。", "A redstone switch for doors or lamps. Buttons send a pulse and pressure plates detect footsteps."],
], {...planks, stone:"石", polished_blackstone:"磨制黑石",light_weighted:"轻质测重",heavy_weighted:"重质测重"});

// prettier-ignore
register([
  [{slab:"台阶"}, "block", "半格高的建筑构件。可铺设缓坡和地面，上下两层可叠成一整格。", "A half-height building piece for gentle slopes and floors. Stack two to fill a block."],
  [{stairs:"楼梯"}, "block", "带阶梯的建筑构件，适合制作楼梯、屋顶和边檐。", "A stepped building piece for staircases, roofs and eaves."],
  [{wall:"墙"}, "block", "能与旁边的墙体自动相连，可用作围墙、桥栏或石柱。", "Connects to adjacent walls. Build borders, bridge rails or pillars."],
], {...minerals, ...planks, bamboo_mosaic:"竹马赛克"});

// prettier-ignore
register([
  [{axe:"斧"}, "tool", "砍伐原木和拆卸木制方块更快。对原木使用还能剥去树皮。", "Chop logs and dismantle wooden blocks quickly. Use on logs to strip their bark."],
  [{shovel:"锹"}, "tool", "用于快速挖掘泥土、沙子和沙砾，亦可把草方块修成土径。", "Dig soil, sand or gravel faster. Use on grass blocks to make paths."],
  [{hoe:"锄"}, "tool", "用来把泥土或草方块整理成耕地，也能快速采收干草捆和树叶。", "Till dirt or grass into farmland. Also breaks hay bales and leaves quickly."],
  [{sword:"剑"}, "gear", "近战武器，适合抵御靠近的敌对生物，也可以快速破坏蜘蛛网。", "A close-range weapon for defending against nearby mobs and cutting cobwebs."],
], toolMaterials);

// prettier-ignore
register([
  [{wooden_pickaxe:"木镐", golden_pickaxe:"金镐"}, "tool", "可以开采石头和煤矿石。采集铁矿石需要石镐或更好的非金质镐。", "Mines stone and coal. Use a stone, iron, diamond or netherite pickaxe for iron ore."],
  [{stone_pickaxe:"石镐"}, "tool", "基础采矿工具。可开采铁矿石和铜矿石，采集钻石矿石还需换铁镐或更好的镐。", "Mines iron and copper. Upgrade to an iron pickaxe or better before mining diamonds."],
  [{iron_pickaxe:"铁镐"}, "tool", "铁制采矿工具。能采集钻石矿石、金矿石和红石矿石。", "An iron mining tool. Use it to mine diamond, gold and redstone ore."],
  [{diamond_pickaxe:"钻石镐",netherite_pickaxe:"下界合金镐"}, "tool", "能采集黑曜石和远古残骸的高级采矿工具，适合长时间采掘。", "A durable mining tool capable of harvesting obsidian and ancient debris."],
  [{leather_horse_armor:"皮革马铠",golden_horse_armor:"金马铠",iron_horse_armor:"铁马铠",diamond_horse_armor:"钻石马铠"}, "gear", "装备在驯服的马身上，减轻骑行时马受到的伤害。", "Equip on a tamed horse to reduce the damage it takes."],
  [{bamboo_raft:"竹筏",bamboo_chest_raft:"运输竹筏"}, "wood", "竹制的水上载具。运输竹筏还可以携带物品。", "A bamboo watercraft. The chest version also carries cargo."],
  [{copper_ore:"铜矿石",iron_ore:"铁矿石",deepslate_copper_ore:"深层铜矿石",deepslate_iron_ore:"深层铁矿石"}, "block", "用石镐、铁镐、钻石镐或下界合金镐开采。将粗金属放入熔炉或高炉烧成金属锭。", "Mine with a stone, iron, diamond or netherite pickaxe. Smelt the raw metal into ingots."],
  [{gold_ore:"金矿石",diamond_ore:"钻石矿石",emerald_ore:"绿宝石矿石",redstone_ore:"红石矿石",deepslate_gold_ore:"深层金矿石",deepslate_diamond_ore:"深层钻石矿石",deepslate_emerald_ore:"深层绿宝石矿石",deepslate_redstone_ore:"深层红石矿石"}, "block", "蕴含矿物的岩石。用铁镐、钻石镐或下界合金镐开采才能收获其中的资源。", "A mineral deposit. Use an iron, diamond or netherite pickaxe to obtain the resources inside."],
  [{lapis_ore:"青金石矿石",deepslate_lapis_ore:"深层青金石矿石"}, "block", "用石镐、铁镐、钻石镐或下界合金镐开采，可获得用于附魔的青金石。", "Use a stone, iron, diamond or netherite pickaxe for lapis lazuli used in enchanting."],
  [{coal_ore:"煤矿石",deepslate_coal_ore:"深层煤矿石",nether_gold_ore:"下界金矿石",nether_quartz_ore:"下界石英矿石"}, "block", "含有矿物的岩石。可用任意材质的镐开采，取得其中的矿物。", "An ore block. Mine with any pickaxe to extract its mineral drops."],
]);

// prettier-ignore
register([
  [{helmet:"头盔", chestplate:"胸甲", leggings:"护腿", boots:"靴子"}, "gear", "穿在对应的盔甲栏中可以降低受到的伤害，记得留意装备耐久度。", "Equip in the matching armor slot to reduce damage. Watch the remaining durability."],
], armorMaterials);

// prettier-ignore
register([
  [{wool:"羊毛"}, "block", "用剪刀给羊剪毛可获得。能做床和地毯，还可阻隔振动传播。", "Shear a sheep for wool. Craft beds and carpets, or block vibration signals."],
  [{bed:"床"}, "box", "在主世界夜晚可以睡觉并设置重生点。在下界或末地尝试睡觉会引发爆炸。", "Sleep and set spawn in the Overworld. Trying to sleep in the Nether or End causes an explosion."],
  [{banner:"旗帜"}, "other", "可悬挂的装饰品。用织布机和染料添加图案，标记基地或路线。", "Hang as a decoration. Add patterns with a loom and dye to mark bases or routes."],
  [{concrete_powder:"混凝土粉末"}, "block", "会下落的粉末方块，遇水后硬化成同色混凝土。", "A falling powder that hardens into matching concrete on contact with water."],
  [{stained_glass:"染色玻璃", stained_glass_pane:"染色玻璃板"}, "block", "透光的彩色建材。可装饰窗户，还能改变信标光束的颜色。", "A translucent building material for colorful windows or tinting beacon beams."],
  [{dye:"染料"}, "other", "给羊毛、皮革装备等物品上色，也可在织布机中给旗帜添加图案。", "Color wool and leather gear or add patterns to banners in a loom."],
  [{terracotta:"陶瓦"}, "block", "哑光建筑材料。染色陶瓦放进熔炉后可烧成带图案的带釉陶瓦。", "A matte building material. Smelt colored terracotta into patterned glazed terracotta."],
  [{concrete:"混凝土", glazed_terracotta:"带釉陶瓦"}, "block", "彩色建筑方块，适合拼接墙面图案、地板和标志。", "A colorful building block for patterned walls, floors or signs."],
  [{carpet:"地毯"}, "block", "薄薄的一层铺地装饰。可铺在地面或盖住下方的光源。", "A thin decorative floor covering. Lay it over a light source to conceal the block."],
], colors);

// prettier-ignore
register([
  [{shulker_box:"潜影盒"}, "box", "可携带的储物容器。挖下后仍保留里面的物品，适合长途运输。", "Portable storage that keeps its contents when mined. Useful for long journeys."],
  [{candle:"蜡烛"}, "torch", "小型光源。同一格最多摆放 4 根同色蜡烛，点燃后照明。", "A small light source. Place up to 4 matching candles together and ignite them."],
  [{bundle:"收纳袋"}, "pack", "可以把多种零散物品装在一起，节省背包格子。", "Group small stacks of different items together to save backpack space."],
], {...colors, "":""});

for (const [stage, finish] of Object.entries({
  "": "",
  exposed: "斑驳的",
  weathered: "锈蚀的",
  oxidized: "氧化的",
})) {
  const prefix = stage && stage + "_";
  const root = stage ? prefix + "copper" : "copper_block";
  // prettier-ignore
  register([
    [{[root]: finish+"铜块", [prefix+"chiseled_copper"]:finish+"雕纹铜块", [prefix+"cut_copper"]:finish+"切制铜块", [prefix+"cut_copper_stairs"]:finish+"切制铜楼梯", [prefix+"cut_copper_slab"]:finish+"切制铜台阶", [prefix+"copper_grate"]:finish+"铜格栅"}, "metal", "会随时间氧化变色的铜制建材。用蜜脾涂蜡可以固定颜色，斧子可以刮除蜡或锈迹。", "Copper building material that oxidizes over time. Wax with honeycomb to preserve color or use an axe to scrape off wax or oxidation."],
    [{[prefix+"copper_door"]:finish+"铜门", [prefix+"copper_trapdoor"]:finish+"铜活板门"}, "metal", "可以手动或用红石信号开关的铜制出入口。涂蜡后能保持颜色。", "A hinged copper entrance operated by hand or redstone. Wax it to keep its color."],
    [{[prefix+"copper_bulb"]:finish+"铜灯"}, "torch", "每次收到红石脉冲都会切换开关状态，氧化程度越高亮度越低。", "Toggles with each redstone pulse. More oxidation makes the bulb dimmer."],
  ], {"":"",waxed:"涂蜡"});
}

for (const [kind, label] of Object.entries({
  tube: "管",
  brain: "脑",
  bubble: "气泡",
  fire: "火",
  horn: "鹿角",
})) {
  register(
    [
      [
        { coral: "珊瑚", coral_block: "珊瑚块", coral_fan: "珊瑚扇" },
        "plant",
        "珊瑚礁景观材料。活珊瑚需要接触水才能保持色彩，失活后会变灰。",
        "Reef decoration. Keep live coral in contact with water or it turns gray and dies.",
      ],
    ],
    { [kind]: label, ["dead_" + kind]: "失活的" + label },
  );
}

const creatures = {
  armadillo: "犰狳",
  allay: "悦灵",
  axolotl: "美西螈",
  bat: "蝙蝠",
  bee: "蜜蜂",
  blaze: "烈焰人",
  bogged: "沼骸",
  breeze: "旋风人",
  cat: "猫",
  camel: "骆驼",
  cave_spider: "洞穴蜘蛛",
  chicken: "鸡",
  cod: "鳕鱼",
  cow: "牛",
  creeper: "苦力怕",
  dolphin: "海豚",
  donkey: "驴",
  drowned: "溺尸",
  elder_guardian: "远古守卫者",
  ender_dragon: "末影龙",
  enderman: "末影人",
  endermite: "末影螨",
  evoker: "唤魔者",
  fox: "狐狸",
  frog: "青蛙",
  ghast: "恶魂",
  glow_squid: "发光鱿鱼",
  goat: "山羊",
  guardian: "守卫者",
  hoglin: "疣猪兽",
  horse: "马",
  husk: "尸壳",
  iron_golem: "铁傀儡",
  llama: "羊驼",
  magma_cube: "岩浆怪",
  mooshroom: "哞菇",
  mule: "骡",
  ocelot: "豹猫",
  panda: "熊猫",
  parrot: "鹦鹉",
  phantom: "幻翼",
  pig: "猪",
  piglin: "猪灵",
  piglin_brute: "猪灵蛮兵",
  pillager: "掠夺者",
  polar_bear: "北极熊",
  pufferfish: "河豚",
  rabbit: "兔子",
  ravager: "劫掠兽",
  salmon: "鲑鱼",
  sheep: "羊",
  shulker: "潜影贝",
  silverfish: "蠹虫",
  skeleton: "骷髅",
  skeleton_horse: "骷髅马",
  slime: "史莱姆",
  sniffer: "嗅探兽",
  snow_golem: "雪傀儡",
  spider: "蜘蛛",
  squid: "鱿鱼",
  stray: "流浪者",
  strider: "炽足兽",
  tadpole: "蝌蚪",
  trader_llama: "行商羊驼",
  tropical_fish: "热带鱼",
  turtle: "海龟",
  vex: "恼鬼",
  villager: "村民",
  vindicator: "卫道士",
  wandering_trader: "流浪商人",
  warden: "监守者",
  witch: "女巫",
  wither: "凋灵",
  wither_skeleton: "凋灵骷髅",
  wolf: "狼",
  zoglin: "僵尸疣猪兽",
  creaking: "嘎枝",
  zombie: "僵尸",
  zombie_horse: "僵尸马",
  zombie_villager: "僵尸村民",
  zombified_piglin: "僵尸猪灵",
};

// Single-character animal names are ambiguous in ordinary speech (e.g. 马上).
// None is a named hostile. Consume compound names before shorter ones.
const creatureNames = Object.entries(creatures)
  .filter(([, name]) => name.length > 1)
  .sort((a, b) => b[1].length - a[1].length);

// This is evidence for vetoing an existing attack proposal only. It never
// authorizes an attack or selects an entity to attack.
export function combatMentions(text: string) {
  const mentioned = new Map<string, string>();
  const excluded = new Map<string, string>();
  for (let clause of text.split(/[，。！？；,!?;\n]/u)) {
    const bucket =
      /(?:别|不要|禁止|不能|不许|不准|切勿|勿|不)(?:再|去|主动)?(?:打|杀|击杀|攻击|伤害|消灭|碰|动)/u.test(
        clause,
      )
        ? excluded
        : mentioned;
    for (const [kind, name] of creatureNames) {
      if (!clause.includes(name)) continue;
      bucket.set(kind, name);
      clause = clause.replaceAll(name, " ");
    }
  }
  return { mentioned, excluded };
}

register(
  [
    [
      { spawn_egg: "刷怪蛋" },
      "other",
      "创造模式中用于生成对应生物的物品，对目标方块使用即可。",
      "Use on a block to spawn the matching creature in Creative mode.",
    ],
  ],
  creatures,
);

register(
  [
    [
      { armor_trim_smithing_template: "盔甲纹饰锻造模板" },
      "gear",
      "在锻造台配合盔甲和矿物，为盔甲添加装饰纹样。纹样不会增加防御力。",
      "Combine with armor and a mineral in a smithing table to add a cosmetic trim. It grants no extra defense.",
    ],
  ],
  {
    sentry: "哨兵",
    dune: "沙丘",
    coast: "海岸",
    wild: "荒野",
    ward: "监守",
    eye: "眼眸",
    vex: "恼鬼",
    tide: "潮汐",
    snout: "猪鼻",
    rib: "肋骨",
    spire: "尖塔",
    wayfinder: "向导",
    shaper: "塑造",
    silence: "幽静",
    raiser: "牧民",
    host: "雇主",
    flow: "涡流",
    bolt: "镶铆",
  },
);

register(
  [
    [
      { pottery_sherd: "陶片" },
      "other",
      "带图案的考古发现。用陶片或红砖围成菱形，制作有对应纹样的饰纹陶罐。",
      "A patterned archaeological find. Arrange sherds or bricks in a diamond to make a decorated pot.",
    ],
  ],
  {
    angler: "垂钓",
    archer: "弓箭",
    arms_up: "举臂",
    blade: "利刃",
    brewer: "佳酿",
    burn: "烈焰",
    danger: "危机",
    explorer: "探险",
    flow: "涡流",
    friend: "挚友",
    guster: "旋风",
    heart: "爱心",
    heartbreak: "心碎",
    howl: "狼嚎",
    miner: "采矿",
    mourner: "悲恸",
    plenty: "富饶",
    prize: "珍宝",
    scrape: "刮削",
    sheaf: "麦捆",
    shelter: "树荫",
    skull: "头颅",
    snort: "嗅探",
  },
);

register(
  [
    [
      { banner_pattern: "旗帜图案" },
      "other",
      "放入织布机并搭配旗帜和染料，即可印上特殊图案。",
      "Combine with a banner and dye in a loom to apply the special design.",
    ],
  ],
  {
    flower: "花朵盾徽",
    creeper: "苦力怕盾徽",
    skull: "头颅盾徽",
    mojang: "Mojang",
    globe: "地球",
    piglin: "猪鼻",
    flow: "涡流",
    guster: "旋风",
    field_masoned: "砖纹",
    bordure_indented: "波纹边",
  },
);

for (const track of [
  "13",
  "cat",
  "blocks",
  "chirp",
  "creator",
  "creator_music_box",
  "far",
  "mall",
  "mellohi",
  "stal",
  "strad",
  "ward",
  "11",
  "wait",
  "otherside",
  "relic",
  "5",
  "pigstep",
  "precipice",
]) {
  register([
    [
      { ["music_disc_" + track]: "音乐唱片 · " + title(track) },
      "other",
      "放进唱片机可播放对应的曲目。再次使用唱片机即可取出。",
      "Play this track in a jukebox. Use the jukebox again to retrieve the disc.",
    ],
  ]);
}

const englishNames = new Map(
  Object.entries({
    cooked_beef: "Steak",
    beef: "Raw Beef",
    cod: "Raw Cod",
    salmon: "Raw Salmon",
    chicken: "Raw Chicken",
    mutton: "Raw Mutton",
    rabbit: "Raw Rabbit",
    porkchop: "Raw Porkchop",
    redstone: "Redstone Dust",
    hay_block: "Hay Bale",
    ender_eye: "Eye of Ender",
    writable_book: "Book and Quill",
    map: "Empty Map",
    filled_map: "Map",
    tnt: "TNT",
    quartz: "Nether Quartz",
    slime_ball: "Slimeball",
    totem_of_undying: "Totem of Undying",
    turtle_helmet: "Turtle Shell",
    lapis_ore: "Lapis Lazuli Ore",
    deepslate_lapis_ore: "Deepslate Lapis Lazuli Ore",
  }),
);

export const backpackItemIds: readonly string[] = Object.freeze([...guides.keys()]);
const idByLabel = new Map<string, string | undefined>();
for (const [id, { label }] of guides) {
  idByLabel.set(label, idByLabel.has(label) ? undefined : id);
}

/** Exact display names only. A match is never proof of possession or permission. */
export function resolveBackpackItem(label: string): string | undefined {
  return idByLabel.get(label);
}

export function labelForBackpackItem(id: string): string | undefined {
  return guides.get(id.replace(/^minecraft:/u, ""))?.label;
}

function title(id: string) {
  return id
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

export function describeItem(id: string, locale: Locale) {
  const guide = guides.get(id);
  const [prefix, path] = id.split(":");
  const english = path ? title(path) + " · " + prefix : (englishNames.get(id) ?? title(id));
  if (!guide) {
    return {
      label: english,
      icon: "other" as const,
      description:
        locale === "zh-CN"
          ? "暂未收录这种物品。可在游戏内查看物品提示和配方书，确认它在当前世界中的用途。"
          : "This item is not in the guide yet. Check its in-game tooltip and recipe book for uses in this world.",
    };
  }
  return {
    label: locale === "zh-CN" ? guide.label : english,
    icon: guide.icon,
    description: locale === "zh-CN" ? guide.zh : guide.en,
  };
}
