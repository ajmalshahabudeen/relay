import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import { ImagePlus, Minus, Plus, RotateCcw, Trash2, X } from 'lucide-react-native';
import type { ComponentRef, RefObject } from 'react';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';

import { BlurredOverlay } from '@/components/blurred-overlay';
import { GlassSurface } from '@/components/glass-surface';
import { Brand, Radii } from '@/constants/theme';
import { withAppLockSuppressed } from '@/lib/app-lock';
import { hapticSelection, hapticSuccess } from '@/lib/haptics';
import {
  DEFAULT_WALLPAPER,
  WALLPAPER_PRESETS,
  deletePersistedWallpaperImage,
  getPresetColors,
  persistWallpaperImage,
  resolveOverlayColor,
} from '@/lib/wallpaper';
import { useRelayTheme } from '@/providers/theme-provider';
import type { ChatWallpaperConfig } from '@/types/relay';

const BLUR_STEPS = [
  { label: 'Off', value: 0 },
  { label: 'Light', value: 4 },
  { label: 'Soft', value: 10 },
  { label: 'Strong', value: 18 },
];

export function ChatWallpaperSheet({
  visible,
  onClose,
  scopeKey,
  scopeLabel,
  initialConfig,
  hasOverride = false,
  onSave,
  onResetOverride,
  blurTarget,
}: {
  visible: boolean;
  onClose: () => void;
  scopeKey: string;
  scopeLabel: string;
  initialConfig: ChatWallpaperConfig;
  hasOverride?: boolean;
  onSave: (config: ChatWallpaperConfig) => Promise<void> | void;
  onResetOverride?: () => Promise<void> | void;
  blurTarget?: RefObject<ComponentRef<typeof View> | null> | null;
}) {
  const { palette, isDark } = useRelayTheme();
  const [draft, setDraft] = useState<ChatWallpaperConfig>(initialConfig);
  const [prevVisible, setPrevVisible] = useState(visible);
  const [trackWidth, setTrackWidth] = useState(240);
  const [saving, setSaving] = useState(false);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setDraft(initialConfig);
    }
  }

  const setOpacityClamped = (value: number) => {
    const clamped = Math.max(0, Math.min(0.92, Math.round(value * 100) / 100));
    setDraft((prev) => ({ ...prev, overlayOpacity: clamped }));
  };

  const panGesture = Gesture.Pan()
    .onBegin((e) => {
      if (trackWidth > 0) {
        const next = Math.max(0, Math.min(0.92, (e.x / trackWidth) * 0.92));
        runOnJS(setOpacityClamped)(next);
      }
    })
    .onUpdate((e) => {
      if (trackWidth > 0) {
        const next = Math.max(0, Math.min(0.92, (e.x / trackWidth) * 0.92));
        runOnJS(setOpacityClamped)(next);
      }
    });

  const handlePickPhoto = async () => {
    const perm = await withAppLockSuppressed(() =>
      ImagePicker.requestMediaLibraryPermissionsAsync()
    );
    if (!perm.granted) return;
    const result = await withAppLockSuppressed(() =>
      ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.9,
        allowsEditing: false,
      })
    );
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    const savedUri = await persistWallpaperImage(asset.uri, scopeKey, asset.mimeType);
    hapticSelection();
    setDraft((prev) => ({
      ...prev,
      preset: 'custom',
      imageUri: savedUri,
    }));
  };

  const handleRemovePhoto = () => {
    if (draft.imageUri && draft.imageUri !== initialConfig.imageUri) {
      deletePersistedWallpaperImage(draft.imageUri);
    }
    hapticSelection();
    setDraft((prev) => ({
      ...prev,
      preset: 'none',
      imageUri: null,
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (
        initialConfig.imageUri &&
        initialConfig.imageUri !== draft.imageUri &&
        draft.preset !== 'custom'
      ) {
        deletePersistedWallpaperImage(initialConfig.imageUri);
      }
      await onSave(draft);
      hapticSuccess();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const overlayPct = Math.round((draft.overlayOpacity ?? 0) * 100);
  const ratio = Math.max(0, Math.min(1, (draft.overlayOpacity ?? 0) / 0.92));
  const previewColors = getPresetColors(draft.preset, isDark);
  const overlayColor = resolveOverlayColor(draft, isDark);

  return (
    <BlurredOverlay
      visible={visible}
      onClose={onClose}
      blurTarget={blurTarget}
      maxWidth={410}>
      <GlassSurface
        variant="deep"
        borderRadius={28}
        blurTarget={blurTarget}
        contentStyle={styles.sheet}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: palette.text }]}>Chat wallpaper</Text>
            <Text style={[styles.sub, { color: palette.textSecondary }]}>
              {scopeLabel} · Saved only on this device
            </Text>
          </View>
          <Pressable onPress={onClose} hitSlop={8}>
            <X size={20} color={palette.textSecondary} />
          </Pressable>
        </View>

        <ScrollView
          style={{ maxHeight: 480 }}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ gap: 14, paddingBottom: 4 }}>
          {/* Live mini chat preview */}
          <View style={[styles.previewBox, { borderColor: palette.borderStrong }]}>
            {draft.preset === 'custom' && draft.imageUri ? (
              <Image
                source={{ uri: draft.imageUri }}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                blurRadius={draft.blurAmount ?? 0}
              />
            ) : (
              <LinearGradient
                colors={previewColors}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={StyleSheet.absoluteFill}
              />
            )}
            <View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { backgroundColor: overlayColor }]}
            />
            <View style={styles.previewBubbles}>
              <View
                style={[
                  styles.sampleBubble,
                  {
                    alignSelf: 'flex-start',
                    backgroundColor: palette.bubbleIn,
                    borderColor: palette.bubbleInBorder,
                  },
                ]}>
                <Text style={[styles.sampleText, { color: palette.bubbleInText }]}>
                  How does this wallpaper look?
                </Text>
              </View>
              <View
                style={[
                  styles.sampleBubble,
                  {
                    alignSelf: 'flex-end',
                    backgroundColor: palette.bubbleOut,
                    borderColor: palette.bubbleOutBorder,
                  },
                ]}>
                <Text style={[styles.sampleText, { color: palette.bubbleOutText }]}>
                  Super crisp and readable!
                </Text>
              </View>
            </View>
          </View>

          {/* Custom device photo picker */}
          <View style={styles.photoRow}>
            <Pressable
              onPress={() => void handlePickPhoto()}
              style={[
                styles.photoBtn,
                {
                  flex: 1,
                  backgroundColor: palette.backgroundElement,
                  borderColor: draft.preset === 'custom' ? Brand.lime : palette.borderStrong,
                },
              ]}>
              <ImagePlus size={16} color={palette.accentText} />
              <Text style={[styles.photoBtnText, { color: palette.text }]}>
                {draft.preset === 'custom' ? 'Change photo' : 'Choose from device'}
              </Text>
            </Pressable>
            {draft.preset === 'custom' && draft.imageUri ? (
              <Pressable
                onPress={handleRemovePhoto}
                style={[
                  styles.iconDangerBtn,
                  { backgroundColor: palette.dangerSoft, borderColor: palette.dangerBorder },
                ]}>
                <Trash2 size={16} color={palette.danger} />
              </Pressable>
            ) : null}
          </View>

          {/* Preset swatches */}
          <View style={{ gap: 8 }}>
            <Text style={[styles.label, { color: palette.textMuted }]}>PRESETS</Text>
            <View style={styles.presetsGrid}>
              {WALLPAPER_PRESETS.map((preset) => {
                const active = draft.preset === preset.id;
                const colors = isDark ? preset.darkColors : preset.lightColors;
                return (
                  <Pressable
                    key={preset.id}
                    onPress={() => {
                      hapticSelection();
                      setDraft((prev) => ({
                        ...prev,
                        preset: preset.id,
                      }));
                    }}
                    style={styles.presetItem}>
                    <LinearGradient
                      colors={colors}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={[
                        styles.presetSwatch,
                        {
                          borderColor: active ? Brand.lime : palette.borderStrong,
                          borderWidth: active ? 2.5 : StyleSheet.hairlineWidth,
                        },
                      ]}
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.presetLabel,
                        {
                          color: active ? palette.accentText : palette.textSecondary,
                          fontWeight: active ? '800' : '600',
                        },
                      ]}>
                      {preset.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Overlay visibility slider */}
          <View style={{ gap: 8 }}>
            <View style={styles.sliderHead}>
              <Text style={[styles.label, { color: palette.textMuted }]}>
                OVERLAY VISIBILITY
              </Text>
              <Text style={[styles.pctText, { color: palette.accentText }]}>
                {overlayPct}%
              </Text>
            </View>
            <View style={styles.sliderRow}>
              <Pressable
                onPress={() => setOpacityClamped((draft.overlayOpacity ?? 0) - 0.05)}
                style={[styles.stepCircle, { backgroundColor: palette.backgroundElement }]}>
                <Minus size={14} color={palette.text} />
              </Pressable>
              <GestureDetector gesture={panGesture}>
                <View
                  onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
                  style={[styles.trackWrap, { backgroundColor: palette.backgroundElement }]}>
                  <View
                    style={[
                      styles.trackFill,
                      { width: `${Math.round(ratio * 100)}%`, backgroundColor: Brand.lime },
                    ]}
                  />
                  <View
                    style={[
                      styles.thumb,
                      {
                        left: `${Math.round(ratio * 100)}%`,
                        backgroundColor: Brand.lime,
                        borderColor: palette.island,
                      },
                    ]}
                  />
                </View>
              </GestureDetector>
              <Pressable
                onPress={() => setOpacityClamped((draft.overlayOpacity ?? 0) + 0.05)}
                style={[styles.stepCircle, { backgroundColor: palette.backgroundElement }]}>
                <Plus size={14} color={palette.text} />
              </Pressable>
            </View>
          </View>

          {/* Overlay tone */}
          <View style={{ gap: 8 }}>
            <Text style={[styles.label, { color: palette.textMuted }]}>OVERLAY TINT</Text>
            <View style={[styles.segmented, { backgroundColor: palette.backgroundElement }]}>
              {(['auto', 'dark', 'light'] as const).map((tone) => {
                const active = draft.overlayTone === tone;
                return (
                  <Pressable
                    key={tone}
                    onPress={() => {
                      hapticSelection();
                      setDraft((prev) => ({ ...prev, overlayTone: tone }));
                    }}
                    style={[styles.segBtn, active ? { backgroundColor: Brand.lime } : null]}>
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: active ? '800' : '600',
                        color: active ? Brand.limeInk : palette.text,
                        textTransform: 'capitalize',
                      }}>
                      {tone}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Photo blur stepper */}
          {draft.preset === 'custom' && draft.imageUri ? (
            <View style={{ gap: 8 }}>
              <Text style={[styles.label, { color: palette.textMuted }]}>PHOTO BLUR</Text>
              <View style={[styles.segmented, { backgroundColor: palette.backgroundElement }]}>
                {BLUR_STEPS.map((step) => {
                  const active = (draft.blurAmount ?? 0) === step.value;
                  return (
                    <Pressable
                      key={step.label}
                      onPress={() => {
                        hapticSelection();
                        setDraft((prev) => ({ ...prev, blurAmount: step.value }));
                      }}
                      style={[styles.segBtn, active ? { backgroundColor: Brand.lime } : null]}>
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: active ? '800' : '600',
                          color: active ? Brand.limeInk : palette.text,
                        }}>
                        {step.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
        </ScrollView>

        <View style={styles.footer}>
          {hasOverride && onResetOverride ? (
            <Pressable
              onPress={() => {
                void (async () => {
                  await onResetOverride();
                  hapticSelection();
                  onClose();
                })();
              }}
              style={[
                styles.secondaryBtn,
                { backgroundColor: palette.backgroundElement, borderColor: palette.borderStrong },
              ]}>
              <RotateCcw size={14} color={palette.text} />
              <Text style={[styles.secondaryText, { color: palette.text }]}>Use default</Text>
            </Pressable>
          ) : draft.preset !== 'none' ? (
            <Pressable
              onPress={() => setDraft(DEFAULT_WALLPAPER)}
              style={[
                styles.secondaryBtn,
                { backgroundColor: palette.backgroundElement, borderColor: palette.borderStrong },
              ]}>
              <RotateCcw size={14} color={palette.text} />
              <Text style={[styles.secondaryText, { color: palette.text }]}>Reset</Text>
            </Pressable>
          ) : null}

          <Pressable
            disabled={saving}
            onPress={() => void handleSave()}
            style={[
              styles.primaryBtn,
              { flex: 1, backgroundColor: Brand.lime, opacity: saving ? 0.7 : 1 },
            ]}>
            <Text style={[styles.primaryText, { color: Brand.limeInk }]}>Save wallpaper</Text>
          </Pressable>
        </View>
      </GlassSurface>
    </BlurredOverlay>
  );
}

const styles = StyleSheet.create({
  sheet: {
    padding: 18,
    gap: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  title: {
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: -0.3,
  },
  sub: {
    fontSize: 12,
    marginTop: 1,
  },
  previewBox: {
    height: 128,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  previewBubbles: {
    paddingHorizontal: 14,
    gap: 8,
  },
  sampleBubble: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: '82%',
  },
  sampleText: {
    fontSize: 12,
    fontWeight: '600',
  },
  photoRow: {
    flexDirection: 'row',
    gap: 8,
  },
  photoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: Radii.pill,
    borderWidth: 1,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  photoBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  iconDangerBtn: {
    width: 42,
    height: 42,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.9,
  },
  presetsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  presetItem: {
    width: '22%',
    alignItems: 'center',
    gap: 5,
  },
  presetSwatch: {
    width: '100%',
    height: 42,
    borderRadius: 14,
  },
  presetLabel: {
    fontSize: 10,
  },
  sliderHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  pctText: {
    fontSize: 12,
    fontWeight: '800',
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepCircle: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trackWrap: {
    flex: 1,
    height: 8,
    borderRadius: 999,
    justifyContent: 'center',
    position: 'relative',
  },
  trackFill: {
    height: 8,
    borderRadius: 999,
  },
  thumb: {
    position: 'absolute',
    width: 20,
    height: 20,
    borderRadius: 999,
    marginLeft: -10,
    borderWidth: 2,
  },
  segmented: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: Radii.pill,
    gap: 4,
  },
  segBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: Radii.pill,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: Radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  secondaryText: {
    fontSize: 13,
    fontWeight: '700',
  },
  primaryBtn: {
    borderRadius: Radii.pill,
    paddingVertical: 13,
    alignItems: 'center',
  },
  primaryText: {
    fontSize: 14,
    fontWeight: '800',
  },
});
