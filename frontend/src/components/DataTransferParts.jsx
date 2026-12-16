// Gemeinsame Bausteine für Nutzer-Backup und System-Export
export function StatusMessages({ message, error }) {
  return (
    <>
      {message && (
        <div className="rounded-xl border border-fb-accent bg-fb-accent-soft px-4 py-3 text-sm text-fb-accent">
          {message}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-fb-danger px-4 py-3 text-sm text-fb-danger">
          {error}
        </div>
      )}
    </>
  );
}

export function SelectedFileInfo({ file, locale }) {
  if (!file) {
    return null;
  }

  return (
    <div className="mt-3 text-xs text-fb-muted">
      {file.name}
      {" · "}
      {(file.size / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 2 })}{" "}
      MB
    </div>
  );
}
