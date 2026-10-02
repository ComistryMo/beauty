import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type SetStateAction } from "react";
import type { RoutineSpec } from "../domain/types";
import { capabilityLabels, checkInspirationLink, compileInspirationRoutine, prepareInspirationScreenshot, requestInspirationImport, type InspirationAnalysis } from "../domain/inspiration";
import { naturalGlowRoutine, validateRoutine } from "../domain/routine";
import { createInspirationDraftSession, editDraftInstruction, type InspirationDraftSession, type InspirationDraftState } from "../domain/inspirationDraft";
import { useImeSubmitGuard } from "../hooks/useImeSubmitGuard";

export interface InspirationImportProps {
  activeRoutine: RoutineSpec;
  draftSession?: InspirationDraftSession;
  onUseRoutine(routine: RoutineSpec): void;
  onRoutineSelected(title: string): void;
}

interface InspirationServiceConfig {
  status: "loading" | "ready" | "unavailable";
  intelligentAnalysisAvailable: boolean;
  maxCallsPerHour?: number;
}

export default function InspirationImportCard({
  activeRoutine,
  draftSession,
  onUseRoutine,
  onRoutineSelected
}: InspirationImportProps) {
  const [localSession] = useState(createInspirationDraftSession);
  const session = draftSession ?? localSession;
  const { link, sourceCopy, screenshots, analysis, draftRoutine, appliedRoutine, confirmed, interrupted } =
    useSyncExternalStore(session.subscribe, session.getSnapshot);
  const setField = <K extends keyof InspirationDraftState>(key: K, value: SetStateAction<InspirationDraftState[K]>) => {
    session.update((current) => ({ [key]: typeof value === "function"
      ? (value as (previous: InspirationDraftState[K]) => InspirationDraftState[K])(current[key])
      : value }));
  };
  const setLink = (value: string) => setField("link", value);
  const setSourceCopy = (value: string) => setField("sourceCopy", value);
  const setScreenshots = (value: SetStateAction<File[]>) => setField("screenshots", value);
  const setDraftRoutine = (value: SetStateAction<RoutineSpec | undefined>) => setField("draftRoutine", value);
  const setConfirmed = (value: boolean) => setField("confirmed", value);
  const [useLlm, setUseLlm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const selected = Boolean(draftRoutine && activeRoutine === draftRoutine);
  const [loadingStage, setLoadingStage] = useState("");
  const [loadingSeconds, setLoadingSeconds] = useState(0);
  const [serviceConfig, setServiceConfig] = useState<InspirationServiceConfig>({
    status: "loading",
    intelligentAnalysisAvailable: false
  });
  const abortRef = useRef<AbortController | undefined>(undefined);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const focusedAnalysisRef = useRef<InspirationAnalysis | undefined>(undefined);
  const imeSubmitGuard = useImeSubmitGuard();
  const linkCheck = useMemo(() => checkInspirationLink(link), [link]);
  const hasLocalEvidence = sourceCopy.trim().length > 0 || screenshots.length > 0;
  const canImport = (link.trim() ? linkCheck.valid : hasLocalEvidence) && !loading;

  useEffect(() => {
    if (!analysis || !draftRoutine || focusedAnalysisRef.current === analysis) return;
    focusedAnalysisRef.current = analysis;
    const frame = window.requestAnimationFrame(() => {
      resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      resultRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [analysis, draftRoutine]);

  useEffect(() => {
    if (!error) return;
    const frame = window.requestAnimationFrame(() => {
      errorRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      errorRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [error]);

  useEffect(() => {
    if (!loading) {
      setLoadingSeconds(0);
      return;
    }
    const startedAt = performance.now();
    const update = () => setLoadingSeconds(Math.floor((performance.now() - startedAt) / 1_000));
    update();
    const handle = window.setInterval(update, 1_000);
    return () => window.clearInterval(handle);
  }, [loading]);

  useEffect(() => () => {
    const controller = abortRef.current;
    abortRef.current = undefined;
    if (controller) {
      session.update({ interrupted: true });
      controller.abort();
    }
  }, [session]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    void fetch("/api/inspiration/config", {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: controller.signal
    }).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json() as {
        ok?: boolean;
        intelligentAnalysis?: { available?: boolean; maxCallsPerHour?: number };
      };
      if (!payload.ok) throw new Error("config unavailable");
      if (!active) return;
      if (controller.signal.aborted) throw new Error("config cancelled");
      setServiceConfig({
        status: "ready",
        intelligentAnalysisAvailable: payload.intelligentAnalysis?.available === true,
        maxCallsPerHour: payload.intelligentAnalysis?.maxCallsPerHour
      });
    }).catch(() => {
      if (!active) return;
      setServiceConfig({ status: "unavailable", intelligentAnalysisAvailable: false });
      setUseLlm(false);
    }).finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  const resetResult = () => {
    session.update({ analysis: undefined, draftRoutine: undefined, confirmed: false, interrupted: false });
  };

  const invalidateDraftApproval = () => {
    setConfirmed(false);
    setError("");
  };

  const importContent = async () => {
    // The submit button is disabled after the first render update, but a
    // double tap can arrive in the same event loop turn on touch devices.
    // The controller ref is set synchronously, so this guard prevents a
    // duplicate OCR/LLM request (and duplicate cost) before React re-renders.
    if (loading || abortRef.current) return;
    setError("");
    resetResult();
    if (link.trim() && (!linkCheck.valid || !linkCheck.normalizedUrl)) {
      setError(linkCheck.message);
      return;
    }
    if (!link.trim() && !hasLocalEvidence) {
      setError("请粘贴小红书链接，或提供帖子文字/至少一张截图。");
      return;
    }
    setLoading(true);
    setLoadingStage(screenshots.length
      ? "正在压缩截图，随后上传到团队服务器……"
      : link.trim()
        ? "正在连接团队服务器并读取公开正文……"
        : "正在把你提供的文字整理为妆容证据……");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      // Decode/resize one phone image at a time. Three 12MP screenshots can
      // otherwise keep several decoded bitmaps and canvases alive together,
      // which is enough to evict Safari tabs on memory-constrained iPhones.
      const encoded: Awaited<ReturnType<typeof prepareInspirationScreenshot>>[] = [];
      const selectedScreenshots = screenshots.slice(0, 3);
      for (let index = 0; index < selectedScreenshots.length; index += 1) {
        if (controller.signal.aborted) throw new Error("已取消本次导入；没有保存已上传的截图。");
        setLoadingStage(selectedScreenshots.length > 1
          ? "正在压缩第 " + (index + 1) + "/" + selectedScreenshots.length + " 张截图，请稍等…"
          : "正在压缩截图，随后上传到团队服务器……"
        );
        encoded.push(await prepareInspirationScreenshot(selectedScreenshots[index], controller.signal));
      }
      setLoadingStage(useLlm
        ? "正在整理证据并进行受控智能分析……"
        : screenshots.length
          ? "正在执行本地 OCR 并整理步骤……"
          : "正在使用规则编译器生成六步草稿……");
      const result = await requestInspirationImport({
        url: linkCheck.normalizedUrl,
        userText: sourceCopy,
        screenshots: encoded,
        useLlm
      }, controller.signal);
      if (abortRef.current !== controller || controller.signal.aborted) return;
      session.update({ analysis: result, draftRoutine: compileInspirationRoutine(result, naturalGlowRoutine), confirmed: false, interrupted: false });
    } catch (reason) {
      if (abortRef.current !== controller) return;
      setError(reason instanceof Error ? reason.message : "导入失败，请稍后重试。");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = undefined;
        setLoading(false);
        setLoadingStage("");
      }
    }
  };

  return (
    <section className="inspiration-card" aria-labelledby="inspiration-title">
      <div className="inspiration-heading">
        <div>
          <p className="eyebrow">灵感导入 · 测试版</p>
          <h2 id="inspiration-title">识别妆容模块，生成可核对的六步草稿</h2>
        </div>
        <span className="lab-chip">LAB</span>
      </div>
      <p>
        粘贴小红书公开分享链接；如果链接读取受限，也可以只粘贴帖子文字或上传截图。系统会在本机团队服务器整理证据并生成可修改的六步草稿。
        <strong>默认只在当前无界妆伴服务器处理且不保存；只有主动勾选 MiniMax 测试时，才会发送受限素材。</strong>
        未启用或未成功使用 MiniMax 时，结果只是把证据映射到固定规则安全模板；只有页面明确显示“MiniMax 分析已使用”时，才会进行个性化编排，且仍需人工核对。
      </p>
      <p className="field-help">输入和草稿仅保留在当前页面内，切换页签不会丢失；刷新或关闭页面后清空。离开导入页会停止请求，返回后不会自动重试。</p>
      <form
        className="inspiration-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (imeSubmitGuard.shouldBlockSubmit()) return;
          void importContent();
        }}
      >
        {interrupted && <p className="notice-card" role="status">离开页面已停止上次导入，输入仍保留。可以继续编辑后重新生成；不会自动上传。</p>}
        <label htmlFor="inspiration-link">公开帖子链接（链接、文字或截图至少提供一项）</label>
        <div className="inspiration-link-row">
          <input
            ref={linkInputRef}
            id="inspiration-link"
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://xhslink.cn/o/..."
            value={link}
            disabled={loading}
            {...imeSubmitGuard.inputProps}
            onChange={(event) => {
              setLink(event.target.value);
              resetResult();
            }}
          />
          <button className="button secondary" type="submit" disabled={!canImport}>
            {loading ? "正在读取并识别…" : "识别并生成草稿"}
          </button>
        </div>
        {link.trim() && (
          <small className={`field-help ${linkCheck.valid ? "valid-copy" : "invalid-copy"}`}>
            {linkCheck.message}
          </small>
        )}
        {loading && (
          <div className="import-loading">
            <span className="loading-mark small" aria-hidden="true" />
            <div>
              <strong role="status" aria-live="polite" aria-atomic="true">{loadingStage}</strong>
              <p aria-hidden="true">已等待 {loadingSeconds} 秒。首次 OCR 可能较慢，请保持页面在前台。</p>
            </div>
            <button className="button ghost" type="button" onClick={() => abortRef.current?.abort()}>取消本次导入</button>
          </div>
        )}
        <label htmlFor="inspiration-copy">帖子文字（可选）</label>
        <textarea
          id="inspiration-copy"
          rows={3}
          placeholder="例如：清透底妆、自然眉、膏状腮红……"
          value={sourceCopy}
          maxLength={4_000}
          disabled={loading}
          onChange={(event) => {
            setSourceCopy(event.target.value);
            resetResult();
          }}
        />
        <small className="field-help">平台页面读不到时，这段文字会作为主要证据；请粘贴你能看到的步骤，不要填写账号或私密信息。{sourceCopy.length}/4000</small>
        <label htmlFor="inspiration-screenshots">补充截图（可选，最多 3 张，每张不超过 6MB）</label>
        <input
          id="inspiration-screenshots"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          ref={fileInputRef}
          disabled={loading}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length > 3) setError("最多选择 3 张截图；已保留前 3 张。");
            setScreenshots(files.slice(0, 3));
            resetResult();
          }}
        />
        {screenshots.length > 0 && (
          <ul className="selected-files" aria-label="已选择的截图">
            {screenshots.map((file, index) => (
              <li key={`${file.name}-${file.lastModified}`}>
                <span>{file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB</span>
                <button
                  className="text-button"
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setScreenshots((items) => items.filter((_, itemIndex) => itemIndex !== index));
                    if (fileInputRef.current) fileInputRef.current.value = "";
                    resetResult();
                  }}
                >删除</button>
              </li>
            ))}
          </ul>
        )}
        <button className="text-button" type="button" disabled={loading || (!link && !sourceCopy && !screenshots.length && !analysis && !appliedRoutine)} onClick={() => {
          session.update({ link: "", sourceCopy: "", screenshots: [], analysis: undefined, draftRoutine: undefined, appliedRoutine: undefined, confirmed: false, interrupted: false });
          setUseLlm(false);
          setError("");
          if (fileInputRef.current) fileInputRef.current.value = "";
          if (selected || activeRoutine === appliedRoutine) onUseRoutine(naturalGlowRoutine);
          linkInputRef.current?.focus({ preventScroll: true });
        }}>清空导入草稿</button>
        <label className={`llm-consent-row ${serviceConfig.intelligentAnalysisAvailable ? "" : "disabled"}`}>
          <input
            type="checkbox"
            checked={useLlm}
            disabled={loading || !serviceConfig.intelligentAnalysisAvailable}
            onChange={(event) => {
              setUseLlm(event.target.checked);
              resetResult();
            }}
          />
          <span>
            {serviceConfig.status === "loading"
              ? "正在检查智能分析是否可用"
              : serviceConfig.intelligentAnalysisAvailable
                ? "使用 MiniMax 智能分析（测试）"
                : "MiniMax 智能分析当前未配置"}
            <small>
              {serviceConfig.intelligentAnalysisAvailable
                ? `会把公开正文、OCR 摘录和最多一张低细节图片发送给 MiniMax；未勾选时零调用，每小时最多 ${serviceConfig.maxCallsPerHour ?? 6} 次真实调用。`
                : "仍可使用规则编译器生成六步安全模板草稿，不影响链接、文字或 OCR 导入；这不等同于个性化分析。"}
            </small>
          </span>
        </label>
      </form>
      {error && (
        <div className="import-result invalid" role="alert" ref={errorRef} tabIndex={-1}>
          <strong>导入未完成</strong><p>{error}</p>
        </div>
      )}
      {analysis && draftRoutine && (
        <div
          className="import-result valid"
          ref={resultRef}
          tabIndex={-1}
          aria-label="妆容草稿生成结果"
        >
          <strong role="status" aria-live="polite">
            {analysis.llm?.used ? "已生成个性化草稿" : "已生成规则安全模板草稿"}：{draftRoutine.title}
          </strong>
          <p>识别方式：{analysis.source.methods.map((method) => ({ public_text: "公开正文", user_text: "补充文字", ocr: "本地 OCR", llm: "MiniMax 结构化分析" })[method]).join(" + ")}</p>
          <p>页面状态：{analysis.source.pageStatus === "unavailable" ? `未读取（${analysis.source.pageMessage}），已使用你提供的证据` : "已读取公开正文"}</p>
          {analysis.processing && <p>处理耗时 {(analysis.processing.durationMs / 1000).toFixed(1)} 秒 · 用户截图 {analysis.processing.screenshotCount} 张 · OCR 成功 {analysis.processing.ocrSuccessCount} 张 · 帖子图片成功 {analysis.processing.remoteImageCount} 张</p>}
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
          <ol className="generated-plan-summary" aria-label="六步草稿摘要">
            {draftRoutine.steps.map((step) => (
              <li key={step.id}><span>{step.order}</span><strong>{step.title}</strong></li>
            ))}
          </ol>
          <details className="evidence-details">
            <summary>查看步骤证据</summary>
            <ul>{analysis.topics.map((topic) => <li key={topic.id}><strong>{topic.label}：</strong>{topic.evidence}<small>来源：{(topic.evidenceIds ?? []).map((id) => id === "public-text" ? "公开正文" : id === "user-text" ? "补充文字" : `OCR ${id.replace("ocr-", "")}`).join("、") || "未标注"}</small></li>)}</ul>
          </details>
          {analysis.ocr.length > 0 && (
            <details>
              <summary>OCR 结果（{analysis.ocr.length} 张）</summary>
              <ul>{analysis.ocr.map((item) => <li key={`${item.origin}-${item.label}`}><strong>{item.label}：</strong>{item.excerpt || "未识别到清晰文字"}（置信度 {item.confidence}%）</li>)}</ul>
            </details>
          )}
          <details className="draft-editor-details">
            <summary>核对并编辑六步草稿</summary>
            <p>请逐步核对机器草稿。修改只影响当前会话，不会上传或保存。</p>
            <ol className="generated-plan editable-plan">
            {draftRoutine.steps.map((step, index) => (
              <li key={step.id}>
                <label htmlFor={`draft-title-${step.id}`}>{step.order}. 步骤标题</label>
                <input
                  id={`draft-title-${step.id}`}
                  value={step.title}
                  maxLength={32}
                  onChange={(event) => {
                    invalidateDraftApproval();
                    setDraftRoutine((routine) => {
                      if (!routine) return routine;
                      const next = structuredClone(routine);
                      next.steps[index].title = event.target.value;
                      return next;
                    });
                  }}
                />
                <label htmlFor={`draft-instruction-${step.id}`}>指导文字</label>
                <textarea
                  id={`draft-instruction-${step.id}`}
                  rows={3}
                  value={step.instruction}
                  maxLength={220}
                  onChange={(event) => {
                    invalidateDraftApproval();
                    setDraftRoutine((routine) => {
                      if (!routine) return routine;
                      return editDraftInstruction(routine, index, event.target.value);
                    });
                  }}
                />
                <div className="capability-list">
                  {step.capabilityIds.map((id) => <span key={id}>{capabilityLabels[id]}</span>)}
                </div>
              </li>
            ))}
            </ol>
            <ul className="import-warnings">{analysis.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            <label className="draft-confirm-row">
              <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
              <span>我已逐步核对这份机器生成草稿，理解它未经专家审核，且眼影、眼线、底妆等文字步骤不会被视觉系统判断完成质量。</span>
            </label>
            <button
              className="button primary"
              type="button"
              disabled={!confirmed || selected}
              onClick={() => {
                const errors = validateRoutine(draftRoutine);
                if (errors.length) {
                  setError(`教程契约校验失败：${errors[0]}`);
                  return;
                }
                session.update({ appliedRoutine: draftRoutine });
                onUseRoutine(draftRoutine);
                onRoutineSelected(draftRoutine.title);
              }}
            >
              {selected ? "已选择这个教程" : confirmed ? "确认并使用这个教程" : "核对并勾选确认后使用"}
            </button>
            {selected && (
              <p className="selection-next-step" role="status">
                已设为当前教程。页面已带你回到开始区；可先开始陪伴，需要时再开启镜面。
              </p>
            )}
          </details>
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
