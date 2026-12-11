import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import { createHavocAgent, registerTools } from "./agent"
import "./index.css"

const agent = createHavocAgent()
registerTools(agent, { allow: () => true })

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
