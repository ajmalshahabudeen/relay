import { AlertCircle, Check, CheckCheck, Clock } from 'lucide-react-native';
import { memo } from 'react';

import { Brand } from '@/constants/theme';
import { useRelayTheme } from '@/providers/theme-provider';
import type { MessageDeliveryStatus } from '@/types/relay';

export type MessageTickStatus = MessageDeliveryStatus | 'played' | (string & {});

export const MessageTicks = memo(function MessageTicks({
  status,
  size = 14,
  onDarkBubble = false,
}: {
  status: MessageTickStatus;
  size?: number;
  onDarkBubble?: boolean;
}) {
  const { palette, isDark } = useRelayTheme();
  const mutedColor = onDarkBubble
    ? 'rgba(244, 251, 233, 0.58)'
    : isDark
      ? 'rgba(255,255,255,0.45)'
      : 'rgba(20,20,19,0.45)';
  const readColor = isDark || onDarkBubble ? Brand.lime : Brand.limeTextLight;
  const playedColor = isDark || onDarkBubble ? '#38BDF8' : '#0284C7';

  switch (status) {
    case 'pending':
      return <Clock size={size - 1} color={mutedColor} strokeWidth={2.2} />;
    case 'sent':
      return <Check size={size} color={mutedColor} strokeWidth={2.4} />;
    case 'delivered':
      return <CheckCheck size={size} color={mutedColor} strokeWidth={2.4} />;
    case 'read':
      return <CheckCheck size={size} color={readColor} strokeWidth={2.6} />;
    case 'played':
      return <CheckCheck size={size} color={playedColor} strokeWidth={2.6} />;
    case 'failed':
      return <AlertCircle size={size} color={palette.danger} strokeWidth={2.4} />;
    default:
      return null;
  }
});
