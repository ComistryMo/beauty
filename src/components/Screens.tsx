import { useEffect, useMemo, useRef, useState } from "react";
import type {
  GuidanceProgress,
  RoutineSpec,
  SessionState,
  StepSpec
} from "../domain/types";
import type { PreflightResult } from "../vision/preflight";
import type { SpeechStatus } from "../services/speech";
import type { CloudSpeechStatus } from "../services/cloudSpeech";
import type { CameraCapability } from "../services/camera";
import {
  capabilityLabels,
  checkInspirationLink,
  compileInspirationRoutine,
  prepareInspirationScreenshot,
  requestInspirationImport,
  type InspirationAnalysis
} from "../domain/inspiration";
import { naturalGlowRoutine, validateRoutine } from "../domain/routine";

function InspirationImportCard({ onUseRoutine }: { onUseRoutine(routine: RoutineSpec): void }) {
  const [link, setLink] = useState("");
  const [sourceCopy, setSourceCopy] = useState("");
  const [screenshots, setScreenshots] = useState<File[]>([]);
  const [useLlm, setUseLlm] = useState(false);
  const [analysis, setAnalysis] = useState<InspirationAnalysis>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(false);
  const linkCheck = useMemo(() => checkInspirationLink(link), [link]);
  const generatedRoutine = useMemo(
    () => analysis ? compileInspirationRoutine(analysis, naturalGlowRoutine) : undefined,
    [analysis]
  );

  const importContent = async () => {
    setError("");
    setAnalysis(undefined);
    setSelected(false);
    if (!linkCheck.valid || !linkCheck.normalizedUrl) {
      setError(linkCheck.message);
      return;
    }
    setLoading(true);
    try {
      const encoded = await Promise.all(screenshots.slice(0, 3).map(prepareInspirationScreenshot));
      const result = await requestInspirationImport({
        url: linkCheck.normalizedUrl,
        userText: sourceCopy,
        screenshots: encoded,
        useLlm
      });
      setAnalysis(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "导入失败，请稍后重试。");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="inspiration-card" aria-labelledby="inspiration-title">
      <div className="inspiration-heading">
        <div>
          <p className="eyebrow">灵感导入 · 可运行 Demo</p>
          <h2 id="inspiration-title">把喜欢的妆容，变成能跟着做的步骤</h2>
        </div>
        <span className="lab-chip">LAB</span>
      </div>
      <p>
        粘贴小红书公开分享链接，系统会在本机团队服务器读取公开正文，并尝试对帖子图片或你主动选择的截图做 OCR。
        <strong>默认只在当前无界妆伴服务器处理且不保存；只有主动勾选 MiniMax 测试时，才会发送受限素材。</strong>
      </p>
      <form
        className="inspiration-form"
        onSubmit={(event) => {
          event.preventDefault();
          void importContent();
        }}
      >
        <label htmlFor="inspiration-link">公开帖子链接</label>
        <div className="inspiration-link-row">
          <input
            id="inspiration-link"
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://xhslink.cn/o/..."
            value={link}
            onChange={(event) => {
              setLink(event.target.value);
              setAnalysis(undefined);
              setSelected(false);
            }}
          />
          <button className="button secondary" type="submit" disabled={loading || !linkCheck.valid}>
            {loading ? "正在读取并识别…" : "读取并生成教程"}
          </button>
        </div>
        <label htmlFor="inspiration-copy">帖子文字（可选）</label>
        <textarea
          id="inspiration-copy"
          rows={3}
          placeholder="例如：清透底妆、自然眉、膏状腮红……"
          value={sourceCopy}
          onChange={(event) => setSourceCopy(event.target.value)}
        />
        <label htmlFor="inspiration-screenshots">补充截图（可选，最多 3 张，每张不超过 6MB）</label>
        <input
          id="inspiration-screenshots"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length > 3) setError("最多选择 3 张截图；已保留前 3 张。");
            setScreenshots(files.slice(0, 3));
            setAnalysis(undefined);
            setSelected(false);
          }}
        />
        <label className="llm-consent-row">
          <input
            type="checkbox"
            checked={useLlm}
            onChange={(event) => {
              setUseLlm(event.target.checked);
              setAnalysis(undefined);
              setSelected(false);
            }}
          />
          <span>
            使用 MiniMax 智能分析（测试）
            <small>会把公开正文、OCR 摘录和最多一张低细节图片发送给 MiniMax；相同请求会合并，服务端默认每小时最多 6 次真实调用，未勾选时零调用。</small>
          </span>
        </label>
      </form>
      {error && <div className="import-result invalid" role="alert"><strong>导入未完成</strong><p>{error}</p></div>}
      {analysis && generatedRoutine && (
        <div className="import-result valid">
          <strong role="status" aria-live="polite">已生成：{generatedRoutine.title}</strong>
          <p>识别方式：{analysis.source.methods.map((method) => ({ public_text: "公开正文", user_text: "补充文字", ocr: "本地 OCR", llm: "MiniMax 结构化分析" })[method]).join(" + ")}</p>
          {analysis.llm?.requested && (
            <div className={`llm-result ${analysis.llm.used ? "used" : "fallback"}`}>
              <strong>{analysis.llm.used ? "MiniMax 分析已使用" : "MiniMax 未使用，已安全降级"}</strong>
              {analysis.llm.used ? (
                <p>
                  {analysis.llm.model} · 推理关闭 · {analysis.llm.imageIncluded ? "包含 1 张低细节图片" : "仅文本证据"}
                  {analysis.llm.cacheHit ? " · 命中短时缓存，未产生新调用" : ""}
                  {analysis.llm.sharedRequest ? " · 合并了相同的并发请求，未重复计费" : ""}
                  {analysis.llm.usage ? ` · ${analysis.llm.usage.totalTokens} tokens` : ""}
                </p>
              ) : <p>{analysis.llm.fallbackReason}</p>}
            </div>
          )}
          <div className="signal-list" aria-label="识别到的妆容模块">
            {analysis.topics.map((topic) => <span key={topic.id}>{topic.label} · {Math.round(topic.confidence * 100)}%</span>)}
          </div>
          {analysis.ocr.length > 0 && (
            <details>
              <summary>OCR 结果（{analysis.ocr.length} 张）</summary>
              <ul>{analysis.ocr.map((item) => <li key={`${item.origin}-${item.label}`}><strong>{item.label}：</strong>{item.excerpt || "未识别到清晰文字"}（置信度 {item.confidence}%）</li>)}</ul>
            </details>
          )}
          <h3>统一步骤与现有能力</h3>
          <ol className="generated-plan">
            {generatedRoutine.steps.map((step) => (
              <li key={step.id}>
                <strong>{step.order}. {step.title}</strong>
                <div className="capability-list">
                  {step.capabilityIds.map((id) => <span key={id}>{capabilityLabels[id]}</span>)}
                </div>
              </li>
            ))}
          </ol>
          <ul className="import-warnings">{analysis.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          <button
            className="button primary"
            type="button"
            onClick={() => {
              const errors = validateRoutine(generatedRoutine);
              if (errors.length) {
                setError(`教程契约校验失败：${errors[0]}`);
                return;
              }
              onUseRoutine(generatedRoutine);
              setSelected(true);
            }}
          >
            {selected ? "已选择这个教程" : "使用这个教程"}
          </button>
        </div>
      )}
      <details className="import-pipeline">
        <summary>完整版本会怎样生成教程？</summary>
        <ol>
          <li>后台只读取白名单域名的公开页面，并限制跳转、响应大小和超时。</li>
          <li>公开正文和本地 OCR 只负责识别妆容模块与证据，不直接成为操作指令。</li>
          <li>编译器把证据映射到固定六步范式，并只声明当前客户端已经实现的能力。</li>
          <li>教程始终是待审核草稿；用户确认后才能进入指导，正式内容仍需专家复核。</li>
        </ol>
      </details>
    </section>
  );
}

