import { createRoot } from "react-dom/client";
import { IssuancePage } from "../../task-platform/frontend/pages/issuance";
import { AdminPage } from "../../data-platform/frontend/pages/operations";
import "../../commerce-platform/frontend/styles.css";
createRoot(document.getElementById("root")!).render(window.location.pathname === "/tasks" ? <IssuancePage /> : <AdminPage />);
