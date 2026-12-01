/**
 * Default converter dialect for a rule's query language when the rule does not
 * name one (`query.dialect`). Languages without an entry are not convertible yet.
 */
export const DEFAULT_CONVERTER_DIALECTS: Readonly<Record<string, string>> = {
  xql: 'cortex-xsiam:xql',
  spl: 'splunk:spl',
  kql: 'microsoft-sentinel:kql',
};

/** Languages the converter can parse (used for query syntax validation of rules). */
export function converterDialectFor(language: string, dialect: string | null): string | null {
  const fallback = DEFAULT_CONVERTER_DIALECTS[language];
  if (!fallback) return null; // e.g. Sigma (sigma:sigma) is not a converter source language yet
  return dialect ?? fallback;
}
