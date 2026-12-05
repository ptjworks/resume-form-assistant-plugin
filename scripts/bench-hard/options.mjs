// 难版语料用的选项表。长列表故意和资料的写法不一样（「大学本科」「学士」、学校带校区后缀、英文选项），
// 学校、专业列表里除了资料里的那一项，其余都是编出来的名字。
import { rngFrom, shuffle } from "./rng.mjs";

export const PLACEHOLDER = "请选择";

export const ETHNIC = ["汉族", "蒙古族", "回族", "藏族", "维吾尔族", "苗族", "彝族", "壮族", "布依族", "朝鲜族", "满族", "侗族", "瑶族", "白族", "土家族",
  "哈尼族", "哈萨克族", "傣族", "黎族", "傈僳族", "佤族", "畲族", "高山族", "拉祜族", "水族", "东乡族", "纳西族", "景颇族", "柯尔克孜族", "土族",
  "达斡尔族", "仫佬族", "羌族", "布朗族", "撒拉族", "毛南族", "仡佬族", "锡伯族", "阿昌族", "普米族", "塔吉克族", "怒族", "乌孜别克族", "俄罗斯族",
  "鄂温克族", "德昂族", "保安族", "裕固族", "京族", "塔塔尔族", "独龙族", "鄂伦春族", "赫哲族", "门巴族", "珞巴族", "基诺族", "其他"];

export const PROVINCES = ["北京市", "天津市", "河北省", "山西省", "内蒙古自治区", "辽宁省", "吉林省", "黑龙江省", "上海市", "江苏省", "浙江省", "安徽省",
  "福建省", "江西省", "山东省", "河南省", "湖北省", "湖南省", "广东省", "广西壮族自治区", "海南省", "重庆市", "四川省", "贵州省", "云南省", "西藏自治区",
  "陕西省", "甘肃省", "青海省", "宁夏回族自治区", "新疆维吾尔自治区", "香港特别行政区", "澳门特别行政区", "台湾省"];

export const CITIES = ["北京", "上海", "广州", "深圳", "杭州", "南京", "苏州", "成都", "武汉", "西安", "重庆", "天津", "长沙", "合肥", "郑州", "济南",
  "青岛", "厦门", "福州", "宁波", "无锡", "东莞", "佛山", "珠海", "昆明", "贵阳", "南宁", "南昌", "太原", "石家庄", "沈阳", "大连", "长春", "哈尔滨",
  "兰州", "乌鲁木齐", "呼和浩特", "海口", "三亚", "拉萨", "西宁", "银川", "香港", "澳门", "海外"];

// 编出来的学校名（真实学校名不进语料）。资料里的两所单独放进去，一律带校区后缀。
const SCHOOL_HEADS = ["东川", "西岭", "北湖", "南渚", "临江", "清河", "云岫", "青崖", "海晏", "嘉禾", "启明", "望舒", "长汀", "白沙", "松阳", "鹿鸣",
  "苍梧", "凌霄", "星沙", "镜湖", "沧浪", "雁栖", "怀远", "泰和", "安澜", "绿洲", "金陵湾", "楚风", "燕山北", "岭南湾", "潇湘", "巴渝", "天府湾",
  "齐鲁湾", "关中", "陇原", "黔中", "滇池", "闽江口", "赣江", "淮海", "皖南", "浙东", "苏北", "鄂西", "豫东", "冀中", "晋北", "辽东", "吉北"];
const SCHOOL_TAILS = ["大学", "理工大学", "师范大学", "财经大学", "科技大学", "工业大学", "交通大学", "医科大学", "农业大学", "外国语大学"];
const CAMPUS = ["主校区", "东校区", "南校区", "新校区", "城市学院"];

// size 所学校，按种子打乱；资料里的学校写成 school（campus），同名不同校区的另放一两个干扰项。
export function schoolOptions(seed, size, { real = [["江淮工业大学", "主校区"], ["南屿大学", "仙林校区"]], decoys = true } = {}) {
  const rng = rngFrom(seed);
  const names = new Set();
  for (const head of SCHOOL_HEADS) for (const tail of SCHOOL_TAILS) names.add(`${head}${tail}`);
  const pool = shuffle([...names], rng).slice(0, Math.max(0, size - real.length * (decoys ? 2 : 1)));
  const options = pool.map((name, index) => (index % 7 === 0 ? `${name}（${CAMPUS[index % CAMPUS.length]}）` : name));
  for (const [school, campus] of real) {
    options.push(`${school}（${campus}）`);
    if (decoys) options.push(`${school}${school === "江淮工业大学" ? "宣城学院" : "金陵学院"}`);
  }
  return shuffle(options, rng);
}

