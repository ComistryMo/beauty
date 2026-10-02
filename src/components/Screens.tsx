import { useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  GuidanceProgress,
  RoutineSpec,
  SessionState,
  StepSpec,
  VisionLoadProgress
} from "../domain/types";
import type { PreflightResult } from "../vision/preflight";
import type { SpeechStatus } from "./services/speech";
import type { CloudSpeechStatus } from "./services/cloudSpeech";
import type { CameraCapability } from "./services/camera";
import { allRoutines, isRoutineApproved } from "../domain/routine";
import DeferredInspirationImport from "./DeferredInspirationImport";
import { useNetworkCheck } from "../hooks/useNetworkCheck";
import { createInspirationDraftSession, type InspirationDraftSession } from "../domain/inspirationDraft";

function expandSecondaryContentByDefault(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(min-width: 951px)").matches;
}

interface ConsentProps {
  inspirationDraft?: InspirationDraftSession;
  notice?: string;
  error?: string;
  onCamera(): void;
  onFallback(): void;
  onFontScale(scale: SessionState["fontScale"]): void;
  fontScale: SessionState["fontScale"];
  cameraCapability: CameraCapability;
  activeRoutine: RoutineSpec;
  onUseRoutine(routine: RoutineSpec): void;
  onCallAssistant?(routine: RoutineSpec): void;
}

const LOOK_THEMES = [
  { name: "Soft Glow", tone: "a" },
  { name: "Daily Muse", tone: "b" },
  { name: "Rosy Moment", tone: "c" },
  { name: "Dewy Light", tone: "d" },
  { name: "Evening Aura", tone: "e" },
  { name: "Creative Mood", tone: "f" }
] as const;

