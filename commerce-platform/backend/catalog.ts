import type { Category, Product, ProductVariant, Review } from "../../contracts/types";

// 商品目录是报价与任务校验的权威输入，页面只展示其公开字段。
export const categories: Category[] = [
  { id: "digital", name: "数码配件", slug: "digital", description: "耳机、音箱、影像与智能设备", icon: "Headphones", accent: "#6c5ce7" },
  { id: "computing", name: "电脑办公", slug: "computing", description: "效率设备与桌面生产力", icon: "Laptop", accent: "#0984e3" },
  { id: "home", name: "家居厨房", slug: "home", description: "让日常空间更舒适", icon: "House", accent: "#00b894" },
  { id: "wellness", name: "个护健康", slug: "wellness", description: "日常护理与健康生活", icon: "HeartPulse", accent: "#e84393" },
  { id: "outdoor", name: "运动户外", slug: "outdoor", description: "训练、旅行与户外探索", icon: "Bike", accent: "#e17055" },
  { id: "fashion", name: "服饰箱包", slug: "fashion", description: "通勤、旅行与日常穿搭", icon: "Shirt", accent: "#fd79a8" },
  { id: "grocery", name: "食品饮品", slug: "grocery", description: "咖啡、零食与品质食品", icon: "Coffee", accent: "#b7791f" },
  { id: "books", name: "图书创意", slug: "books", description: "阅读、文具与灵感好物", icon: "BookOpen", accent: "#2d3436" },
];

type Seed = {
  title: string;
  brand: string;
  categoryId: string;
  price: number;
  image: string;
  subtitle: string;
  specs: Record<string, string>;
  variantOptions?: Array<{ attributes: Record<string, string>; price: number }>;
};

