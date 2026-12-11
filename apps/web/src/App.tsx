import {
  applyStylePrefix,
  exportToTyperScript,
  extractDatasetPairs,
  isComicScript,
  parseComicScript,
  parseFrontmatter,
  serializeComicScript,
  validateComicScript,
} from "@havoc/shared"
import { Button } from "@ui-sdk/react/button"
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { Input } from "@ui-sdk/react/input"
import {
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from "@ui-sdk/react/resizable"
import { useShortcut } from "@ui-sdk/react/shortcuts"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs"
import {
  Toast,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  createToaster,
} from "@ui-sdk/react/toast"
import { XIcon } from "lucide-react"
import * as React from "react"
import { ActivityBar } from "./components/ActivityBar"
import { BottomPanel } from "./components/BottomPanel"
import { CommandPalette } from "./components/CommandPalette"
import { EditorArea } from "./components/EditorArea"
import { PrimarySideBar } from "./components/PrimarySideBar"
import { SettingsDialog } from "./components/SettingsDialog"
import { StatusBar } from "./components/StatusBar"
import { TitleBar } from "./components/TitleBar"
import type {
  ActivityView,
  BottomPanelTab,
  EditorMode,
  NotificationEntry,
  OutlineSymbol,
  WorkbenchTheme,
} from "./components/types"
import {
  createHttpApiClient,
  type ApiClient,
  type RevisionSummary,
  type StoredTyperProfile,
  type VaultTreeNode,
} from "./lib/api"
import { useCollabSession } from "./lib/collab"
import { legacyImporterPlugin } from "./plugins/legacyImporterPlugin"
import { obsidianPlugin } from "./plugins/obsidianPlugin"
import {
  PluginProvider,
  usePlugins,
  type HavocWebPlugin,
  type PluginInspectorContext,
} from "./plugins/registry"
import { typerPlugin } from "./plugins/typerPlugin"
import { validatorPlugin } from "./plugins/validatorPlugin"

const BUILTIN_PLUGINS: HavocWebPlugin[] = [
  obsidianPlugin,
  typerPlugin,
  validatorPlugin,
  legacyImporterPlugin,
]

function findFirstDocPath(nodes: VaultTreeNode[]): string | null {
  for (const n of nodes) {
    if (n.kind === "doc") return n.path
    if (n.children) {
      const found = findFirstDocPath(n.children)
      if (found) return found
    }
  }
  return null
}

function findMatchingDoc(nodes: VaultTreeNode[], target: string): string | null {
  const clean = target.replace(/\.md$/i, "").toLowerCase()
  const stack = [...nodes]
  while (stack.length > 0) {
    const n = stack.shift()!
    if (n.kind === "doc") {
      const candidate = n.path.replace(/\.md$/i, "").toLowerCase()
      const base = n.name.replace(/\.md$/i, "").toLowerCase()
      if (
        n.path.toLowerCase() === target.toLowerCase() ||
        candidate === clean ||
        base === clean
      ) {
        return n.path
      }
    }
    if (n.children) stack.push(...n.children)
  }
  return null
}

function extractOutline(markdown: string): OutlineSymbol[] {
  const fm = parseFrontmatter(markdown)
  const lines = fm.body.split("\n")
  const symbols: OutlineSymbol[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineNum = fm.bodyStartLine + i
    const h1 = /^#\s+(.+)$/.exec(line)
    if (h1) {
      symbols.push({
        id: `h1-${lineNum}`,
        label: h1[1].trim(),
        level: 1,
        line: lineNum,
      })
      continue
    }
    const h2 = /^##\s+(.+)$/.exec(line)
    if (h2) {
      symbols.push({
        id: `h2-${lineNum}`,
        label: h2[1].trim(),
        level: 2,
        line: lineNum,
      })
      continue
    }
    const h3 = /^###\s+([A-Za-z0-9_-]+)(.*)$/.exec(line)
    if (h3) {
      symbols.push({
        id: `h3-${lineNum}`,
        label: `${h3[1]} ${h3[2].trim()}`.trim(),
        level: 3,
        line: lineNum,
        blockId: h3[1],
      })
    }
  }
  return symbols
}

function readStoredTheme(): WorkbenchTheme {
  try {
    const val = window.localStorage.getItem("havoc:theme")
    if (val === "espresso" || val === "dark" || val === "light") return val
  } catch {
    // Ignore storage unavailability in tests/sandbox.
  }
  return "espresso"
}

function HavocWorkbench({
  api,
  collabEnabled,
}: {
  api: ApiClient
  collabEnabled: boolean
}) {
  const { plugins, enabledIds, isEnabled } = usePlugins()
  const [toaster] = React.useState(() => createToaster())
  const [theme, setTheme] = React.useState<WorkbenchTheme>(readStoredTheme)
  const [wordWrap, setWordWrap] = React.useState(true)

  const [primarySidebarOpen, setPrimarySidebarOpen] = React.useState(false)
  const [activeView, setActiveView] = React.useState<ActivityView>("explorer")
  const [secondarySidebarOpen, setSecondarySidebarOpen] = React.useState(false)
  const [secondaryTab, setSecondaryTab] = React.useState("typer-studio")
  const [bottomPanelOpen, setBottomPanelOpen] = React.useState(false)
  const [bottomTab, setBottomTab] = React.useState<BottomPanelTab>("problems")

  const [tree, setTree] = React.useState<VaultTreeNode[]>([])
  const [openTabs, setOpenTabs] = React.useState<string[]>([])
  const [activePath, setActivePath] = React.useState<string | null>(null)
  const [markdown, setMarkdown] = React.useState("")
  const [mode, setMode] = React.useState<EditorMode>("split")
  const [dirtyPaths, setDirtyPaths] = React.useState<Set<string>>(() => new Set())
  const [revisions, setRevisions] = React.useState<RevisionSummary[]>([])
  const [profiles, setProfiles] = React.useState<StoredTyperProfile[]>([])
  const [activeBlockId, setActiveBlockId] = React.useState<string | null>(null)
  const [cursorLine, setCursorLine] = React.useState(1)
  const [cursorCol, setCursorCol] = React.useState(1)
  const [userName, setUserName] = React.useState("Translator")

  const [historyBack, setHistoryBack] = React.useState<string[]>([])
  const [historyForward, setHistoryForward] = React.useState<string[]>([])

  const [commandOpen, setCommandOpen] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [snapshotOpen, setSnapshotOpen] = React.useState(false)
  const [snapshotMsg, setSnapshotMsg] = React.useState("")
  const [newDocOpen, setNewDocOpen] = React.useState(false)
  const [newDocTemplate, setNewDocTemplate] = React.useState<"script" | "note">("script")
  const [notifications, setNotifications] = React.useState<NotificationEntry[]>([])

  const saveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const activePathRef = React.useRef<string | null>(activePath)
  activePathRef.current = activePath

  React.useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme)
    try {
      window.localStorage.setItem("havoc:theme", theme)
    } catch {
      // Ignore storage failures.
    }
  }, [theme])

  const notify = React.useCallback(
    (title: string, description?: string) => {
      toaster(title, description ? { description } : undefined)
      setNotifications((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title,
          description,
          timestamp: Date.now(),
        },
        ...prev.slice(0, 24),
      ])
    },
    [toaster]
  )

  React.useEffect(() => {
    return () => {
      toaster.dismiss()
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    }
  }, [toaster])

  const loadProfiles = React.useCallback(async () => {
    const list = await api.listTyperProfiles().catch(() => [])
    setProfiles(list)
  }, [api])

  const loadRevisions = React.useCallback(
    async (docPath: string | null) => {
      if (!docPath) {
        setRevisions([])
        return
      }
      const list = await api.listRevisions(docPath).catch(() => [])
      setRevisions(list)
    },
    [api]
  )

  const openDocument = React.useCallback(
    async (docPath: string, opts?: { recordHistory?: boolean; modeOverride?: EditorMode }) => {
      try {
        const doc = await api.getDocument(docPath)
        const prevPath = activePathRef.current
        if (opts?.recordHistory !== false && prevPath && prevPath !== doc.path) {
          setHistoryBack((prev) => [...prev.slice(-24), prevPath])
          setHistoryForward([])
        }
        setActivePath(doc.path)
        setOpenTabs((prev) => (prev.includes(doc.path) ? prev : [...prev, doc.path]))
        setMarkdown(doc.content)
        setActiveBlockId(null)
        setCursorLine(1)
        setCursorCol(1)
        setMode(opts?.modeOverride ?? (isComicScript(doc.content) ? "split" : "rich"))
        void loadRevisions(doc.path)
      } catch (err) {
        notify(
          "Could not open document",
          err instanceof Error ? err.message : String(err)
        )
      }
    },
    [api, loadRevisions, notify]
  )

  const refreshTree = React.useCallback(async () => {
    const nextTree = await api.getVaultTree()
    setTree(nextTree)
  }, [api])

  React.useEffect(() => {
    void refreshTree()
    void loadProfiles()
  }, [refreshTree, loadProfiles])

  const collab = useCollabSession({
    enabled: collabEnabled,
    docPath: activePath,
    userName,
    onRemoteMarkdown: React.useCallback((nextMd: string, docPath: string) => {
      if (docPath !== activePathRef.current) return
      setMarkdown(nextMd)
    }, []),
  })

  const schedulePersist = React.useCallback(
    (docPath: string, nextContent: string) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null
        api
          .saveDocument(docPath, { content: nextContent, author: userName })
          .then(() => {
            setDirtyPaths((prev) => {
              const next = new Set(prev)
              next.delete(docPath)
              return next
            })
          })
          .catch(() => {})
      }, 400)
    },
    [api, userName]
  )

  const handleMarkdownChange = React.useCallback(
    (nextMarkdown: string) => {
      setMarkdown(nextMarkdown)
      const currentPath = activePathRef.current
      if (!currentPath) return
      setDirtyPaths((prev) => {
        const next = new Set(prev)
        next.add(currentPath)
        return next
      })
      collab.setRemoteMarkdown(nextMarkdown, "local-ui")
      if (!collabEnabled || collab.status !== "synced") {
        schedulePersist(currentPath, nextMarkdown)
      }
    },
    [collab, collabEnabled, schedulePersist]
  )

  const handleCreateDoc = React.useCallback(
    async (path: string, template: "script" | "note") => {
      const cleanName = path.replace(/^.*\//, "").replace(/\.md$/i, "") || "ch01"
      const content =
        template === "script"
          ? `---\nchapter: ${cleanName}\nsrc: ja\ntgt: vi\nstatus: draft\ntags:\n  - comic-tl\n---\n\n## Page 01\n\n### p01_001 \`bubble\`\n> \n\n`
          : `# ${cleanName}\n\n`
      const created = await api.createDocument({
        path,
        content,
        author: userName,
        snapshotMessage: "Created document",
      })
      const nextTree = await api.getVaultTree()
      setTree(nextTree)
      await openDocument(created.path)
      notify("Created document", created.path)
    },
    [api, notify, openDocument, userName]
  )

  const handleNewUntitledTab = React.useCallback(async () => {
    const existing = new Set<string>(openTabs)
    let index = 1
    while (existing.has(`notes/untitled-${index}.md`)) index++
    await handleCreateDoc(`notes/untitled-${index}.md`, "note")
  }, [handleCreateDoc, openTabs])

  const handleCloseTab = React.useCallback(
    (tabPath: string) => {
      const idx = openTabs.indexOf(tabPath)
      const nextTabs = openTabs.filter((t) => t !== tabPath)
      setOpenTabs(nextTabs)
      if (activePath === tabPath) {
        const fallback = nextTabs[idx] ?? nextTabs[idx - 1] ?? null
        if (fallback) {
          void openDocument(fallback, { recordHistory: false })
        } else {
          setActivePath(null)
          setMarkdown("")
          setRevisions([])
        }
      }
    },
    [activePath, openDocument, openTabs]
  )

  const handleDeleteDoc = React.useCallback(
    async (docPath: string) => {
      await api.deleteDocument(docPath)
      const nextTree = await api.getVaultTree()
      setTree(nextTree)
      const nextTabs = openTabs.filter((t) => t !== docPath)
      setOpenTabs(nextTabs)
      if (activePath === docPath) {
        const next = nextTabs[0] ?? findFirstDocPath(nextTree)
        if (next) {
          await openDocument(next, { recordHistory: false })
        } else {
          setActivePath(null)
          setMarkdown("")
          setRevisions([])
        }
      }
      notify("Deleted document", docPath)
    },
    [activePath, api, notify, openDocument, openTabs]
  )

  const handleCommitSnapshot = React.useCallback(
    async (message: string) => {
      if (!activePath) return
      await api.saveDocument(activePath, {
        content: markdown,
        author: userName,
        snapshotMessage: message,
      })
      setDirtyPaths((prev) => {
        const next = new Set(prev)
        next.delete(activePath)
        return next
      })
      await loadRevisions(activePath)
      notify("Saved snapshot", message)
    },
    [activePath, api, loadRevisions, markdown, notify, userName]
  )

  const handleRestoreRevision = React.useCallback(
    async (revisionId: number) => {
      if (!activePath) return
      const restored = await api.restoreRevision(revisionId, activePath, userName)
      setMarkdown(restored.content)
      collab.setRemoteMarkdown(restored.content, "server-sync")
      await loadRevisions(activePath)
      notify("Restored revision", `#${revisionId}`)
    },
    [activePath, api, collab, loadRevisions, notify, userName]
  )

  const handleGoBack = React.useCallback(() => {
    const prev = historyBack[historyBack.length - 1]
    if (!prev) return
    setHistoryBack((list) => list.slice(0, -1))
    if (activePath) {
      setHistoryForward((list) => [activePath, ...list])
    }
    void openDocument(prev, { recordHistory: false })
  }, [activePath, historyBack, openDocument])

  const handleGoForward = React.useCallback(() => {
    const next = historyForward[0]
    if (!next) return
    setHistoryForward((list) => list.slice(1))
    if (activePath) {
      setHistoryBack((list) => [...list, activePath])
    }
    void openDocument(next, { recordHistory: false })
  }, [activePath, historyForward, openDocument])

  useShortcut("mod+alt+n", () => {
    setNewDocTemplate("script")
    setPrimarySidebarOpen(true)
    setNewDocOpen(true)
  }, { description: "New Comic Script" })
  useShortcut("mod+p", () => setCommandOpen(true), {
    allowInInput: true,
    description: "Quick Open / Command Palette",
  })
  useShortcut("mod+shift+p", () => setCommandOpen(true), {
    allowInInput: true,
    description: "Show All Commands",
  })
  useShortcut("mod+b", () => setPrimarySidebarOpen((v) => !v), {
    allowInInput: true,
    description: "Toggle Primary Side Bar",
  })
  useShortcut("mod+j", () => setBottomPanelOpen((v) => !v), {
    allowInInput: true,
    description: "Toggle Bottom Panel",
  })
  useShortcut("mod+s", () => activePath && setSnapshotOpen(true), {
    allowInInput: true,
    description: "Save Revision Snapshot",
  })
  useShortcut("mod+,", () => setSettingsOpen(true), {
    allowInInput: true,
    description: "Open Settings",
  })

  const activeProfile = React.useMemo(
    () => profiles.find((p) => p.active) ?? profiles[0] ?? null,
    [profiles]
  )

  const applyPrefixToActiveBlock = React.useCallback(
    (prefix: string) => {
      if (!activeBlockId) {
        notify("Select a script block first", "Focus any block in Split Script view")
        return
      }
      const doc = parseComicScript(markdown)
      let changed = false
      const updateBlocks = (blocks: typeof doc.orphanBlocks) =>
        blocks.map((b) => {
          if (b.id !== activeBlockId) return b
          changed = true
          const lines = b.tl.split("\n")
          lines[0] = applyStylePrefix(lines[0] ?? "", prefix, activeProfile)
          return { ...b, tl: lines.join("\n") }
        })

      const nextDoc = {
        ...doc,
        orphanBlocks: updateBlocks(doc.orphanBlocks),
        pages: doc.pages.map((p) => ({
          ...p,
          blocks: updateBlocks(p.blocks),
        })),
      }
      if (changed) {
        handleMarkdownChange(serializeComicScript(nextDoc))
      }
    },
    [activeBlockId, activeProfile, handleMarkdownChange, markdown, notify]
  )

  const exporters = React.useMemo(
    () =>
      plugins
        .filter((p) => enabledIds.has(p.manifest.id))
        .flatMap((p) => p.exporters ?? []),
    [plugins, enabledIds]
  )

  const handleExport = React.useCallback(
    (action: string) => {
      if (action === "new-script") {
        setNewDocTemplate("script")
        setPrimarySidebarOpen(true)
        setNewDocOpen(true)
        return
      }
      if (!activePath) return
      if (action === "obsidian-md" || action === "export-md") {
        const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = activePath.split("/").pop() || "document.md"
        a.click()
        URL.revokeObjectURL(url)
        return
      }
      if (action === "export-typer" || action === "typer-txt") {
        const out = exportToTyperScript(markdown)
        const blob = new Blob([out], { type: "text/plain;charset=utf-8" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `${activePath.replace(/\.md$/i, "").replace(/\//g, "_")}_typer.txt`
        a.click()
        URL.revokeObjectURL(url)
        return
      }
      if (action === "export-jsonl") {
        const dataset = extractDatasetPairs(markdown, activePath)
        if (!dataset.eligible) {
          notify("Dataset export blocked", "Set frontmatter status to 'done' first.")
          return
        }
        const out = dataset.pairs.map((p) => JSON.stringify(p)).join("\n")
        const blob = new Blob([`${out}\n`], {
          type: "application/x-ndjson;charset=utf-8",
        })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `${activePath.replace(/\.md$/i, "").replace(/\//g, "_")}.jsonl`
        a.click()
        URL.revokeObjectURL(url)
        return
      }
      const exporter = exporters.find((e) => e.id === action)
      if (!exporter) return
      const output = exporter.exportDocument(markdown, { docPath: activePath })
      const blob = new Blob([output], { type: `${exporter.mimeType};charset=utf-8` })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `${activePath.replace(/\.md$/i, "").replace(/\//g, "_")}.${exporter.extension}`
      a.click()
      URL.revokeObjectURL(url)
    },
    [activePath, exporters, markdown, notify]
  )

  const handleAction = React.useCallback(
    (action: string) => {
      switch (action) {
        case "new-script":
          setNewDocTemplate("script")
          setPrimarySidebarOpen(true)
          setNewDocOpen(true)
          break
        case "new-note":
          setNewDocTemplate("note")
          setPrimarySidebarOpen(true)
          setNewDocOpen(true)
          break
        case "new-untitled":
          void handleNewUntitledTab()
          break
        case "save-snapshot":
          if (activePath) setSnapshotOpen(true)
          break
        case "import-legacy":
          setPrimarySidebarOpen(true)
          setActiveView("validator")
          break
        case "export-md":
        case "export-typer":
        case "export-jsonl":
          handleExport(action)
          break
        case "close-tab":
          if (activePath) handleCloseTab(activePath)
          break
        case "search-vault":
          setPrimarySidebarOpen(true)
          setActiveView("search")
          break
        case "insert-tn":
          if (activePath) {
            handleMarkdownChange(`${markdown.trimEnd()}\n%% TN:  %%\n`)
          }
          break
        case "add-block":
          if (activePath && isComicScript(markdown)) {
            const doc = parseComicScript(markdown)
            if (doc.pages.length > 0) {
              const p = doc.pages[0]
              const nextSeq = String(p.blocks.length + 1).padStart(3, "0")
              const pNum = String(p.pageNumber ?? 1).padStart(2, "0")
              p.blocks.push({
                id: `p${pNum}_${nextSeq}`,
                type: "bubble",
                skip: false,
                src: "",
                tl: "",
                line: 1,
              })
              handleMarkdownChange(serializeComicScript(doc))
            }
          }
          break
        case "add-page":
          if (activePath) {
            const doc = parseComicScript(markdown)
            const nextNum =
              doc.pages.reduce((m, p) => Math.max(m, p.pageNumber ?? 0), 0) + 1
            const pLabel = String(nextNum).padStart(2, "0")
            doc.pages.push({
              heading: `Page ${pLabel}`,
              pageNumber: nextNum,
              blocks: [],
              line: 1,
            })
            handleMarkdownChange(serializeComicScript(doc))
          }
          break
        case "mode-split":
          setMode("split")
          break
        case "mode-rich":
          setMode("rich")
          break
        case "mode-markdown":
          setMode("markdown")
          break
        case "command-palette":
        case "quick-open":
          setCommandOpen(true)
          break
        case "view-explorer":
          setPrimarySidebarOpen(true)
          setActiveView("explorer")
          break
        case "view-search":
          setPrimarySidebarOpen(true)
          setActiveView("search")
          break
        case "view-scm":
          setPrimarySidebarOpen(true)
          setActiveView("scm")
          break
        case "view-typer":
          setPrimarySidebarOpen(true)
          setActiveView("typer")
          break
        case "view-extensions":
          setPrimarySidebarOpen(true)
          setActiveView("extensions")
          break
        case "view-validator":
          setPrimarySidebarOpen(true)
          setActiveView("validator")
          break
        case "toggle-primary-sidebar":
          setPrimarySidebarOpen((v) => !v)
          break
        case "toggle-bottom-panel":
          setBottomPanelOpen((v) => !v)
          break
        case "toggle-secondary-sidebar":
          setSecondarySidebarOpen((v) => !v)
          break
        case "theme-espresso":
          setTheme("espresso")
          break
        case "theme-dark":
          setTheme("dark")
          break
        case "theme-light":
          setTheme("light")
          break
        case "go-back":
          handleGoBack()
          break
        case "go-forward":
          handleGoForward()
          break
        case "run-validate":
          setBottomPanelOpen(true)
          setBottomTab("problems")
          break
        case "open-welcome":
          setOpenTabs([])
          setActivePath(null)
          setMarkdown("")
          break
        case "open-settings":
          setSettingsOpen(true)
          break
      }
    },
    [
      activePath,
      handleCloseTab,
      handleExport,
      handleGoBack,
      handleGoForward,
      handleMarkdownChange,
      handleNewUntitledTab,
      markdown,
      openTabs.length,
    ]
  )

  const handleSelectActivity = (view: ActivityView) => {
    if (primarySidebarOpen && activeView === view) {
      setPrimarySidebarOpen(false)
    } else {
      setActiveView(view)
      setPrimarySidebarOpen(true)
    }
  }

  const outline = React.useMemo(
    () => (activePath ? extractOutline(markdown) : []),
    [activePath, markdown]
  )

  const issues = React.useMemo(
    () =>
      activePath && isComicScript(markdown)
        ? validateComicScript(markdown, activePath)
        : [],
    [activePath, markdown]
  )

  const inspectorContext: PluginInspectorContext = {
    docPath: activePath,
    markdown,
    onChangeMarkdown: handleMarkdownChange,
    activeBlockId,
    activeProfile,
    profiles,
    onSelectProfile: async (id) => {
      await api.activateTyperProfile(id)
      await loadProfiles()
    },
    onImportProfile: async (name, json) => {
      await api.importTyperProfile({ name, json, activate: true })
      await loadProfiles()
    },
    onApplyPrefixToActiveBlock: applyPrefixToActiveBlock,
    onCreateDocumentFromImport: async (path, content) => {
      const created = await api.createDocument({
        path,
        content,
        author: userName,
        snapshotMessage: "Imported from legacy script",
      })
      const nextTree = await api.getVaultTree()
      setTree(nextTree)
      await openDocument(created.path)
      notify("Imported legacy script", created.path)
    },
    notify,
  }

  // Avoid mounting duplicate plugin inspectors across Primary and Secondary sidebars.
  const secondaryPlugins = React.useMemo(
    () =>
      plugins.filter((p) => {
        if (!enabledIds.has(p.manifest.id) || !p.renderInspector) return false
        if (primarySidebarOpen && activeView === "typer" && p.manifest.id === "typer-studio") {
          return false
        }
        if (
          primarySidebarOpen &&
          activeView === "validator" &&
          (p.manifest.id === "script-validator" || p.manifest.id === "legacy-importer")
        ) {
          return false
        }
        return true
      }),
    [activeView, enabledIds, plugins, primarySidebarOpen]
  )

  const currentSecondaryTab = React.useMemo(() => {
    if (secondaryPlugins.some((p) => p.manifest.id === secondaryTab)) {
      return secondaryTab
    }
    return secondaryPlugins[0]?.manifest.id ?? null
  }, [secondaryPlugins, secondaryTab])

  const pluginToolbarActions = React.useMemo(
    () =>
      plugins
        .filter((p) => enabledIds.has(p.manifest.id))
        .flatMap((p) => p.toolbarActions ?? []),
    [plugins, enabledIds]
  )

  const showSecondary = secondarySidebarOpen && secondaryPlugins.length > 0

  return (
    <div className="vsc-workbench flex h-dvh w-screen flex-col overflow-hidden bg-[var(--vsc-editor-bg)] text-[var(--ui-foreground)]">
      <TitleBar
        theme={theme}
        primarySidebarOpen={primarySidebarOpen}
        bottomPanelOpen={bottomPanelOpen}
        secondarySidebarOpen={showSecondary}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onTogglePrimarySidebar={() => setPrimarySidebarOpen((v) => !v)}
        onToggleBottomPanel={() => setBottomPanelOpen((v) => !v)}
        onToggleSecondarySidebar={() => setSecondarySidebarOpen((v) => !v)}
        onOpenSettings={() => setSettingsOpen(true)}
        onMenuAction={handleAction}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <ActivityBar
          activeView={activeView}
          sidebarOpen={primarySidebarOpen}
          issueCount={issues.length}
          revisionCount={revisions.length}
          userName={userName}
          peers={collab.peers}
          syncStatus={collab.status}
          onSelectActivity={handleSelectActivity}
          onChangeUserName={setUserName}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        <div className="min-w-0 flex-1">
          <Resizable aria-label="Workbench Layout" className="h-full w-full">
            {primarySidebarOpen ? (
              <>
                <ResizablePanel defaultSize={20} minSize={14} maxSize={36} className="min-h-0 min-w-[180px]!">
                  <PrimarySideBar
                    activeView={activeView}
                    tree={tree}
                    openTabs={openTabs}
                    dirtyPaths={dirtyPaths}
                    activePath={activePath}
                    markdown={markdown}
                    outline={outline}
                    revisions={revisions}
                    api={api}
                    inspectorContext={inspectorContext}
                    newDocDialogOpen={newDocOpen}
                    newDocDefaultTemplate={newDocTemplate}
                    onNewDocDialogOpenChange={setNewDocOpen}
                    onSelectDoc={(path, line) => {
                      if (line) setCursorLine(line)
                      void openDocument(path)
                    }}
                    onCloseTab={handleCloseTab}
                    onCreateDoc={handleCreateDoc}
                    onDeleteDoc={handleDeleteDoc}
                    onCommitSnapshot={handleCommitSnapshot}
                    onRestoreRevision={handleRestoreRevision}
                    onJumpToOutline={(sym) => {
                      setCursorLine(sym.line)
                      if (sym.blockId) {
                        setActiveBlockId(sym.blockId)
                        setMode("split")
                      } else {
                        setMode("markdown")
                      }
                    }}
                  />
                </ResizablePanel>
                <ResizableHandle aria-label="Resize Primary Side Bar" />
              </>
            ) : null}

            <ResizablePanel
              defaultSize={
                100 -
                (primarySidebarOpen ? 20 : 0) -
                (showSecondary ? 22 : 0)
              }
              minSize={35}
              className="flex min-h-0 flex-col"
            >
              <Resizable
                aria-label="Editor and Panel Layout"
                orientation="vertical"
                className="h-full w-full"
              >
                <ResizablePanel
                  defaultSize={bottomPanelOpen ? 70 : 100}
                  minSize={35}
                  className="min-h-0"
                >
                  <EditorArea
                    openTabs={openTabs}
                    dirtyPaths={dirtyPaths}
                    activePath={activePath}
                    markdown={markdown}
                    mode={mode}
                    wordWrap={wordWrap}
                    activeProfile={
                      isEnabled("typer-studio") ? activeProfile : null
                    }
                    activeBlockId={activeBlockId}
                    enableObsidian={isEnabled("obsidian-markdown")}
                    extraActions={pluginToolbarActions}
                    exporters={exporters}
                    onSelectTab={(path) => void openDocument(path)}
                    onCloseTab={handleCloseTab}
                    onNewUntitledTab={() => void handleNewUntitledTab()}
                    onModeChange={setMode}
                    onChangeMarkdown={handleMarkdownChange}
                    onCursorChange={(ln, col) => {
                      setCursorLine(ln)
                      setCursorCol(col)
                    }}
                    onOpenWikilink={(target) => {
                      const match = findMatchingDoc(tree, target)
                      if (match) {
                        void openDocument(match)
                      } else {
                        notify("Target not found in vault", `[[${target}]]`)
                      }
                    }}
                    resolveAssetUrl={(ref) => api.assetUrl(ref)}
                    onUploadAsset={async (file) => {
                      const uploaded = await api.uploadAsset(file)
                      const nextTree = await api.getVaultTree()
                      setTree(nextTree)
                      notify("Uploaded asset", uploaded.path)
                      return uploaded
                    }}
                    onFocusBlock={(blockId) => {
                      setActiveBlockId(blockId)
                      collab.setActiveBlockAwareness(blockId)
                    }}
                    onSaveSnapshot={() => setSnapshotOpen(true)}
                    onExportAction={handleExport}
                    onOpenNewScriptDialog={() => {
                      setNewDocTemplate("script")
                      setPrimarySidebarOpen(true)
                      setNewDocOpen(true)
                    }}
                    onOpenCommandPalette={() => setCommandOpen(true)}
                    onOpenQuickOpen={() => setCommandOpen(true)}
                    onOpenSettings={() => setSettingsOpen(true)}
                  />
                </ResizablePanel>

                {bottomPanelOpen ? (
                  <>
                    <ResizableHandle aria-label="Resize Bottom Panel" />
                    <ResizablePanel defaultSize={30} minSize={15} maxSize={60} className="min-h-0">
                      <BottomPanel
                        activeTab={bottomTab}
                        onTabChange={setBottomTab}
                        onClose={() => setBottomPanelOpen(false)}
                        docPath={activePath}
                        markdown={markdown}
                        peers={collab.peers}
                        syncStatus={collab.status}
                        onNotify={notify}
                      />
                    </ResizablePanel>
                  </>
                ) : null}
              </Resizable>
            </ResizablePanel>

            {showSecondary ? (
              <>
                <ResizableHandle aria-label="Resize Secondary Side Bar" />
                <ResizablePanel
                  defaultSize={22}
                  minSize={16}
                  maxSize={38}
                  className="flex min-h-0 min-w-[206px]! flex-col border-l border-[var(--ui-border)] bg-[var(--vsc-sidebar-bg)]"
                >
                  <Tabs
                    value={currentSecondaryTab}
                    onValueChange={(val) => {
                      if (typeof val === "string") setSecondaryTab(val)
                    }}
                    className="flex h-full min-h-0 flex-col"
                  >
                    <div className="vsc-mode-tabs flex h-8 shrink-0 items-center justify-between gap-1 border-b border-[var(--ui-border)] px-2">
                      <TabsList aria-label="Secondary Side Bar Tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                        {secondaryPlugins.map((p) => (
                          <TabsTab key={p.manifest.id} value={p.manifest.id}>
                            {p.inspectorTitle || p.manifest.name}
                          </TabsTab>
                        ))}
                      </TabsList>
                      <Button
                        aria-label="Close Secondary Side Bar"
                        className="vsc-icon-btn shrink-0"
                        onClick={() => setSecondarySidebarOpen(false)}
                      >
                        <XIcon className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                    {secondaryPlugins.map((p) => (
                      <TabsPanel
                        key={p.manifest.id}
                        value={p.manifest.id}
                        className="min-h-0 flex-1 overflow-y-auto"
                      >
                        {p.renderInspector?.(inspectorContext)}
                      </TabsPanel>
                    ))}
                  </Tabs>
                </ResizablePanel>
              </>
            ) : null}
          </Resizable>
        </div>
      </div>

      <StatusBar
        canGoBack={historyBack.length > 0}
        canGoForward={historyForward.length > 0}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        docPath={activePath}
        mode={mode}
        isScript={isComicScript(markdown)}
        cursorLine={cursorLine}
        cursorCol={cursorCol}
        activeBlockId={activeBlockId}
        issueCount={issues.length}
        syncStatus={collab.status}
        peers={collab.peers}
        activeProfileName={activeProfile?.name ?? null}
        notifications={notifications}
        onToggleProblems={() => {
          setBottomTab("problems")
          setBottomPanelOpen((v) => (bottomTab === "problems" ? !v : true))
        }}
        onOpenCollab={() => {
          setBottomTab("collab")
          setBottomPanelOpen(true)
        }}
        onOpenQuickOpen={() => setCommandOpen(true)}
        onCycleMode={() =>
          setMode((m) =>
            m === "split" ? "rich" : m === "rich" ? "markdown" : "split"
          )
        }
        onOpenTyper={() => {
          setPrimarySidebarOpen(true)
          setActiveView("typer")
        }}
        onClearNotifications={() => setNotifications([])}
      />

      <Dialog open={snapshotOpen} onOpenChange={setSnapshotOpen}>
        <DialogBackdrop />
        <DialogContent>
          <DialogTitle>Save Revision Snapshot</DialogTitle>
          <DialogDescription>
            Records an immutable checkpoint of {activePath ?? "active file"} in version history.
          </DialogDescription>
          <div className="mt-3">
            <Field>
              <FieldLabel>Snapshot Message</FieldLabel>
              <Input
                value={snapshotMsg}
                onValueChange={setSnapshotMsg}
                placeholder="Finished Page 01 translation"
              />
            </Field>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <DialogClose>Cancel</DialogClose>
            <Button
              data-variant="solid"
              onClick={async () => {
                const msg = snapshotMsg.trim() || "Manual checkpoint"
                await handleCommitSnapshot(msg)
                setSnapshotMsg("")
                setSnapshotOpen(false)
              }}
            >
              Commit Snapshot
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <CommandPalette
        open={commandOpen}
        onOpenChange={setCommandOpen}
        tree={tree}
        onSelectDoc={(path) => void openDocument(path)}
        onRunCommand={handleAction}
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        theme={theme}
        onChangeTheme={setTheme}
        wordWrap={wordWrap}
        onChangeWordWrap={setWordWrap}
      />

      <ToastRegion toaster={toaster} data-agent-hidden="">
        {() => (
          <Toast>
            <div data-slot="stack">
              <ToastTitle />
              <ToastDescription />
            </div>
          </Toast>
        )}
      </ToastRegion>
    </div>
  )
}

export function App({
  apiClient,
  collabEnabled = true,
}: {
  apiClient?: ApiClient
  collabEnabled?: boolean
}) {
  const [api] = React.useState<ApiClient>(
    () => apiClient ?? createHttpApiClient()
  )

  return (
    <PluginProvider initialPlugins={BUILTIN_PLUGINS} api={api}>
      <HavocWorkbench api={api} collabEnabled={collabEnabled} />
    </PluginProvider>
  )
}
