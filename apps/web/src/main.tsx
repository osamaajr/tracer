import React from "react";
import ReactDOM from "react-dom/client";
import { campaign, startAnalytics } from "./acquisition";
import { App } from "./App";
import "./styles.css";

// Retired dashboard links can include a purchase ID. Drop the entire URL
// before analytics or the landing page can run.
if (/^\/dashboard(?:\/|$)/.test(location.pathname)) {
  location.replace("/");
} else {
  startAnalytics(campaign(new URL(location.href)));
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
