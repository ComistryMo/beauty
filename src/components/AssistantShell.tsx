import { FormEvent, useEffect, useRef, useState } from "react";
import type { RoutineSpec, SessionState } from "../domain/types";
import { isRoutineApproved } from "../domain/routine";
import type { CallIntent, CallStatus, ConversationTurn } from "../domain/conversation";
import { VoiceInputService, type VoiceInputState } from "./services/voiceInput";
import { CallDuration } from "./CallDuration";
import { ConversationTranscript } from "./ConversationTranscript";
import { MeiyuAvatar } from "./MeiyuAvatar";
import { CallCommandInput, type CallCommandDraft } from "./CallCommandInput";
import { useImeSubmitGuard } from "../hooks/useImeSubmitGuard";

export type { CallCommandDraft } from "./CallCommandInput";

export type HomeTab = "looks" | "community" | "assistant" | "products" | "profile";

const TAB_ITEMS: Array<{ id: HomeTab; label: string; accessibleLabel?: string }> = [
  { id: "looks", label: "妆容", accessibleLabel: "妆容选择" },
  { id: "community", label: "妆友圈" },
  { id: "assistant", label: "智能助手" },
  { id: "products", label: "化妆包" },
  { id: "profile", label: "我的" }
];

function ShellIcon({ name }: { name: HomeTab | "phone" | "mic" | "volume" }) {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {name === "looks" && <><path d="M12 3a9 9 0 1 0 0 18c1.6 0 2.1-1.7 1-2.7-.9-.9-.3-2.3 1-2.3h2.5a5.5 5.5 0 0 0 5.5-5.5C22 6.4 17.5 3 12 3Z" /><circle cx="7.5" cy="10" r=".7" fill="currentColor" /><circle cx="11" cy="7" r=".7" fill="currentColor" /><circle cx="16" cy="8" r=".7" fill="currentColor" /><circle cx="6.5" cy="14.5" r=".7" fill="currentColor" /></>}
      {name === "community" && <><circle cx="9" cy="7" r="3.5" /><path d="M2 21v-3a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v3M17 4a3.5 3.5 0 0 1 0 7M19 14a5 5 0 0 1 3 4.5V21" /></>}
      {name === "products" && <><path d="M5 3h14l2 4v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7l2-4ZM3 7h18M8 11a4 4 0 0 0 8 0" /></>}
      {name === "profile" && <><circle cx="12" cy="7" r="4" /><path d="M4 21v-1a8 8 0 0 1 16 0v1" /></>}
      {name === "phone" && <path d="m8 3 2 5-3 2a16 16 0 0 0 7 7l2-3 5 2v4c0 1-1 1.7-2 1.5A20 20 0 0 1 2.5 5C2.3 4 3 3 4 3h4Z" />}
      {name === "mic" && <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M8 22h8" /></>}
      {name === "volume" && <><path d="m11 4-6 5H2v6h3l6 5V4ZM15 8a6 6 0 0 1 0 8M18 4a11 11 0 0 1 0 16" /></>}
    </svg>
  );
}

export function AppTabBar({
  activeTab,
  onChange
}: {
  activeTab: HomeTab;
  onChange(tab: HomeTab): void;
}) {
  const tabRefs = useRef<Partial<Record<HomeTab, HTMLButtonElement>>>({});
  return (
    <nav className="app-tabbar" aria-label="主导航" role="tablist" aria-orientation="horizontal">
      {TAB_ITEMS.map((item, index) => (
        <button
          key={item.id}
          ref={(element) => { tabRefs.current[item.id] = element ?? undefined; }}
          id={`home-tab-${item.id}`}
          className={`app-tab ${activeTab === item.id ? "active" : ""} ${item.id === "assistant" ? "center" : ""}`}
          type="button"
          role="tab"
          aria-selected={activeTab === item.id}
          aria-controls="home-tabpanel"
          tabIndex={activeTab === item.id ? 0 : -1}
          aria-current={activeTab === item.id ? "page" : undefined}
          aria-label={item.accessibleLabel ?? item.label}
          onClick={() => onChange(item.id)}
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
            let nextIndex: number;
            if (event.key === "ArrowRight") nextIndex = (index + 1) % TAB_ITEMS.length;
            else if (event.key === "ArrowLeft") nextIndex = (index - 1 + TAB_ITEMS.length) % TAB_ITEMS.length;
            else if (event.key === "Home") nextIndex = 0;
            else if (event.key === "End") nextIndex = TAB_ITEMS.length - 1;
            else return;
            event.preventDefault();
            event.stopPropagation();
            const next = TAB_ITEMS[nextIndex].id;
            tabRefs.current[next]?.focus({ preventScroll: true });
            onChange(next);
          }}
        >
          {item.id === "assistant"
            ? <span className="tab-orb" aria-hidden="true"><MeiyuAvatar /></span>
            : <span className="app-tab-icon"><ShellIcon name={item.id} /></span>}
          <span>{item.label}</span>
        </button>
      ))}
    </nav>
  );
}

