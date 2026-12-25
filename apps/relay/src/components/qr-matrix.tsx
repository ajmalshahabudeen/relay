import { StyleSheet, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { Brand } from '@/constants/theme';

/**
 * Standards-compliant, camera-scannable QR code for Relay user & group invites.
 */
export function InviteMatrix({
  value,
  size = 180,
}: {
  value: string;
  size?: number;
}) {
  const safeValue = value?.trim() || 'relay://invite';

  return (
    <View style={styles.frame}>
      <QRCode
        value={safeValue}
        size={size}
        color={Brand.limeInk}
        backgroundColor="#FFFFFF"
        ecl="M"
        quietZone={8}
        logo={require('@/assets/images/splash-icon.png')}
        logoSize={Math.round(size * 0.22)}
        logoBackgroundColor={Brand.lime}
        logoBorderRadius={Math.round(size * 0.06)}
        logoMargin={3}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    padding: 14,
    borderRadius: 24,
    backgroundColor: '#FFFFFF',
    alignSelf: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 16,
    elevation: 6,
  },
});
