import { useEffect, useRef } from "react";
import type {
  GuidanceProgress,
  RoutineSpec,
  SessionState,
  StepSpec
} from "../domain/types";
import type { PreflightResult } from "../vision/preflight";
import type { SpeechStatus } from "../services/speech";
import type { CameraCapability } from "../services/camera";

interface ConsentProps {
  notice?: string;
  error?: string;
  onCamera(): void;
  onFallback(): void;
  onFontScale(scale: SessionState["fontScale"]): void;
  fontScale: SessionState["fontScale"];
  cameraCapability: CameraCapability;
}

export function ConsentScreen({
  notice,
  error,
  onCamera,
  onFallback,
  onFontScale,
  fontScale,
  cameraCapability
}: ConsentProps) {
  return (
    <main className="landing page-frame" id="main-content">
      <section className="hero-card">
        <p className="eyebrow">AI × 美妆 × 包容体验</p>
        <h1>无界妆伴</h1>
        <p className="hero-lead">现在做什么、做在哪里、下一步是什么——按自己的节奏完成一套自然气色妆。</p>
        <div className="prototype-banner" role="status">功能开发原型 · 教程内容待专业化妆师签字审核</div>
      </section>

      {notice && <div className="notice-card" role="status">{notice}</div>}
      {error && <div className="error-card" role="alert">{error}</div>}

      <section className="mobile-use-card" aria-labelledby="mobile-use-title">
        <h2 id="mobile-use-title">手机使用提示</h2>
        <ol>
          <li>请用系统 Chrome 或 Safari 打开，不建议停留在微信、QQ 等内置浏览器。</li>
          <li>实时镜面必须使用 HTTPS；普通局域网 HTTP 地址只能阅读无相机教程。</li>
          <li>建议固定手机并保持整张脸入框；竖屏时镜面会固定在顶部，横屏时显示镜面与步骤双栏。</li>
        </ol>
      </section>

      <section className="privacy-card" aria-labelledby="privacy-title">
        <h2 id="privacy-title">开启摄像头前，请先了解</h2>
        <ul className="privacy-list">
          <li><strong>用途：</strong>只用于实时显示镜面、定位脸部和可选手部提示。</li>
          <li><strong>处理位置：</strong>视频帧和关键点默认只在当前浏览器内存处理。</li>
          <li><strong>不会做：</strong>不录制视频、不保存截图或帧、不上传、不持久化，不识别身份、肤色或皮肤疾病。</li>
          <li><strong>随时撤回：</strong>退出、完成或切换到无相机教程时会停止摄像头。</li>
        </ul>
        <p className="privacy-note">浏览器系统权限弹窗会在您点击“同意并开启镜子”之后出现。网页不会请求麦克风。</p>
        <p
          id="camera-capability-status"
          className={`camera-capability-status ${cameraCapability.available ? "available" : "unavailable"}`}
          role="status"
        >
          {cameraCapability.message}
        </p>
        <div className="action-stack">
          <button
            className="button primary large"
            type="button"
            onClick={onCamera}
            disabled={!cameraCapability.available}
            aria-describedby="camera-capability-status"
          >
            {cameraCapability.available ? "同意并开启镜子" : "当前连接无法开启镜子"}
          </button>
          <button className="button secondary large" type="button" onClick={onFallback}>不用摄像头，阅读完整教程</button>
        </div>
      </section>

      <section className="quick-settings" aria-labelledby="font-title">
        <h2 id="font-title">文字大小</h2>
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
    </main>
  );
}

interface StartingProps {
  onCancel(): void;
  onFallback(): void;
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
  onStart(): void;
  onExit(): void;
  onTts(enabled: boolean): void;
  onRate(rate: 0.75 | 1 | 1.25): void;
  onGesture(enabled: boolean): void;
  onFontScale(scale: SessionState["fontScale"]): void;
}