function Mascot({ small = false }: { small?: boolean }) {
  return (
    <span className={`mascot-avatar ${small ? "small" : ""}`} aria-hidden="true">
      <MeiyuAvatar />
    </span>
  );
}

export interface AssistantHomePanelProps {
  routine: RoutineSpec;
  routines: RoutineSpec[];
  state: SessionState;
  onCall(): void;
  onSelectRoutine(routine: RoutineSpec): void;
  onTts(enabled: boolean): void;
  onRate(rate: 0.75 | 1 | 1.25): void;
  onSpeechProvider?(provider: SessionState["speechProvider"]): void;
  aiProviderAvailable?: boolean;
  availableAiPersonas?: SessionState["speechPersona"][];
  onPersona(persona: SessionState["speechPersona"]): void;
  onFontScale(scale: SessionState["fontScale"]): void;
  loud?: boolean;
  onToggleLoud?(): void;
}

export function AssistantHomePanel({
  routine,
  routines,
  state,
  onCall,
  onSelectRoutine,
  onTts,
  onRate,
  onSpeechProvider,
  aiProviderAvailable = false,
  availableAiPersonas = ["gentle", "cheerful", "concise"],
  onPersona,
  onFontScale,
  loud = false,
  onToggleLoud
}: AssistantHomePanelProps) {
  return (
    <main className="tab-page assistant-home-page meiyu-assistant-page" id="main-content" aria-labelledby="assistant-home-title">
      <section className="meiyu-cover" aria-label="美愈 AI 陪伴">
        <header className="cover-head">
          <span className="brand-mark" lang="en">Meiyu</span>
          <span className="brand-sub" lang="en">AI Beauty Companion</span>
        </header>
        <div className="hero-orb">
          <span className="orb-ring ring-1" aria-hidden="true" />
          <span className="orb-ring ring-2" aria-hidden="true" />
          <MeiyuAvatar className="orb-avatar" alt="美愈 AI 形象" priority />
          <span className="mini-product mini-compact" aria-hidden="true" />
          <span className="mini-product mini-lip" aria-hidden="true" />
          <span className="mini-product mini-serum" aria-hidden="true" />
        </div>
        <h1 className="cover-title" id="assistant-home-title">美愈<em lang="en">comes to do your makeup</em></h1>
        <button id="assistant-call-trigger" className="call-primary-button" type="button" onClick={onCall}>
          <ShellIcon name="phone" /> 呼叫美愈
        </button>
        <p className="cover-review-state">当前妆容 · {routine.title} · {isRoutineApproved(routine) ? "专家已审核" : "LAB · 内容草稿"}</p>
        <div className="persona-options" role="group" aria-label="语音风格">
          {([
            ["gentle", "温柔陪伴", "慢慢讲，给你留出时间"],
            ["cheerful", "元气朋友", "轻松一点，给你打气"],
            ["concise", "简洁教练", "一句一句讲重点"]
          ] as const).map(([value, label, description]) => (
            <button
              key={value}
              type="button"
              className={`persona-option ${state.speechPersona === value ? "selected" : ""}`}
              aria-pressed={state.speechPersona === value}
              title={description}
              disabled={state.speechProvider === "minimax" && !availableAiPersonas.includes(value)}
              onClick={() => onPersona(value)}
            >{label}</button>
          ))}
        </div>
        <div className="a11y-row" role="group" aria-label="快捷无障碍设置">
          <button className="a11y-chip" type="button" aria-pressed={state.fontScale !== "standard"} onClick={() => onFontScale(state.fontScale === "standard" ? "large" : "standard")}>
            大字 <span>{state.fontScale === "standard" ? "关" : "开"}</span>
          </button>
          {onToggleLoud && <button className="a11y-chip" type="button" aria-pressed={loud} onClick={onToggleLoud}>大音量 <span>{loud ? "开" : "关"}</span></button>}
        </div>
        <p className="call-hint">无需先开相机，小愈会跟着你的节奏。<br />镜面由你开启，画面仅在本机处理。</p>
      </section>

      <details className="assistant-details">
        <summary><span>当前妆容 · {routine.title}<small>教程与语音设置</small></span><span className="details-chevron" aria-hidden="true">⌄</span></summary>
        <div className="assistant-current-routine">
          <p className="eyebrow">{isRoutineApproved(routine) ? "专家已审核" : "LAB 内容草稿"} · {routine.estimatedMinutes[0]}–{routine.estimatedMinutes[1]} 分钟</p>
          <p>{routine.description}</p>
          <span className="privacy-pill">画面仅本机处理</span>
        </div>

      <section className="assistant-settings-card" aria-labelledby="assistant-settings-title">
        <div className="section-heading-row">
          <h2 id="assistant-settings-title">按你喜欢的方式说话</h2>
        </div>
        <div className="assistant-setting-grid">
          <label className="setting-control">
            <span>语音播报</span>
            <select value={state.ttsEnabled ? "on" : "off"} onChange={(event) => onTts(event.target.value === "on")}>
              <option value="on">开启（字幕同步显示）</option>
              <option value="off">关闭（只看字幕）</option>
            </select>
          </label>
          <label className="setting-control">
            <span>语速</span>
            <select value={state.speechRate} onChange={(event) => onRate(Number(event.target.value) as 0.75 | 1 | 1.25)}>
              <option value="0.75">慢速 0.75×</option>
              <option value="1">标准 1×</option>
              <option value="1.25">较快 1.25×</option>
            </select>
          </label>
          <label className="setting-control">
            <span>字号</span>
            <select value={state.fontScale} onChange={(event) => onFontScale(event.target.value as SessionState["fontScale"]) }>
              <option value="standard">标准</option>
              <option value="large">大字</option>
              <option value="x-large">特大</option>
            </select>
          </label>
          {onSpeechProvider && (
            <label className="setting-control">
              <span>声音引擎</span>
              <select value={state.speechProvider} onChange={(event) => onSpeechProvider(event.target.value as SessionState["speechProvider"])}>
                <option value="local">设备语音（离线）</option>
                <option value="minimax" disabled={!aiProviderAvailable}>小愈 AI 音色{aiProviderAvailable ? "" : "（未配置）"}</option>
              </select>
              <small className="setting-help">
                {state.speechProvider === "minimax"
                  ? "内置固定教程优先播放预生成音频；只有动态或导入教程才会发送当前步骤文字生成语音，不发送图片、链接或人脸数据。"
                  : "由浏览器或系统朗读，不调用 MiniMax；可用音色取决于当前设备。"}
              </small>
            </label>
          )}
        </div>
      </section>

      <section className="routine-library-card" aria-labelledby="assistant-routines-title">
        <div className="section-heading-row">
          <div><p className="eyebrow">灵感起点</p><h2 id="assistant-routines-title">换一套妆容</h2></div>
          <span className="settings-badge">{routines.length} 套可选</span>
        </div>
        <div className="assistant-routine-grid">
          {routines.map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              className={`assistant-routine-tile ${candidate.id === routine.id ? "selected" : ""}`}
              aria-pressed={candidate.id === routine.id}
              onClick={() => onSelectRoutine(candidate)}
            >
              <span className="routine-swatch" aria-hidden="true" />
              <strong>{candidate.title}</strong>
              <small>{candidate.estimatedMinutes[0]}–{candidate.estimatedMinutes[1]} 分钟 · 六步</small>
              <small className="routine-review-state">{isRoutineApproved(candidate) ? "专家已审核" : "LAB · 内容草稿"}</small>
            </button>
          ))}
        </div>
      </section>
      </details>
    </main>
  );
}

