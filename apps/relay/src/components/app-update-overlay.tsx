import * as Linking from 'expo-linking';
import {
  ArrowRight,
  Download,
  ExternalLink,
  X,
} from 'lucide-react-native';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { BlurredOverlay } from '@/components/blurred-overlay';
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { withAppLockSuppressed } from '@/lib/app-lock';
import {
  checkForAppUpdate,
  downloadAndInstallUpdate,
  getCurrentAppVersion,
  getSkippedUpdateTag,
  shouldRunAutoUpdateCheck,
  skipUpdateTag,
  type AvailableAppUpdate,
  type UpdateCheckResult,
} from '@/lib/app-updater';
import { formatBytes } from '@/lib/format';
import { hapticError, hapticSelection, hapticSuccess } from '@/lib/haptics';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

type AppUpdateContextValue = {
  currentVersion: string;
  checking: boolean;
  lastResult: UpdateCheckResult | null;
  checkNow: (opts?: { openOverlay?: boolean }) => Promise<UpdateCheckResult>;
  openUpdate: (update: AvailableAppUpdate) => void;
};

const AppUpdateContext = createContext<AppUpdateContextValue | null>(null);

export function AppUpdateProvider({ children }: { children: ReactNode }) {
  const { hydrated, user, prefs } = useRelay();
  const { palette } = useRelayTheme();
  const currentVersion = getCurrentAppVersion();

  const [checking, setChecking] = useState(false);
  const [lastResult, setLastResult] = useState<UpdateCheckResult | null>(null);
  const [activeUpdate, setActiveUpdate] = useState<AvailableAppUpdate | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installStatus, setInstallStatus] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);

  const checkNow = useCallback(
    async (opts: { openOverlay?: boolean } = {}): Promise<UpdateCheckResult> => {
      setChecking(true);
      const res = await checkForAppUpdate();
      setChecking(false);
      setLastResult(res);
      if (res.status === 'update-available' && opts.openOverlay !== false) {
        setInstallError(null);
        setFallbackUrl(null);
        setInstallStatus(null);
        setActiveUpdate(res);
        hapticSuccess();
      }
      return res;
    },
    []
  );

  const openUpdate = useCallback((update: AvailableAppUpdate) => {
    setInstallError(null);
    setFallbackUrl(null);
    setInstallStatus(null);
    setActiveUpdate(update);
  }, []);

  // Silent periodic update scan once hydrated and signed in (respects user toggle & skipped tag).
  const autoCheckedRef = useRef(false);
  useEffect(() => {
    if (!hydrated || !user || autoCheckedRef.current) return;
    if (prefs.autoCheckUpdates === false) return;
    autoCheckedRef.current = true;

    void (async () => {
      const due = await shouldRunAutoUpdateCheck();
      if (!due) return;
      const res = await checkNow({ openOverlay: false });
      if (res.status !== 'update-available') return;
      const skipped = await getSkippedUpdateTag();
      if (skipped === res.tagName) return;
      setInstallError(null);
      setFallbackUrl(null);
      setInstallStatus(null);
      setActiveUpdate(res);
    })();
  }, [checkNow, hydrated, prefs.autoCheckUpdates, user]);

  const handleClose = () => {
    if (installing) return;
    setActiveUpdate(null);
    setInstallError(null);
    setFallbackUrl(null);
    setInstallStatus(null);
  };

  const handleSkip = async () => {
    if (!activeUpdate || installing) return;
    hapticSelection();
    await skipUpdateTag(activeUpdate.tagName);
    handleClose();
  };

  const handleConfirmUpdate = async () => {
    if (!activeUpdate || installing) return;
    hapticSelection();
    setInstalling(true);
    setInstallError(null);
    setFallbackUrl(null);
    setInstallStatus(Platform.OS === 'android' && activeUpdate.apkAsset ? 'Downloading update…' : 'Opening release…');

    const res = await downloadAndInstallUpdate(activeUpdate, setInstallStatus);
    setInstalling(false);
    setInstallStatus(null);

    if (!res.ok) {
      hapticError();
      setInstallError(res.message);
      setFallbackUrl(res.fallbackUrl);
      return;
    }

    hapticSuccess();
    handleClose();
  };

  const ctxValue = useMemo<AppUpdateContextValue>(
    () => ({
      currentVersion,
      checking,
      lastResult,
      checkNow,
      openUpdate,
    }),
    [checkNow, checking, currentVersion, lastResult, openUpdate]
  );

  const publishedDate = activeUpdate?.publishedAt
    ? new Date(activeUpdate.publishedAt).toLocaleDateString([], {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : null;

  return (
    <AppUpdateContext.Provider value={ctxValue}>
      {children}

      <BlurredOverlay
        visible={Boolean(activeUpdate)}
        onClose={handleClose}
        maxWidth={392}>
        {activeUpdate ? (
          <GlassSurface variant="deep" borderRadius={28} contentStyle={styles.sheet}>
            <View style={styles.headerRow}>
              <View style={styles.titleRow}>
                <View style={[styles.iconBadge, { backgroundColor: palette.accentSoft }]}>
                  <Download size={18} color={palette.accentText} strokeWidth={2.4} />
                </View>
                <Text style={[styles.title, { color: palette.text }]}>Update available</Text>
              </View>
              <Pressable
                disabled={installing}
                onPress={handleClose}
                hitSlop={10}
                accessibilityLabel="Close update prompt">
                <X size={19} color={palette.textSecondary} />
              </Pressable>
            </View>

            <View
              style={[
                styles.versionPill,
                { backgroundColor: palette.backgroundElement, borderColor: palette.borderStrong },
              ]}>
              <Text style={[styles.verText, { color: palette.textSecondary, fontFamily: Fonts.mono }]}>
                v{activeUpdate.currentVersion}
              </Text>
              <ArrowRight size={14} color={palette.accentText} strokeWidth={2.5} />
              <Text style={[styles.verText, { color: palette.accentText, fontFamily: Fonts.mono }]}>
                {activeUpdate.tagName}
              </Text>
            </View>

            <Text style={[styles.meta, { color: palette.textMuted }]}>
              {[
                activeUpdate.apkAsset?.sizeBytes
                  ? formatBytes(activeUpdate.apkAsset.sizeBytes)
                  : null,
                publishedDate ? `Released ${publishedDate}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || 'New version ready to install'}
            </Text>

            {activeUpdate.releaseNotes ? (
              <ScrollView
                style={[
                  styles.notesBox,
                  {
                    backgroundColor: palette.backgroundElement,
                    borderColor: palette.border,
                  },
                ]}
                contentContainerStyle={{ padding: 12 }}>
                <Text style={[styles.notesText, { color: palette.textSecondary }]}>
                  {activeUpdate.releaseNotes}
                </Text>
              </ScrollView>
            ) : null}

            {installStatus ? (
              <View style={styles.statusRow}>
                <ActivityIndicator size="small" color={Brand.lime} />
                <Text style={[styles.statusText, { color: palette.textSecondary }]}>
                  {installStatus}
                </Text>
              </View>
            ) : null}

            {installError ? (
              <View style={[styles.errBox, { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder }]}>
                <Text style={[styles.errText, { color: palette.danger }]}>{installError}</Text>
                {fallbackUrl ? (
                  <Pressable
                    onPress={() => void withAppLockSuppressed(() => Linking.openURL(fallbackUrl).catch(() => {}))}
                    style={styles.fallbackRow}>
                    <ExternalLink size={14} color={palette.accentText} />
                    <Text style={[styles.fallbackText, { color: palette.accentText }]}>
                      Open download link
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            <Pressable
              disabled={installing}
              onPress={() => void handleConfirmUpdate()}
              style={[
                styles.primaryBtn,
                { backgroundColor: Brand.lime, opacity: installing ? 0.7 : 1 },
              ]}>
              {installing ? (
                <ActivityIndicator size="small" color={Brand.limeInk} />
              ) : (
                <>
                  {Platform.OS === 'android' && activeUpdate.apkAsset ? (
                    <Download size={16} color={Brand.limeInk} strokeWidth={2.5} />
                  ) : (
                    <ExternalLink size={16} color={Brand.limeInk} strokeWidth={2.5} />
                  )}
                  <Text style={[styles.primaryText, { color: Brand.limeInk }]}>
                    {Platform.OS === 'android' && activeUpdate.apkAsset
                      ? 'Download & install'
                      : 'View release'}
                  </Text>
                </>
              )}
            </Pressable>

            <View style={styles.secondaryRow}>
              <Pressable
                disabled={installing}
                onPress={handleClose}
                style={[styles.secondaryBtn, { backgroundColor: palette.backgroundElement }]}>
                <Text style={[styles.secondaryText, { color: palette.text }]}>Later</Text>
              </Pressable>
              <Pressable
                disabled={installing}
                onPress={() => void handleSkip()}
                style={[styles.secondaryBtn, { backgroundColor: palette.backgroundElement }]}>
                <Text style={[styles.secondaryText, { color: palette.textSecondary }]}>
                  Skip version
                </Text>
              </Pressable>
            </View>
          </GlassSurface>
        ) : null}
      </BlurredOverlay>
    </AppUpdateContext.Provider>
  );
}

export function useAppUpdate(): AppUpdateContextValue {
  const ctx = useContext(AppUpdateContext);
  if (!ctx) {
    throw new Error('useAppUpdate must be used inside <AppUpdateProvider>.');
  }
  return ctx;
}

const styles = StyleSheet.create({
  sheet: {
    padding: 20,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: -0.4,
  },
  versionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  verText: {
    fontSize: 14,
    fontWeight: '800',
  },
  meta: {
    fontSize: 12,
    textAlign: 'center',
  },
  notesBox: {
    maxHeight: 160,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  notesText: {
    fontSize: 12,
    lineHeight: 18,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  statusText: {
    fontSize: 13,
    fontWeight: '600',
  },
  errBox: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 8,
  },
  errText: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  fallbackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fallbackText: {
    fontSize: 12,
    fontWeight: '800',
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: Radii.pill,
    paddingVertical: 14,
    marginTop: 2,
  },
  primaryText: {
    fontSize: 14,
    fontWeight: '800',
  },
  secondaryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radii.pill,
    paddingVertical: 11,
  },
  secondaryText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