export function ConsentScreen({
  inspirationDraft,
  notice,
  error,
  onCamera,
  onFallback,
  onFontScale,
  fontScale,
  cameraCapability,
  activeRoutine,
  onUseRoutine,
  onCallAssistant
}: ConsentProps) {
  const [localDraftSession] = useState(createInspirationDraftSession);
  const draftSession = inspirationDraft ?? localDraftSession;
  const { result: networkCheck, check: checkNetwork } = useNetworkCheck();
  const startSectionRef = useRef<HTMLElement>(null);
  const [routineSelectionNotice, setRoutineSelectionNotice] = useState("");
  const [inspirationOpen, setInspirationOpen] = useState(() => draftSession.getSnapshot().expanded);
  const [inspirationMounted, setInspirationMounted] = useState(() => draftSession.getSnapshot().expanded);
  const [helpOpen, setHelpOpen] = useState(false);

  const focusStartSection = (title: string) => {
    setRoutineSelectionNotice(`当前教程已切换为“${title}”。请选择开始方式。`);
    window.requestAnimationFrame(() => {
      startSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      startSectionRef.current?.focus({ preventScroll: true });
    });
  };

  return (
    <main className="landing page-frame meiyu-looks-page" id="main-content" aria-labelledby="looks-title">
      <header className="tab-page-header meiyu-page-heading">
        <div><h1 id="looks-title">今日妆容</h1><p className="meiyu-page-subtitle" lang="en">Daily Muse</p></div>
        <span className="settings-badge">6 套灵感</span>
      </header>

      {notice && <div className="notice-card" role="status">{notice}</div>}
      {error && <div className="error-card" role="alert">{error}</div>}

      <section className="meiyu-look-library" aria-labelledby="routine-picker-title">
        <h2 id="routine-picker-title" className="sr-only">选择妆容</h2>
        <div className="routine-picker meiyu-look-grid">
          {allRoutines.map((routine, index) => {
            const selected = activeRoutine.id === routine.id;
            const theme = LOOK_THEMES[index % LOOK_THEMES.length];
            return (
              <button
                key={routine.id}
                className={`routine-option look-card tone-${theme.tone}`}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  onUseRoutine(routine);
                  focusStartSection(routine.title);
                }}
              >
                <span className="look-art" aria-hidden="true"><i /><i /><i /></span>
                <span className="look-en" lang="en">{theme.name}</span>
                <strong className="look-name">{routine.title}</strong>
                <span className="look-meta">{routine.steps.length} 步 · {routine.estimatedMinutes[0]}–{routine.estimatedMinutes[1]} 分钟 · 语音陪伴</span>
                <small className="look-review">{isRoutineApproved(routine) ? "专家已审核" : "LAB · 内容草稿"} · {selected ? "当前已选择" : "选择这套"}</small>
              </button>
            );
          })}
        </div>
        <p className="meiyu-page-note">选择一份灵感，让美愈陪你慢慢完成。</p>
      </section>

      <section
        className="privacy-card start-card"
        aria-labelledby="privacy-title"
        ref={startSectionRef}
        tabIndex={-1}
      >
        <p className="step-kicker">当前教程 · {isRoutineApproved(activeRoutine) ? "专家已审核" : "LAB 内容草稿"}</p>
        <h2 className="current-routine-title">{activeRoutine.title}</h2>
        <p>{activeRoutine.description}</p>
        {routineSelectionNotice && <p className="selection-next-step" role="status">{routineSelectionNotice}</p>}
        <h2 id="privacy-title" className="sr-only">选择开始方式</h2>
        <div className="action-stack start-actions">
          <button
            className="button primary large"
            type="button"
            onClick={() => onCallAssistant ? onCallAssistant(activeRoutine) : onFallback()}
          >
            开始陪我化妆
          </button>
          <small className="start-primary-note">先对话，不会自动开相机；需要时再由你开启镜面。</small>
          <button className="text-button start-fallback-link" type="button" onClick={onFallback}>不用摄像头，直接看完整教程</button>
          <ul className="privacy-summary" aria-label="摄像头隐私摘要">
            <li>镜面帧和关键点只在当前浏览器内存处理；不录制、不保存、不上传，退出即停止。</li>
          </ul>
          <p
            id="camera-capability-status"
            className={`camera-capability-status ${cameraCapability.available ? "available" : "unavailable"}`}
            role="status"
          >
            {cameraCapability.message}
          </p>
          <button
            className="button secondary large"
            type="button"
            onClick={onCamera}
            disabled={!cameraCapability.available}
            aria-describedby="camera-capability-status"
          >
            {cameraCapability.available ? "可选：同意并开启实时镜面" : "当前连接无法开启镜面"}
          </button>
        </div>
        <details className="privacy-details">
          <summary>查看完整隐私与权限说明</summary>
          <ul className="privacy-list">
            <li><strong>用途：</strong>只用于实时显示镜面、定位脸部和可选手部提示。</li>
            <li><strong>处理位置：</strong>视频帧和关键点默认只在当前浏览器内存处理。</li>
            <li><strong>不会做：</strong>不录制视频、不保存截图或帧、不上传、不持久化，不识别身份、肤色或皮肤疾病。</li>
            <li><strong>随时撤回：</strong>退出、完成或切换到无相机教程时会停止摄像头。</li>
          </ul>
          <p className="privacy-note">
            摄像头权限弹窗只会在您点击“同意并开启实时镜面”或通话中主动选择打开镜面后出现。麦克风不会后台开启；只有通话中主动点击“开始说话”时才请求语音输入权限。语音识别的处理方式取决于浏览器或操作系统，介意联网处理时请使用文字或按钮。
          </p>
        </details>
      </section>

      <section className="quick-settings" aria-labelledby="font-title">
        <h2 id="font-title" className="setting-subtitle">文字大小</h2>
        <div className="segmented" role="group" aria-label="文字大小">
          {(["standard", "large", "x-large"] as const).map((scale, index) => (
            <button
              key={scale}
              type="button"
              aria-pressed={fontScale === scale}
              onClick={() => onFontScale(scale)}
            >
              {index === 0 ? "标准" : index === 1 ? "大字" : "特大"}
            </button>
          ))}
        </div>
      </section>

      <details
        className="secondary-tools-card inspiration-tools"
        open={inspirationOpen}
        onToggle={(event) => {
          const open = event.currentTarget.open;
          draftSession.update({ expanded: open });
          setInspirationOpen(open);
          if (open) setInspirationMounted(true);
        }}
      >
        <summary>
          <span><strong>灵感导入</strong><small>识别妆容模块，生成可核对的六步草稿</small></span>
          <span aria-hidden="true">{inspirationOpen ? "收起" : "展开"}</span>
        </summary>
        {inspirationMounted && <DeferredInspirationImport activeRoutine={activeRoutine} draftSession={draftSession} onUseRoutine={onUseRoutine} onRoutineSelected={focusStartSection} />}
      </details>

      <details
        className="secondary-tools-card help-tools"
        open={helpOpen}
        onToggle={(event) => setHelpOpen(event.currentTarget.open)}
      >
        <summary>
          <span><strong>手机与网络帮助</strong><small>首次模型较慢或手机无法打开时再查看</small></span>
          <span aria-hidden="true">{helpOpen ? "收起" : "展开"}</span>
        </summary>
        <section className="mobile-use-card" aria-labelledby="mobile-use-title">
          <h2 id="mobile-use-title">手机使用提示</h2>
          <ol>
            <li>请用系统 Chrome 或 Safari 打开，不建议停留在微信、QQ 等内置浏览器。</li>
            <li>实时镜面必须使用 HTTPS；普通局域网 HTTP 地址只能阅读无相机教程。</li>
            <li>建议固定手机并保持整张脸入框；竖屏时镜面会固定在顶部，横屏时显示镜面与步骤双栏。</li>
          </ol>
        </section>
        <div className="network-check-card">
          <button
            className="button ghost"
            type="button"
            onClick={() => void checkNetwork()}
            disabled={networkCheck.status === "testing"}
          >
            {networkCheck.status === "testing" ? "正在检测网络…" : "先检测模型下载网络"}
          </button>
          {networkCheck.message && (
            <p role={networkCheck.status === "error" ? "alert" : "status"}>{networkCheck.message}</p>
          )}
        </div>
      </details>

    </main>
  );
}