interface CommunityPost {
  id: string;
  name: string;
  text: string;
  tag: string;
  sample?: boolean;
}

const INITIAL_COMMUNITY_POSTS: CommunityPost[] = [
  { id: "seed-wang", name: "示例用户 A · 银龄新手", text: "跟着小愈学化妆第三天！今天终于把眉毛画顺了，慢慢来真的有用。", tag: "#银龄妆教", sample: true },
  { id: "seed-li", name: "示例用户 B · 化妆新手", text: "今天试了清透腮红，先少量点开再叠色，手不抖了。", tag: "#今日妆容打卡", sample: true },
  { id: "seed-chen", name: "示例用户 C · 学生", text: "把喜欢的妆容链接导入后，步骤清楚多了，终于知道先做什么。", tag: "#新手互助", sample: true },
  { id: "seed-official", name: "小愈 · 官方演示", text: "无界体验家 Demo 更新：每一步都能重听、后退或跳过，欢迎分享你的过程。", tag: "#无界体验家", sample: true }
];

const COMMUNITY_TOPICS = ["全部", "#今日妆容打卡", "#新手互助", "#无界体验家"] as const;

interface LocalProduct {
  id: string;
  name: string;
  category: string;
  status: string;
}

/** Page state belongs to the current app session, never to browser storage. */
export interface HomeMemory {
  community: {
    posts: CommunityPost[];
    topic: (typeof COMMUNITY_TOPICS)[number];
    likedIds: string[];
    composerOpen: boolean;
    draft: string;
    notice: string;
  };
  products: {
    products: LocalProduct[];
    adding: boolean;
    name: string;
    category: string;
    notice: string;
  };
}

