import { memo, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { MAX_CALL_COMMAND_LENGTH } from "../domain/conversation";
import { useImeSubmitGuard } from "../hooks/useImeSubmitGuard";

/** Session-owned memory, kept outside React state so typing stays local. */
export interface CallCommandDraft {
  text: string;
}

export const CallCommandInput = memo(function CallCommandInput({
  onCommand,
  draft,
  children
}: {
  onCommand(command: string): void;
  draft?: CallCommandDraft;
  children?: ReactNode;
}) {
  const [command, setCommand] = useState(() => draft?.text ?? "");
  const inputRef = useRef<HTMLInputElement>(null);
  const imeSubmitGuard = useImeSubmitGuard();
  const hintId = useId();
  const errorId = useId();
  const text = command.trim();
  const tooLong = text.length > MAX_CALL_COMMAND_LENGTH;
  const updateCommand = (next: string) => {
    if (draft) draft.text = next;
    setCommand(next);
  };
  const focusInput = () => {
    const input = inputRef.current;
    if (input?.isConnected && !document.hidden && !input.closest("[inert], [hidden], [aria-hidden='true']")) {
      input.focus({ preventScroll: true });
    }
  };
  const submitCommand = (event: FormEvent) => {
    event.preventDefault();
    if (imeSubmitGuard.shouldBlockSubmit()) return;
    if (!text || tooLong) {
      focusInput();
      return;
    }
    updateCommand("");
    onCommand(text);
    // A command can return to the mirror or hang up. Restore focus only if the
    // input still exists after that update, without changing the reader's scroll.
    queueMicrotask(focusInput);
  };

  return (
    <form className="call-command-form" onSubmit={submitCommand}>
      <div className="call-command-label-row">
        <label htmlFor="call-command">输入一句话给小愈</label>
        <span className="call-command-hint" id={hintId}>最多 {MAX_CALL_COMMAND_LENGTH} 字<span aria-hidden="true"> · {text.length}/{MAX_CALL_COMMAND_LENGTH}</span></span>
      </div>
      <div className="call-command-input-row">
        <input
          ref={inputRef}
          id="call-command"
          value={command}
          onChange={(event) => updateCommand(event.target.value)}
          {...imeSubmitGuard.inputProps}
          placeholder="例如：慢一点、打开摄像头"
          autoComplete="off"
          enterKeyHint="send"
          aria-describedby={tooLong ? `${hintId} ${errorId}` : hintId}
          aria-invalid={tooLong || undefined}
        />
        <button className="button secondary" type="submit" disabled={!text || tooLong}>发送</button>
      </div>
      {tooLong && <p className="call-command-error" id={errorId} role="status">内容超过 {MAX_CALL_COMMAND_LENGTH} 字，尚未发送。请缩短后再发送。</p>}
      {children}
    </form>
  );
});
