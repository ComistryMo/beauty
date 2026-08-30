import { describe, expect, it } from "vitest";
import { naturalGlowRoutine } from "./routine";
import {
  assistantGreeting,
  parseCallIntent,
  routineIntroTurn,
  stepConversationText,
  unknownIntentResponse
} from "./conversation";

describe("conversation intent parser", () => {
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
});

describe("conversation copy", () => {
  it("uses the routine contract and does not invent a step count", () => {
    const step = naturalGlowRoutine.steps[0];
    expect(assistantGreeting(naturalGlowRoutine, "gentle")).toContain("自然气色妆");
    expect(routineIntroTurn(naturalGlowRoutine)).toContain("六步");
    expect(stepConversationText(step, 0, naturalGlowRoutine.steps.length)).toContain(step.title);
    expect(stepConversationText(naturalGlowRoutine.steps[2], 2, naturalGlowRoutine.steps.length)).toContain("可以按这个顺序");
  });
});
