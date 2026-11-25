import React, { createContext, useContext, type ReactNode } from 'react';
import { colorsLight } from '@pc/tokens';

// Dark mode is intentionally removed for mobile users.
// The app is light-only. userInterfaceStyle in app.json is also set to "light".
export type AppTheme = 'light';
export type ColorPalette = typeof colorsLight;
type ThemeCtx = { theme: AppTheme; colors: ColorPalette };

// Module-level constant: a fresh object literal per render would change the
// context value identity and re-render every useTheme()/useThemeColors()
// consumer whenever the root re-renders.
const THEME_VALUE: ThemeCtx = { theme: 'light', colors: colorsLight };

const Ctx = createContext<ThemeCtx>(THEME_VALUE);

export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <Ctx.Provider value={THEME_VALUE}>
      {children}
    </Ctx.Provider>
  );
}

export function useTheme() {
  return useContext(Ctx);
}

/** Convenience alias — returns the active color palette. */
export function useThemeColors() {
  return useContext(Ctx).colors;
}