export function createHomeMemory(): HomeMemory {
  return {
    community: {
      posts: INITIAL_COMMUNITY_POSTS.map((post) => ({ ...post })),
      topic: "全部",
      likedIds: [],
      composerOpen: false,
      draft: "",
      notice: ""
    },
    products: { products: [], adding: false, name: "", category: "其他", notice: "" }
  };
}

function usePanelSession<T>(initial: () => T, session?: T, onSessionChange?: (value: T) => void) {
  const [local, setLocal] = useState(initial);
  const value = session ?? local;
  const currentRef = useRef(value);
  currentRef.current = value;
  const update = (updater: (current: T) => T) => {
    const next = updater(currentRef.current);
    currentRef.current = next;
    if (session === undefined) setLocal(next);
    onSessionChange?.(next);
  };
  return [value, update] as const;
}

function makeLocalId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

export function CommunityPanel({
  session,
  onSessionChange
}: {
  session?: HomeMemory["community"];
  onSessionChange?(value: HomeMemory["community"]): void;
} = {}) {
  const [{ posts, topic, likedIds, composerOpen, draft, notice }, update] = usePanelSession(
    () => createHomeMemory().community, session, onSessionChange
  );
  const visiblePosts = topic === "全部" ? posts : posts.filter((post) => post.tag === topic);
  const composerToggleRef = useRef<HTMLButtonElement>(null);

  const publish = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    update((current) => ({
      ...current,
      posts: [{ id: makeLocalId("post"), name: "我", text, tag: topic === "全部" ? "#今日妆容打卡" : topic }, ...current.posts],
      draft: "",
      composerOpen: false,
      notice: "已添加到本机预览；正式版本会在发布前再次确认隐私。"
    }));
    composerToggleRef.current?.focus();
  };

  return (
    <main className="tab-page community-page" id="main-content" aria-labelledby="community-title">
      <header className="tab-page-header compact"><div><h1 id="community-title">妆友圈<em lang="en">Beauty Circle</em></h1></div><span className="privacy-pill">本机预览</span></header>
      <p className="tab-lead panel-intro">一起学习，不比较。下方种子内容均为虚构示例，不代表真实用户或线上社区。</p>
      <div className="topic-row" role="group" aria-label="话题筛选">{COMMUNITY_TOPICS.map((item) => <button key={item} className={`topic-chip ${topic === item ? "active" : ""}`} type="button" aria-pressed={topic === item} onClick={() => update((current) => ({ ...current, topic: item, notice: `已切换到${item}，先看看大家的过程分享。` }))}>{item}</button>)}</div>
      <section className="community-feed" aria-label="妆友分享">
        {visiblePosts.length === 0 && <p className="community-empty" role="status">这个话题还没有本机预览分享，欢迎成为第一个记录的人。</p>}
        {visiblePosts.map((post) => {
          const isLiked = likedIds.includes(post.id);
          return <article className="community-post" key={post.id}><div className="post-avatar" aria-hidden="true">{post.name.slice(0, 1)}</div><div><div className="post-meta"><strong>{post.name}</strong><span>{post.sample ? "非真实用户" : "刚刚"}</span></div>{post.sample && <span className="sample-chip">虚构演示示例</span>}<p>{post.text}</p><span className="post-tag">{post.tag}</span><div className="post-actions"><button type="button" aria-pressed={isLiked} onClick={() => update((current) => ({ ...current, likedIds: current.likedIds.includes(post.id) ? current.likedIds.filter((id) => id !== post.id) : [...current.likedIds, post.id] }))}>{isLiked ? "♥ 已鼓励" : "♡ 鼓励"}</button><button type="button" onClick={() => update((current) => ({ ...current, notice: "回复功能正在设计中；你可以先用鼓励表达支持。" }))}>回复</button></div></div></article>;
        })}
      </section>
      {notice && <p className="panel-notice" role="status" aria-live="polite">{notice}</p>}
      <button ref={composerToggleRef} className="button secondary community-compose" type="button" aria-expanded={composerOpen} onClick={() => update((current) => ({ ...current, composerOpen: !current.composerOpen }))}>{composerOpen ? "收起分享框" : "＋ 分享今天的进步"}</button>
      {composerOpen && <form className="community-composer" onSubmit={publish}><label htmlFor="community-draft">写下今天的小进步</label><textarea id="community-draft" rows={3} maxLength={300} value={draft} onChange={(event) => update((current) => ({ ...current, draft: event.target.value }))} placeholder="例如：今天把眉尾画得更顺了……" /><button className="button primary" type="submit" disabled={!draft.trim()}>发布到本机预览</button></form>}
    </main>
  );
}

