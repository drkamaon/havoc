import * as React from "react"

export interface ObsidianEditorContextValue {
  onOpenWikilink: (target: string) => void
  resolveAssetUrl: (ref: string) => string
}

const ObsidianEditorContext = React.createContext<ObsidianEditorContextValue>({
  onOpenWikilink: () => {},
  resolveAssetUrl: (ref) => `/api/assets/${encodeURIComponent(ref)}`,
})

export const ObsidianEditorProvider = ObsidianEditorContext.Provider

export function useObsidianEditorContext(): ObsidianEditorContextValue {
  return React.useContext(ObsidianEditorContext)
}
