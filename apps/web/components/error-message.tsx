export function ErrorMessage({ error }: { error: unknown }) {
  return error ? <p className="error" role="alert">{error instanceof Error ? error.message : String(error)}</p> : null;
}