interface StartingProps {
  onCancel(): void;
  onFallback(): void;
}

interface CameraStartingPanelProps {
  elapsedSeconds: number;
  loadProgress?: VisionLoadProgress;
  online: boolean;
  retryCount: number;
  onCancel(): void;
  onMirrorFallback(): void;
  onRetry(): void;
}

export function CameraStartingScreen({ onCancel, onFallback }: StartingProps) {
  return (
    <main className="center-page page-frame" id="main-content">
      <div className="loading-mark" aria-hidden="true" />
      <h1 tabIndex={-1}>正在准备实时镜面</h1>
      <p>浏览器可能正在等待相机许可，并加载本地视觉模型。您可以随时取消。</p>
      <div className="action-row">
        <button className="button secondary" type="button" onClick={onCancel}>取消</button>
        <button className="button ghost" type="button" onClick={onFallback}>改用无相机教程</button>
      </div>
    </main>
  );
}

export function CameraStartingPanel({
  elapsedSeconds,
  loadProgress,
  online,
  retryCount,
  onCancel,
  onMirrorFallback,
  onRetry
}: CameraStartingPanelProps) {
  const resourceLabel = loadProgress?.resource === "runtime"
    ? "视觉运行环境"
    : loadProgress?.resource === "face"
      ? "人脸模型"
      : "手部模型";
  const percent = loadProgress?.totalBytes && loadProgress.loadedBytes !== undefined
    ? Math.min(100, Math.round(loadProgress.loadedBytes / loadProgress.totalBytes * 100))
    : undefined;
  const progressText = loadProgress
    ? loadProgress.stage === "retrying"
      ? `${resourceLabel}连接中断，正在进行第 ${loadProgress.attempt} 次尝试。`
      : loadProgress.stage === "initializing"
        ? `${resourceLabel}已下载，正在手机本地初始化。`
        : `${resourceLabel}正在下载${percent === undefined ? "" : `：${percent}%`}。`
    : undefined;
  const loadingMessage = !online
    ? "手机当前处于离线状态。请恢复 Wi-Fi/移动网络和 Tailscale 连接后重试。"
    : progressText ?? (elapsedSeconds < 10
    ? "正在读取本地模型，镜面已经可以使用。"
    : elapsedSeconds < 30
      ? "首次使用需要下载约 8 MB 的压缩资源（解压后约 16 MB），网络较慢时会多等一会儿。"
      : "仍在本机加载。您可以继续等待、重新连接，或保留镜面改用按钮教程。");
  return (
    <section className="side-panel preflight-panel" aria-labelledby="camera-starting-panel-title">
      <p className="step-kicker">摄像头已连接</p>
      <h1 id="camera-starting-panel-title" tabIndex={-1}>正在加载本地分析</h1>
      <p className="lead-in">镜面会先显示，面部模型在后台加载。固定模型只需首次下载，后续访问通常会更快。</p>
      <p className="model-loading-status" role="status" aria-live="polite" aria-atomic="true">
        {loadingMessage}
      </p>
      {loadProgress?.stage === "downloading" && percent !== undefined && (
        <div
          className="model-download-progress"
          role="progressbar"
          aria-label={`${resourceLabel}下载进度`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      <p className="model-loading-elapsed" aria-hidden="true">已等待 {elapsedSeconds} 秒</p>
      <p className="model-loading-note">加载期间请保持 Safari 在前台，不要锁屏或切换应用。只要下载仍有进展，系统不会因总等待时间较长而中止。</p>
      <div className="action-row">
        <button className="button secondary" type="button" onClick={onCancel}>取消</button>
        {(elapsedSeconds >= 15 || !online || (loadProgress?.attempt ?? 1) > 1) && (
          <button className="button secondary" type="button" onClick={onRetry} disabled={!online}>
            {retryCount > 0 ? `再次重试（${retryCount}）` : "重新连接并下载"}
          </button>
        )}
        <button className="button ghost" type="button" onClick={onMirrorFallback}>保留镜面，使用按钮教程</button>
      </div>
    </section>
  );
}

interface PreflightProps {
  result: PreflightResult;
  announcement: string;
  stableProgress: number;
  onContinue(): void;
  onFallback(): void;
  onExit(): void;
}

export function PreflightPanel({ result, announcement, stableProgress, onContinue, onFallback, onExit }: PreflightProps) {
  return (
    <section className="side-panel preflight-panel" aria-labelledby="preflight-title">
      <p className="step-kicker">实时指导准备</p>
      <h1 id="preflight-title" tabIndex={-1}>调整画面</h1>
      <p className="lead-in">系统只检查画面是否适合追踪，不分析肤色、年龄或皮肤状态。</p>
      <div
        className="preflight-progress"
        role="progressbar"
        aria-label="画面稳定进度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(stableProgress * 100)}
      >
        <span style={{ width: `${stableProgress * 100}%` }} />
      </div>
      <p className="feedback-copy">{result.primaryMessage}</p>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
      <ul className="check-list">
        {result.checks.map((check) => (
          <li key={check.id} data-status={check.status}>
            <span aria-hidden="true">{check.status === "pass" ? "✓" : check.status === "suggestion" ? "!" : "…"}</span>
            <div><strong>{check.label}</strong><small>{check.message}</small></div>
          </li>
        ))}
      </ul>
      <p className="static-disclaimer">P0 只处理最显著的一张脸，不能可靠判断第二人；请单独使用。</p>
      <div className="action-stack compact">
        <button className="button primary" type="button" onClick={onContinue}>
          {result.allGood ? "画面合适，继续" : "跳过检查，手动继续"}
        </button>
        <button className="button secondary" type="button" onClick={onFallback}>关闭相机，改用普通教程</button>
        <button className="button ghost" type="button" onClick={onExit}>退出</button>
      </div>
    </section>
  );
}

interface IntroProps {
  routine: RoutineSpec;
  mode: SessionState["mode"];
  state: SessionState;
  notice?: string;
  speechStatus: SpeechStatus;
  cloudSpeechStatus: CloudSpeechStatus;
  aiProviderAvailable: boolean;
  availableAiPersonas: SessionState["speechPersona"][];
  onStart(): void;
  onExit(): void;
  onTts(enabled: boolean): void;
  onRate(rate: 0.75 | 1 | 1.25): void;
  onSpeechProvider(provider: SessionState["speechProvider"]): void;
  onSpeechPersona(persona: SessionState["speechPersona"]): void;
  onVoice(voiceURI: string): void;
  onGesture(enabled: boolean): void;
  onFontScale(scale: SessionState["fontScale"]): void;
}

export function RoutineIntroPanel({
  routine,
  mode,
  state,
  notice,
  speechStatus,
  cloudSpeechStatus,
  aiProviderAvailable,
  availableAiPersonas,
  onStart,
  onExit,
  onTts,
  onRate,
  onSpeechProvider,
  onSpeechPersona,
  onVoice,
  onGesture,
  onFontScale
}: IntroProps) {
  const [overviewOpen, setOverviewOpen] = useState(expandSecondaryContentByDefault);
  const [settingsOpen, setSettingsOpen] = useState(expandSecondaryContentByDefault);
  const gestureHelpId = useId();
  const gestureAvailable = mode === "camera" && state.qualityLevel === "preferred";
  return (
    <section className="side-panel routine-intro" aria-labelledby="routine-title">
      <p className="step-kicker">{mode === "camera" ? "实时镜面模式" : "无相机教程"}</p>
      <h1 id="routine-title" tabIndex={-1}>{routine.title}</h1>
      <p className="lead-in">{routine.description}</p>
      <div className="prototype-banner" role="status">
        {isRoutineApproved(routine)
          ? "内容状态：教程与全部步骤已完成专家审核。"
          : "内容状态：逐步专业审核中；当前仅用于产品与技术开发。"}
      </div>
      {notice && <div className="notice-card small" role="status">{notice}</div>}

      <ul className="intro-safety-summary" aria-label="开始前必须知道的安全提示">
        <li><strong>卫生：</strong>只用自己的或一次性清洁工具，不共用眼唇用品。</li>
        <li><strong>停止条件：</strong>出现刺痛、明显红肿或其他不适时，立即停止并清洁。</li>
      </ul>
      <div className="action-stack compact intro-primary-actions">
        <button className="button primary large" type="button" onClick={onStart}>开始六步教程</button>
        <button className="button ghost" type="button" onClick={onExit}>退出</button>
      </div>

      <details
        className="intro-details"
        open={overviewOpen}
        onToggle={(event) => setOverviewOpen(event.currentTarget.open)}
      >
        <summary>物品、完整步骤与安全提示</summary>
        <div className="routine-details">
          <section className="routine-detail-card" aria-labelledby="routine-items-title">
            <h2 id="routine-items-title">时间与所需物品</h2>
            <p><strong>预计用时：</strong>{routine.estimatedMinutes[0]}–{routine.estimatedMinutes[1]} 分钟，可随时暂停或跳过。</p>
            <ul>{routine.requiredItems.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>
          <section className="routine-detail-card" aria-labelledby="routine-safety-title">
            <h2 id="routine-safety-title">开始前安全提示</h2>
            <ul>{routine.globalSafetyNotes.map((note) => <li key={note}>{note}</li>)}</ul>
            <p className="review-meta">
              <strong>专业审核：</strong>
              {routine.expertReview.status === "approved" ? "已通过" : "审核中"}
              {` · ${routine.expertReview.reviewerRole}`}
              {routine.expertReview.reviewedAt ? ` · ${routine.expertReview.reviewedAt}` : " · 日期待确认"}
            </p>
          </section>
        </div>
        <ol className="routine-overview">
          {routine.steps.map((step) => <li key={step.id}><span>{step.order}</span>{step.title}</li>)}
        </ol>
      </details>

      <details
        className="intro-details"
        open={settingsOpen}
        onToggle={(event) => setSettingsOpen(event.currentTarget.open)}
      >
        <summary>辅助设置（语音、手势与字号）</summary>
        <fieldset className="settings-fieldset">
          <legend>辅助设置</legend>
          <label className="switch-row">
            <input type="checkbox" checked={state.ttsEnabled} onChange={(event) => onTts(event.target.checked)} />
            <span><strong>语音朗读</strong><small>可选择设备语音或已配置的 MiniMax 自然语音；字幕始终显示。</small></span>
          </label>
          {state.ttsEnabled && (
            <label className="control-row">
              <span>朗读方式</span>
              <select
                value={state.speechProvider}
                onChange={(event) => onSpeechProvider(event.target.value as SessionState["speechProvider"])}
              >
                <option value="local">设备语音 · 隐私优先</option>
                <option value="minimax" disabled={!aiProviderAvailable}>
                  {cloudSpeechStatus.configLoaded ? "MiniMax AI 自然语音" : "正在检查 AI 语音…"}
                </option>
              </select>
            </label>
          )}
          {state.ttsEnabled && state.speechProvider === "local" && !speechStatus.localChineseVoice && (
            <p className="inline-warning" role="status">当前没有可确认的本地中文语音，将只显示字幕。</p>
          )}
          {state.ttsEnabled && state.speechProvider === "local" && speechStatus.localChineseVoice && (
            <label className="control-row">
              <span>本地音色</span>
              <select
                value={speechStatus.selectedVoiceURI ?? ""}
                onChange={(event) => onVoice(event.target.value)}
                aria-describedby="voice-boundary"
              >
                {speechStatus.voiceOptions.map((voice) => (
                  <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name}</option>
                ))}
              </select>
            </label>
          )}
          {state.ttsEnabled && state.speechProvider === "local" && speechStatus.localChineseVoice && (
            <p id="voice-boundary" className="voice-boundary">
              当前使用设备系统音色“{speechStatus.selectedVoiceName}”。可选项取决于本机；网页能调整音色和语速，但不能保证神经语音级情绪。
            </p>
          )}
          {state.ttsEnabled && state.speechProvider === "minimax" && (
            <>
              <label className="control-row">
                <span>陪伴风格</span>
                <select
                  value={state.speechPersona}
                  onChange={(event) => onSpeechPersona(event.target.value as SessionState["speechPersona"])}
                >
                  <option value="gentle" disabled={!availableAiPersonas.includes("gentle")}>温柔陪伴</option>
                  <option value="cheerful" disabled={!availableAiPersonas.includes("cheerful")}>元气朋友</option>
                  <option value="concise" disabled={!availableAiPersonas.includes("concise")}>简洁教练</option>
                </select>
              </label>
              <p className="voice-boundary" role={cloudSpeechStatus.error ? "status" : undefined}>
                {routine.id === "silver-natural-glow"
                  ? "内置教程只播放预生成 MP3；运行时不会为固定文字调用 MiniMax。"
                  : "动态教程只会把当前步骤的朗读文字和所选风格发送给 MiniMax；不会发送图片、链接或人脸数据。"}
                {cloudSpeechStatus.model ? ` 当前模型：${cloudSpeechStatus.model}。` : ""}
                {cloudSpeechStatus.error ? ` ${cloudSpeechStatus.error}` : ""}
              </p>
            </>
          )}
          {state.ttsEnabled && !aiProviderAvailable && cloudSpeechStatus.configLoaded && (
            <p className="inline-warning" role="status">
              当前教程没有完整的 AI 音频或服务端未配置密钥，因此 AI 语音不可选；设备语音和字幕仍可使用。
            </p>
          )}
          <label className="control-row">
            <span>语速</span>
            <select value={state.speechRate} onChange={(event) => onRate(Number(event.target.value) as 0.75 | 1 | 1.25)}>
              <option value="0.75">慢速 0.75×</option>
              <option value="1">标准 1×</option>
              <option value="1.25">较快 1.25×</option>
            </select>
          </label>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={state.gestureEnabled && gestureAvailable}
              disabled={!gestureAvailable}
              aria-describedby={gestureHelpId}
              onChange={(event) => onGesture(event.target.checked)}
            />
            <span>
              <strong>张掌进入下一步</strong>
              <small id={gestureHelpId}>
                {gestureAvailable
                  ? "在画面角落伸直至少三根手指并保持 1.2 秒；按钮始终可用。"
                  : mode === "fallback"
                    ? "无相机模式已关闭免触控；按钮始终可用。"
                    : "当前性能模式已关闭免触控；按钮始终可用。"}
              </small>
            </span>
          </label>
          <label className="control-row">
            <span>字号</span>
            <select value={state.fontScale} onChange={(event) => onFontScale(event.target.value as SessionState["fontScale"])}>
              <option value="standard">标准</option>
              <option value="large">大字</option>
              <option value="x-large">特大</option>
            </select>
          </label>
        </fieldset>
      </details>
    </section>
  );
}

interface GuideProps {
  routine: RoutineSpec;
  step: StepSpec;
  currentStepIndex: number;
  paused: boolean;
  guidance: GuidanceProgress;
  guidanceAnnouncement: string;
  mode: SessionState["mode"];
  notice?: string;
  ttsEnabled: boolean;
  speechAvailable: boolean;
  gestureEnabled: boolean;
  gestureAvailable: boolean;
  onPrevious(): void;
  onNext(): void;
  onPause(): void;
  onReplay(): void;
  onStopSpeech(): void;
  onGesture(enabled: boolean): void;
  onOpenCamera?(): void;
  onCloseCamera?(): void;
  onExit(): void;
}

export function GuidePanel({
  routine,
  step,
  currentStepIndex,
  paused,
  guidance,
  guidanceAnnouncement,
  mode,
  notice,
  ttsEnabled,
  speechAvailable,
  gestureEnabled,
  gestureAvailable,
  onPrevious,
  onNext,
  onPause,
  onReplay,
  onStopSpeech,
  onGesture,
  onOpenCamera,
  onCloseCamera,
  onExit
}: GuideProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [moreControlsOpen, setMoreControlsOpen] = useState(false);
  const targetZoneTitleId = useId();
  const targetZoneIds = useMemo(() => new Set(step.targetZones.map((zone) => zone.id)), [step.targetZones]);
  const observedTargetZoneCount = guidance.observedZoneIds.filter((id) => targetZoneIds.has(id)).length;
  useEffect(() => {
    const heading = headingRef.current;
    if (!heading) return;

    // A focused heading can still sit underneath the sticky camera on phones.
    // Defer the scroll until the new step has laid out so scroll-margin-top can
    // place it immediately below the mirror instead of merely "in viewport".
    const usesStackedLayout = typeof window.matchMedia === "function"
      && window.matchMedia("(max-width: 950px)").matches;
    if (!usesStackedLayout) {
      heading.focus();
      return;
    }
    let correctionFrame = 0;
    const frame = window.requestAnimationFrame(() => {
      heading.scrollIntoView({ block: "start", behavior: "auto" });
      correctionFrame = window.requestAnimationFrame(() => {
        const cameraShell = document.querySelector<HTMLElement>(".camera-shell");
        if (cameraShell) {
          const shellBottom = cameraShell.getBoundingClientRect().bottom;
          const headingTop = heading.getBoundingClientRect().top;
          const overlap = shellBottom + 12 - headingTop;
          if (overlap > 0) window.scrollBy({ top: -overlap, behavior: "auto" });
        }
        // Focus only after positioning. This also gives keyboard and screen-reader
        // users a deterministic signal that the new step is ready.
        heading.focus({ preventScroll: true });
      });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(correctionFrame);
    };
  }, [step.id]);
  useEffect(() => {
    if (paused) setMoreControlsOpen(true);
  }, [paused]);
  return (
    <section className="side-panel guide-panel" aria-labelledby="step-title">
      <div className="step-topline">
        <p className="step-kicker">第 {step.order}/{routine.steps.length} 步</p>
        <span className="mode-chip">{mode === "camera" ? "实时建议" : "普通教程"}</span>
      </div>
      <div
        className="overall-progress"
        role="progressbar"
        aria-label="教程进度"
        aria-valuemin={1}
        aria-valuemax={routine.steps.length}
        aria-valuenow={step.order}
        aria-valuetext={`第 ${step.order}/${routine.steps.length} 步`}
      >
        <span style={{ width: `${(step.order / routine.steps.length) * 100}%` }} />
      </div>
      <h1 id="step-title" ref={headingRef} tabIndex={-1}>{step.title}</h1>
      <p className="main-instruction">{step.instruction}</p>
      {step.actionCues && step.actionCues.length > 0 && (
        <ol className="action-cues" aria-label="本步动作顺序">
          {step.actionCues.map((cue) => <li key={cue}>{cue}</li>)}
        </ol>
      )}
      <div className="guidance-copy-card" aria-label="字幕与鼓励">
        <p>{step.caption}</p>
        {step.coachMessage && step.coachMessage !== step.caption && (
          <small><span aria-hidden="true">✦</span>{step.coachMessage}</small>
        )}
      </div>

      {notice && <div className="notice-card small">{notice}</div>}
      {mode === "camera" && (
        <>
          <div className="feedback-card">
            <strong>实时建议</strong>
            <p>{guidance.message}</p>
            {step.targetZones.length > 0 && (
              <small>
                已观察区域：{observedTargetZoneCount}/{step.targetZones.length}
              </small>
            )}
          </div>
          {step.targetZones.length > 0 && (
            <section className="target-zone-checklist" aria-labelledby={targetZoneTitleId}>
              <div className="target-zone-checklist-heading">
                <strong id={targetZoneTitleId}>操作位置</strong>
                <span>{observedTargetZoneCount}/{step.targetZones.length} 已观察</span>
              </div>
              <ul>
                {step.targetZones.map((zone) => {
                  const observed = guidance.observedZoneIds.includes(zone.id);
                  const active = guidance.activeZoneIds.includes(zone.id);
                  const state = observed ? "done" : active ? "active" : "pending";
                  const label = observed ? "已观察到操作" : active ? "手在建议区域" : "等待操作";
                  return (
                    <li key={zone.id} data-state={state}>
                      <span className="target-zone-checklist-icon" aria-hidden="true">
                        {observed ? "✓" : active ? "•" : "○"}
                      </span>
                      <span>
                        <strong>{zone.label}</strong>
                        <small>{label}</small>
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p>位置框和状态都是辅助建议，不评分；看着舒服就可以按“下一步”。</p>
            </section>
          )}
          <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {guidanceAnnouncement}
          </p>
        </>
      )}
      {mode === "fallback" && (
        <div className="feedback-card neutral" role="status">
          无相机模式：按文字和位置图跟做，不会请求摄像头。
        </div>
      )}

      <div className="guide-primary-action">
        <button className="button primary" type="button" onClick={onNext}>{step.completionText || "下一步"}</button>
      </div>

      {mode === "fallback" && step.targetZones.length > 0 && onOpenCamera && (
        <div className="mirror-assist-prompt">
          <div><strong>想边照镜子边看位置？</strong><small>可选开启镜面辅助；点击后才会请求摄像头权限。</small></div>
          <button className="button secondary" type="button" onClick={onOpenCamera}>开启镜面辅助</button>
        </div>
      )}
      {mode === "camera" && onCloseCamera && (
        <div className="mirror-assist-prompt active">
          <div><strong>镜面辅助已开启</strong><small>不想继续使用摄像头，也可以关掉镜面，按文字完成教程。</small></div>
          <button className="button ghost" type="button" onClick={onCloseCamera}>关闭镜面，继续教程</button>
        </div>
      )}

      <details
        className="guide-more-controls"
        open={moreControlsOpen}
        onToggle={(event) => setMoreControlsOpen(event.currentTarget.open)}
      >
        <summary>更多控制</summary>
        <div className="guide-secondary-controls" aria-label="次级教程控制">
          <button className="button secondary" type="button" onClick={onPrevious} disabled={currentStepIndex === 0}>上一步</button>
          <button className="button secondary" type="button" onClick={onReplay} disabled={!ttsEnabled || !speechAvailable}>重播</button>
          <button className="button secondary" type="button" onClick={onStopSpeech} disabled={!ttsEnabled || !speechAvailable}>停止朗读</button>
          <button className="button secondary" type="button" onClick={onPause}>{paused ? "继续" : "暂停"}</button>
        </div>
        {mode === "camera" && (
          <label className="switch-row guide-gesture-switch">
            <input
              type="checkbox"
              checked={gestureEnabled && gestureAvailable}
              disabled={!gestureAvailable}
              onChange={(event) => onGesture(event.target.checked)}
            />
            <span>
              <strong>张掌进入下一步</strong>
              <small>
                {gestureAvailable
                  ? "可随时关闭；伸直至少三根手指并在角落保持 1.2 秒。"
                  : "设备已进入性能降级，请使用按钮或键盘。"}
              </small>
            </span>
          </label>
        )}
      </details>

      <details className="safety-details">
        <summary>安全提示</summary>
        <ul>{step.safetyNotes.map((note) => <li key={note}>{note}</li>)}</ul>
      </details>

      <button className="text-button" type="button" onClick={onExit}>{mode === "camera" ? "退出并关闭镜面" : "退出教程"}</button>
      <p className="shortcut-hint">键盘：← 上一步　→ 下一步　R 重播　P 暂停/继续　Esc 退出</p>
    </section>
  );
}

interface ReviewProps {
  routine: RoutineSpec;
  mode?: SessionState["mode"];
  comfort: ReviewChoice;
  ttsEnabled: boolean;
  speechAvailable: boolean;
  onComfortChange(comfort: ReviewChoice): void;
  onReplay(): void;
  onStopSpeech(): void;
  onBack(): void;
  onComplete(): void;
  onExit(): void;
}

export type ReviewChoice = "yes" | "adjust" | "unsure";

export function ReviewPanel({
  routine,
  mode = "camera",
  comfort,
  ttsEnabled,
  speechAvailable,
  onComfortChange,
  onReplay,
  onStopSpeech,
  onBack,
  onComplete,
  onExit
}: ReviewProps) {
  return (
    <section className="side-panel review-panel" aria-labelledby="review-title">
      <p className="step-kicker">第 {routine.steps.length}/{routine.steps.length} 步</p>
      <h1 id="review-title" tabIndex={-1}>最终复盘</h1>
      <p className="main-instruction">请看看整体是否自然、舒适。这里没有分数，也不会判断好坏。</p>
      <fieldset className="review-options">
        <legend>现在感觉怎么样？</legend>
        <label><input type="radio" name="comfort" checked={comfort === "yes"} onChange={() => onComfortChange("yes")} /> 舒适，可以结束</label>
        <label><input type="radio" name="comfort" checked={comfort === "adjust"} onChange={() => onComfortChange("adjust")} /> 想回到上一步调整</label>
        <label><input type="radio" name="comfort" checked={comfort === "unsure"} onChange={() => onComfortChange("unsure")} /> 暂时不确定，也可以结束</label>
      </fieldset>
      <div className="action-stack compact">
        <button
          className="button primary"
          type="button"
          onClick={comfort === "adjust" ? onBack : onComplete}
        >
          {comfort === "adjust"
            ? "返回唇妆步骤调整"
            : mode === "camera" ? "完成并关闭镜面" : "完成教程"}
        </button>
        <button className="button secondary" type="button" onClick={onBack}>返回唇妆步骤</button>
        <button className="button ghost" type="button" onClick={onExit}>退出</button>
      </div>
      <details className="review-details">
        <summary>查看步骤摘要与语音控制</summary>
        <div className="review-summary">
          <h2>已走过的步骤</h2>
          <ol>{routine.steps.slice(0, -1).map((step) => <li key={step.id}>{step.title}</li>)}</ol>
        </div>
        <div className="action-row" aria-label="语音控制">
          <button className="button secondary" type="button" onClick={onReplay} disabled={!ttsEnabled || !speechAvailable}>重播本步</button>
          <button className="button secondary" type="button" onClick={onStopSpeech} disabled={!ttsEnabled || !speechAvailable}>停止朗读</button>
        </div>
      </details>
    </section>
  );
}

interface CompletedProps {
  routineTitle: string;
  onRestart(): void;
}

export function CompletedScreen({ routineTitle, onRestart }: CompletedProps) {
  return (
    <main className="center-page page-frame" id="main-content">
      <div className="completion-mark" aria-hidden="true">✓</div>
      <h1 tabIndex={-1}>今天的{routineTitle}已完成</h1>
      <p className="hero-lead">没有分数，也没有排名。所有摄像头与实时分析资源均已停止。</p>
      <div className="privacy-confirmation" role="status">本次会话没有保存照片、视频或人脸关键点。</div>
      <button className="button primary large" type="button" onClick={onRestart}>回到首页</button>
    </main>
  );
}

interface ExitDialogProps {
  onCancel(): void;
  onConfirm(): void;
}

export function ExitDialog({ onCancel, onConfirm }: ExitDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div className="dialog-backdrop">
      <section className="exit-dialog" role="alertdialog" aria-modal="true" aria-labelledby="exit-title" aria-describedby="exit-copy">
        <h2 id="exit-title">要退出当前教程吗？</h2>
        <p id="exit-copy">确认退出后会立即停止摄像头、视觉 Worker 和语音，不保存当前画面。</p>
        <div className="action-row">
          <button ref={cancelRef} className="button secondary" type="button" onClick={onCancel}>继续教程</button>
          <button className="button danger" type="button" onClick={onConfirm}>退出并清理</button>
        </div>
      </section>
    </div>
  );
}

export function StaticStage({ step }: { step: StepSpec }) {
  return (
    <section className="static-stage" data-phase={step.phase} aria-label="无相机教程示意">
      <div className={`face-diagram phase-${step.phase}`} aria-hidden="true">
        <span className="diagram-face" />
        {step.phase === "eyebrow" && <><span className="diagram-brow left" /><span className="diagram-brow right" /></>}
        {step.phase === "blush" && <><span className="diagram-cheek left" /><span className="diagram-cheek right" /></>}
        {step.phase === "lip" && <span className="diagram-lips" />}
      </div>
      <div className="static-copy"><strong>{step.title}</strong><p>{step.caption}</p></div>
    </section>
  );
}
