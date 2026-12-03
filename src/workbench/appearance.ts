import { useEffect, useRef, useState } from 'react';
import type { YixuDesktop } from './desktop-window.ts';
import presets from './appearance-presets.json';

export const themePresets = presets;
export type ThemeId = keyof typeof themePresets;
export type Appearance = { theme: ThemeId; illustrations: boolean };
type AppearanceStatus = 'loading' | 'ready' | 'saving' | 'load-error' | 'save-error';
type AppearanceState = { value: Appearance; status: AppearanceStatus };

const defaultAppearance: Appearance = { theme: 'coast', illustrations: true };
const browserAppearanceKey = 'yixu.appearance';

export function themeColors(theme: ThemeId) {
  const preset = themePresets[theme];
  return {
    '--theme-title': preset.title,
    '--theme-sidebar': preset.sidebar,
    '--theme-text': preset.text,
    '--theme-muted': preset.muted,
    '--theme-accent': preset.accent,
    '--theme-selection': preset.selection,
    '--theme-line': preset.line,
    '--theme-button': preset.button,
    '--theme-button-text': preset.buttonText,
    '--theme-reader': preset.reader,
    '--theme-paper': preset.paper,
    '--theme-companion': preset.companion,
    '--theme-surface': preset.surface,
    '--theme-field': preset.field,
    '--theme-partner-bubble': preset.partnerBubble,
    '--theme-reader-bubble': preset.readerBubble,
    '--theme-control-line': preset.controlLine,
    '--theme-warning': preset.warning,
    '--theme-warning-surface': preset.warningSurface,
    '--theme-danger': preset.danger,
    '--theme-danger-surface': preset.dangerSurface,
  };
}

export function applyWorkbenchTheme(theme: ThemeId) {
  // The emoji popup is mounted under body so it can escape clipped panes.
  const root = document.documentElement;
  for (const [property, value] of Object.entries(themeColors(theme))) {
    root.style.setProperty(property, value);
  }
  root.dataset.workbenchTheme = theme;
}

export function normalizeAppearance(saved: unknown): Appearance {
  if (!saved || typeof saved !== 'object') return defaultAppearance;
  const { theme, illustrations } = saved as Partial<Record<keyof Appearance, unknown>>;
  return {
    theme: typeof theme === 'string' && Object.hasOwn(themePresets, theme) ? theme as ThemeId : defaultAppearance.theme,
    illustrations: typeof illustrations === 'boolean' ? illustrations : defaultAppearance.illustrations,
  };
}

function readBrowserAppearance(): AppearanceState {
  try {
    const text = window.localStorage.getItem(browserAppearanceKey);
    let saved: unknown;
    if (text) {
      try { saved = JSON.parse(text); } catch { /* Invalid stored data falls back to the default. */ }
    }
    return { value: normalizeAppearance(saved), status: 'ready' };
  } catch {
    return { value: defaultAppearance, status: 'load-error' };
  }
}

export function useAppearance(desktop: YixuDesktop | undefined, initial?: Appearance) {
  const native = desktop?.getAppearance && desktop.setAppearance ? desktop : undefined;
  const [state, setState] = useState<AppearanceState>(() => native
    ? { value: initial ?? defaultAppearance, status: initial ? 'ready' : 'loading' }
    : readBrowserAppearance());
  const [loadAttempt, setLoadAttempt] = useState(0);
  const latestWrite = useRef(0);

  useEffect(() => {
    if (!native || (initial && !loadAttempt)) return;
    let cancelled = false;
    async function load() {
      try {
        const saved = await native!.getAppearance!();
        if (!cancelled) setState({ value: normalizeAppearance(saved), status: 'ready' });
      } catch {
        if (!cancelled) setState({ value: defaultAppearance, status: 'load-error' });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [native, initial, loadAttempt]);

  async function save(value: Appearance) {
    const write = ++latestWrite.current;
    setState({ value, status: 'saving' });
    try {
      // The desktop main process writes synchronously. Dispatch every change
      // immediately, but only let the latest response update this panel.
      if (native) await native.setAppearance!(value);
      else window.localStorage.setItem(browserAppearanceKey, JSON.stringify(value));
      if (write === latestWrite.current) setState({ value, status: 'ready' });
    } catch {
      if (write === latestWrite.current) setState({ value, status: 'save-error' });
    }
  }

  function retry() {
    if (state.status === 'save-error') void save(state.value);
    else if (state.status === 'load-error') {
      if (native) {
        setState({ value: state.value, status: 'loading' });
        setLoadAttempt(attempt => attempt + 1);
      } else setState(readBrowserAppearance());
    }
  }

  return { ...state, save, retry };
}
