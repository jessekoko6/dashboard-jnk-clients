/** Diagnostics never require any browser/session/provider authentication value. */
export function redactDiagnosticHeaders(headers: unknown): Record<string, unknown> | undefined {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return undefined;
  return Object.fromEntries(Object.entries(headers as Record<string, unknown>).map(([name, value]) => [
    name,
    /authorization|cookie|secret|token|api[-_]?key|(?:^|[-_])key(?:$|[-_])/i.test(name)
      ? "[REDACTED]" : value,
  ]));
}
