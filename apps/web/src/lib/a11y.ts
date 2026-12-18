/**
 * Accessibility helpers for WCAG 2.2 SC 2.5.3 Label in Name.
 *
 * Voice-control software (Dragon, Voice Access) matches the *visible* label a
 * user reads on screen. An `aria-label` that replaces that text with a different
 * phrase breaks activation and is flagged by axe-core as
 * `label-content-name-mismatch` (WCAG failure F96).
 *
 * `formatLabelInName` keeps the visible string at the start of the accessible
 * name and appends supplemental context after a comma, per Technique G208.
 */
export function formatLabelInName(visibleLabel: string, context?: string): string {
  const label = visibleLabel.trim()
  const hint = context?.trim()
  if (!hint) return label
  if (!label) return hint
  // Punctuation-heavy labels such as `[[Link]]` or `%% Note %%` need an
  // explicit pause so screen readers and speech engines do not run the
  // delimiters into the following words.
  return `${label}, ${hint}`
}

export interface LabeledSelectOption {
  value: string
  label: string
}

export function resolveSelectOptionLabel(
  items: ReadonlyArray<LabeledSelectOption>,
  value: string | null | undefined
): string {
  if (value == null) return ""
  const match = items.find((item) => item.value === value)
  return match ? match.label : value
}

export function formatSelectTriggerName(
  visibleText: string,
  contextLabel: string,
  fallbackPlaceholder?: string
): string {
  const resolvedVisible =
    visibleText.trim() || fallbackPlaceholder?.trim() || ""
  const hint = contextLabel.trim()
  if (
    resolvedVisible &&
    hint &&
    resolvedVisible.toLowerCase() === hint.toLowerCase()
  ) {
    return resolvedVisible
  }
  return formatLabelInName(resolvedVisible, hint)
}

export function normalizeBcp47Lang(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const tag = raw.trim()
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(tag)) return undefined
  try {
    return Intl.getCanonicalLocales(tag)[0]
  } catch {
    return undefined
  }
}
