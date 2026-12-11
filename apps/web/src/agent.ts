import {
  agentTools,
  createAgent,
  registerTools,
} from "@ui-sdk/react/agent"

export function createHavocAgent(
  allowConfirm?: (message: string, signal: AbortSignal) => boolean | Promise<boolean>
) {
  return createAgent({
    allow: (step, { signal }) => {
      if (!step.confirm) return true
      if (allowConfirm) return allowConfirm(step.confirm, signal)
      if (typeof window !== "undefined" && typeof window.confirm === "function") {
        return window.confirm(step.confirm)
      }
      return false
    },
  })
}

export { agentTools, registerTools }
