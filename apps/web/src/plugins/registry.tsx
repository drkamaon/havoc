import { PluginManager, type HavocPluginBase } from "@havoc/shared/plugin-sdk"
import type {
  ComicScriptDocument,
  ValidationIssue,
} from "@havoc/shared/script-format"
import * as React from "react"
import type { EditorToolbarAction } from "../editor/richTypes"
import type { ApiClient, StoredTyperProfile } from "../lib/api"

export interface PluginInspectorContext {
  docPath: string | null
  markdown: string
  /** Shared deferred parse of `markdown`; inspectors reuse it instead of re-parsing YAML. */
  parsedDoc: ComicScriptDocument
  /** Canonical BCP-47 source language tag from active frontmatter. */
  srcLang?: string
  /** Canonical BCP-47 target/translation language tag from active frontmatter. */
  tlLang?: string
  issues?: ValidationIssue[]
  onChangeMarkdown: (next: string) => void
  activeBlockId: string | null
  activeProfile: StoredTyperProfile | null
  profiles: StoredTyperProfile[]
  onSelectProfile: (id: string) => Promise<void>
  onImportProfile: (name: string, json: unknown) => Promise<void>
  onApplyPrefixToActiveBlock: (prefix: string) => void
  onCreateDocumentFromImport: (path: string, content: string) => Promise<void>
  notify: (title: string, description?: string) => void
}

export interface HavocWebPlugin extends HavocPluginBase {
  inspectorTitle?: string
  renderInspector?: (ctx: PluginInspectorContext) => React.ReactNode
  toolbarActions?: EditorToolbarAction[]
}

interface PluginContextValue {
  plugins: HavocWebPlugin[]
  enabledIds: ReadonlySet<string>
  isEnabled: (id: string) => boolean
  togglePlugin: (id: string, enabled: boolean) => Promise<void>
}

const PluginContext = React.createContext<PluginContextValue | null>(null)

export function PluginProvider({
  initialPlugins,
  api,
  children,
}: {
  initialPlugins: HavocWebPlugin[]
  api: ApiClient
  children: React.ReactNode
}) {
  const [manager] = React.useState(() => {
    const m = new PluginManager<HavocWebPlugin>()
    for (const p of initialPlugins) m.register(p)
    return m
  })
  const [plugins, setPlugins] = React.useState<HavocWebPlugin[]>(() =>
    manager.getAll()
  )
  const [enabledIds, setEnabledIds] = React.useState<ReadonlySet<string>>(() =>
    manager.getEnabledIds()
  )

  React.useEffect(() => {
    const unsub = manager.subscribe((all, enabled) => {
      setPlugins([...all])
      setEnabledIds(new Set(enabled))
    })
    api
      .listPluginConfigs()
      .then((configs) => {
        const map: Record<string, boolean> = {}
        for (const c of configs) map[c.id] = c.enabled
        manager.hydrateEnabledMap(map)
      })
      .catch(() => {})
    return unsub
  }, [manager, api])

  const togglePlugin = React.useCallback(
    async (id: string, enabled: boolean) => {
      manager.setEnabled(id, enabled)
      await api.savePluginConfig(id, { enabled }).catch(() => {})
    },
    [manager, api]
  )

  const value = React.useMemo<PluginContextValue>(
    () => ({
      plugins,
      enabledIds,
      isEnabled: (id: string) => enabledIds.has(id),
      togglePlugin,
    }),
    [plugins, enabledIds, togglePlugin]
  )

  return <PluginContext value={value}>{children}</PluginContext>
}

export function usePlugins(): PluginContextValue {
  const ctx = React.useContext(PluginContext)
  if (!ctx) throw new Error("usePlugins must be used inside PluginProvider")
  return ctx
}
