import { FormEvent, useEffect, useRef, useState } from "react";
import type { RoutineSpec, SessionState } from "../domain/types";
import type { CallIntent, CallStatus, ConversationTurn } from "../domain/conversation";
import { VoiceInputService, type VoiceInputState } from "./services/voiceInput";

export type HomeTab = "looks" | "community" | "assistant" | "products" | "profile";

const TAB_ITEMS: Array<{ id: HomeTab; label: string; icon: string }> = [
  { id: "looks", label: "妆容选择", icon: "✦" },
  { id: "community", label: "妆友圈", icon: "♡" },
  { id: "assistant", label: "智能助手", icon: "◉" },
  { id: "products", label: "化妆包", icon: "▣" },
  { id: "profile", label: "我的", icon: "○" }
];

export function AppTabBar({
  activeTab,
  onChange
}: {
  activeTab: HomeTab;
  onChange(tab: HomeTab): void;
}) {
  return (
    <nav className="app-tabbar" aria-label="主导航" role="tablist">
      {TAB_ITEMS.map((item) => (
        <button
          key={item.id}
          className={`app-tab ${activeTab === item.id ? "active" : ""} ${item.id === "assistant" ? "center" : ""}`}
          type="button"
          role="tab"
          aria-selected={activeTab === item.id}
          aria-current={activeTab === item.id ? "page" : undefined}
          onClick={() => onChange(item.id)}
        >
          <span className="app-tab-icon" aria-hidden="true">{item.icon}</span>
          <span>{item.label}</span>
        </button>
      ))}
    </nav>
  );
}

function Mascot({ small = false }: { small?: boolean }) {
  return (
    <span className={`mascot-avatar ${small ? "small" : ""}`} aria-hidden="true">
      <span className="mascot-star">✦</span>
      <span className="mascot-face">
        <i />
        <i />
        <b />
      </span>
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
  onFontScale
}: AssistantHomePanelProps) {
  return (
    <main className="tab-page assistant-home-page" id="main-content" aria-labelledby="assistant-home-title">
      <header className="tab-page-header">
        <div>
          <p className="eyebrow">美愈 AI · BeautyBridge</p>
          <h1 id="assistant-home-title">小愈，随时陪你化妆</h1>
          <p className="tab-lead">像打电话一样聊化妆。你说慢一点、再讲一遍，或者打开摄像头，我都会跟着你的节奏。</p>
        </div>
        <span className="privacy-pill">🔒 画面仅本机处理</span>
      </header>

      <section className="assistant-hero-card" aria-labelledby="call-assistant-title">
        <div className="assistant-avatar-wrap">
          <span className="avatar-ring" aria-hidden="true" />
          <Mascot />
        </div>
        <div className="assistant-hero-copy">
          <p className="eyebrow">当前教程 · {routine.estimatedMinutes[0]}–{routine.estimatedMinutes[1]} 分钟</p>
          <h2 id="call-assistant-title">{routine.title}</h2>
          <p>{routine.description}</p>
          <button className="call-primary-button" type="button" onClick={onCall}>
            <span aria-hidden="true">☎</span> 呼叫小愈
          </button>
          <small className="call-hint">点一下开始对话；进入镜面前不会请求摄像头。</small>
        </div>
      </section>

      <section className="assistant-settings-card" aria-labelledby="assistant-settings-title">
        <div className="section-heading-row">
          <div><p className="eyebrow">陪伴方式</p><h2 id="assistant-settings-title">按你喜欢的方式说话</h2></div>
          <span className="settings-badge">可随时调整</span>
        </div>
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
              disabled={state.speechProvider === "minimax" && !availableAiPersonas.includes(value)}
              onClick={() => onPersona(value)}
            >
              <strong>{label}</strong><span>{description}</span>
            </button>
          ))}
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
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

interface CommunityPost {
  id: string;
  name: string;
  text: string;
  tag: string;
}

