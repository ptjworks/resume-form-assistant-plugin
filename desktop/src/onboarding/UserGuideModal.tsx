import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import waveMascot from "../assets/mascot/wave.png";

export type GuideTab = "quickstart" | "extension" | "manage" | "privacy";

interface GuideItem {
  tag: string;
  title: string;
  desc: string;
}

const GUIDE_TABS: Array<{ id: GuideTab; label: string; icon: ReactNode }> = [
  {
    id: "quickstart",
    label: "新手入门",
    icon: (
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    ),
  },
  {
    id: "extension",
    label: "网页填表技巧",
    icon: (
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
      </svg>
    ),
  },
  {
    id: "manage",
    label: "求职进度管理",
    icon: (
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M8 9h8M8 13h8M8 17h5" />
      </svg>
    ),
  },
  {
    id: "privacy",
    label: "隐私与常见问题",
    icon: (
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3 5 6v5c0 4.4 3 8.3 7 9.5 4-1.2 7-5.1 7-9.5V6z" />
      </svg>
    ),
  },
];

const GUIDE_SECTIONS: Record<GuideTab, {
  items: GuideItem[];
  action?: { text: string; btn: string; kind: "wizard" | "store" };
}> = {
  quickstart: {
    items: [
      { tag: "原理", title: "桌面端管资料，浏览器插件负责填表", desc: "桌面端用来存简历、管投递和看面试提醒；浏览器插件用来在招聘官网一键填表。两个软件配合使用，改完桌面里的资料，插件会自动同步，不需要重复维护。" },
      { tag: "第 1 步", title: "配好 AI 服务商", desc: "解析 PDF/Word 简历和识别网申表单都需要用到 AI。在「设置 → AI 服务商」选一家常用平台填上 API Key 就能开始用（如 DeepSeek、通义千问等）。" },
      { tag: "第 2 步", title: "准备好简历模板与个人资料", desc: "打开「简历」页上传一份简历文件，AI 会自动帮你拆成可复用的「简历模板」。如果有不同求职方向，可以建多份模板；身份证号、籍贯、家庭成员这些固定信息填在「我的信息」里，所有模板都能共用。" },
      { tag: "第 3 步", title: "装好插件，去官网一键开填", desc: "装好 Chrome 插件并固定在浏览器右上角。打开招聘官网的网申页面，点开插件侧边栏，选好对应模板点击「一键填写」，填完核对一遍再提交。" },
    ],
    action: { text: "想跟着向导一步步把前 3 步配完？", btn: "重看首次向导", kind: "wizard" },
  },
  extension: {
    items: [
      { tag: "常用", title: "一键填写，没填全怎么办", desc: "点击「一键填写」后，插件会优先用当前选中的简历模板来填，模板里没写的项会自动从「我的信息」里补上。如果网页结构复杂、有题目没填上，插件会询问是否继续深度分析，同意后就会进一步识别并补填漏项。" },
      { tag: "进阶", title: "多段经历不够写？用「辅助新增经历」", desc: "网申表默认只给 1 段教育或实习经历，但你有好几段时，可以点插件里的「辅助新增经历」。它会先列出准备点击的添加按钮，等你确认后再自动把新框加出来并填好。" },
      { tag: "补填", title: "个别框没识别到？去「简历字段」点着填", desc: "遇到冷门或没自动填上的输入框，先在网页里点一下那个输入框，再切到插件顶部的「简历字段」搜到对应内容，点一下就能直接填进去，省得来回复制粘贴。" },
      { tag: "省事", title: "简历 PDF 和证件照，提前存进「附件」", desc: "在桌面端「简历」页的附件区提前存好常用 PDF 简历、证件照或成绩单。网申遇到上传文件的地方，插件可以直接帮你选好填上，不用每次翻文件夹。" },
      { tag: "可选", title: "复杂网页可以单独指定强模型", desc: "日常填表用便宜快速的模型就够了。如果经常投表单特别复杂的网站，可以在「设置 → AI 服务商」里额外配一个强模型，平时省钱，遇到难题时自动换强模型处理。" },
    ],
    action: { text: "还没安装或想更新浏览器插件？", btn: "前往 Chrome 商店", kind: "store" },
  },
  manage: {
    items: [
      { tag: "找岗", title: "在「发现岗位」一次搜多个关键词", desc: "顶部「发现岗位」汇总了校招、实习和社招岗位。「岗位」和「公司」搜索框都支持用空格隔开一次搜多个（比如输入「小米 美团」），再按城市或类型筛选，点开就能直达官网投递。" },
      { tag: "防漏", title: "「投递」与「日历」联动，不错过面试", desc: "在网页投完简历后，插件会提醒你记录到桌面「投递」页；点开任意一条记录就能更新面试进度或写复盘。笔试和面试时间会自动同步到「日历」，关闭主窗口后程序会在菜单栏或托盘里保持待命，到点照常弹提醒。" },
      { tag: "邮件", title: "招聘邮件自动归档到「通知」", desc: "不想在邮箱里到处翻笔面试通知，有两种省心办法：在「设置 → 邮箱」绑定常用邮箱自动同步；或者打开网页邮箱后，直接点插件里的「存邮件」，把当前邮件和附件一键存回桌面。" },
      { tag: "备份", title: "换电脑也不怕丢数据", desc: "在「设置 → 数据与备份」里可以随时把档案导出到本地保存，也可以配置坚果云等 WebDAV 自动云备份，换设备或重装系统时一键恢复。" },
    ],
  },
  privacy: {
    items: [
      { tag: "隐私", title: "我的简历和 API Key 会被上传吗？", desc: "不会。你的简历档案、API Key、投递记录和个人心得都保存在自己电脑本地，不会上传到我们的服务器。只有你主动触发 AI 解析或填表时，才会把必要内容发给你自己配置的 AI 服务商，且发送前都会明确提示。" },
      { tag: "脱敏", title: "在「心得」写面经，发到社区会泄露隐私吗？", desc: "「心得」里的笔记默认只存在你电脑本地，别人看不到。只有你主动点击发布到社区时才会上传；发布前会自动帮你把手机号、邮箱、会议号以及截图里的敏感文字打上码，确认预览没问题后才会真正发出，本地原稿不受影响。" },
      { tag: "排查", title: "插件提示「未连接桌面端」怎么办？", desc: "填表时需要桌面端保持运行（关掉主窗口留在后台也没关系，不要完全退出）。如果插件一直连不上，请先确认桌面端已打开，再到「设置 → 浏览器连接」检查状态或重新登记即可。" },
      { tag: "反馈", title: "遇到某个网站填表不好用，怎么反馈？", desc: "不同公司的网申系统差异很大。如果某个页面填不进去或填错位，可以在插件侧边栏底部或桌面「设置 → 隐私与关于」里导出诊断信息发给我们，诊断包会自动去掉你的个人简历内容，放心反馈。" },
    ],
  },
};

