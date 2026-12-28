import {createRoot} from "react-dom/client"
import {MiniappProvider} from "@glassly/miniapp/react"
import {App} from "./App"

// Glassly adds a second viewport at startup. Keep safe areas and allow
// pinch zoom in WebViews that support it.
function allowZoom() {
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="viewport"]')) {
    meta.content = "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"
  }
}
if (document.readyState === "complete") allowZoom()
else window.addEventListener("load", allowZoom, {once: true})

createRoot(document.getElementById("root")!).render(
  <MiniappProvider>
    <App />
  </MiniappProvider>,
)
