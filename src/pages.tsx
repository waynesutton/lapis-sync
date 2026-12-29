// Entry point for the docs-only site on GitHub Pages. It shares every page and
// style with the app but never loads Convex or sign-in.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ThemeProvider } from "./lib/theme";
import Docs from "./pages/Docs";
import "./index.css";
import "./dashboard.css";
import "./pages/landing.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, "")}>
        <Routes>
          <Route path="/" element={<Navigate to="/docs" replace />} />
          <Route
            path="*"
            element={
              <Docs
                action={
                  <a className="doc-login" href="https://github.com/waynesutton/lapis-sync">
                    GitHub
                  </a>
                }
              />
            }
          />
        </Routes>
      </BrowserRouter>
    </ThemeProvider>
  </StrictMode>,
);