const INITIAL_COMMUNITY_POSTS: CommunityPost[] = [
  { id: "seed-wang", name: "王阿姨 · 62岁", text: "跟着小愈学化妆第三天！今天终于把眉毛画顺了，慢慢来真的有用。", tag: "#银龄妆教" },
  { id: "seed-li", name: "李女士 · 45岁", text: "今天试了清透腮红，先少量点开再叠色，手不抖了。", tag: "#今日妆容打卡" },
  { id: "seed-chen", name: "陈同学 · 23岁", text: "把喜欢的妆容链接导入后，步骤清楚多了，终于知道先做什么。", tag: "#新手互助" },
  { id: "seed-official", name: "小愈 · 官方", text: "无界体验家 Demo 更新：每一步都能重听、后退或跳过，欢迎分享你的过程。", tag: "#无界体验家" }
];

const COMMUNITY_TOPICS = ["全部", "#今日妆容打卡", "#新手互助", "#无界体验家"] as const;

function makeLocalId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

export function CommunityPanel() {
  const [posts, setPosts] = useState<CommunityPost[]>(() => INITIAL_COMMUNITY_POSTS.map((post) => ({ ...post })));
  const [topic, setTopic] = useState<(typeof COMMUNITY_TOPICS)[number]>("全部");
  const [liked, setLiked] = useState<Set<string>>(() => new Set());
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  const visiblePosts = topic === "全部" ? posts : posts.filter((post) => post.tag === topic);

  const publish = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setPosts((current) => [{ id: makeLocalId("post"), name: "我", text, tag: topic === "全部" ? "#今日妆容打卡" : topic }, ...current]);
    setDraft("");
    setComposerOpen(false);
    setNotice("已添加到本机预览；正式版本会在发布前再次确认隐私。");
  };

  return (
    <main className="tab-page community-page" id="main-content" aria-labelledby="community-title">
      <header className="tab-page-header compact"><div><p className="eyebrow">一起学习，不比较</p><h1 id="community-title">妆友圈</h1><p className="tab-lead">分享过程、互相鼓励；这里没有颜值排名。</p></div><span className="privacy-pill">友善社区</span></header>
      <div className="topic-row" role="group" aria-label="话题筛选">{COMMUNITY_TOPICS.map((item) => <button key={item} className={`topic-chip ${topic === item ? "active" : ""}`} type="button" aria-pressed={topic === item} onClick={() => { setTopic(item); setNotice(`已切换到${item}，先看看大家的过程分享。`); }}>{item}</button>)}</div>
      <section className="community-feed" aria-label="妆友分享">
        {visiblePosts.length === 0 && <p className="community-empty" role="status">这个话题还没有本机预览分享，欢迎成为第一个记录的人。</p>}
        {visiblePosts.map((post) => {
          const isLiked = liked.has(post.id);
          return <article className="community-post" key={post.id}><div className="post-avatar" aria-hidden="true">{post.name.slice(0, 1)}</div><div><div className="post-meta"><strong>{post.name}</strong><span>刚刚</span></div><p>{post.text}</p><span className="post-tag">{post.tag}</span><div className="post-actions"><button type="button" aria-pressed={isLiked} onClick={() => setLiked((current) => { const next = new Set(current); if (next.has(post.id)) next.delete(post.id); else next.add(post.id); return next; })}>{isLiked ? "♥ 已鼓励" : "♡ 鼓励"}</button><button type="button" onClick={() => setNotice("回复功能正在设计中；你可以先用鼓励表达支持。")}>回复</button></div></div></article>;
        })}
      </section>
      {notice && <p className="panel-notice" role="status" aria-live="polite">{notice}</p>}
      <button className="button secondary community-compose" type="button" onClick={() => setComposerOpen((open) => !open)}>{composerOpen ? "收起分享框" : "＋ 分享今天的进步"}</button>
      {composerOpen && <form className="community-composer" onSubmit={publish}><label htmlFor="community-draft">写下今天的小进步</label><textarea id="community-draft" rows={3} maxLength={300} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="例如：今天把眉尾画得更顺了……" /><button className="button primary" type="submit" disabled={!draft.trim()}>发布到本机预览</button></form>}
    </main>
  );
}