const seeds: Seed[] = [
  { title: "Aurora X1 降噪头戴耳机", brand: "Aurora", categoryId: "digital", price: 129900, image: "/products/product-1.jpg", subtitle: "40 小时续航 · 自适应降噪", specs: { 连接: "蓝牙 5.3", 续航: "40 小时", 重量: "245g" } },
  { title: "Sonic Mini 桌面蓝牙音箱", brand: "Sonic", categoryId: "digital", price: 39900, image: "/products/product-2.jpg", subtitle: "小体积立体声 · USB-C", specs: { 功率: "20W", 防水: "IPX5", 连接: "蓝牙 5.2" } },
  { title: "Lumina 便携数码相机", brand: "Lumina", categoryId: "digital", price: 329900, image: "/products/product-3.jpg", subtitle: "轻巧机身 · 4K 视频", specs: { 传感器: "2400 万像素", 视频: "4K 30fps", 重量: "388g" } },
  { title: "Halo S 智能运动手表", brand: "Halo", categoryId: "digital", price: 89900, image: "/products/product-4.jpg", subtitle: "全天候健康监测 · 双频定位", specs: { 屏幕: "1.9 英寸", 防水: "5ATM", 续航: "12 天" } },
  { title: "Orbit Mag 三合一充电座", brand: "Orbit", categoryId: "digital", price: 32900, image: "/products/product-5.jpg", subtitle: "手机、耳机、手表同时充", specs: { 输出: "15W", 接口: "USB-C", 材质: "铝合金" } },

  { title: "Atlas Pro 14 轻薄笔记本", brand: "Atlas", categoryId: "computing", price: 699900, image: "/products/product-6.jpg", subtitle: "高性能轻薄本 · 2.8K 高刷屏", specs: { 屏幕: "14 英寸 120Hz", 内存: "32GB", 存储: "1TB SSD" } },
  { title: "Keycraft 75 机械键盘", brand: "Keycraft", categoryId: "computing", price: 59900, image: "/products/product-7.jpg", subtitle: "三模连接 · 热插拔轴体", specs: { 配列: "75%", 连接: "有线/蓝牙/2.4G", 背光: "RGB" } },
  { title: "Glide X 人体工学鼠标", brand: "Glide", categoryId: "computing", price: 29900, image: "/products/product-8.jpg", subtitle: "静音微动 · 多设备切换", specs: { DPI: "8000", 重量: "82g", 连接: "蓝牙/2.4G" } },
  { title: "Canvas 27 4K 显示器", brand: "Canvas", categoryId: "computing", price: 239900, image: "/products/product-9.jpg", subtitle: "专业色彩 · USB-C 反向充电", specs: { 尺寸: "27 英寸", 分辨率: "3840×2160", 色域: "98% DCI-P3" } },
  { title: "Dockline 12 合 1 扩展坞", brand: "Dockline", categoryId: "computing", price: 46900, image: "/products/product-10.jpg", subtitle: "双屏扩展 · 千兆网口", specs: { 接口: "12 个", 视频: "双 4K", 供电: "100W PD" } },

  { title: "Nest Lounge 休闲单椅", brand: "Nest", categoryId: "home", price: 159900, image: "/products/product-11.jpg", subtitle: "高回弹坐感 · 可拆洗面料", specs: { 材质: "白蜡木/织物", 承重: "150kg", 安装: "简易组装" } },
  { title: "Aster 极简桌面台灯", brand: "Aster", categoryId: "home", price: 26900, image: "/products/product-12.jpg", subtitle: "无频闪调光 · 自动感光", specs: { 色温: "2700–5000K", 功率: "12W", 控制: "触控" } },
  { title: "Mori 恒温手冲壶", brand: "Mori", categoryId: "home", price: 49900, image: "/products/product-13.jpg", subtitle: "精准控温 · 细口稳定水流", specs: { 容量: "0.8L", 温控: "40–100℃", 功率: "1200W" } },
  { title: "PureMist 静音加湿器", brand: "PureMist", categoryId: "home", price: 35900, image: "/products/product-14.jpg", subtitle: "上加水 · 恒湿模式", specs: { 容量: "4.5L", 噪音: "28dB", 适用: "25㎡" } },
  { title: "Folden 模块收纳边柜", brand: "Folden", categoryId: "home", price: 89900, image: "/products/product-15.jpg", subtitle: "灵活分区 · 环保板材", specs: { 宽度: "120cm", 材质: "实木贴皮", 层数: "3 层" } },

  { title: "Silva 声波洁面仪", brand: "Silva", categoryId: "wellness", price: 39900, image: "/products/product-16.jpg", subtitle: "柔和清洁 · 低敏硅胶", specs: { 档位: "8 档", 防水: "IPX7", 续航: "90 天" } },
  { title: "Breeze 负离子吹风机", brand: "Breeze", categoryId: "wellness", price: 69900, image: "/products/product-17.jpg", subtitle: "高速干发 · 智能温控", specs: { 转速: "11 万转", 功率: "1600W", 重量: "390g" } },
  { title: "CalmWave 肩颈按摩仪", brand: "CalmWave", categoryId: "wellness", price: 45900, image: "/products/product-18.jpg", subtitle: "热敷揉捏 · 无线使用", specs: { 模式: "3 种", 温度: "42℃", 续航: "120 分钟" } },
  { title: "AquaPulse 便携冲牙器", brand: "AquaPulse", categoryId: "wellness", price: 32900, image: "/products/product-19.jpg", subtitle: "四档水压 · 旅行收纳", specs: { 水箱: "220ml", 档位: "4 档", 防水: "IPX7" } },
  { title: "RestLab 助眠香氛机", brand: "RestLab", categoryId: "wellness", price: 23900, image: "/products/product-20.jpg", subtitle: "低噪扩香 · 暖光夜灯", specs: { 容量: "300ml", 定时: "1/3/6h", 噪音: "25dB" } },

  { title: "TerraFlow 缓震跑鞋", brand: "TerraFlow", categoryId: "outdoor", price: 69900, image: "/products/product-21.jpg", subtitle: "轻量回弹 · 日常训练", specs: { 鞋面: "工程网布", 中底: "复合泡棉", 落差: "8mm" } },
  { title: "Trailmark 28L 徒步背包", brand: "Trailmark", categoryId: "outdoor", price: 52900, image: "/products/product-22.jpg", subtitle: "透气背负 · 防泼水", specs: { 容量: "28L", 重量: "980g", 面料: "尼龙" } },
  { title: "PeakLite 碳纤维登山杖", brand: "PeakLite", categoryId: "outdoor", price: 36900, image: "/products/product-23.jpg", subtitle: "快速锁定 · 双杖套装", specs: { 材质: "碳纤维", 长度: "65–135cm", 重量: "210g/支" } },
  { title: "Motion Pro 瑜伽垫", brand: "Motion", categoryId: "outdoor", price: 25900, image: "/products/product-24.jpg", subtitle: "天然橡胶 · 防滑回弹", specs: { 厚度: "5mm", 尺寸: "183×68cm", 重量: "2.8kg" } },
  { title: "Nomad 保温运动水壶", brand: "Nomad", categoryId: "outdoor", price: 19900, image: "/products/product-25.jpg", subtitle: "24 小时保冷 · 单手开盖", specs: { 容量: "750ml", 材质: "316 不锈钢", 保温: "12 小时" } },

  { title: "Urban Day 通勤双肩包", brand: "Urban Day", categoryId: "fashion", price: 42900, image: "/products/product-26.jpg", subtitle: "独立电脑仓 · 防泼水", specs: { 容量: "20L", 电脑仓: "16 英寸", 面料: "再生尼龙" } },
  { title: "Loom 羊毛混纺围巾", brand: "Loom", categoryId: "fashion", price: 23900, image: "/products/product-27.jpg", subtitle: "细腻亲肤 · 双面配色", specs: { 材质: "羊毛混纺", 尺寸: "190×35cm", 工艺: "精纺" } },
  { title: "Avenue 轻量通勤鞋", brand: "Avenue", categoryId: "fashion", price: 59900, image: "/products/product-28.jpg", subtitle: "柔软皮面 · 全天舒适", specs: { 鞋面: "头层牛皮", 鞋底: "橡胶", 跟高: "3cm" } },
  { title: "Frame 偏光太阳镜", brand: "Frame", categoryId: "fashion", price: 32900, image: "/products/product-29.jpg", subtitle: "UV400 · 轻量镜架", specs: { 镜片: "偏光", 镜架: "TR90", 重量: "22g" } },
  { title: "Canvas Utility 工装外套", brand: "Canvas Wear", categoryId: "fashion", price: 72900, image: "/products/product-30.jpg", subtitle: "立体剪裁 · 多口袋", specs: { 面料: "棉质帆布", 版型: "宽松", 厚度: "中等" } },

  { title: "RoastLab 精品咖啡豆", brand: "RoastLab", categoryId: "grocery", price: 12800, image: "/products/product-31.jpg", subtitle: "埃塞俄比亚水洗 · 花果香", specs: { 净含量: "250g", 烘焙度: "浅中烘", 处理法: "水洗" } },
  { title: "Cocoa Field 黑巧礼盒", brand: "Cocoa Field", categoryId: "grocery", price: 9900, image: "/products/product-32.jpg", subtitle: "四种产地 · 低糖配方", specs: { 净含量: "180g", 可可: "70%–85%", 数量: "18 片" } },
  { title: "Orchard 每日坚果组合", brand: "Orchard", categoryId: "grocery", price: 15900, image: "/products/product-33.jpg", subtitle: "30 日独立包装 · 轻烘焙", specs: { 净含量: "750g", 包装: "25g×30", 配料: "6 种坚果果干" } },
  { title: "Leaf & Dew 冷泡茶包", brand: "Leaf & Dew", categoryId: "grocery", price: 7900, image: "/products/product-34.jpg", subtitle: "三种风味 · 无糖茶", specs: { 数量: "20 袋", 冲泡: "冷泡/热泡", 保质期: "12 个月" } },
  { title: "Morning 燕麦脆早餐", brand: "Morning", categoryId: "grocery", price: 6900, image: "/products/product-35.jpg", subtitle: "坚果果干 · 高膳食纤维", specs: { 净含量: "500g", 糖分: "低糖", 食用: "即食" } },

  { title: "设计中的设计", brand: "知行出版", categoryId: "books", price: 6800, image: "/products/product-36.jpg", subtitle: "重新发现日常事物的价值", specs: { 装帧: "精装", 页数: "288", 语言: "简体中文" } },
  { title: "Focus Grid 效率手账", brand: "Paperworks", categoryId: "books", price: 8900, image: "/products/product-37.jpg", subtitle: "目标、计划与复盘系统", specs: { 尺寸: "A5", 页数: "240", 纸张: "100g 米白纸" } },
  { title: "Studio Pro 彩铅套装", brand: "Chromatic", categoryId: "books", price: 21900, image: "/products/product-38.jpg", subtitle: "72 色油性彩铅 · 专业级", specs: { 色数: "72", 笔芯: "3.8mm", 包装: "金属盒" } },
  { title: "Ideas 桌面灵感卡片", brand: "Noted", categoryId: "books", price: 5900, image: "/products/product-39.jpg", subtitle: "100 个创意练习", specs: { 数量: "100 张", 尺寸: "90×55mm", 语言: "中英双语" } },
  { title: "Arc 黄铜书签礼盒", brand: "Arc Studio", categoryId: "books", price: 7600, image: "/products/product-40.jpg", subtitle: "手工拉丝 · 三枚套装", specs: { 材质: "黄铜", 数量: "3 枚", 包装: "礼盒" } },

  // Existing product and SKU IDs derive from seed positions. Append new models here.
  {
    title: "Sonic Quiet 45 降噪头戴耳机", brand: "Sonic", categoryId: "digital", price: 79900,
    image: "/products/product-41.jpg", subtitle: "45 小时续航 · 可折叠收纳",
    specs: { 连接: "蓝牙 5.3 / 3.5mm", 续航: "45 小时", 重量: "228g", 降噪: "混合主动降噪" },
  },
  {
    title: "Echo Studio 60 降噪头戴耳机", brand: "Echo", categoryId: "digital", price: 159900,
    image: "/products/product-42.jpg", subtitle: "60 小时续航 · 双设备连接",
    specs: { 连接: "蓝牙 5.4 / USB-C", 续航: "60 小时", 重量: "270g", 降噪: "自适应主动降噪" },
  },
  {
    title: "Bramble 巴西日晒咖啡豆", brand: "Bramble", categoryId: "grocery", price: 8900,
    image: "/products/product-43.jpg", subtitle: "巴西喜拉多 · 坚果与黑巧克力",
    specs: { 净含量: "250g 起", 烘焙度: "中深烘", 处理法: "日晒", 风味: "坚果、可可" },
    variantOptions: [{ attributes: { 净含量: "250g" }, price: 8900 }, { attributes: { 净含量: "500g" }, price: 15900 }],
  },
  {
    title: "Highland 哥伦比亚水洗咖啡豆", brand: "Highland", categoryId: "grocery", price: 10900,
    image: "/products/product-44.jpg", subtitle: "哥伦比亚慧兰 · 红苹果与焦糖",
    specs: { 净含量: "250g 起", 烘焙度: "中烘", 处理法: "水洗", 风味: "红苹果、焦糖" },
    variantOptions: [{ attributes: { 净含量: "250g" }, price: 10900 }, { attributes: { 净含量: "500g" }, price: 19900 }],
  },
  {
    title: "Typehaus 68 机械键盘", brand: "Typehaus", categoryId: "computing", price: 39900,
    image: "/products/product-45.jpg", subtitle: "65% 紧凑布局 · 静音线性轴",
    specs: { 配列: "65%", 连接: "有线/蓝牙", 背光: "白光", 轴体: "静音线性轴" },
  },
  {
    title: "Switchline 87 机械键盘", brand: "Switchline", categoryId: "computing", price: 77900,
    image: "/products/product-46.jpg", subtitle: "87 键布局 · 铝合金上盖",
    specs: { 配列: "80%", 连接: "有线/蓝牙/2.4G", 背光: "RGB", 轴体: "段落轴" },
  },
  {
    title: "Glide S 静音办公鼠标", brand: "Glide", categoryId: "computing", price: 15900,
    image: "/products/product-47.jpg", subtitle: "轻量静音 · 双模连接",
    specs: { DPI: "3200", 重量: "69g", 连接: "蓝牙/2.4G", 按键: "5 键" },
  },
  {
    title: "Arc M8 多设备办公鼠标", brand: "Arc Studio", categoryId: "computing", price: 42900,
    image: "/products/product-48.jpg", subtitle: "横向滚轮 · 三台设备切换",
    specs: { DPI: "6000", 重量: "106g", 连接: "蓝牙/2.4G/USB-C", 按键: "7 键" },
  },
  {
    title: "Form T2 摇臂桌面台灯", brand: "Form", categoryId: "home", price: 18900,
    image: "/products/product-49.jpg", subtitle: "双节摇臂 · 集中照明",
    specs: { 色温: "4000K", 功率: "8W", 控制: "机械开关", 灯头: "可转向" },
  },
  {
    title: "Studio Beam 调光桌面台灯", brand: "Studio Beam", categoryId: "home", price: 39900,
    image: "/products/product-50.jpg", subtitle: "三档色温 · 拉丝黄铜灯臂",
    specs: { 色温: "3000–5700K", 功率: "15W", 控制: "旋钮调光", 灯头: "可转向" },
  },

  { title: "Novi Air 通勤头戴耳机", brand: "Novi", categoryId: "digital", price: 49900, image: "/products/product-51.jpg", subtitle: "轻量折叠 · 双设备连接", specs: { 连接: "蓝牙 5.3", 续航: "36 小时", 重量: "198g" } },
  { title: "Metro H7 混合降噪头戴耳机", brand: "Metro", categoryId: "digital", price: 99900, image: "/products/product-52.jpg", subtitle: "通透模式 · 低延迟", specs: { 连接: "蓝牙 5.4", 续航: "52 小时", 重量: "228g" } },
  { title: "Cadenza One 头戴耳机", brand: "Cadenza", categoryId: "digital", price: 189900, image: "/products/product-53.jpg", subtitle: "可换耳罩 · 支持有线音频", specs: { 连接: "蓝牙 5.3 / 3.5mm", 续航: "48 小时", 重量: "275g" } },
  { title: "Harbor 危地马拉水洗咖啡豆", brand: "Harbor", categoryId: "grocery", price: 9900, image: "/products/product-54.jpg", subtitle: "安提瓜 · 焦糖与核果", specs: { 净含量: "250g", 烘焙度: "中烘", 处理法: "水洗" } },
  { title: "Juniper 云南蜜处理咖啡豆", brand: "Juniper", categoryId: "grocery", price: 7900, image: "/products/product-55.jpg", subtitle: "保山 · 蜂蜜与红茶", specs: { 净含量: "250g", 烘焙度: "中烘", 处理法: "蜜处理" } },
  { title: "Daybreak 意式拼配咖啡豆", brand: "Daybreak", categoryId: "grocery", price: 11900, image: "/products/product-56.jpg", subtitle: "低酸度 · 黑巧克力与烤榛果", specs: { 净含量: "500g", 烘焙度: "中深烘", 处理法: "日晒拼配" } },
  { title: "Fieldkeys 104 有线机械键盘", brand: "Fieldkeys", categoryId: "computing", price: 25900, image: "/products/product-57.jpg", subtitle: "独立数字区 · 防滑支架", specs: { 配列: "104 键", 连接: "USB-C 有线", 轴体: "段落轴" } },
  { title: "Lowline 84 矮轴机械键盘", brand: "Lowline", categoryId: "computing", price: 48900, image: "/products/product-58.jpg", subtitle: "轻薄键帽 · 双模连接", specs: { 配列: "84 键", 连接: "蓝牙/有线", 轴体: "矮红轴" } },
  { title: "Keystone 98 三模机械键盘", brand: "Keystone", categoryId: "computing", price: 89900, image: "/products/product-59.jpg", subtitle: "保留数字区 · 分体旋钮", specs: { 配列: "98 键", 连接: "有线/蓝牙/2.4G", 轴体: "线性轴" } },
  { title: "Keel S2 双手通用办公鼠标", brand: "Keel", categoryId: "computing", price: 9900, image: "/products/product-60.jpg", subtitle: "无线接收器 · 对称外壳", specs: { DPI: "1600", 重量: "69g", 连接: "2.4G" } },
  { title: "Tilt V4 垂直办公鼠标", brand: "Tilt", categoryId: "computing", price: 22900, image: "/products/product-61.jpg", subtitle: "垂直握姿 · 静音按键", specs: { DPI: "3200", 重量: "95g", 连接: "蓝牙/2.4G" } },
  { title: "Mica M3 便携办公鼠标", brand: "Mica", categoryId: "computing", price: 36900, image: "/products/product-62.jpg", subtitle: "磨砂滚轮 · USB-C 充电", specs: { DPI: "6000", 重量: "62g", 连接: "蓝牙/2.4G" } },
  { title: "Page Arc 夹式桌面台灯", brand: "Page Arc", categoryId: "home", price: 12900, image: "/products/product-63.jpg", subtitle: "窄桌适用 · 可弯灯臂", specs: { 色温: "4000K", 功率: "7W", 控制: "实体按键" } },
  { title: "Vale L4 折叠桌面台灯", brand: "Vale", categoryId: "home", price: 22900, image: "/products/product-64.jpg", subtitle: "五档亮度 · 定时关灯", specs: { 色温: "3000–5000K", 功率: "10W", 控制: "触控" } },
  { title: "Northline 广角桌面台灯", brand: "Northline", categoryId: "home", price: 52900, image: "/products/product-65.jpg", subtitle: "双灯头 · 照度自适应", specs: { 色温: "2700–6500K", 功率: "18W", 控制: "旋钮与感光" } },

  { title: "Pebble Go 便携蓝牙音箱", brand: "Pebble", categoryId: "digital", price: 19900, image: "/products/product-66.jpg", subtitle: "随身挂绳 · 防水外壳", specs: { 功率: "8W", 防水: "IP67", 连接: "蓝牙 5.3" } },
  { title: "Tide Bass 30 蓝牙音箱", brand: "Tide", categoryId: "digital", price: 65900, image: "/products/product-67.jpg", subtitle: "被动低音单元 · 支持双机组对", specs: { 功率: "30W", 防水: "IPX7", 连接: "蓝牙 5.4" } },
  { title: "Vale Room 50 蓝牙音箱", brand: "Vale", categoryId: "digital", price: 119900, image: "/products/product-68.jpg", subtitle: "独立高低音 · 桌面音频输入", specs: { 功率: "50W", 防水: "无防水等级", 连接: "蓝牙/3.5mm" } },
  { title: "Pacefield 日常缓震跑鞋", brand: "Pacefield", categoryId: "outdoor", price: 39900, image: "/products/product-69.jpg", subtitle: "宽楦 · 公路慢跑", specs: { 鞋面: "针织网布", 中底: "EVA", 落差: "10mm" } },
  { title: "Stride Union 稳定缓震跑鞋", brand: "Stride Union", categoryId: "outdoor", price: 53900, image: "/products/product-70.jpg", subtitle: "足弓支撑 · 耐磨橡胶", specs: { 鞋面: "双层网布", 中底: "双密度泡棉", 落差: "8mm" } },
  { title: "Lumen Tempo 轻量缓震跑鞋", brand: "Lumen", categoryId: "outdoor", price: 84900, image: "/products/product-71.jpg", subtitle: "轻量回弹 · 节奏训练", specs: { 鞋面: "单层工程网布", 中底: "PEBA 泡棉", 落差: "6mm" } },
  { title: "Harbor Lite 通勤双肩包", brand: "Harbor", categoryId: "fashion", price: 26900, image: "/products/product-72.jpg", subtitle: "轻量包身 · 防泼水", specs: { 容量: "16L", 电脑仓: "14 英寸", 面料: "聚酯纤维" } },
  { title: "Morrow Work 通勤双肩包", brand: "Morrow", categoryId: "fashion", price: 35900, image: "/products/product-73.jpg", subtitle: "外置水壶袋 · 独立电脑仓", specs: { 容量: "21L", 电脑仓: "15.6 英寸", 面料: "耐磨尼龙" } },
  { title: "Transit Fold 通勤双肩包", brand: "Transit", categoryId: "fashion", price: 58900, image: "/products/product-74.jpg", subtitle: "可扩容 · 行李箱固定带", specs: { 容量: "22–27L", 电脑仓: "16 英寸", 面料: "防泼水再生尼龙" } },
  { title: "Calm Air 轻量吹风机", brand: "Calm Air", categoryId: "wellness", price: 25900, image: "/products/product-75.jpg", subtitle: "可折叠手柄 · 冷热双档", specs: { 转速: "3 万转", 功率: "1400W", 重量: "330g" } },
  { title: "Viola Ion 负离子吹风机", brand: "Viola", categoryId: "wellness", price: 47900, image: "/products/product-76.jpg", subtitle: "磁吸集风嘴 · 三档温控", specs: { 转速: "9 万转", 功率: "1500W", 重量: "365g" } },
  { title: "Drift Pro 恒温吹风机", brand: "Drift", categoryId: "wellness", price: 93900, image: "/products/product-77.jpg", subtitle: "自动温控 · 附扩散风嘴", specs: { 转速: "12 万转", 功率: "1800W", 重量: "422g" } },
  { title: "Weekline 周计划效率手账", brand: "Weekline", categoryId: "books", price: 4900, image: "/products/product-78.jpg", subtitle: "未标日期 · 一周双页", specs: { 尺寸: "A6", 页数: "96", 纸张: "90g 道林纸" } },
  { title: "Open Margin 月度效率手账", brand: "Open Margin", categoryId: "books", price: 6900, image: "/products/product-79.jpg", subtitle: "月度目标 · 项目进度表", specs: { 尺寸: "B6", 页数: "144", 纸张: "100g 道林纸" } },
  { title: "Quarter Plan 活页效率手账", brand: "Quarter Plan", categoryId: "books", price: 12900, image: "/products/product-80.jpg", subtitle: "季度复盘 · 活页替换", specs: { 尺寸: "A5", 页数: "192", 纸张: "120g 米白纸" } },
];