interface ConsentProps {
  notice?: string;
  error?: string;
  onCamera(): void;
  onFallback(): void;
  onFontScale(scale: SessionState["fontScale"]): void;
  fontScale: SessionState["fontScale"];
  cameraCapability: CameraCapability;
  onUseRoutine(routine: RoutineSpec): void;
}

export function ConsentScreen({
  notice,
  error,
  onCamera,
  onFallback,
  onFontScale,
  fontScale,
  cameraCapability,
  onUseRoutine
}: ConsentProps) {
  return (
    <main className="landing page-frame" id="main-content">
      <section className="hero-card">
        <p className="eyebrow">AI × 美妆 × 包容体验</p>
        <h1>无界妆伴</h1>
        <p className="hero-lead">现在做什么、做在哪里、下一步是什么——按自己的节奏完成一套自然气色妆。</p>
        <div className="prototype-banner" role="status">功能开发原型 · 教程内容待专业化妆师签字审核</div>
      </section>

      <InspirationImportCard onUseRoutine={onUseRoutine} />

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

export function CameraStartingPanel({ onCancel, onFallback }: StartingProps) {
  return (
    <section className="side-panel preflight-panel" aria-labelledby="camera-starting-panel-title">
      <p className="step-kicker">摄像头已连接</p>
      <h1 id="camera-starting-panel-title" tabIndex={-1}>正在加载本地分析</h1>
      <p className="lead-in">镜面会先显示，面部模型在后台加载。若模型不可用，仍可保留镜面并使用按钮完成教程。</p>
      <div className="action-row">
        <button className="button secondary" type="button" onClick={onCancel}>取消</button>
        <button className="button ghost" type="button" onClick={onFallback}>改用无相机教程</button>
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
  speechAvailable: boolean;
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
  speechAvailable,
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
      <div className="coach-note"><span aria-hidden="true">✦</span><p>{step.coachMessage}</p></div>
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
        <button className="button secondary" type="button" onClick={onReplay} disabled={!ttsEnabled || !speechAvailable}>重播</button>
        <button className="button secondary" type="button" onClick={onStopSpeech} disabled={!ttsEnabled || !speechAvailable}>停止朗读</button>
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
      <div className="review-summary">
        <h2>已走过的步骤</h2>
        <ol>{routine.steps.slice(0, -1).map((step) => <li key={step.id}>{step.title}</li>)}</ol>
      </div>
      <div className="action-row" aria-label="语音控制">
        <button className="button secondary" type="button" onClick={onReplay} disabled={!ttsEnabled || !speechAvailable}>重播本步</button>
        <button className="button secondary" type="button" onClick={onStopSpeech} disabled={!ttsEnabled || !speechAvailable}>停止朗读</button>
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
