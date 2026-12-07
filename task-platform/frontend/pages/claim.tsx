import { useEffect, useState } from "react";
import { claimTask } from "../client";
import "../task.css";

export function ClaimPage() {
  const [state, setState] = useState<"claiming" | "ready" | "error">("claiming");
  const [message, setMessage] = useState("正在验证访问链接");
  const [destination, setDestination] = useState("/");
  useEffect(() => {
    document.title = "正在进入商城 - TraceCart";
    const token = window.location.hash.slice(1);
    window.history.replaceState(null, "", "/c");
    if (!token) {
      setState("error");
      setMessage("链接中缺少访问令牌。");
      return;
    }
    void claimTask(token).then((result) => {
      // 票据切换会更新会话 Cookie，必须清掉上个会话的待重传事件，避免归入新任务。
      localStorage.removeItem("tracecart.store");
      localStorage.removeItem("store.pending");
      sessionStorage.removeItem("store.documents");
      // 导航由后端决定，浏览器不再接收主体来源或任务正文。
      setDestination(result.redirectTo);
      setState("ready");
    }).catch((error) => {
      setState("error");
      setMessage(error instanceof Error ? error.message : "链接验证失败");
    });
  }, []);
  return <main className="task-entry">
    <section>
      <strong>TraceCart</strong>
      <h1>{state === "claiming" ? "正在准备商城" : state === "error" ? "无法使用此链接" : "欢迎光临"}</h1>
      <p>{state === "ready" ? "访问链接已验证，请进入商城。" : message}</p>
      {state === "ready" && <>
        <a className="button button--primary" href={destination}>进入商城</a>
      </>}
      {state === "error" && <a href="/">返回商城</a>}
    </section>
  </main>;
}
