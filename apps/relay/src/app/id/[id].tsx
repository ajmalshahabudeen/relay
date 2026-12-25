import { Redirect, useLocalSearchParams } from 'expo-router';

export default function UserIdInviteRedirect() {
  const { id, server } = useLocalSearchParams<{ id?: string; server?: string }>();
  const cleanId = String(id ?? '').trim();
  const params: Record<string, string> = { type: 'userId', id: cleanId };
  if (server) params.server = String(server);
  return <Redirect href={{ pathname: '/invite', params }} />;
}
