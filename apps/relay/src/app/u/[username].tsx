import { Redirect, useLocalSearchParams } from 'expo-router';

export default function ShortUserInviteRedirect() {
  const { username, server } = useLocalSearchParams<{ username?: string; server?: string }>();
  const cleanUser = String(username ?? '').trim().replace(/^@/, '').toLowerCase();
  const params: Record<string, string> = { type: 'user', username: cleanUser };
  if (server) params.server = String(server);
  return <Redirect href={{ pathname: '/invite', params }} />;
}
