import { Redirect, useLocalSearchParams } from 'expo-router';

export default function GroupInviteRedirect() {
  const { code, server } = useLocalSearchParams<{ code?: string; server?: string }>();
  const cleanCode = String(code ?? '').trim().toUpperCase();
  const params: Record<string, string> = { type: 'group', code: cleanCode };
  if (server) params.server = String(server);
  return <Redirect href={{ pathname: '/invite', params }} />;
}