export function ProductsPanel({
  session,
  onSessionChange
}: {
  session?: HomeMemory["products"];
  onSessionChange?(value: HomeMemory["products"]): void;
} = {}) {
  const [{ products, adding, name, category, notice }, update] = usePanelSession(
    () => createHomeMemory().products, session, onSessionChange
  );
  const addToggleRef = useRef<HTMLButtonElement>(null);
  const imeSubmitGuard = useImeSubmitGuard();
  const addProduct = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (imeSubmitGuard.shouldBlockSubmit()) return;
    const cleanName = name.trim();
    if (!cleanName) return;
    update((current) => ({
      ...current,
      products: [...current.products, { id: makeLocalId("product"), name: cleanName, category, status: "已添加" }],
      name: "",
      adding: false,
      notice: "已加入本机化妆包；这里只做步骤提醒，不提供购买推荐。"
    }));
    addToggleRef.current?.focus();
  };
  return (
    <main className="tab-page products-page" id="main-content" aria-labelledby="products-title">
      <header className="tab-page-header compact"><div><h1 id="products-title">我的化妆包<em lang="en">My Vanity</em></h1></div><span className="bag-count">{products.length} 件</span></header>
      <div className="bag-stage" aria-hidden="true"><span className="float-item fi-compact" /><span className="float-item fi-lip" /><span className="float-item fi-serum" /></div>
      <p className="tab-lead panel-intro">只管理手边已有的产品，不做购买推荐。</p>
      <section className="bag-summary-strip"><div className="bag-progress"><span style={{ width: `${Math.min(100, products.length / 6 * 100)}%` }} /></div><strong>{products.length > 0 ? `本次已记录 ${products.length} 件手边产品` : "本次尚未记录手边产品"}</strong><small>应用不会自动读取你的物品；这里只记录你在本次页面中主动添加的名称</small></section>
      {products.length > 0
        ? <section className="product-list" aria-label="我的产品列表">{products.map((product) => <article className="product-row" key={product.id}><span className="product-icon" aria-hidden="true">✦</span><div><strong>{product.name}</strong><small>{product.category} · 个人用品</small></div><span className="product-status">{product.status}</span></article>)}</section>
        : <section className="product-empty" aria-label="化妆包为空"><strong>还没有添加产品</strong><p>这是正常的：原型没有读取你的账号、相册或购物记录。需要时可手动添加，也可以直接跳过。</p></section>}
      {notice && <p className="panel-notice" role="status" aria-live="polite">{notice}</p>}
      <button ref={addToggleRef} className="button secondary full-width" type="button" aria-expanded={adding} onClick={() => update((current) => ({ ...current, adding: !current.adding }))}>{adding ? "收起添加表单" : "＋ 添加手边产品"}</button>
      {adding && <form className="product-add-form" onSubmit={addProduct}><label htmlFor="product-name">产品名称</label><input id="product-name" value={name} maxLength={40} onChange={(event) => update((current) => ({ ...current, name: event.target.value }))} {...imeSubmitGuard.inputProps} placeholder="例如：润色唇膏" /><label htmlFor="product-category">所属步骤</label><select id="product-category" value={category} onChange={(event) => update((current) => ({ ...current, category: event.target.value }))}><option>妆前</option><option>底妆</option><option>眉眼</option><option>腮红</option><option>唇妆</option><option>其他</option></select><button className="button primary" type="submit" disabled={!name.trim()}>加入化妆包</button></form>}
    </main>
  );
}

