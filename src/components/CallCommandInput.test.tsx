import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CallCommandInput } from "./CallCommandInput";

afterEach(cleanup);

function setup(text = "下一步") {
  const onCommand = vi.fn();
  const draft = { text };
  render(<CallCommandInput onCommand={onCommand} draft={draft} />);
  const input = screen.getByRole("textbox", { name: "输入一句话给小愈" });
  const form = input.closest("form")!;
  input.focus();
  return { onCommand, draft, input, form };
}

describe("CallCommandInput Chinese composition", () => {
  it("keeps the draft and blocks the composition-confirming Enter even when composition ends before submit", () => {
    const { onCommand, draft, input, form } = setup();
    fireEvent.compositionStart(input);
    expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: true })).toBe(false);
    fireEvent.compositionEnd(input, { data: "下一步" });
    fireEvent.submit(form);
    expect(onCommand).not.toHaveBeenCalled();
    expect(input).toHaveValue("下一步");
    expect(draft.text).toBe("下一步");

    fireEvent.keyUp(input, { key: "Enter", keyCode: 13 });
    expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 13 })).toBe(true);
    fireEvent.submit(form);
    expect(onCommand).toHaveBeenCalledExactlyOnceWith("下一步");
    expect(input).toHaveValue("");
    expect(draft.text).toBe("");
  });

  it("blocks a submit while composition is still active even without a keyboard event", () => {
    const { onCommand, draft, input, form } = setup("打开摄像头");
    fireEvent.compositionStart(input);
    fireEvent.submit(form);
    expect(onCommand).not.toHaveBeenCalled();
    expect(input).toHaveValue("打开摄像头");
    expect(draft.text).toBe("打开摄像头");
  });

  it.each([
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 }
  ])("honors native IME metadata without requiring a compositionstart event: %j", (metadata) => {
    const { onCommand, draft, input, form } = setup();
    expect(fireEvent.keyDown(input, { key: "Enter", ...metadata })).toBe(false);
    fireEvent.submit(form);
    expect(onCommand).not.toHaveBeenCalled();
    expect(draft.text).toBe("下一步");
    fireEvent.keyUp(input, { key: "Enter", keyCode: 13 });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    fireEvent.submit(form);
    expect(onCommand).toHaveBeenCalledExactlyOnceWith("下一步");
  });

  it("keeps keyCode 229 protected when compositionend arrives before the confirming keydown", () => {
    const { onCommand, input, form } = setup();
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input, { data: "下一步" });
    expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: false })).toBe(false);
    fireEvent.submit(form);
    expect(onCommand).not.toHaveBeenCalled();
    expect(input).toHaveValue("下一步");
  });

  it("does not submit when an IME-confirming Enter is held after compositionend", () => {
    const { onCommand, input, form } = setup();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: true });
    fireEvent.compositionEnd(input, { data: "下一步" });
    expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 13, repeat: true })).toBe(false);
    fireEvent.submit(form);
    expect(onCommand).not.toHaveBeenCalled();
    expect(input).toHaveValue("下一步");
  });

  it("allows an explicit send click after composition commits", () => {
    const { onCommand, input } = setup();
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input, { data: "下一步" });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onCommand).toHaveBeenCalledExactlyOnceWith("下一步");
    expect(input).toHaveValue("");
  });

  it("does not leave a blocked Enter behind when focus leaves before keyup", () => {
    const { onCommand, input } = setup();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13, isComposing: true });
    fireEvent.compositionEnd(input, { data: "下一步" });
    fireEvent.blur(input);
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onCommand).toHaveBeenCalledExactlyOnceWith("下一步");
  });
});