export function ProductsPanel() {
  const [products, setProducts] = useState(() => [
    { id: "product-prep", name: "保湿妆前乳", category: "妆前", status: "本步常用" },
    { id: "product-brow", name: "细致眉笔", category: "眉眼", status: "本步使用" },
    { id: "product-blush", name: "膏状腮红", category: "腮红", status: "本步使用" },
    { id: "product-lip", name: "豆沙色唇膏", category: "唇妆", status: "本步使用" }
  ]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("其他");
  const [notice, setNotice] = useState("");
  const addProduct = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return;
    setProducts((current) => [...current, { id: makeLocalId("product"), name: cleanName, category, status: "已添加" }]);
    setName("");
    setAdding(false);
    setNotice("已加入本机化妆包；这里只做步骤提醒，不提供购买推荐。");
  };
  return (
    <main className="tab-page products-page" id="main-content" aria-labelledby="products-title">
      <header className="tab-page-header compact"><div><p className="eyebrow">只管理手边已有的产品</p><h1 id="products-title">我的化妆包</h1><p className="tab-lead">小愈会提醒本步需要什么，不做购买推荐。</p></div><span className="bag-count">{products.length} 件</span></header>
      <section className="bag-summary-strip"><div className="bag-progress"><span style={{ width: `${Math.min(100, products.length / 6 * 100)}%` }} /></div><strong>本次已记录 {products.length} 件手边产品</strong><small>这里只做步骤提醒；是否“备齐”由你确认，缺少的步骤也可跳过</small></section>
      <section className="product-list" aria-label="我的产品列表">{products.map((product) => <article className="product-row" key={product.id}><span className="product-icon" aria-hidden="true">✦</span><div><strong>{product.name}</strong><small>{product.category} · 个人用品</small></div><span className="product-status">{product.status}</span></article>)}</section>
      {notice && <p className="panel-notice" role="status" aria-live="polite">{notice}</p>}
      <button className="button secondary full-width" type="button" onClick={() => setAdding((open) => !open)}>{adding ? "收起添加表单" : "＋ 添加手边产品"}</button>
      {adding && <form className="product-add-form" onSubmit={addProduct}><label htmlFor="product-name">产品名称</label><input id="product-name" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} placeholder="例如：润色唇膏" /><label htmlFor="product-category">所属步骤</label><select id="product-category" value={category} onChange={(event) => setCategory(event.target.value)}><option>妆前</option><option>底妆</option><option>眉眼</option><option>腮红</option><option>唇妆</option><option>其他</option></select><button className="button primary" type="submit" disabled={!name.trim()}>加入化妆包</button></form>}
    </main>
  );
}

export function ProfilePanel({
  state,
  onTts,
  onRate,
  onFontScale,
  stats = { completedRoutines: 0, checkIns: 0, favorites: 0 }
}: Pick<AssistantHomePanelProps, "state" | "onTts" | "onRate" | "onFontScale"> & {
  stats?: { completedRoutines: number; checkIns: number; favorites: number };
}) {
  return (
    <main className="tab-page profile-page" id="main-content" aria-labelledby="profile-title">
      <header className="tab-page-header compact"><div><p className="eyebrow">你的学习记录</p><h1 id="profile-title">我的</h1><p className="tab-lead">按自己的节奏，积累每一次小进步。当前原型只统计本次打开页面后的操作。</p></div><span className="profile-avatar" aria-hidden="true">我</span></header>
      <section className="profile-stat-grid" aria-label="本次会话学习统计"><div><strong>{stats.completedRoutines}</strong><span>本次完成教程</span></div><div><strong>{stats.checkIns}</strong><span>本次打卡</span></div><div><strong>{stats.favorites}</strong><span>本次收藏妆容</span></div></section>
      <section className="profile-settings" aria-labelledby="profile-settings-title"><div className="section-heading-row"><h2 id="profile-settings-title">无障碍与语音</h2><span className="settings-badge">快捷设置</span></div><label className="setting-control"><span>语音播报</span><select value={state.ttsEnabled ? "on" : "off"} onChange={(event) => onTts(event.target.value === "on")}><option value="on">开启</option><option value="off">关闭（字幕保留）</option></select></label><label className="setting-control"><span>语速</span><select value={state.speechRate} onChange={(event) => onRate(Number(event.target.value) as 0.75 | 1 | 1.25)}><option value="0.75">慢速 0.75×</option><option value="1">标准 1×</option><option value="1.25">较快 1.25×</option></select></label><label className="setting-control"><span>字号</span><select value={state.fontScale} onChange={(event) => onFontScale(event.target.value as SessionState["fontScale"])}><option value="standard">标准</option><option value="large">大字</option><option value="x-large">特大</option></select></label></section>
      <details className="profile-privacy"><summary>隐私说明</summary><p>摄像头仅在你主动开启后使用；画面和人脸关键点只在当前设备内存中处理，不录制、不上传。退出时会立即关闭摄像头。</p></details>
    </main>
  );
}