export function RoutineIntroPanel({
  routine,
  mode,
  state,
  notice,
  speechStatus,
  onStart,
  onExit,
  onTts,
  onRate,
  onGesture,
  onFontScale
}: IntroProps) {
  return (
    <section className="side-panel routine-intro" aria-labelledby="routine-title">
      <p className="step-kicker">{mode === "camera" ? "实时镜面模式" : "无相机教程"}</p>
      <h1 id="routine-title" tabIndex={-1}>{routine.title}</h1>
      <p className="lead-in">{routine.description}</p>
      <div className="prototype-banner" role="status">内容状态：专业审核中；当前仅用于产品与技术开发。</div>
      {notice && <div className="notice-card small" role="status">{notice}</div>}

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

      <fieldset className="settings-fieldset">
        <legend>辅助设置</legend>
        <label className="switch-row">
          <input type="checkbox" checked={state.ttsEnabled} onChange={(event) => onTts(event.target.checked)} />
          <span><strong>语音朗读</strong><small>只使用设备上的本地中文语音；字幕始终显示。</small></span>
        </label>
        {state.ttsEnabled && !speechStatus.localChineseVoice && (
          <p className="inline-warning" role="status">当前没有可确认的本地中文语音，将只显示字幕。</p>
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
            checked={state.gestureEnabled}
            disabled={mode === "fallback"}
            onChange={(event) => onGesture(event.target.checked)}
          />
          <span><strong>张掌进入下一步</strong><small>在画面角落伸直至少三根手指并保持 1.2 秒；按钮始终可用。</small></span>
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

      <div className="action-stack compact">
        <button className="button primary" type="button" onClick={onStart}>开始六步教程</button>
        <button className="button ghost" type="button" onClick={onExit}>退出</button>
      </div>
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
  localVoice: boolean;
  gestureEnabled: boolean;
  gestureAvailable: boolean;
  onPrevious(): void;
  onNext(): void;
  onPause(): void;
  onReplay(): void;
  onStopSpeech(): void;
  onGesture(enabled: boolean): void;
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
  localVoice,
  gestureEnabled,
  gestureAvailable,
  onPrevious,
  onNext,
  onPause,
  onReplay,
  onStopSpeech,
  onGesture,
  onExit
}: GuideProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), [step.id]);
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
      <div className="caption-card" aria-label="持续字幕">{step.caption}</div>

      {notice && <div className="notice-card small">{notice}</div>}
      {mode === "camera" && (
        <>
          <div className="feedback-card">
            <strong>实时建议</strong>
            <p>{guidance.message}</p>
            {guidance.observedZoneIds.length > 0 && <small>已观察区域：{guidance.observedZoneIds.length}/{step.targetZones.length || 1}</small>}
          </div>
          <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {guidanceAnnouncement}
          </p>
        </>
      )}
      {mode === "fallback" && (
        <div className="feedback-card neutral" role="status">
          当前不会提供实时位置或动作提示；所有步骤和控制仍然完整可用。
        </div>
      )}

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

      <details className="safety-details">
        <summary>安全提示</summary>
        <ul>{step.safetyNotes.map((note) => <li key={note}>{note}</li>)}</ul>
      </details>

      <div className="guide-controls" aria-label="教程控制">
        <button className="button secondary" type="button" onClick={onPrevious} disabled={currentStepIndex === 0}>上一步</button>
        <button className="button secondary" type="button" onClick={onReplay} disabled={!ttsEnabled || !localVoice}>重播</button>
        <button className="button secondary" type="button" onClick={onStopSpeech} disabled={!ttsEnabled || !localVoice}>停止朗读</button>
        <button className="button secondary" type="button" onClick={onPause}>{paused ? "继续" : "暂停"}</button>
        <button className="button primary" type="button" onClick={onNext}>{step.completionText || "下一步"}</button>
      </div>
      <button className="text-button" type="button" onClick={onExit}>退出并关闭摄像头</button>
      <p className="shortcut-hint">键盘：← 上一步　→ 下一步　R 重播　P 暂停/继续　Esc 退出</p>
    </section>
  );
}

interface ReviewProps {
  routine: RoutineSpec;
  comfort: ReviewChoice;
  ttsEnabled: boolean;
  localVoice: boolean;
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
  comfort,
  ttsEnabled,
  localVoice,
  onComfortChange,
  onReplay,
  onStopSpeech,
  onBack,
  onComplete,
  onExit
}: ReviewProps) {
  return (
    <section className="side-panel review-panel" aria-labelledby="review-title">
      <p className="step-kicker">第 6/{routine.steps.length} 步</p>
      <h1 id="review-title" tabIndex={-1}>最终复盘</h1>
      <p className="main-instruction">请看看整体是否自然、舒适。这里没有分数，也不会判断好坏。</p>
      <fieldset className="review-options">
        <legend>现在感觉怎么样？</legend>
        <label><input type="radio" name="comfort" checked={comfort === "yes"} onChange={() => onComfortChange("yes")} /> 舒适，可以结束</label>
        <label><input type="radio" name="comfort" checked={comfort === "adjust"} onChange={() => onComfortChange("adjust")} /> 想回到上一步调整</label>
        <label><input type="radio" name="comfort" checked={comfort === "unsure"} onChange={() => onComfortChange("unsure")} /> 暂时不确定，也可以结束</label>
      </fieldset>
      <div className="review-summary">
        <h2>已走过的步骤</h2>
        <ol>{routine.steps.slice(0, 5).map((step) => <li key={step.id}>{step.title}</li>)}</ol>
      </div>
      <div className="action-row" aria-label="语音控制">
        <button className="button secondary" type="button" onClick={onReplay} disabled={!ttsEnabled || !localVoice}>重播本步</button>
        <button className="button secondary" type="button" onClick={onStopSpeech} disabled={!ttsEnabled || !localVoice}>停止朗读</button>
      </div>
      <div className="action-stack compact">
        <button
          className="button primary"
          type="button"
          onClick={comfort === "adjust" ? onBack : onComplete}
        >
          {comfort === "adjust" ? "返回唇妆步骤调整" : "完成并关闭摄像头"}
        </button>
        <button className="button secondary" type="button" onClick={onBack}>返回唇妆步骤</button>
        <button className="button ghost" type="button" onClick={onExit}>退出</button>
      </div>
    </section>
  );
}

interface CompletedProps {
  onRestart(): void;
}

export function CompletedScreen({ onRestart }: CompletedProps) {
  return (
    <main className="center-page page-frame" id="main-content">
      <div className="completion-mark" aria-hidden="true">✓</div>
      <h1 tabIndex={-1}>今天的自然气色妆已完成</h1>
      <p className="hero-lead">没有分数，也没有排名。摄像头和实时分析已经关闭。</p>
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
    <section className="static-stage" aria-label="无相机教程示意">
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
