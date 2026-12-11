export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  builtIn?: boolean
}

export interface PluginExporter {
  id: string
  label: string
  extension: string
  mimeType: string
  exportDocument: (markdown: string, context?: unknown) => string
}

export interface PluginImporter {
  id: string
  label: string
  accept: string
  importContent: (content: string, fileName: string) => string
}

export interface HavocPluginBase {
  manifest: PluginManifest
  defaultEnabled?: boolean
  exporters?: PluginExporter[]
  importers?: PluginImporter[]
}

export type PluginListener<TPlugin extends HavocPluginBase> = (
  plugins: TPlugin[],
  enabledIds: ReadonlySet<string>
) => void

export class PluginManager<TPlugin extends HavocPluginBase = HavocPluginBase> {
  private plugins = new Map<string, TPlugin>()
  private enabled = new Set<string>()
  private listeners = new Set<PluginListener<TPlugin>>()

  register(plugin: TPlugin): void {
    const id = plugin.manifest.id
    this.plugins.set(id, plugin)
    if (plugin.defaultEnabled !== false && !this.enabled.has(id)) {
      this.enabled.add(id)
    }
    this.notify()
  }

  unregister(id: string): void {
    this.plugins.delete(id)
    this.enabled.delete(id)
    this.notify()
  }

  setEnabled(id: string, isEnabled: boolean): void {
    if (!this.plugins.has(id)) return
    if (isEnabled) {
      this.enabled.add(id)
    } else {
      this.enabled.delete(id)
    }
    this.notify()
  }

  hydrateEnabledMap(map: Record<string, boolean>): void {
    for (const [id, flag] of Object.entries(map)) {
      if (!this.plugins.has(id)) continue
      if (flag) {
        this.enabled.add(id)
      } else {
        this.enabled.delete(id)
      }
    }
    this.notify()
  }

  isEnabled(id: string): boolean {
    return this.enabled.has(id)
  }

  getAll(): TPlugin[] {
    return Array.from(this.plugins.values())
  }

  getEnabled(): TPlugin[] {
    return this.getAll().filter((p) => this.enabled.has(p.manifest.id))
  }

  getEnabledIds(): Set<string> {
    return new Set(this.enabled)
  }

  subscribe(listener: PluginListener<TPlugin>): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    const all = this.getAll()
    const enabledSnapshot = new Set(this.enabled)
    for (const listener of this.listeners) {
      listener(all, enabledSnapshot)
    }
  }
}
