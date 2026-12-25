import { Redirect } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';

import { Brand } from '@/constants/theme';
import { useRelay } from '@/providers/relay-provider';
import { useRelayTheme } from '@/providers/theme-provider';

export default function IndexGate() {
  const { hydrated, serverUrl, user } = useRelay();
  const { palette } = useRelayTheme();

  if (!hydrated) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: palette.background,
        }}>
        <ActivityIndicator size="large" color={Brand.lime} />
      </View>
    );
  }

  if (!serverUrl || !user) {
    return <Redirect href="/welcome" />;
  }

  return <Redirect href="/(tabs)/chats" />;
}
