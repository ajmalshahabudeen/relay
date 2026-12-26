import * as Clipboard from 'expo-clipboard';
import { Check, Copy, RefreshCw, X, Zap } from 'lucide-react-native';
import type { ComponentRef, RefObject } from 'react';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { BlurredOverlay } from '@/components/blurred-overlay';
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Fonts, Radii } from '@/constants/theme';
import { formatShortTime } from '@/lib/format';
import { useRelay, useRelayDiagnostics } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';
import type { WsConnectionStatus } from '@/types/relay';

function getSignalProfile(status: WsConnectionStatus, pingMs: number | null, isDark: boolean) {
  const goodColor = isDark ? Brand.lime : Brand.limeTextLight;
  if (status === 'offline') {
    return { bars: 0, label: 'Offline', color: '#FB7185' };
  }
  if (status === 'connecting' || status === 'reconnecting') {
    return {
      bars: 1,
      label: status === 'reconnecting' ? 'Reconnecting' : 'Connecting',
      color: '#FBBF24',
    };
  }
  if (pingMs === null) return { bars: 3, label: 'Connected', color: goodColor };
  if (pingMs < 80) return { bars: 4, label: 'Excellent', color: goodColor };
  if (pingMs < 180) return { bars: 3, label: 'Good', color: goodColor };
  if (pingMs < 350) return { bars: 2, label: 'Fair', color: '#FBBF24' };
  return { bars: 1, label: 'Weak', color: '#FB7185' };
}

export function SignalBars({ bars, color }: { bars: number; color: string }) {
  const { isDark } = useRelayTheme();
  const inactive = isDark ? 'rgba(255,255,255,0.18)' : 'rgba(14,15,19,0.16)';
  return (
    <View style={styles.barsRow}>
      {[5, 8, 11, 14].map((h, i) => (
        <View
          key={h}
          style={[
            styles.bar,
            { height: h, backgroundColor: i < bars ? color : inactive },
          ]}
        />
      ))}
    </View>
  );
}

