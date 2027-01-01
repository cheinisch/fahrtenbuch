import { Component } from "react";

import { translate } from "../i18n/translate.js";

/**
 * Fängt Fehler beim Rendern ab: statt einer leeren Seite erscheint ein Hinweis. `resetKey`
 * (die Adresse) hebt den Fehler auf, sobald man auf eine andere Seite wechselt.
 */
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("Darstellungsfehler:", error, info?.componentStack);
  }

  componentDidUpdate(previous) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="mx-auto max-w-lg px-6 py-16 text-center text-fb-text">
        <h1 className="text-xl font-bold">{translate("errorBoundary.title")}</h1>
        <p className="mt-2 text-sm text-fb-muted">{translate("errorBoundary.text")}</p>
        <button type="button" onClick={() => window.location.reload()} className="mt-6 rounded-lg bg-fb-accent px-4 py-2.5 text-sm font-semibold text-fb-accent-text">
          {translate("errorBoundary.reload")}
        </button>
      </div>
    );
  }
}