const colors = ["曜石黑", "雾银", "海盐白", "松石绿", "暮光蓝"];
const optionNames = ["标准版", "进阶版", "旗舰版"];
const unavailableFixtureTitles = new Set(["RestLab 助眠香氛机"]);

function seededNumber(input: string) {
  return [...input].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 2166136261);
}

function makeReviews(index: number): Review[] {
  const comments = [
    ["质感比预期更好", "包装仔细，实际使用一周后体验稳定，细节处理很到位。"],
    ["适合日常使用", "功能设计清晰，上手没有学习成本，整体符合页面描述。"],
    ["配送和产品都满意", "到货速度快，颜色与图片接近，会继续关注这个品牌。"],
    ["综合表现均衡", "同价位里比较有竞争力，希望后续增加更多配色。"],
  ];
  return comments.map(([title, content], reviewIndex) => ({
    id: `review-${index}-${reviewIndex}`,
    author: ["林**", "周**", "陈**", "顾**"][reviewIndex],
    rating: reviewIndex === 3 ? 4 : 5,
    title,
    content,
    date: new Date(Date.UTC(2026, 7, 12 - reviewIndex * 8)).toISOString(),
    tags: reviewIndex % 2 ? ["使用方便", "符合描述"] : ["质感很好", "包装可靠"],
  }));
}

