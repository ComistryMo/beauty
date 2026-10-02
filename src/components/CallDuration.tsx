import { memo, useEffect, useState } from "react";

/** Own the one-second updates so the call's content stays idle between turns. */
export const CallDuration = memo(function CallDuration({
  startedAt,
  elapsedSeconds = 0
}: {
  startedAt?: number;
  elapsedSeconds?: number;
}) {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (startedAt === undefined) return;
    let timer: number | undefined;
    let pageHidden = false;
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (document.hidden || pageHidden) return;
      setNow(Date.now());
      timer = window.setInterval(() => {
        if (document.hidden) stop();
        else setNow(Date.now());
      }, 1_000);
    };
    const onVisibilityChange = () => document.hidden ? stop() : start();
    const onPageHide = () => { pageHidden = true; stop(); };
    const onPageShow = () => { pageHidden = false; start(); };
    start();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [startedAt]);

  const elapsed = Math.max(0, Math.floor(startedAt === undefined ? elapsedSeconds : (now - startedAt) / 1_000));
  const minutes = Math.floor(elapsed / 60).toString().padStart(2, "0");
  const seconds = (elapsed % 60).toString().padStart(2, "0");
  return <strong role="timer" aria-label="通话时长" aria-live="off">{minutes}:{seconds}</strong>;
});
