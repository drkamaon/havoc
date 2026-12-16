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