function makeVariants(seed: Seed, index: number): ProductVariant[] {
  const count = seed.variantOptions?.length ?? (index % 3 === 0 ? 4 : 3);
  return Array.from({ length: count }, (_, variantIndex) => {
    const option = seed.variantOptions?.[variantIndex];
    const price = option?.price ?? seed.price + Math.round(seed.price * variantIndex * 0.12);
    return {
      id: `sku-${index + 1}-${variantIndex + 1}`,
      skuCode: `TC-${String(index + 1).padStart(3, "0")}-${variantIndex + 1}`,
      attributes: option?.attributes ?? {
        颜色: colors[(index + variantIndex) % colors.length],
        版本: optionNames[Math.min(variantIndex, optionNames.length - 1)],
      },
      price,
      compareAtPrice: Math.round(price * 1.18),
      stock: unavailableFixtureTitles.has(seed.title)
        ? 0
        : 5 + ((seededNumber(seed.title) + variantIndex * 17) % 94),
      image: seed.image,
    };
  });
}

export const products: Product[] = seeds.map((seed, index) => {
  const reviews = makeReviews(index);
  const rating = reviews.length ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length : 0;
  return {
    id: `product-${index + 1}`,
    slug: seed.title
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9\u4e00-\u9fa5-]/g, ""),
    title: seed.title,
    subtitle: seed.subtitle,
    brand: seed.brand,
    categoryId: seed.categoryId,
    description: `${seed.title} 将可靠功能、克制设计与日常使用体验结合，适合希望在性能和质感之间取得平衡的用户。`,
    highlights: [seed.subtitle, "两年品质质保", "支持 7 天无理由退货"],
    images: [seed.image],
    variants: makeVariants(seed, index),
    rating: Math.min(5, Number(rating.toFixed(1))),
    reviewCount: reviews.length,
    soldCount: 320 + (seededNumber(seed.title) % 18000),
    badges: [index % 4 === 0 ? "限时优惠" : "口碑精选", index % 5 === 0 ? "新品" : "极速达"],
    keywords: [seed.title, seed.brand, seed.categoryId, ...Object.values(seed.specs)],
    specifications: seed.specs,
    reviews,
    featured: index % 3 === 0,
    isNew: index % 5 === 0,
  };
});

