import { describe, expect, test, vi } from "vitest"
import { PluginManager, type HavocPluginBase } from "../plugin-sdk.js"

describe("PluginManager", () => {
  test("registers, toggles, hydrates, and notifies subscribers", () => {
    const manager = new PluginManager<HavocPluginBase>()
    const listener = vi.fn()
    const unsubscribe = manager.subscribe(listener)

    manager.register({
      manifest: {
        id: "alpha",
        name: "Alpha",
        version: "1.0.0",
        description: "Test plugin",
      },
      defaultEnabled: true,
    })

    expect(manager.isEnabled("alpha")).toBe(true)
    expect(manager.getEnabled()).toHaveLength(1)

    manager.setEnabled("alpha", false)
    expect(manager.isEnabled("alpha")).toBe(false)
    expect(manager.getEnabled()).toHaveLength(0)

    manager.hydrateEnabledMap({ alpha: true })
    expect(manager.isEnabled("alpha")).toBe(true)
    expect(listener).toHaveBeenCalled()

    unsubscribe()
    manager.unregister("alpha")
    expect(manager.getAll()).toHaveLength(0)
  })
})
