import { ServerSessionWorkspace } from '@/components/server-session-workspace';

export default async function ServerSessionPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  const { sessionId } = await params;
  return <ServerSessionWorkspace sessionId={sessionId} />;
}
