import {
  applyStylePrefix,
  matchLinePrefix,
  parseComicScript,
  serializeComicScript,
  type ComicScriptDocument,
  type ScriptBlock,
  type ScriptPage,
  type TyperProfile,
} from "@havoc/shared"
import { Button } from "@ui-sdk/react/button"
import { Field, FieldLabel } from "@ui-sdk/react/field"
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input"
import { Input } from "@ui-sdk/react/input"
import {
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from "@ui-sdk/react/resizable"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select"
import { Switch, SwitchThumb } from "@ui-sdk/react/switch"
import { Textarea } from "@ui-sdk/react/textarea"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  Trash2Icon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import * as React from "react"

const STATUS_ITEMS = [
  { value: "draft", label: "draft" },
  { value: "done", label: "done" },
]

const REGION_TYPE_ITEMS = [
  { value: "bubble", label: "bubble" },
  { value: "free", label: "free" },
]

export function SplitScriptEditor({
  markdown,
  onChange,
  activeProfile,
  resolveAssetUrl,
  onUploadAsset,
  activeBlockId,
  onFocusBlock,
}: {
  markdown: string
  onChange: (nextMarkdown: string) => void
  activeProfile: TyperProfile | null
  resolveAssetUrl: (ref: string) => string
  onUploadAsset: (file: File) => Promise<{ path: string; name: string }>
  activeBlockId: string | null
  onFocusBlock: (blockId: string) => void
}) {
  const doc = React.useMemo(() => parseComicScript(markdown), [markdown])
  const [selectedPageIdx, setSelectedPageIdx] = React.useState(0)
  const [zoom, setZoom] = React.useState(100)
  const [imgFailed, setImgFailed] = React.useState(false)

  const clampedPageIdx = Math.min(
    selectedPageIdx,
    Math.max(0, doc.pages.length - 1)
  )
  const activePage: ScriptPage | undefined = doc.pages[clampedPageIdx]

  React.useEffect(() => {
    setImgFailed(false)
  }, [activePage?.imageEmbed])

  const commitDoc = (nextDoc: ComicScriptDocument) => {
    onChange(serializeComicScript(nextDoc))
  }

  const updateFrontmatter = (key: string, value: string) => {
    commitDoc({
      ...doc,
      hasFrontmatter: true,
      frontmatter: {
        ...doc.frontmatter,
        [key]: value,
      },
    })
  }

  const updatePage = (pageIdx: number, updater: (page: ScriptPage) => ScriptPage) => {
    const pages = doc.pages.map((p, idx) => (idx === pageIdx ? updater(p) : p))
    commitDoc({ ...doc, pages })
  }

  const updateBlock = (
    pageIdx: number,
    blockId: string,
    updater: (block: ScriptBlock) => ScriptBlock
  ) => {
    updatePage(pageIdx, (page) => ({
      ...page,
      blocks: page.blocks.map((b) => (b.id === blockId ? updater(b) : b)),
    }))
  }

  const deleteBlock = (pageIdx: number, blockId: string) => {
    updatePage(pageIdx, (page) => ({
      ...page,
      blocks: page.blocks.filter((b) => b.id !== blockId),
    }))
  }

  const addBlock = (pageIdx: number) => {
    const page = doc.pages[pageIdx]
    if (!page) return
    const pNum = String(page.pageNumber ?? pageIdx + 1).padStart(2, "0")
    let seq = page.blocks.length + 1
    const used = new Set(page.blocks.map((b) => b.id))
    while (used.has(`p${pNum}_${String(seq).padStart(3, "0")}`)) seq++
    const newId = `p${pNum}_${String(seq).padStart(3, "0")}`
    updatePage(pageIdx, (p) => ({
      ...p,
      blocks: [
        ...p.blocks,
        {
          id: newId,
          type: "bubble",
          skip: false,
          src: "",
          tl: "",
          line: 1,
        },
      ],
    }))
    onFocusBlock(newId)
  }

  const addPage = () => {
    const nextNum =
      doc.pages.reduce((max, p) => Math.max(max, p.pageNumber ?? 0), 0) + 1
    const pLabel = String(nextNum).padStart(2, "0")
    const nextDoc: ComicScriptDocument = {
      ...doc,
      hasFrontmatter: true,
      frontmatter: {
        chapter: doc.frontmatter.chapter || "ch01",
        src: doc.frontmatter.src || "ja",
        tgt: doc.frontmatter.tgt || "vi",
        status: doc.frontmatter.status || "draft",
        ...doc.frontmatter,
      },
      pages: [
        ...doc.pages,
        {
          heading: `Page ${pLabel}`,
          pageNumber: nextNum,
          blocks: [
            {
              id: `p${pLabel}_001`,
              type: "bubble",
              skip: false,
              src: "",
              tl: "",
              line: 1,
            },
          ],
          line: 1,
        },
      ],
    }
    commitDoc(nextDoc)
    setSelectedPageIdx(nextDoc.pages.length - 1)
  }

  const handleAttachPageImage = async (files: File[]) => {
    const file = files[0]
    if (!file || !activePage) return
    const uploaded = await onUploadAsset(file)
    updatePage(clampedPageIdx, (p) => ({
      ...p,
      imageEmbed: uploaded.name,
    }))
  }

  const prefixItems = React.useMemo(() => {
    if (!activeProfile) return []
    const items: Array<{ value: string; label: string }> = []
    const seen = new Set<string>()
    for (const style of activeProfile.styles) {
      for (const prefix of style.prefixes) {
        if (!prefix || seen.has(prefix)) continue
        seen.add(prefix)
        items.push({ value: prefix, label: `${prefix} — ${style.name}` })
      }
    }
    return items
  }, [activeProfile])

  const pageItems = React.useMemo(
    () =>
      doc.pages.map((p, idx) => ({
        value: String(idx),
        label: p.heading,
      })),
    [doc.pages]
  )

  return (
    <Resizable aria-label="Script Split View" className="h-full min-h-0 w-full">
      <ResizablePanel defaultSize={44} minSize={25} className="flex min-h-0 flex-col border-r border-[var(--ui-border)] bg-[var(--vsc-sidebar-bg)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--vsc-tab-strip-bg)] px-3 py-1.5">
          <div className="flex items-center gap-1.5">
            <Button
              aria-label="Previous Page"
              disabled={clampedPageIdx <= 0}
              onClick={() => setSelectedPageIdx((i) => Math.max(0, i - 1))}
            >
              <ChevronLeftIcon className="size-4" aria-hidden="true" />
            </Button>

            <Select
              items={pageItems}
              value={doc.pages.length > 0 ? String(clampedPageIdx) : null}
              onValueChange={(val) => {
                if (typeof val === "string") {
                  setSelectedPageIdx(Number.parseInt(val, 10))
                }
              }}
            >
              <SelectTrigger aria-label="Active Script Page" className="w-32">
                <SelectValue placeholder="No pages" />
              </SelectTrigger>
              <SelectContent>
                {pageItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              aria-label="Next Page"
              disabled={clampedPageIdx >= doc.pages.length - 1}
              onClick={() =>
                setSelectedPageIdx((i) =>
                  Math.min(doc.pages.length - 1, i + 1)
                )
              }
            >
              <ChevronRightIcon className="size-4" aria-hidden="true" />
            </Button>
          </div>

          <div className="flex items-center gap-1">
            <Button
              aria-label="Zoom Out"
              onClick={() => setZoom((z) => Math.max(40, z - 15))}
            >
              <ZoomOutIcon className="size-4" aria-hidden="true" />
            </Button>
            <Button
              aria-label="Reset Zoom"
              onClick={() => setZoom(100)}
            >
              {zoom}%
            </Button>
            <Button
              aria-label="Zoom In"
              onClick={() => setZoom((z) => Math.min(220, z + 15))}
            >
              <ZoomInIcon className="size-4" aria-hidden="true" />
            </Button>

            {activePage ? (
              <FileInput
                accept={["image/*"]}
                onValueChange={(files) => void handleAttachPageImage(files)}
              >
                <FileInputTrigger>
                  <ImageIcon className="mr-1.5 size-3.5" aria-hidden="true" />
                  Page Image
                </FileInputTrigger>
              </FileInput>
            ) : null}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-4">
          {activePage?.imageEmbed && !imgFailed ? (
            <div className="flex min-h-full items-start justify-center">
              <img
                src={resolveAssetUrl(activePage.imageEmbed)}
                alt={`${activePage.heading} (${activePage.imageEmbed})`}
                onError={() => setImgFailed(true)}
                style={{ width: `${zoom}%` }}
                className="max-w-none rounded border border-[var(--ui-border)] bg-white shadow-sm"
              />
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--ui-border)] bg-[var(--ui-background)] p-6 text-center">
              <ImageIcon className="size-8 text-[var(--ui-muted-foreground)]" aria-hidden="true" />
              <p className="text-sm font-medium">
                {activePage
                  ? activePage.imageEmbed
                    ? `Could not load ![[${activePage.imageEmbed}]]`
                    : `No image attached to ${activePage.heading}`
                  : "Add a page to begin"}
              </p>
              <p className="text-xs text-[var(--ui-muted-foreground)]">
                Use Page Image above to upload a scan into assets/ and embed it automatically.
              </p>
            </div>
          )}
        </div>
      </ResizablePanel>

      <ResizableHandle aria-label="Resize image and script panes" />

      <ResizablePanel defaultSize={56} minSize={30} className="flex min-h-0 flex-col bg-[var(--vsc-editor-bg)]">
        <div className="flex flex-wrap items-end gap-3 border-b border-[var(--ui-border)] bg-[var(--vsc-tab-strip-bg)] px-4 py-2">
          <Field className="w-28">
            <FieldLabel className="whitespace-nowrap text-xs">Chapter ID</FieldLabel>
            <Input
              value={doc.frontmatter.chapter ?? ""}
              onValueChange={(val) => updateFrontmatter("chapter", val)}
              placeholder="ch01"
            />
          </Field>
          <Field className="w-24">
            <FieldLabel className="whitespace-nowrap text-xs">Source Lang</FieldLabel>
            <Input
              value={doc.frontmatter.src ?? ""}
              onValueChange={(val) => updateFrontmatter("src", val)}
              placeholder="ja"
            />
          </Field>
          <Field className="w-24">
            <FieldLabel className="whitespace-nowrap text-xs">Target Lang</FieldLabel>
            <Input
              value={doc.frontmatter.tgt ?? ""}
              onValueChange={(val) => updateFrontmatter("tgt", val)}
              placeholder="vi"
            />
          </Field>
          <Field className="w-28">
            <FieldLabel className="whitespace-nowrap text-xs">Script Status</FieldLabel>
            <Select
              items={STATUS_ITEMS}
              value={doc.frontmatter.status ?? "draft"}
              onValueChange={(val) => {
                if (typeof val === "string") updateFrontmatter("status", val)
              }}
            >
              <SelectTrigger aria-label="Script Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <div className="ms-auto">
            <Button onClick={addPage}>
              <PlusIcon className="mr-1 size-3.5" aria-hidden="true" />
              Add Page
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
          {doc.pages.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--ui-border)] p-6 text-center text-sm text-[var(--ui-muted-foreground)]">
              This document has no comic script pages yet. Click <strong>Add Page</strong> to scaffold a chapter script.
            </div>
          ) : null}

          {doc.pages.map((page, pageIdx) => (
            <section
              key={`${page.heading}-${pageIdx}`}
              className={`rounded border ${
                pageIdx === clampedPageIdx
                  ? "border-[var(--ui-ring-border)]"
                  : "border-[var(--ui-border)]"
              } bg-[var(--vsc-sidebar-bg)]`}
            >
              <div className="flex items-center justify-between gap-2 border-b border-[var(--ui-border)] bg-[var(--vsc-tab-strip-bg)] px-3 py-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedPageIdx(pageIdx)}
                  className="text-left text-sm font-semibold hover:underline"
                >
                  {page.heading}
                  {page.imageEmbed ? (
                    <span className="ml-2 font-mono text-xs font-normal text-[var(--ui-muted-foreground)]">
                      ![[{page.imageEmbed}]]
                    </span>
                  ) : null}
                </button>
                <Button onClick={() => addBlock(pageIdx)}>
                  <PlusIcon className="mr-1 size-3.5" aria-hidden="true" />
                  Add Block to {page.heading}
                </Button>
              </div>

              <div className="space-y-3 p-3">
                {page.blocks.map((block) => {
                  const firstLine = block.tl.split("\n")[0] ?? ""
                  const matched = matchLinePrefix(firstLine, activeProfile)
                  const isFocused = activeBlockId === block.id

                  return (
                    <div
                      key={block.id}
                      onFocus={() => onFocusBlock(block.id)}
                      className={`rounded-md border p-3 transition-colors ${
                        isFocused
                          ? "border-[var(--ui-ring-border)] bg-[var(--ui-background)]"
                          : "border-[var(--ui-border)] bg-[var(--ui-background)]"
                      } ${block.skip ? "opacity-75" : ""}`}
                    >
                      <div className="mb-2.5 flex flex-wrap items-center gap-2">
                        <span className="rounded bg-[var(--ui-muted)] px-2 py-0.5 font-mono text-xs font-semibold">
                          {block.id}
                        </span>

                        <Select
                          items={REGION_TYPE_ITEMS}
                          value={block.type ?? "bubble"}
                          onValueChange={(val) => {
                            if (val === "bubble" || val === "free") {
                              updateBlock(pageIdx, block.id, (b) => ({
                                ...b,
                                type: val,
                              }))
                            }
                          }}
                        >
                          <SelectTrigger
                            aria-label={`Region type ${block.id}`}
                            className="w-24"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {REGION_TYPE_ITEMS.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <label className="inline-flex items-center gap-1.5 text-xs">
                          <Switch
                            aria-label={`Skip ${block.id}`}
                            checked={block.skip}
                            onCheckedChange={(checked) =>
                              updateBlock(pageIdx, block.id, (b) => ({
                                ...b,
                                skip: checked,
                              }))
                            }
                          >
                            <SwitchThumb />
                          </Switch>
                          <span>#skip</span>
                        </label>

                        {matched ? (
                          <span
                            className="inline-flex max-w-44 items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium text-neutral-950"
                            style={{
                              backgroundColor: matched.style.prefixColor,
                            }}
                            title={`${matched.prefix} ${matched.style.fontName} (${matched.style.fontSize}px)`}
                          >
                            <span className="shrink-0 font-mono font-bold">
                              {matched.prefix}
                            </span>
                            <span className="truncate">
                              {matched.style.fontName} ({matched.style.fontSize}px)
                            </span>
                          </span>
                        ) : null}

                        <div className="ms-auto flex shrink-0 items-center gap-1.5">
                          {prefixItems.length > 0 ? (
                            <Select
                              items={prefixItems}
                              value={matched?.prefix ?? null}
                              onValueChange={(val) => {
                                if (typeof val !== "string") return
                                updateBlock(pageIdx, block.id, (b) => {
                                  const lines = b.tl.split("\n")
                                  lines[0] = applyStylePrefix(
                                    lines[0] ?? "",
                                    val,
                                    activeProfile
                                  )
                                  return { ...b, tl: lines.join("\n") }
                                })
                              }}
                            >
                              <SelectTrigger
                                aria-label={`TypeR prefix ${block.id}`}
                                className="w-36"
                              >
                                <SelectValue placeholder="TypeR style…" />
                              </SelectTrigger>
                              <SelectContent>
                                {prefixItems.map((item) => (
                                  <SelectItem key={item.value} value={item.value}>
                                    {item.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : null}

                          <Button
                            aria-label={`Add note to ${block.id}`}
                            onClick={() =>
                              updateBlock(pageIdx, block.id, (b) => ({
                                ...b,
                                tl: b.tl
                                  ? `${b.tl}\n%% TN:  %%`
                                  : "%% TN:  %%",
                              }))
                            }
                          >
                            <MessageSquarePlusIcon
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          </Button>

                          <Button
                            aria-label={`Delete block ${block.id}`}
                            onClick={() => deleteBlock(pageIdx, block.id)}
                          >
                            <Trash2Icon
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          </Button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <Field>
                          <FieldLabel className="font-mono text-xs text-[var(--ui-muted-foreground)]">
                            SRC for {block.id}
                          </FieldLabel>
                          <Textarea
                            autoResize
                            value={block.src}
                            onValueChange={(val) =>
                              updateBlock(pageIdx, block.id, (b) => ({
                                ...b,
                                src: val,
                              }))
                            }
                            placeholder="> Source OCR text"
                            className="font-mono text-sm"
                          />
                        </Field>

                        <Field>
                          <FieldLabel className="font-mono text-xs text-[var(--ui-muted-foreground)]">
                            TL for {block.id}
                          </FieldLabel>
                          <Textarea
                            autoResize
                            value={block.tl}
                            onValueChange={(val) =>
                              updateBlock(pageIdx, block.id, (b) => ({
                                ...b,
                                tl: val,
                              }))
                            }
                            placeholder="[n]Translated dialogue"
                            className="text-sm"
                            style={
                              matched
                                ? {
                                    fontWeight: matched.style.syntheticBold
                                      ? 700
                                      : undefined,
                                    fontStyle: matched.style.syntheticItalic
                                      ? "italic"
                                      : undefined,
                                    textAlign: matched.style.alignment,
                                  }
                                : undefined
                            }
                          />
                        </Field>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      </ResizablePanel>
    </Resizable>
  )
}
