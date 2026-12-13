import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { useLang } from "./i18n/index.ts";
import { applyTheme } from "./theme.ts";
import "./studio/fonts.ts";
import "./styles.css";
import { installAutoLock } from "./autoLock.ts";
import { installContextMenu } from "./contextMenu.ts";
import { GrapheusPill } from "./colloquium/GrapheusPill.tsx";

applyTheme();

/** Dil değişince tüm arayüz yeni dilde yeniden çizilir; açık pencereler ve düzenleme durumu korunur. */
function Root() {
  useLang();
  return <App />;
}

// Grapheus'un küçük kayıt penceresi (masaüstü): yalnızca kayıt göstergesi çizilir.
const grapheus = location.hash === "#/grapheus";
if (!grapheus) {
  installContextMenu();
  installAutoLock();
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {grapheus ? <GrapheusPill /> : <Root />}
  </StrictMode>,
);
