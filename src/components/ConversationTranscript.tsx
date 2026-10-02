import { memo, useId, useLayoutEffect, useRef, useState } from "react";
import type { ConversationTurn } from "../domain/conversation";
import { MeiyuAvatar } from "./MeiyuAvatar";

const FOLLOW_DISTANCE = 48;

export const ConversationTranscript = memo(function ConversationTranscript({
  turns
}: {
  turns: ConversationTurn[];
}) {
  const transcriptId = useId();
  const transcriptRef = useRef<HTMLElement>(null);
  const followingRef = useRef(true);
  const lastTurnRef = useRef<{ id: string; text: string } | undefined>(undefined);
  const [hasNewTurns, setHasNewTurns] = useState(false);

  useLayoutEffect(() => {
    const transcript = transcriptRef.current;
    const lastTurn = turns.at(-1);
    const changed = lastTurn?.id !== lastTurnRef.current?.id || lastTurn?.text !== lastTurnRef.current?.text;
    lastTurnRef.current = lastTurn ? { id: lastTurn.id, text: lastTurn.text } : undefined;
    if (!transcript) return;
    if (!lastTurn) {
      followingRef.current = true;
      setHasNewTurns(false);
    } else if (followingRef.current) {
      // Follow the newest turn even when the capped list stays at 80 items.
      transcript.scrollTop = transcript.scrollHeight;
      setHasNewTurns(false);
    } else if (changed) {
      // Leave native scroll anchoring intact while an earlier step is being read.
      setHasNewTurns(true);
    }
  }, [turns]);

  return (
    <div className="conversation-transcript-region">
      <section
        id={transcriptId}
        ref={transcriptRef}
        className="conversation-transcript"
        aria-label="对话字幕"
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        tabIndex={0}
        onScroll={(event) => {
          const transcript = event.currentTarget;
          followingRef.current = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= FOLLOW_DISTANCE;
          if (followingRef.current) setHasNewTurns(false);
        }}
      >
        {turns.length === 0 && <p className="conversation-empty">小愈正在准备今天的陪伴……</p>}
        {turns.map((turn) => (
          <div className={`conversation-bubble ${turn.role}`} key={turn.id}>
            {turn.role === "assistant" && <span className="mascot-avatar small" aria-hidden="true"><MeiyuAvatar /></span>}
            <p>{turn.text}</p>
            {turn.role === "user" && <span className="user-bubble-avatar" aria-hidden="true">我</span>}
          </div>
        ))}
      </section>
      {hasNewTurns && (
        <button
          className="conversation-latest-button"
          type="button"
          aria-controls={transcriptId}
          onClick={() => {
            const transcript = transcriptRef.current;
            if (!transcript) return;
            followingRef.current = true;
            transcript.scrollTop = transcript.scrollHeight;
            setHasNewTurns(false);
            transcript.focus({ preventScroll: true });
          }}
        >查看最新字幕<span aria-hidden="true"> ↓</span></button>
      )}
    </div>
  );
});
