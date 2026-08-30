import type { RoutineSpec, SessionState, StepSpec } from "./types";

/** The small, deterministic intent vocabulary supported by the assistant UI. */
export type CallIntent =
  | "open_camera"
  | "close_camera"
  | "repeat_step"
  | "prev_step"
  | "next_step"
  | "pause"
  | "resume"
  | "set_slow"
  | "set_fast"
  | "set_loud"
  | "set_quiet"
  | "switch_routine"
  | "hangup"
  | "unknown";

export interface CallIntentContext {
  /** A bare “继续” resumes a paused call; otherwise it advances the tutorial. */
  paused?: boolean;
}

export interface ConversationTurn {
  id: string;
  role: "assistant" | "user";
  text: string;
  at: number;
  stepId?: string;
}

export type CallView = "idle" | "call" | "camera";

export type CallStatus = "connecting" | "speaking" | "listening" | "muted" | "camera";

const INTENT_PATTERNS: Array<{ intent: Exclude<CallIntent, "unknown">; pattern: RegExp }> = [
  // Keep negative camera requests before the open-camera matcher. A phrase
  // such as “不要打开摄像头” contains “打开”, but must never start a
  // permission request.
  { intent: "close_camera", pattern: /(?:关掉|关闭|收起|停止|不用|别用|不要|别).*(?:摄像头|相机|镜面)|回到通话|别看了/ },
  { intent: "open_camera", pattern: /(?:打开|开启|启动|开一下|用上).*(?:摄像头|相机)|(?:摄像头|相机).*(?:打开|开启)/ },
  { intent: "switch_routine", pattern: /换.*(?:妆|教程|风格)|换一套|另一个妆/ },
  { intent: "repeat_step", pattern: /再说|重.*讲|没听清|重复|再来一遍/ },
  { intent: "prev_step", pattern: /上一步|前一步|回到刚才|退回/ },
  { intent: "next_step", pattern: /下一步|继续下一步|继续妆|往下|完成|好了|好啦|画好了|可以了/ },
  { intent: "pause", pattern: /暂停|等一下|等会|先停/ },
  { intent: "resume", pattern: /恢复|接着|继续|继续讲|继续吧|开始吧/ },
  { intent: "set_slow", pattern: /慢一点|慢一些|慢慢说|放慢|语速慢/ },
  { intent: "set_fast", pattern: /快一点|快一些|说快|加快|语速快/ },
  { intent: "set_loud", pattern: /大声一点|大声些|声音大一点|听清楚一点|音量大/ },
  { intent: "set_quiet", pattern: /小声一点|小声些|声音小一点|音量小/ },
  { intent: "hangup", pattern: /挂断|结束通话|不打了|退出通话|结束吧/ }
];

/**
 * Parse a short Chinese command without a network request. The first matching
 * pattern wins; callers can always fall back to a visible quick-action button.
 */
export function parseCallIntent(input: string, context: CallIntentContext = {}): CallIntent {
  const normalized = input.trim().replace(/[，。！？,.!?\s]+/g, "");
  if (!normalized) return "unknown";
  // “继续” is intentionally context-sensitive. During a paused tutorial it
  // resumes playback; in a normal call it means “continue to the next step”.
  if (normalized === "继续") {
    return context.paused ? "resume" : "next_step";
  }
  // “结束” is intentionally accepted only as a standalone call command;
  // longer phrases such as “结束这一步” should remain available to future
  // step-specific commands rather than hanging up unexpectedly.
  if (normalized === "结束" || normalized === "结束通话") return "hangup";
  for (const candidate of INTENT_PATTERNS) {
    if (candidate.pattern.test(normalized)) return candidate.intent;
  }
  return "unknown";
}

const PERSONA_FLAVOR: Record<SessionState["speechPersona"], string> = {
  gentle: "我会慢慢陪着你，不着急。",
  cheerful: "放心交给我，我们轻松完成今天的妆。",
  concise: "我会一句一句讲重点。"
};

export function personaFlavor(persona: SessionState["speechPersona"]): string {
  return PERSONA_FLAVOR[persona];
}

export function assistantGreeting(
  routine: RoutineSpec,
  persona: SessionState["speechPersona"]
): string {
  return `你好，我是小愈。今天我们一起完成「${routine.title}」。${PERSONA_FLAVOR[persona]}`;
}

export function routineIntroTurn(routine: RoutineSpec): string {
  const count = routine.steps.length;
  const chineseCount = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"][count] ?? String(count);
  return `这套妆大约需要${routine.estimatedMinutes[0]}到${routine.estimatedMinutes[1]}分钟，一共${chineseCount}步。你可以随时暂停、重听或跳过。`;
}

export function stepConversationText(step: StepSpec, index: number, total: number): string {
  const actions = step.actionCues?.length ? `可以按这个顺序：${step.actionCues.join("，")}。` : "";
  return `第 ${index + 1} 步，共 ${total} 步：${step.title}。${step.instruction}${actions}`;
}

export function stepTipText(step: StepSpec): string {
  return step.coachMessage || step.caption;
}

export function unknownIntentResponse(): string {
  return "我没有听清。你可以点下方的快捷按钮，或者说“再讲一遍”“下一步”“打开摄像头”。";
}

export function createConversationTurn(
  role: ConversationTurn["role"],
  text: string,
  stepId?: string,
  now = Date.now()
): ConversationTurn {
  return {
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    role,
    text,
    at: now,
    stepId
  };
}