export interface ConversationOverlayProps {
  routine: RoutineSpec;
  turns: ConversationTurn[];
  status: CallStatus;
  elapsedSeconds: number;
  muted: boolean;
  paused?: boolean;
  loud: boolean;
  cameraMode?: boolean;
  onToggleMute(): void;
  onToggleLoud(): void;
  onHangup(): void;
  onQuickIntent(intent: CallIntent): void;
  onBackToCamera?(): void;
  onTextCommand(command: string): void;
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

  useEffect(() => {
    const service = new VoiceInputService(
      (text) => commandRef.current(text),
      (nextState) => setVoiceState(nextState)
    );
    serviceRef.current = service;
    setVoiceState(service.currentState);
    return () => {
      service.dispose();
      serviceRef.current = undefined;
    };
  }, []);

  const listening = voiceState.phase === "listening";
  const error = voiceState.phase === "error" ? voiceState.error : undefined;
  return (
    <div className="voice-command-control">
      <button
        className={`voice-command-button ${listening ? "active" : ""}`}
        type="button"
        disabled={!voiceState.supported}
        aria-pressed={listening}
        onClick={() => {
          if (!listening) onInterruptSpeech?.();
          serviceRef.current?.toggle();
        }}
      >
        <span aria-hidden="true">🎙</span>{listening ? "停止聆听" : "开始说话"}
      </button>
      <span className="voice-command-note" role={error ? "alert" : "status"} aria-live="polite">
        {error ?? (voiceState.supported ? "只在你点击后使用浏览器语音识别；文字只用于本次指令" : "当前浏览器不支持语音输入，请使用文字指令")}
      </span>
    </div>
  );
}

