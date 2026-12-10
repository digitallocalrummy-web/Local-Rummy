import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { playSfx, preloadSounds, type Sfx } from './sound';
import { cardBackThemes, tableThemes, type CardBackTheme, type TableTheme } from '../theme';

export interface Settings {
  sound: number;
  /** Soft background music at the table. */
  music: boolean;
  haptics: boolean;
  animations: boolean;
  tableTheme: string;
  cardBack: string;
}

interface SettingsContextValue extends Settings {
  update: (patch: Partial<Settings>) => void;
  table: TableTheme;
  back: CardBackTheme;
  /** Tap feedback: a click sound plus a light buzz (respects the Sound slider and haptics switch). */
  tap: (style?: 'light' | 'medium' | 'success') => void;
  /** Play a game sound at the Sound slider's volume. */
  sfx: (kind: Sfx) => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>({
    sound: 80,
    music: true,
    haptics: true,
    animations: true,
    tableTheme: 'emerald',
    cardBack: 'gold',
  });

  const [loaded, setLoaded] = useState(false);
  // remember the player's choices on this phone
  useEffect(() => {
    readSaved().then((saved) => { if (saved) setSettings((s) => ({ ...s, ...saved })); }).finally(() => setLoaded(true));
  }, []);
  useEffect(() => { if (loaded) writeSaved(settings); }, [settings, loaded]);

  const update = useCallback((patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch })), []);

  const sfx = useCallback((kind: Sfx) => playSfx(kind, settings.sound), [settings.sound]);

  useEffect(() => { preloadSounds(); }, []);

  const tap = useCallback(
    (style: 'light' | 'medium' | 'success' = 'light') => {
      playSfx(style === 'success' ? 'chip' : 'click', settings.sound);
      if (!settings.haptics) return;
      if (style === 'success') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } else {
        Haptics.impactAsync(style === 'medium' ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
    },
    [settings.haptics, settings.sound],
  );

  const value = useMemo<SettingsContextValue>(
    () => ({
      ...settings,
      update,
      tap,
      sfx,
      table: tableThemes.find((t) => t.id === settings.tableTheme) ?? tableThemes[0],
      back: cardBackThemes.find((b) => b.id === settings.cardBack) ?? cardBackThemes[0],
    }),
    [settings, update, tap, sfx],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

const SETTINGS_KEY = 'lr_settings';

async function readSaved(): Promise<Partial<Settings> | null> {
  try {
    const raw = Platform.OS === 'web' ? localStorage.getItem(SETTINGS_KEY) : await SecureStore.getItemAsync(SETTINGS_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

function writeSaved(s: Settings) {
  try {
    const raw = JSON.stringify(s);
    if (Platform.OS === 'web') localStorage.setItem(SETTINGS_KEY, raw);
    else SecureStore.setItemAsync(SETTINGS_KEY, raw).catch(() => {});
  } catch { /* ignore */ }
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used inside SettingsProvider');
  return ctx;
}
