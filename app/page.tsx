import { OpenSignalShell, type WorkspacePageId } from '@/components/opensignal/OpenSignalShell';
import { getAuthStatus } from '@/lib/auth/session';
import { CONNECTOR_REGISTRY } from '@/lib/connectors/registry';

export const dynamic = 'force-dynamic';

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; autostart?: string }>;
}) {
  const sp = await searchParams;
  const initialPage =
    sp.autostart === '1'
      ? 'workflow'
      : ((sp.view || 'workspace') as WorkspacePageId | 'overview' | 'graph');
  const authStatus = getAuthStatus();

  return (
    <OpenSignalShell
      initialPage={initialPage}
      initialConnectors={CONNECTOR_REGISTRY}
      initialAuthStatus={{
        mode: authStatus.mode,
        setupRequired: authStatus.setupRequired,
      }}
    />
  );
}
