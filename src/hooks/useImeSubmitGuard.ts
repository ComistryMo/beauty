import { useRef, type KeyboardEvent } from "react";

/** Distinguish confirming an IME candidate from explicitly submitting a form. */
export function useImeSubmitGuard() {
  const composingRef = useRef(false);
  const imeEnterRef = useRef(false);

  return {
    // A candidate-confirming Enter can submit before compositionend, or after
    // it but before keyup. Neither event order is an explicit submit.
    shouldBlockSubmit: () => composingRef.current || imeEnterRef.current,
    inputProps: {
      onCompositionStart: () => {
        composingRef.current = true;
        imeEnterRef.current = false;
      },
      onCompositionEnd: () => { composingRef.current = false; },
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key !== "Enter") return;
        // keyCode 229 covers engines that end composition before keydown
        // and report isComposing=false for the confirming key.
        imeEnterRef.current = composingRef.current || event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 || (event.repeat && imeEnterRef.current);
        if (imeEnterRef.current) event.preventDefault();
      },
      onKeyUp: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") imeEnterRef.current = false;
      },
      onBlur: () => {
        composingRef.current = false;
        imeEnterRef.current = false;
      }
    }
  };
}
