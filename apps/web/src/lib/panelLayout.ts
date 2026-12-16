import type {
  PanelId,
  PanelLayoutState,
  PanelSide,
  RailSideState,
} from "../components/types"

export const PANEL_IDS: PanelId[] = [
  "explorer",
  "search",
  "scm",
  "extensions",
  "validator",
  "typer",
  "outline",
  "collab",
  "dataset",
]

export const PANEL_META: Record<PanelId, { title: string; side: PanelSide }> = {
  explorer: { title: "Explorer", side: "left" },
  search: { title: "Search", side: "left" },
  scm: { title: "Source Control", side: "left" },
  extensions: { title: "Extensions", side: "left" },
  validator: { title: "Proof Validator", side: "right" },
  typer: { title: "TypeR Export", side: "right" },
  outline: { title: "Outline", side: "right" },
  collab: { title: "Co-Authoring", side: "right" },
  dataset: { title: "Dataset Pairs", side: "right" },
}

export const PANEL_STORAGE_KEY = "havoc:panels:v1"

export function defaultPanelLayout(): PanelLayoutState {
  return {
    version: 1,
    left: { activeId: null, pinned: false },
    right: { activeId: null, pinned: false },
    order: {
      left: ["explorer", "search", "scm", "extensions"],
      right: ["validator", "typer", "outline", "collab", "dataset"],
    },
  }
}

export function normalizePanelLayout(raw: unknown): PanelLayoutState {
  const fallback = defaultPanelLayout()
  if (!raw || typeof raw !== "object") return fallback
  const data = raw as Record<string, unknown>
  if (data.version !== 1) return fallback

  const orderRaw =
    data.order && typeof data.order === "object"
      ? (data.order as Record<string, unknown>)
      : {}
  const seen = new Set<PanelId>()
  const readOrder = (value: unknown): PanelId[] => {
    if (!Array.isArray(value)) return []
    const out: PanelId[] = []
    for (const item of value) {
      if (typeof item !== "string") continue
      const id = item as PanelId
      if (!PANEL_IDS.includes(id) || seen.has(id)) continue
      seen.add(id)
      out.push(id)
    }
    return out
  }

  const left = readOrder(orderRaw.left)
  const right = readOrder(orderRaw.right)
  for (const id of PANEL_IDS) {
    if (seen.has(id)) continue
    if (PANEL_META[id].side === "left") left.push(id)
    else right.push(id)
  }

  const readSide = (value: unknown, ids: PanelId[]): RailSideState => {
    const rec =
      value && typeof value === "object" ? (value as Record<string, unknown>) : {}
    const pinned = rec.pinned === true
    const candidate =
      typeof rec.activeId === "string" ? (rec.activeId as PanelId) : null
    // Transient floating panels must not reopen on reload.
    const activeId = pinned && candidate && ids.includes(candidate) ? candidate : null
    return { activeId, pinned }
  }

  return {
    version: 1,
    left: readSide(data.left, left),
    right: readSide(data.right, right),
    order: { left, right },
  }
}

export function readPanelLayout(): PanelLayoutState {
  try {
    const raw = window.localStorage.getItem(PANEL_STORAGE_KEY)
    if (!raw) return defaultPanelLayout()
    return normalizePanelLayout(JSON.parse(raw))
  } catch {
    return defaultPanelLayout()
  }
}

export function writePanelLayout(state: PanelLayoutState): void {
  try {
    window.localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Storage is unavailable in sandboxed contexts; layout stays session-local.
  }
}

export function panelSide(state: PanelLayoutState, id: PanelId): PanelSide {
  return state.order.left.includes(id) ? "left" : "right"
}

export function togglePanel(
  state: PanelLayoutState,
  id: PanelId
): PanelLayoutState {
  const side = panelSide(state, id)
  const next = { ...state, [side]: { ...state[side] } }
  next[side].activeId = state[side].activeId === id ? null : id
  return next
}

export function focusPanel(
  state: PanelLayoutState,
  id: PanelId
): PanelLayoutState {
  const side = panelSide(state, id)
  const next = { ...state, [side]: { ...state[side], activeId: id } }
  return next
}

export function closePanelSide(
  state: PanelLayoutState,
  side: PanelSide
): PanelLayoutState {
  return { ...state, [side]: { ...state[side], activeId: null } }
}

export function setPanelPinned(
  state: PanelLayoutState,
  side: PanelSide,
  pinned: boolean
): PanelLayoutState {
  return { ...state, [side]: { ...state[side], pinned } }
}

export function movePanel(
  state: PanelLayoutState,
  id: PanelId,
  to: PanelSide
): PanelLayoutState {
  const from = panelSide(state, id)
  if (from === to) return state
  const order: { left: PanelId[]; right: PanelId[] } = {
    left: state.order.left.filter((item) => item !== id),
    right: state.order.right.filter((item) => item !== id),
  }
  order[to] = [...order[to], id]
  const next = { ...state, order }
  next[from] = {
    ...state[from],
    activeId: state[from].activeId === id ? null : state[from].activeId,
    pinned: state[from].activeId === id ? false : state[from].pinned,
  }
  next[to] = {
    activeId: id,
    pinned: state[to].pinned || state[from].pinned,
  }
  return next
}
