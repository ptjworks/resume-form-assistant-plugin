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
    label: "快速上手",
    icon: (
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
    ),
  },
  {
    id: "extension",
    label: "填表与插件",
    icon: (
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
      </svg>
    ),
  },
  {
    id: "manage",
    label: "管理与防丢",
    icon: (
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M8 9h8M8 13h8M8 17h5" />
      </svg>
    ),
  },
  {
    id: "privacy",
    label: "心得与隐私",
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
      { tag: "第 1 步", title: "配一个 AI 帮手", desc: "支持 DeepSeek、通义千问、Kimi、豆包、智谱、OpenAI 及自定义接口，填完自动同步给插件。" },
      { tag: "第 2 步", title: "导入或解析第一份简历", desc: "上传 PDF / Word / TXT 自动拆解成模板；暂不配 AI 也可先导入三列 Excel 表格。" },
      { tag: "第 3 步", title: "连上 Chrome 插件侧边栏", desc: "装好插件并固定到浏览器工具栏，在招聘官网点开即可自动读取桌面简历。" },
      { tag: "第 4 步", title: "找岗位 · 管进度 · 逛社区", desc: "桌面端一站搞定查岗位、看板排期、收邮件与看真实面经，不用东拼西凑表格。" },
    ],
    action: { text: "想完整过一遍 4 步配置引导？", btn: "重看首次向导", kind: "wizard" },
  },
  extension: {
    items: [
      { tag: "主力", title: "一键 AI 填写（没填全自动深度补填）", desc: "优先使用当前「简历模板」，缺项自动用「我的信息」兜底；遇到折叠块没填全时，确认后会自动深度识别页面结构并补填。" },
      { tag: "强模型", title: "单独配深度分析强模型", desc: "可在「设置 -> AI 服务商」为复杂页面单独指定强模型；日常填写继续走省钱快模型。" },
      { tag: "进阶", title: "辅助新增经历 & 简历字段单填", desc: "经历条数不够可点「辅助新增经历」；遇到奇葩单框，直接切到插件「简历字段」搜索一项往光标框里点填。" },
      { tag: "附件", title: "附件自动上传", desc: "提前在桌面「简历 -> 附件」存好 PDF 简历和证件照，网申遇到上传框时不用满电脑找文件。" },
    ],
    action: { text: "还没安装或想更新浏览器插件？", btn: "前往 Chrome 商店", kind: "store" },
  },
  manage: {
    items: [
      { tag: "找岗", title: "发现岗位多选搜", desc: "「岗位」和「公司」搜索框都支持空格或逗号隔开一次搜多个（如「小米 美团」），可叠加校招/实习/社招与城市筛选。" },
      { tag: "防漏", title: "投递 · 日历 · 托盘提醒", desc: "投递行点开就能改阶段、直达「该公司心得」；关闭窗口默认缩进托盘或菜单栏，笔面试提醒照常弹出。" },
      { tag: "通知", title: "邮箱自动收 & 插件存邮件", desc: "可在设置绑定 QQ、163、Gmail 或校园邮箱自动抓招聘邮件，也能在网页邮箱里点插件「存邮件」连附件存回桌面。" },
      { tag: "备份", title: "数据与自动云备份", desc: "支持本机导出备份，以及在「设置 -> 数据与备份」配置坚果云/WebDAV 自动云备份，换电脑不丢档案。" },
    ],
  },
  privacy: {
    items: [
      { tag: "本机", title: "本地优先，发前必确认", desc: "简历档案、API Key 和私人心得均保存在你电脑本地；每次 AI 解析或深度分析发送前，都会先明确给你确认。" },
      { tag: "脱敏", title: "私人心得一键脱敏发社区", desc: "从心得发布到社区时，会在本机自动盖住手机号、邮箱、会议号及图片敏感文字，预览确认后才上传，原稿不受影响。" },
      { tag: "开源", title: "个人使用完全免费", desc: "遇到特定网站填表异常，可在「设置 -> 隐私与关于」或插件侧栏底部导出脱敏诊断信息反馈。" },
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
              <p>常用技巧都在这儿，随时翻看</p>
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