function SignalDiagnosticsCard({
  onClose,
  blurTarget,
}: {
  onClose: () => void;
  blurTarget?: RefObject<ComponentRef<typeof View> | null> | null;
}) {
  const { serverUrl, pingWsNow, reconnectWs } = useRelay();
  const ws = useRelayDiagnostics();
  const { palette, isDark } = useRelayTheme();
  const [copied, setCopied] = useState(false);

  const profile = getSignalProfile(ws.status, ws.pingMs, isDark);
  const maxSample = Math.max(40, ...ws.samples);

  const handleCopy = async () => {
    const target = ws.wsUrl || serverUrl;
    if (!target) return;
    await Clipboard.setStringAsync(target);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <GlassSurface
      variant="deep"
      borderRadius={28}
      blurTarget={blurTarget}
      contentStyle={styles.sheet}>
      <View style={styles.sheetHeader}>
        <View style={styles.titleRow}>
          <View style={[styles.dot, { backgroundColor: profile.color }]} />
          <View>
            <Text style={[styles.sheetTitle, { color: palette.text }]}>Connection</Text>
            <Text style={[styles.sheetSub, { color: palette.textSecondary }]}>
              {profile.label}
              {ws.pingMs !== null ? ` · ${ws.pingMs} ms` : ''}
            </Text>
          </View>
        </View>
        <Pressable
          onPress={onClose}
          hitSlop={10}
          style={[styles.closeBtn, { backgroundColor: palette.backgroundElement }]}>
          <X size={16} color={palette.text} />
        </Pressable>
      </View>

      {ws.error ? (
        <View
          style={[
            styles.errBox,
            { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder },
          ]}>
          <Text style={[styles.errText, { color: palette.danger }]}>{ws.error}</Text>
        </View>
      ) : null}

      <View style={[styles.metricCard, { backgroundColor: palette.backgroundElement }]}>
        <View style={styles.metricsRow}>
          {[
            { label: 'PING', value: ws.pingMs !== null ? `${ws.pingMs} ms` : '—' },
            { label: 'AVG', value: ws.avgPingMs !== null ? `${ws.avgPingMs} ms` : '—' },
            { label: 'JITTER', value: ws.jitterMs !== null ? `${ws.jitterMs} ms` : '—' },
          ].map((m) => (
            <View key={m.label} style={styles.metricCol}>
              <Text style={[styles.metricLabel, { color: palette.textMuted }]}>{m.label}</Text>
              <Text style={[styles.metricValue, { color: palette.text, fontFamily: Fonts.mono }]}>
                {m.value}
              </Text>
            </View>
          ))}
        </View>
        <View style={styles.sparkRow}>
          {Array.from({ length: 12 }).map((_, idx) => {
            const offset = idx - (12 - ws.samples.length);
            const val = offset >= 0 ? ws.samples[offset] : undefined;
            const pct = val !== undefined ? Math.max(20, (val / maxSample) * 100) : 14;
            return (
              <View
                key={idx}
                style={[
                  styles.sparkBar,
                  {
                    height: `${pct}%`,
                    backgroundColor:
                      val === undefined
                        ? isDark
                          ? 'rgba(255,255,255,0.12)'
                          : 'rgba(14,15,19,0.10)'
                        : val < 180
                          ? profile.color
                          : val < 350
                            ? '#FBBF24'
                            : '#FB7185',
                  },
                ]}
              />
            );
          })}
        </View>
      </View>

      <View style={styles.kvList}>
        <View style={styles.kvRow}>
          <Text style={[styles.kvKey, { color: palette.textSecondary }]}>Server address</Text>
          <Pressable onPress={() => void handleCopy()} style={styles.copyBtn}>
            <Text
              numberOfLines={1}
              style={[
                styles.kvVal,
                { color: palette.text, fontFamily: Fonts.mono, maxWidth: 190 },
              ]}>
              {ws.wsUrl || serverUrl || '—'}
            </Text>
            {copied ? (
              <Check size={13} color={palette.accentText} />
            ) : (
              <Copy size={13} color={palette.textSecondary} />
            )}
          </Pressable>
        </View>
        <View style={styles.kvRow}>
          <Text style={[styles.kvKey, { color: palette.textSecondary }]}>Message store</Text>
          <Text
            style={[
              styles.kvVal,
              {
                color: ws.services?.postgres.ok ? palette.accentText : palette.danger,
                fontFamily: Fonts.mono,
              },
            ]}>
            {ws.services
              ? ws.services.postgres.ok
                ? `${ws.services.postgres.latencyMs} ms`
                : 'Offline'
              : '—'}
          </Text>
        </View>
        <View style={styles.kvRow}>
          <Text style={[styles.kvKey, { color: palette.textSecondary }]}>Live sync</Text>
          <Text
            style={[
              styles.kvVal,
              {
                color: ws.services?.redis.ok ? palette.accentText : palette.danger,
                fontFamily: Fonts.mono,
              },
            ]}>
            {ws.services
              ? ws.services.redis.ok
                ? `${ws.services.redis.latencyMs} ms`
                : 'Offline'
              : '—'}
          </Text>
        </View>
        <View style={styles.kvRow}>
          <Text style={[styles.kvKey, { color: palette.textSecondary }]}>People online</Text>
          <Text style={[styles.kvVal, { color: palette.text, fontFamily: Fonts.mono }]}>
            {ws.activeConnections}
            {ws.reconnectCount > 0 ? ` · ${ws.reconnectCount} reconnects` : ''}
          </Text>
        </View>
        <View style={styles.kvRow}>
          <Text style={[styles.kvKey, { color: palette.textSecondary }]}>Last reply</Text>
          <Text style={[styles.kvVal, { color: palette.text, fontFamily: Fonts.mono }]}>
            {ws.lastPongAt ? formatShortTime(ws.lastPongAt) : '—'}
          </Text>
        </View>
      </View>

      <View style={styles.actions}>
        <Pressable
          onPress={pingWsNow}
          style={({ pressed }) => [
            styles.actionBtn,
            { backgroundColor: palette.primary, opacity: pressed ? 0.85 : 1 },
          ]}>
          <Zap size={15} color={palette.primaryForeground} strokeWidth={2.5} />
          <Text style={[styles.actionBtnText, { color: palette.primaryForeground }]}>
            Check speed
          </Text>
        </Pressable>
        <Pressable
          onPress={reconnectWs}
          style={({ pressed }) => [
            styles.actionBtn,
            {
              backgroundColor: palette.backgroundElement,
              borderColor: palette.borderStrong,
              borderWidth: StyleSheet.hairlineWidth,
              opacity: pressed ? 0.8 : 1,
            },
          ]}>
          <RefreshCw size={15} color={palette.text} strokeWidth={2.3} />
          <Text style={[styles.actionBtnText, { color: palette.text }]}>Reconnect</Text>
        </Pressable>
      </View>
    </GlassSurface>
  );
}

