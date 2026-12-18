import * as shared from "@havoc/shared"

export const documentEngine = {
  applyStylePrefix: (
    ...args: Parameters<typeof shared.applyStylePrefix>
  ) => shared.applyStylePrefix(...args),
  collectBodyEditLineDeltas: (
    ...args: Parameters<typeof shared.collectBodyEditLineDeltas>
  ) => shared.collectBodyEditLineDeltas(...args),
  exportToTyperScript: (
    ...args: Parameters<typeof shared.exportToTyperScript>
  ) => shared.exportToTyperScript(...args),
  extractComicScriptOutline: (
    ...args: Parameters<typeof shared.extractComicScriptOutline>
  ) => shared.extractComicScriptOutline(...args),
  getBlockLine: (...args: Parameters<typeof shared.getBlockLine>) =>
    shared.getBlockLine(...args),
  getBlockSpan: (...args: Parameters<typeof shared.getBlockSpan>) =>
    shared.getBlockSpan(...args),
  getBodyLineCount: (...args: Parameters<typeof shared.getBodyLineCount>) =>
    shared.getBodyLineCount(...args),
  isComicScript: (...args: Parameters<typeof shared.isComicScript>) =>
    shared.isComicScript(...args),
  materializeComicScriptOffsets: (
    ...args: Parameters<typeof shared.materializeComicScriptOffsets>
  ) => shared.materializeComicScriptOffsets(...args),
  parseComicScript: (...args: Parameters<typeof shared.parseComicScript>) =>
    shared.parseComicScript(...args),
  patchComicScriptBlock: (
    ...args: Parameters<typeof shared.patchComicScriptBlock>
  ) => shared.patchComicScriptBlock(...args),
  reparseComicScriptIncremental: (
    ...args: Parameters<typeof shared.reparseComicScriptIncremental>
  ) => shared.reparseComicScriptIncremental(...args),
  serializeComicScript: (
    ...args: Parameters<typeof shared.serializeComicScript>
  ) => shared.serializeComicScript(...args),
  shiftValidationIssuesIncremental: (
    ...args: Parameters<typeof shared.shiftValidationIssuesIncremental>
  ) => shared.shiftValidationIssuesIncremental(...args),
  validateComicScript: (
    ...args: Parameters<typeof shared.validateComicScript>
  ) => shared.validateComicScript(...args),
}

export type DocumentEngine = typeof documentEngine
