import * as shared from "@havoc/shared"

export const documentEngine = {
  applyStylePrefix: (
    ...args: Parameters<typeof shared.applyStylePrefix>
  ) => shared.applyStylePrefix(...args),
  exportToTyperScript: (
    ...args: Parameters<typeof shared.exportToTyperScript>
  ) => shared.exportToTyperScript(...args),
  extractComicScriptOutline: (
    ...args: Parameters<typeof shared.extractComicScriptOutline>
  ) => shared.extractComicScriptOutline(...args),
  isComicScript: (...args: Parameters<typeof shared.isComicScript>) =>
    shared.isComicScript(...args),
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
  validateComicScript: (
    ...args: Parameters<typeof shared.validateComicScript>
  ) => shared.validateComicScript(...args),
}

export type DocumentEngine = typeof documentEngine