export const brands = [...new Set(products.map((product) => product.brand))];

// Category alone groups unrelated items such as headphones and charging docks.
const comparisonGroups = [
  ["product-1", "product-41", "product-42", "product-51", "product-52", "product-53"], // wireless over-ear headphones
  ["product-31", "product-43", "product-44", "product-54", "product-55", "product-56"], // coffee beans
  ["product-7", "product-45", "product-46", "product-57", "product-58", "product-59"], // mechanical keyboards
  ["product-8", "product-47", "product-48", "product-60", "product-61", "product-62"], // office mice
  ["product-12", "product-49", "product-50", "product-63", "product-64", "product-65"], // desk lamps
  ["product-2", "product-66", "product-67", "product-68"], // Bluetooth speakers
  ["product-21", "product-69", "product-70", "product-71"], // cushioned road running shoes
  ["product-26", "product-72", "product-73", "product-74"], // commuter backpacks
  ["product-17", "product-75", "product-76", "product-77"], // hair dryers
  ["product-37", "product-78", "product-79", "product-80"], // planners
];

export function comparisonPeerIds(productId: string) {
  return comparisonGroups.find((group) => group.includes(productId)) ?? [];
}

export function getProductById(id: string) {
  return products.find((product) => product.id === id);
}

export function getProductBySlug(slug: string) {
  return products.find((product) => product.slug === slug);
}

export function getVariant(product: Product, variantId: string) {
  return product.variants.find((variant) => variant.id === variantId) ?? product.variants[0];
}