export function ProfilePanel({
  state,
  onTts,
  onRate,
  onFontScale,
  loud = false,
  onToggleLoud,
  stats = { completedRoutines: 0, checkIns: 0, favorites: 0 }
}: Pick<AssistantHomePanelProps, "state" | "onTts" | "onRate" | "onFontScale" | "loud" | "onToggleLoud"> & {
  stats?: { completedRoutines: number; checkIns: number; favorites: number };
}) {
  return (
    <main className="tab-page profile-page" id="main-content" aria-labelledby="profile-title">
      <header className="tab-page-header compact"><h1 id="profile-title">我的<em lang="en">Profile</em></h1></header>
      <section className="profile-identity-card" aria-label="本次会话学习统计">
        <span className="profile-avatar" aria-hidden="true">我</span><strong>我的学习空间</strong>
        <div className="profile-stat-grid"><div><strong>{stats.completedRoutines}</strong><span>本次完成教程</span></div><div><strong>{stats.checkIns}</strong><span>本次打卡</span></div><div><strong>{stats.favorites}</strong><span>本次收藏妆容</span></div></div>
      </section>
      <div className="a11y-row" role="group" aria-label="快捷无障碍设置"><button className="a11y-chip" type="button" aria-pressed={state.fontScale !== "standard"} onClick={() => onFontScale(state.fontScale === "standard" ? "large" : "standard")}>大字模式 <span>{state.fontScale === "standard" ? "关" : "开"}</span></button>{onToggleLoud && <button className="a11y-chip" type="button" aria-pressed={loud} onClick={onToggleLoud}>大音量 <span>{loud ? "开" : "关"}</span></button>}</div>
      <p className="tab-lead panel-intro">按自己的节奏，积累每一次小进步。当前原型只统计本次打开页面后的操作。</p>
      <section className="profile-settings" aria-labelledby="profile-settings-title"><div className="section-heading-row"><h2 id="profile-settings-title">无障碍与语音</h2><span className="settings-badge">快捷设置</span></div><label className="setting-control"><span>语音播报</span><select value={state.ttsEnabled ? "on" : "off"} onChange={(event) => onTts(event.target.value === "on")}><option value="on">开启</option><option value="off">关闭（字幕保留）</option></select></label><label className="setting-control"><span>语速</span><select value={state.speechRate} onChange={(event) => onRate(Number(event.target.value) as 0.75 | 1 | 1.25)}><option value="0.75">慢速 0.75×</option><option value="1">标准 1×</option><option value="1.25">较快 1.25×</option></select></label><label className="setting-control"><span>字号</span><select value={state.fontScale} onChange={(event) => onFontScale(event.target.value as SessionState["fontScale"])}><option value="standard">标准</option><option value="large">大字</option><option value="x-large">特大</option></select></label></section>
      <details className="profile-privacy"><summary>隐私说明</summary><p>摄像头仅在你主动开启后使用；画面和人脸关键点只在当前设备内存中处理，不录制、不上传。退出时会立即关闭摄像头。</p></details>
    </main>
  );
}

export interface ConversationOverlayProps {
  routine: RoutineSpec;
  turns: ConversationTurn[];
  status: CallStatus;
  startedAt?: number;
  elapsedSeconds?: number;
  muted: boolean;
  paused?: boolean;
  loud: boolean;
  cameraMode?: boolean;
  atLastStep?: boolean;
  onToggleMute(): void;
  onToggleLoud(): void;
  onHangup(): void;
  onQuickIntent(intent: CallIntent): void;
  onBackToCamera?(): void;
  onTextCommand(command: string): void;
  commandDraft?: CallCommandDraft;
  /** Stop current playback before starting user-initiated speech recognition. */
  onInterruptSpeech?(): void;
}