export interface UserGuideModalProps {
  open: boolean;
  onClose(): void;
  onReplayWizard(): void;
  onOpenStore?(): void;
}

export function UserGuideModal({ open, onClose, onReplayWizard, onOpenStore }: UserGuideModalProps) {
  const [activeTab, setActiveTab] = useState<GuideTab>("quickstart");

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const section = GUIDE_SECTIONS[activeTab];

  return (
    <div
      className="ob-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <article className="ob-guide-card" role="dialog" aria-modal="true" aria-labelledby="ob-guide-title">
        <header className="ob-guide-head">
          <div className="ob-guide-head-left">
            <img className="ob-mascot" src={waveMascot} alt="青绿领带打工豚" width={40} height={40} />
            <div>
              <h2 id="ob-guide-title">网申快填 · 使用指南</h2>
              <p>从上手配置到网申填表，遇到问题随时来查</p>
            </div>
          </div>
          <button type="button" className="ob-guide-close" aria-label="关闭使用指南" onClick={onClose}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </header>

        <div className="ob-guide-body">
          <nav className="ob-guide-nav" role="tablist" aria-label="使用指南分类">
            {GUIDE_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                className="ob-guide-nav-btn"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </nav>

          <div className="ob-guide-content" role="tabpanel">
            {section.items.map((item) => (
              <div key={item.title} className="ob-guide-item">
                <div className="ob-guide-item-head">
                  <strong>{item.title}</strong>
                  <span className="ob-chip">{item.tag}</span>
                </div>
                <p>{item.desc}</p>
              </div>
            ))}
            {section.action ? (
              <div className="ob-guide-action">
                <span>{section.action.text}</span>
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    if (section.action?.kind === "wizard") {
                      onClose();
                      onReplayWizard();
                    } else if (section.action?.kind === "store") {
                      onOpenStore?.();
                    }
                  }}
                >
                  {section.action.btn}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </article>
    </div>
  );
}
