import { useEffect, useState, type ComponentType } from "react";
import type { InspirationImportProps } from "./InspirationImportCard";

/** Load optional import/editing rules only after the user opens that feature. */
export default function DeferredInspirationImport(props: InspirationImportProps) {
  const [Content, setContent] = useState<ComponentType<InspirationImportProps>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void import("./InspirationImportCard").then((module) => {
      if (active) setContent(() => module.default);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, []);

  if (Content) return <Content {...props} />;
  return (
    <div className="inspiration-card">
      {failed ? <>
        <p role="alert">灵感导入暂时无法加载。你仍可以选择现有妆容并开始教程。</p>
        <button className="button secondary" type="button" onClick={() => window.location.reload()}>刷新页面后重试</button>
      </> : <p role="status">正在准备灵感导入…</p>}
    </div>
  );
}
