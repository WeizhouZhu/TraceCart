import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import "../../commerce-platform/frontend/styles.css";
import { configureCommerceBrowserPorts } from "../../commerce-platform/frontend/ports";
import { hasHumanTask } from "../../task-platform/frontend/client";
import { installBrowserPageTracking } from "../../contracts/browser-page";

// 唯一前端组合点：端口仍在当前页面进程内调用，不增加请求或服务跳转。
configureCommerceBrowserPorts({ hasHumanTask });
installBrowserPageTracking();


createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