function VoiceCommandButton({
  onCommand,
  onInterruptSpeech
}: {
  onCommand(command: string): void;
  onInterruptSpeech?(): void;
}) {
  const [voiceState, setVoiceState] = useState<VoiceInputState>({
    supported: false,
    phase: "unsupported"
  });
  const commandRef = useRef(onCommand);
  commandRef.current = onCommand;
  const serviceRef = useRef<VoiceInputService | undefined>(undefined);
  const acceptingResultsRef = useRef(false);

  useEffect(() => {
    let active = true;
    const service = new VoiceInputService(
      (text) => {
        if (active && acceptingResultsRef.current && !document.hidden && serviceRef.current === service) {
          acceptingResultsRef.current = false;
          commandRef.current(text);
        }
      },
      (nextState) => {
        if (!active) return;
        if (nextState.phase === "error" || nextState.phase === "unsupported") acceptingResultsRef.current = false;
        setVoiceState(nextState);
      }
    );
    serviceRef.current = service;
    setVoiceState(service.currentState);
    const stopForLifecycle = () => {
      // Invalidate before stop(): a browser can synchronously emit a final result.
      acceptingResultsRef.current = false;
      service.stop();
    };
    const onVisibilityChange = () => {
      if (document.hidden) stopForLifecycle();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", stopForLifecycle);
    return () => {
      active = false;
      acceptingResultsRef.current = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", stopForLifecycle);
      service.dispose();
      serviceRef.current = undefined;
    };
  }, []);

  const listening = voiceState.phase === "listening";
  const starting = voiceState.phase === "starting";
  const voiceActive = starting || listening;
  const error = voiceState.phase === "error" ? voiceState.error : undefined;
  return (
    <div className="voice-command-control">
      <button
        className={`voice-command-button ${voiceActive ? "active" : ""}`}
        type="button"
        disabled={!voiceState.supported}
        aria-pressed={voiceActive}
        onClick={() => {
          const service = serviceRef.current;
          if (!service || document.hidden) return;
          if (service.active) {
            acceptingResultsRef.current = false;
            service.stop();
          } else {
            onInterruptSpeech?.();
            acceptingResultsRef.current = true;
            if (!service.start()) acceptingResultsRef.current = false;
          }
        }}
      >
        <ShellIcon name="mic" />{starting ? "取消语音输入" : listening ? "停止聆听" : "开始说话"}
      </button>
      <span className="voice-command-note" role={error ? "alert" : "status"} aria-live="polite">
        {starting ? "正在等待浏览器启动语音输入，可随时取消。" : ""}
        {error ?? (voiceState.supported
          ? "只在你点击后请求语音输入；识别处理方式取决于浏览器或系统，介意联网处理时请使用文字或按钮"
          : "当前浏览器不支持语音输入，请使用文字或按钮")}
      </span>
    </div>
  );
}

export function ConversationOverlay({
  routine,
  turns,
  status,
  startedAt,
  elapsedSeconds,
  muted,
  paused = false,
  loud,
  cameraMode = false,
  atLastStep = false,
  onToggleMute,
  onToggleLoud,
  onHangup,
  onQuickIntent,
  onBackToCamera,
  onTextCommand,
  commandDraft,
  onInterruptSpeech
}: ConversationOverlayProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const hangupRef = useRef(onHangup);
  hangupRef.current = onHangup;
  const statusLabel = status === "connecting"
    ? "正在连接"
    : status === "speaking"
      ? "小愈正在说话"
      : status === "muted"
        ? paused ? "已暂停，字幕仍可见" : "播报已关闭，字幕仍可见"
        : status === "camera" ? "镜面已开启" : "等待你的指令";

  useEffect(() => {
    const previous = document.activeElement;
    const dialog = dialogRef.current;
    const heading = dialog?.querySelector<HTMLElement>(".assistant-call-title");
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    heading?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        hangupRef.current();
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex='-1'])"
      )).filter((element) => element.tabIndex >= 0 && !element.closest("[hidden], [inert], [aria-hidden='true']") && element.getClientRects().length > 0);
      event.stopPropagation();
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!dialog.contains(document.activeElement) || document.activeElement === dialog) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      queueMicrotask(() => {
        // A different modal owns focus if this one was replaced during cleanup.
        if (document.querySelector("[role='dialog'][aria-modal='true']")) return;
        if (previous instanceof HTMLElement && previous !== document.body && document.contains(previous) && !previous.closest("[inert], [hidden]")) {
          previous.focus();
          if (document.activeElement === previous) return;
        }
        const fallback = document.getElementById("assistant-call-trigger") ?? document.querySelector<HTMLElement>("#main-content h1[tabindex='-1']");
        if (fallback instanceof HTMLElement && !fallback.closest("[inert], [hidden]")) fallback.focus();
      });
    };
  }, []);

  return (
    <div ref={dialogRef} className={`assistant-call-overlay ${cameraMode ? "camera-call-overlay" : ""}`} role="dialog" aria-modal="true" aria-labelledby="call-dialog-title" tabIndex={-1}>
      <div className="call-background-glow" aria-hidden="true" />
      <header className="call-header"><button className="call-back-button" type="button" onClick={cameraMode ? onBackToCamera : onHangup}>{cameraMode ? "返回镜面" : "结束通话"}</button><div className="call-header-center"><span className="call-live-dot" aria-hidden="true" /> <span id="call-dialog-title">正在与小愈通话</span><CallDuration startedAt={startedAt} elapsedSeconds={elapsedSeconds} /></div><button className="call-header-hangup" type="button" onClick={onHangup}>挂断</button></header>
      <main className="call-body">
        <div className="call-avatar-area"><span className={`call-pulse ${status === "speaking" ? "speaking" : ""}`} aria-hidden="true" /><Mascot /><p className="assistant-call-title" tabIndex={-1}>美愈 · 小愈</p><p className="call-routine">{routine.title} · <span className="call-review-state">{isRoutineApproved(routine) ? "专家已审核" : "LAB · 内容草稿"}</span></p><p className="call-status" role="status" aria-live="polite">{statusLabel}</p><div className={`call-wave ${status === "speaking" ? "active" : ""}`} aria-hidden="true">{Array.from({ length: 9 }, (_, index) => <i key={index} />)}</div></div>
        <ConversationTranscript turns={turns} />
        <div className="call-quick-actions" role="group" aria-label="快捷指令"><button type="button" onClick={() => onQuickIntent(cameraMode ? "close_camera" : "open_camera")}>{cameraMode ? "关闭摄像头" : "打开摄像头"}</button><button type="button" onClick={() => onQuickIntent("repeat_step")}>再讲一遍</button><button type="button" onClick={() => onQuickIntent("prev_step")}>上一步</button><button type="button" onClick={() => onQuickIntent("next_step")}>{atLastStep ? "完成教程" : "下一步"}</button><button type="button" onClick={() => onQuickIntent(paused ? "resume" : "pause")}>{paused ? "继续" : "暂停"}</button></div>
        <CallCommandInput onCommand={onTextCommand} draft={commandDraft}><VoiceCommandButton onCommand={onTextCommand} onInterruptSpeech={onInterruptSpeech} /></CallCommandInput>
      </main>
      <footer className="call-controls" aria-label="通话控制"><button type="button" className={muted ? "active" : ""} aria-pressed={muted} onClick={onToggleMute}><ShellIcon name="volume" />{muted ? "开启播报" : "关闭播报"}</button><button type="button" className={loud ? "active" : ""} aria-pressed={loud} onClick={onToggleLoud}><ShellIcon name="volume" />{loud ? "大音量已开" : "大音量"}</button><button type="button" className="hangup" onClick={onHangup}><ShellIcon name="phone" />挂断</button></footer>
    </div>
  );
}

export function FloatingAssistant({
  status,
  onExpand,
  onHangup
}: {
  status: CallStatus;
  onExpand(): void;
  onHangup(): void;
}) {
  return <div className="floating-assistant"><button type="button" className={`floating-assistant-button ${status === "speaking" ? "speaking" : ""}`} onClick={onExpand} aria-label="展开小愈通话界面"><Mascot small /><span className="floating-status-dot" aria-hidden="true" /></button><button type="button" className="floating-hangup" onClick={onHangup} aria-label="挂断并关闭摄像头">×</button></div>;
}

export function HomeTabPanel({
  activeTab,
  ...props
}: { activeTab: HomeTab } & AssistantHomePanelProps & { onCommunity?: never }) {
  if (activeTab === "assistant") return <AssistantHomePanel {...props} />;
  if (activeTab === "community") return <CommunityPanel />;
  if (activeTab === "products") return <ProductsPanel />;
  if (activeTab === "profile") return <ProfilePanel state={props.state} onTts={props.onTts} onRate={props.onRate} onFontScale={props.onFontScale} loud={props.loud} onToggleLoud={props.onToggleLoud} />;
  return null;
}
