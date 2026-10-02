import { describe, expect, it } from "vitest";
import { naturalGlowRoutine } from "./routine";
import {
  assistantGreeting,
  MAX_CALL_COMMAND_LENGTH,
  parseCallIntent,
  routineIntroTurn,
  stepConversationText,
  unknownIntentResponse
} from "./conversation";

describe("conversation intent parser", () => {
  it("rejects overlong utterances without truncating them into a camera or step command", () => {
    expect(parseCallIntent("打开摄像头" + "啊".repeat(MAX_CALL_COMMAND_LENGTH))).toBe("unknown");
    expect(parseCallIntent("下一步" + "啊".repeat(MAX_CALL_COMMAND_LENGTH))).toBe("unknown");
    expect(parseCallIntent("下一步" + "啊".repeat(MAX_CALL_COMMAND_LENGTH - 3))).toBe("next_step");
  });
  it("recognizes common Chinese commands without a network call", () => {
    expect(parseCallIntent("打开摄像头")).toBe("open_camera");
    expect(parseCallIntent("不要打开摄像头")).toBe("close_camera");
    expect(parseCallIntent("不用摄像头")).toBe("close_camera");
    expect(parseCallIntent("回到通话")).toBe("close_camera");
    expect(parseCallIntent("别看了")).toBe("close_camera");
    expect(parseCallIntent("没听清，再说一遍")).toBe("repeat_step");
    expect(parseCallIntent("回到上一步")).toBe("prev_step");
    expect(parseCallIntent("好了，下一步")).toBe("next_step");
    expect(parseCallIntent("等一下，暂停")).toBe("pause");
    expect(parseCallIntent("接着讲")).toBe("resume");
    expect(parseCallIntent("继续")).toBe("next_step");
    expect(parseCallIntent("继续", { paused: true })).toBe("resume");
    expect(parseCallIntent("请慢一点说")).toBe("set_slow");
    expect(parseCallIntent("声音大一点")).toBe("set_loud");
    expect(parseCallIntent("我想换一套妆")).toBe("switch_routine");
    expect(parseCallIntent("挂断吧")).toBe("hangup");
    expect(parseCallIntent("结束")).toBe("hangup");
  });

  it("keeps an unknown command safe and actionable", () => {
    expect(parseCallIntent("今天天气不错")).toBe("unknown");
    expect(unknownIntentResponse()).toContain("快捷按钮");
  });

  it.each([
    "我还没准备好打开摄像头",
    "先不要帮我打开相机",
    "不要关闭摄像头",
    "还没完成",
    "没有画好了",
    "不要下一步",
    "下一步先不要",
    "先别挂断",
    "不要暂停",
    "不想换一套妆",
    "不是不要打开相机",
    "不要，下一步",
    "没听清，不要再讲一遍",
    "下一步，不要下一步",
    "先别挂断，挂断吧",
    "不要关闭摄像头，关闭摄像头"
  ])("does not dispatch an action from a negated or uncertain command: %s", (input) => {
    expect(parseCallIntent(input)).toBe("unknown");
  });

  it.each([
    ["没听清，请再讲一遍", "repeat_step"],
    ["没听清再说一遍", "repeat_step"],
    ["不快，慢一点", "set_slow"],
    ["我特别想打开摄像头", "open_camera"],
    ["不用摄像头", "close_camera"],
    ["不要打开摄像头", "close_camera"],
    ["别看了", "close_camera"],
    ["不打了", "hangup"],
    ["下一步之前先暂停", "pause"],
    ["先暂停，再下一步", "pause"],
    ["打开摄像头之前先暂停", "pause"],
    ["先暂停，再打开相机", "pause"],
    ["不要下一步，先暂停", "pause"],
    ["不要暂停，下一步", "next_step"],
    ["不要先暂停，打开相机", "open_camera"]
  ])("keeps a clear affirmative action without reversing a negation: %s", (input, intent) => {
    expect(parseCallIntent(input)).toBe(intent);
  });

  it("recognizes every example offered by the unknown-command help", () => {
    expect(unknownIntentResponse()).toContain("再讲一遍");
    expect(parseCallIntent("请再讲一遍。")).toBe("repeat_step");
    expect(parseCallIntent("下一步")).toBe("next_step");
    expect(parseCallIntent("打开摄像头")).toBe("open_camera");
  });
});

describe("conversation copy", () => {
  it("uses the routine contract and does not invent a step count", () => {
    const step = naturalGlowRoutine.steps[0];
    expect(assistantGreeting(naturalGlowRoutine, "gentle")).toContain("自然气色妆");
    expect(routineIntroTurn(naturalGlowRoutine)).toContain("六步");
    expect(stepConversationText(step, 0, naturalGlowRoutine.steps.length)).toContain(step.title);
    const browCopy = stepConversationText(naturalGlowRoutine.steps[2], 2, naturalGlowRoutine.steps.length);
    expect(browCopy).toContain("按这个顺序");
    expect(browCopy.match(/稀疏/g)).toHaveLength(1);
  });
});