/** Screen-root in-window overlay so Android 12+ BlurView blurs real live screen content. */
export function SignalDiagnosticsOverlay({
  visible,
  onClose,
  blurTarget,
}: {
  visible: boolean;
  onClose: () => void;
  blurTarget?: RefObject<ComponentRef<typeof View> | null> | null;
}) {
  return (
    <BlurredOverlay visible={visible} onClose={onClose} blurTarget={blurTarget}>
      <SignalDiagnosticsCard onClose={onClose} blurTarget={blurTarget} />
    </BlurredOverlay>
  );
}

export function SignalPill({
  compact = false,
  blurTarget,
  onPress,
}: {
  compact?: boolean;
  blurTarget?: RefObject<ComponentRef<typeof View> | null> | null;
  /** Optional external handler so parent screens can open a full-screen BlurredOverlay. */
  onPress?: () => void;
}) {
  const ws = useRelayDiagnostics();
  const { palette, isDark } = useRelayTheme();
  const [open, setOpen] = useState(false);

  const profile = getSignalProfile(ws.status, ws.pingMs, isDark);

  return (
    <>
      <Pressable
        accessibilityLabel={`Connection ${profile.label}`}
        onPress={() => {
          if (onPress) {
            onPress();
          } else {
            setOpen(true);
          }
        }}
        style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1 })}>
        <GlassSurface
          variant="subtle"
          borderRadius={Radii.pill}
          blurTarget={blurTarget}
          contentStyle={styles.pillInner}>
          <SignalBars bars={profile.bars} color={profile.color} />
          {!compact ? (
            <Text style={[styles.pillText, { color: palette.text, fontFamily: Fonts.mono }]}>
              {ws.status === 'connected' && ws.pingMs !== null
                ? `${ws.pingMs}ms`
                : ws.status === 'connecting'
                  ? '…'
                  : ws.status === 'reconnecting'
                    ? 'retry'
                    : 'off'}
            </Text>
          ) : null}
        </GlassSurface>
      </Pressable>

      {!onPress ? (
        <Modal
          visible={open}
          transparent
          animationType="fade"
          onRequestClose={() => setOpen(false)}>
          <Pressable
            style={[styles.backdrop, { backgroundColor: palette.overlayScrim }]}
            onPress={() => setOpen(false)}>
            <Pressable onPress={(e) => e.stopPropagation()} style={styles.sheetWrap}>
              <SignalDiagnosticsCard onClose={() => setOpen(false)} />
            </Pressable>
          </Pressable>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  barsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    height: 15,
  },
  bar: {
    width: 3,
    borderRadius: 999,
  },
  pillInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  pillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  sheetWrap: {
    width: '100%',
    maxWidth: 380,
  },
  sheet: {
    padding: 20,
    gap: 16,
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 999,
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  sheetSub: {
    fontSize: 12,
    marginTop: 1,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errBox: {
    padding: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  errText: {
    fontSize: 12,
    fontWeight: '600',
  },
  metricCard: {
    padding: 14,
    borderRadius: 18,
    gap: 12,
  },
  metricsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  metricCol: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  metricLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  metricValue: {
    fontSize: 14,
    fontWeight: '800',
  },
  sparkRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    height: 34,
    gap: 4,
  },
  sparkBar: {
    flex: 1,
    borderRadius: 999,
  },
  kvList: {
    gap: 9,
  },
  kvRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  kvKey: {
    fontSize: 12,
    fontWeight: '500',
  },
  kvVal: {
    fontSize: 12,
    fontWeight: '600',
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 12,
    borderRadius: Radii.pill,
  },
  actionBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
