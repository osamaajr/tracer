import React from "react";
import ReactDOM from "react-dom/client";
import { campaign, startAnalytics } from "./acquisition";
import { App } from "./App";
import "./styles.css";

startAnalytics(campaign(new URL(location.href)));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