const MAJOR_WORDS = ["计算机科学与技术", "软件工程", "网络工程", "信息安全", "物联网工程", "数据科学与大数据技术", "人工智能", "电子信息工程", "通信工程",
  "自动化", "电气工程及其自动化", "机械设计制造及其自动化", "车辆工程", "土木工程", "建筑学", "工程管理", "会计学", "财务管理", "金融学", "经济学",
  "国际经济与贸易", "统计学", "应用统计学", "数学与应用数学", "信息与计算科学", "物理学", "化学", "生物科学", "环境工程", "材料科学与工程",
  "汉语言文学", "新闻学", "广告学", "英语", "日语", "法学", "社会工作", "行政管理", "人力资源管理", "市场营销", "工商管理", "电子商务", "物流管理",
  "临床医学", "护理学", "药学", "心理学", "教育学", "数字媒体技术", "智能科学与技术"];

// 专业：本科名和研究生名混排，另有带方向的写法（「软件工程（大数据方向）」）。
export function majorOptions(seed) {
  const rng = rngFrom(seed);
  const options = [...MAJOR_WORDS, "软件工程（专业学位）", "计算机技术（专业学位）", "电子信息（专业学位）", "计算机科学与技术（拔尖班）"];
  return shuffle(options, rng);
}

export const EDU_LEVELS = {
  zhLong: { options: [PLACEHOLDER, "初中及以下", "高中/中专", "大专", "大学本科", "硕士研究生", "博士研究生", "博士后"], bachelor: "大学本科", master: "硕士研究生" },
  zhShort: { options: [PLACEHOLDER, "大专", "本科", "硕士", "博士"], bachelor: "本科", master: "硕士" },
  zhMixed: { options: [PLACEHOLDER, "专科", "本科（学士）", "研究生（硕士）", "研究生（博士）", "其他"], bachelor: "本科（学士）", master: "研究生（硕士）" },
  en: { options: ["Select...", "High School", "Associate Degree", "Bachelor's Degree", "Master's Degree", "Doctorate (PhD)", "Other"], bachelor: "Bachelor's Degree", master: "Master's Degree" }
};

export const DEGREES = {
  zh: { options: [PLACEHOLDER, "无", "学士", "硕士", "博士"], bachelor: "学士", master: "硕士" },
  zhLong: { options: [PLACEHOLDER, "无学位", "工学学士", "理学学士", "管理学学士", "工学硕士", "理学硕士", "专业硕士", "工学博士"], bachelor: "工学学士", master: "工学硕士" },
  en: { options: ["Select...", "None", "B.Eng.", "B.Sc.", "M.Eng.", "M.Sc.", "Ph.D."], bachelor: "B.Eng.", master: "M.Eng." }
};

export const YES_NO = { zh: ["是", "否"], en: ["Yes", "No"] };

// 会议、期刊的级别等短列表
export const AWARD_LEVELS = [PLACEHOLDER, "国际级", "国家级", "省级", "市级", "校级", "院级", "其他"];
export const AUTHOR_ORDER = [PLACEHOLDER, "第一作者", "通讯作者", "第二作者", "第三作者及以后"];
export const LANGUAGES = { zh: [PLACEHOLDER, "英语", "日语", "韩语", "法语", "德语", "俄语", "西班牙语", "其他"], en: ["Select...", "English", "Japanese", "Korean", "French", "German", "Other"] };
export const ENGLISH_LEVELS = { zh: [PLACEHOLDER, "未参加", "大学英语四级", "大学英语六级", "专业英语四级", "专业英语八级", "雅思", "托福"],
  zhCode: [PLACEHOLDER, "CET-4", "CET-6", "TEM-4", "TEM-8", "IELTS", "TOEFL", "无"] };
export const JLPT = [PLACEHOLDER, "N1", "N2", "N3", "N4", "N5", "无"];
export const CHANNELS = { zh: [PLACEHOLDER, "校园宣讲会", "公司官网", "招聘网站", "微信公众号", "内部推荐", "猎头", "其他"],
  en: ["Select...", "Company Website", "LinkedIn", "Job Board", "Employee Referral", "Career Fair", "Other"] };
export const POLITICAL = [PLACEHOLDER, "中共党员", "中共预备党员", "共青团员", "民主党派", "无党派人士", "群众"];
export const MARITAL = [PLACEHOLDER, "未婚", "已婚", "离异", "丧偶"];
export const ID_TYPES = [PLACEHOLDER, "居民身份证", "护照", "港澳居民来往内地通行证", "台湾居民来往大陆通行证", "外国人永久居留身份证"];
export const HEALTH = [PLACEHOLDER, "健康或良好", "一般或较弱", "有慢性病"];
export const HUKOU_TYPES = { plain: ["城镇", "农村"], old: ["非农业户口", "农业户口", "居民户口"] };
export const STUDY_MODES = [PLACEHOLDER, "全日制", "非全日制", "在职"];
export const COMPANY_TYPES = [PLACEHOLDER, "国有企业", "民营企业", "外资企业", "合资企业", "事业单位", "政府机关", "其他"];
export const RELATIONS = [PLACEHOLDER, "父亲", "母亲", "配偶", "子女", "兄弟姐妹", "其他"];
export const SKILL_TAGS = ["Go", "Python", "Java", "C++", "JavaScript", "TypeScript", "Rust", "SQL", "Kubernetes", "Docker", "Kafka", "Redis", "MySQL",
  "PostgreSQL", "Spark", "Flink", "PyTorch", "TensorFlow", "Linux", "Git"];
