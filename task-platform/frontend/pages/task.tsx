import { useEffect, useState } from "react";
import { getHumanTask, type HumanTask } from "../client";
import "../task.css";

/** 当前人类任务页只展示任务目标，不要求提交文字答案。 */
export function TaskPage() {
  const [task, setTask] = useState<HumanTask | null>(null);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    document.title = "购物任务 · TraceCart";
    void getHumanTask().then(setTask).catch((error) => {
      setMessage(error instanceof Error ? error.message : "无法读取任务");
    });
  }, []);
  return <main className="task-entry"><section>
    <strong>TraceCart</strong><h1>购物任务</h1>
    <p>{task?.text ?? (message || "正在加载任务")}</p>
    <p>请保持商城页面在前台，并在 5 分钟内完成。完成购物后正常关闭页面即可，无需额外提交完成标记。</p>
    <label className="task-consent"><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} />我同意记录本次任务的鼠标位置、点击、键盘操作类别、滚动及浏览器环境；不读取输入文字或密码。</label>
    <button className="button button--primary" disabled={!task || !accepted || busy} onClick={async () => {
      setBusy(true);setMessage("");
      try {
        const response=await fetch("/api/human-capture/enable",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accepted:true})});
        if(!response.ok)throw new Error((await response.json()).message ?? "无法启用采集");
        const enabled=await response.json();
        // 授权属于本次任务标签页；共享Cookie不能让其他普通页面重新开启已结束采集。
        sessionStorage.setItem("human.active."+enabled.sessionId,"1");
        // 整页进入，让仅人类授权会话的独立模块先于业务操作启动。
        window.location.assign("/");
      } catch(error){setMessage(error instanceof Error ? error.message : "启动失败");setBusy(false);}
    }}>{busy ? "正在启动…" : "同意并开始任务"}</button>
    {message && task && <p role="alert">{message}</p>}
  </section></main>;
}
