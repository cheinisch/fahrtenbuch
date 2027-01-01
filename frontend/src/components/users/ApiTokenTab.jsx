import { useCallback, useEffect, useState } from "react";

import { createApiToken, getApiTokens, revokeApiToken } from "../../api/app.js";
import { useI18n } from "../../i18n/I18nProvider.jsx";
import { withBasePath } from "../../lib/basePath.js";

const fieldClass =
  "mt-2 block w-full rounded-lg border border-fb-border bg-fb-surface px-3 py-2.5 text-sm text-fb-text outline-none transition focus:border-fb-accent focus:ring-2 focus:ring-fb-accent-soft";
const cardClass = "rounded-xl border border-fb-border bg-fb-main p-[22px]";
const EMPTY = { name: "", scope: "read", expiresAt: "", allowedNetworks: "" };

/** Profil-Tab „API-Token“: Zugänge für den MCP-Dienst. */
export default function ApiTokenTab({ accessToken }) {
  const { t, locale } = useI18n();
  const [tokens, setTokens] = useState([]);
  const [form, setForm] = useState(EMPTY);
  const [created, setCreated] = useState(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const endpoint = new URL(withBasePath("/mcp"), window.location.origin).href;

  const formatDate = (value) =>
    value ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "–";

  const load = useCallback(async () => {
    try {
      setTokens((await getApiTokens(accessToken)).tokens);
    } catch (loadError) {
      setError(loadError.message);
    }
  }, [accessToken]);

  useEffect(() => { load(); }, [load]);

  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const token = await createApiToken(accessToken, {
        name: form.name,
        scope: form.scope,
        allowedNetworks: form.allowedNetworks,
        // Gültig bis zum Ende des gewählten Tages
        expiresAt: form.expiresAt ? new Date(`${form.expiresAt}T23:59:59`).toISOString() : null,
      });
      setCreated(token.secret);
      setCopied(false);
      setForm(EMPTY);
      await load();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(token) {
    if (!window.confirm(t("profile.apiTokens.revokeConfirm", { name: token.name }))) return;
    setError("");
    try {
      await revokeApiToken(accessToken, token.id);
      await load();
    } catch (revokeError) {
      setError(revokeError.message);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(created);
      setCopied(true);
    } catch {
      // Ohne HTTPS gibt es keine Zwischenablage – das Feld lässt sich von Hand kopieren
    }
  }

  return (
    <div className="space-y-5">
      <header className="space-y-1">
        <h2 className="text-xl font-semibold">{t("profile.apiTokens.title")}</h2>
        <p className="text-sm text-fb-muted">{t("profile.apiTokens.description")}</p>
        <p className="text-sm text-fb-muted">
          {t("profile.apiTokens.endpoint")} <code className="break-all">{endpoint}</code>
        </p>
        <p className="text-sm text-fb-muted">{t("profile.apiTokens.privacyHint")}</p>
      </header>

      {error && <div className="rounded-xl border border-fb-danger px-4 py-3 text-sm text-fb-danger">{error}</div>}

      {created && (
        <div className="space-y-3 rounded-xl border border-fb-accent bg-fb-accent-soft p-4">
          <p className="text-sm font-semibold">{t("profile.apiTokens.createdHint")}</p>
          <input readOnly value={created} onFocus={(event) => event.target.select()} className={`${fieldClass} font-mono`} aria-label={t("profile.apiTokens.token")} />
          <div className="flex gap-3">
            <button type="button" onClick={copy} className="rounded-lg bg-fb-accent px-4 py-2 text-sm font-semibold text-fb-accent-text">
              {copied ? t("profile.apiTokens.copied") : t("profile.apiTokens.copy")}
            </button>
            <button type="button" onClick={() => setCreated(null)} className="rounded-lg border border-fb-border px-4 py-2 text-sm">
              {t("profile.apiTokens.done")}
            </button>
          </div>
        </div>
      )}

      <form onSubmit={submit} className={`${cardClass} grid gap-4 sm:grid-cols-2`}>
        <label className="block text-sm font-medium">
          {t("profile.apiTokens.name")}
          <input required maxLength={80} value={form.name} onChange={set("name")} className={fieldClass} />
        </label>
        <label className="block text-sm font-medium">
          {t("profile.apiTokens.scope")}
          <select value={form.scope} onChange={set("scope")} className={fieldClass}>
            <option value="read">{t("profile.apiTokens.scopeRead")}</option>
            <option value="write">{t("profile.apiTokens.scopeWrite")}</option>
          </select>
          <span className="mt-1 block text-xs font-normal text-fb-muted">{t("profile.apiTokens.scopeHint")}</span>
        </label>
        <label className="block text-sm font-medium">
          {t("profile.apiTokens.expires")}
          <input type="date" value={form.expiresAt} onChange={set("expiresAt")} className={fieldClass} />
        </label>
        <label className="block text-sm font-medium">
          {t("profile.apiTokens.networks")}
          <input value={form.allowedNetworks} onChange={set("allowedNetworks")} placeholder="192.168.178.25, fd00::/8" className={fieldClass} />
          <span className="mt-1 block text-xs font-normal text-fb-muted">{t("profile.apiTokens.networksHint")}</span>
        </label>
        <div className="flex justify-end sm:col-span-2">
          <button type="submit" disabled={busy} className="rounded-lg bg-fb-accent px-4 py-2.5 text-sm font-semibold text-fb-accent-text disabled:opacity-60">
            {t("profile.apiTokens.create")}
          </button>
        </div>
      </form>

      <div className={cardClass}>
        {tokens.length === 0 ? (
          <p className="text-sm text-fb-muted">{t("profile.apiTokens.empty")}</p>
        ) : (
          <ul className="divide-y divide-fb-border">
            {tokens.map((token) => (
              <li key={token.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 space-y-1 text-sm">
                  <div className="font-semibold">
                    {token.name} · {t(token.scope === "write" ? "profile.apiTokens.scopeWrite" : "profile.apiTokens.scopeRead")}
                    {token.expired && <span className="ml-2 text-fb-danger">{t("profile.apiTokens.expired")}</span>}
                  </div>
                  <code className="block break-all text-fb-muted">{token.token}</code>
                  <div className="text-xs text-fb-muted">
                    {t("profile.apiTokens.meta", { created: formatDate(token.createdAt), used: formatDate(token.lastUsedAt), expires: formatDate(token.expiresAt) })}
                    {token.lastUsedIp ? ` · ${token.lastUsedIp}` : ""}
                  </div>
                  {token.allowedNetworks.length > 0 && (
                    <div className="break-all text-xs text-fb-muted">{t("profile.apiTokens.networks")}: {token.allowedNetworks.join(", ")}</div>
                  )}
                </div>
                <button type="button" onClick={() => revoke(token)} className="rounded-lg border border-fb-danger px-3 py-1.5 text-sm text-fb-danger">
                  {t("profile.apiTokens.revoke")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
