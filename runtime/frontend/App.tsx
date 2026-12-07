// 页面入口只组合平台公开页面，并保持商城采集生命周期。
import { useLocation } from "react-router-dom";
import { StorefrontApp } from "../../commerce-platform/frontend/StorefrontApp";
import { ClaimPage } from "../../task-platform/frontend/pages/claim";
import { TaskPage } from "../../task-platform/frontend/pages/task";

export function App() {
  // 订阅路由变化，确保商城内的人类任务链接也会切换到任务项目页面。
  const { pathname } = useLocation();
  if (pathname === "/c") return <ClaimPage />;
  if (pathname === "/task") return <TaskPage />;
  return <StorefrontApp />;
}
