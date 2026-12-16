import { createContext, useContext } from 'hono/jsx';
import type { ThemePack } from './index.js';

/** Carries the active theme pack to every page component (`htmlResponse` provides it). */
export const ThemeContext = createContext<ThemePack | null>(null);

export function useTheme(): ThemePack {
  const pack = useContext(ThemeContext);
  if (!pack) throw new Error('no theme pack in context: render pages through htmlResponse');
  return pack;
}