export function ConversationOverlay({
  routine,
  turns,
  status,
  elapsedSeconds,
  muted,
  paused = false,
  loud,
  cameraMode = false,
  onToggleMute,
  onToggleLoud,
  onHangup,
  onQuickIntent,
  onBackToCamera,
  onTextCommand,
  onInterruptSpeech
}: ConversationOverlayProps) {
  const [command, setCommand] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLElement>(null);
  const hangupRef = useRef(onHangup);
  hangupRef.current = onHangup;
  const statusLabel = status === "connecting"
    ? "正在连接"
    : status === "speaking"
      ? "小愈正在说话"
      : status === "muted"
        ? paused ? "已暂停，字幕仍可见" : "已静音，字幕仍可见"
        : status === "camera" ? "镜面已开启" : "正在聆听";
  const minutes = Math.floor(elapsedSeconds / 60).toString().padStart(2, "0");
  const seconds = (elapsedSeconds % 60).toString().padStart(2, "0");

  useEffect(() => {
    const previous = document.activeElement;
    const dialog = dialogRef.current;
    const heading = dialog?.querySelector<HTMLElement>(".assistant-call-title");
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    heading?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        hangupRef.current();
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex='-1'])"
      )).filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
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
      if (previous instanceof HTMLElement && document.contains(previous)) previous.focus();
    };
  }, []);

  // Keep the newest spoken/typed turn visible. Without this, the transcript
  // silently grows below the fold after several “再讲一遍” commands, which is
  // especially confusing on a narrow phone viewport.
  useEffect(() => {
    const transcript = transcriptRef.current;
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
  }, [turns.length]);

  const submitCommand = (event: FormEvent) => {
    event.preventDefault();
    const text = command.trim();
    if (!text) return;
    onTextCommand(text);
    setCommand("");
  };

  return (
    <div ref={dialogRef} className={`assistant-call-overlay ${cameraMode ? "camera-call-overlay" : ""}`} role="dialog" aria-modal="true" aria-labelledby="call-dialog-title" tabIndex={-1}>
      <div className="call-background-glow" aria-hidden="true" />
      <header className="call-header"><button className="call-back-button" type="button" onClick={cameraMode ? onBackToCamera : onHangup}>{cameraMode ? "返回镜面" : "结束通话"}</button><div className="call-header-center"><span className="call-live-dot" aria-hidden="true" /> <span id="call-dialog-title">正在与小愈通话</span><strong>{minutes}:{seconds}</strong></div><button className="call-header-hangup" type="button" onClick={onHangup}>挂断</button></header>
      <main className="call-body">
        <div className="call-avatar-area"><span className={`call-pulse ${status === "speaking" ? "speaking" : ""}`} aria-hidden="true" /><Mascot /><p className="assistant-call-title" tabIndex={-1}>{routine.title}</p><p className="call-status" role="status" aria-live="polite">{statusLabel}</p><div className={`call-wave ${status === "speaking" ? "active" : ""}`} aria-hidden="true">{Array.from({ length: 9 }, (_, index) => <i key={index} />)}</div></div>
        <section ref={transcriptRef} className="conversation-transcript" aria-label="对话字幕" role="log" aria-live="polite" aria-relevant="additions text">
          {turns.length === 0 && <p className="conversation-empty">小愈正在准备今天的陪伴……</p>}
          {turns.map((turn) => <div className={`conversation-bubble ${turn.role}`} key={turn.id}>{turn.role === "assistant" && <Mascot small />}<p>{turn.text}</p>{turn.role === "user" && <span className="user-bubble-avatar" aria-hidden="true">我</span>}</div>)}
        </section>
        <div className="call-quick-actions" role="group" aria-label="快捷指令"><button type="button" onClick={() => onQuickIntent(cameraMode ? "close_camera" : "open_camera")}>{cameraMode ? "关闭摄像头" : "打开摄像头"}</button><button type="button" onClick={() => onQuickIntent("repeat_step")}>再讲一遍</button><button type="button" onClick={() => onQuickIntent("prev_step")}>上一步</button><button type="button" onClick={() => onQuickIntent("next_step")}>下一步</button><button type="button" onClick={() => onQuickIntent(paused ? "resume" : "pause")}>{paused ? "继续" : "暂停"}</button></div>
        <form className="call-command-form" onSubmit={submitCommand}><label htmlFor="call-command">输入一句话给小愈</label><div className="call-command-input-row"><input id="call-command" value={command} onChange={(event) => setCommand(event.target.value)} placeholder="例如：慢一点、打开摄像头" autoComplete="off" /><button className="button secondary" type="submit" disabled={!command.trim()}>发送</button></div><VoiceCommandButton onCommand={onTextCommand} onInterruptSpeech={onInterruptSpeech} /></form>
      </main>
      <footer className="call-controls" aria-label="通话控制"><button type="button" className={muted ? "active" : ""} aria-pressed={muted} onClick={onToggleMute}><span aria-hidden="true">🎙</span>{muted ? "取消静音" : "静音"}</button><button type="button" className={loud ? "active" : ""} aria-pressed={loud} onClick={onToggleLoud}><span aria-hidden="true">🔊</span>{loud ? "大音量已开" : "大音量"}</button><button type="button" className="hangup" onClick={onHangup}><span aria-hidden="true">☎</span>挂断</button></footer>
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
  if (activeTab === "profile") return <ProfilePanel state={props.state} onTts={props.onTts} onRate={props.onRate} onFontScale={props.onFontScale} />;
  return null;
}
