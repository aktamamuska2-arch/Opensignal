import { OpenSignalShell, type WorkspacePageId } from '@/components/opensignal/OpenSignalShell';
import { CONNECTOR_REGISTRY } from '@/lib/connectors/registry';

export const dynamic = 'force-dynamic';

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; autostart?: string }>;
}) {
  const sp = await searchParams;
  const initialPage: WorkspacePageId =
    sp.view === 'workspace' || sp.autostart === '1'
      ? 'workspace'
      : (sp.view as WorkspacePageId) || 'overview';

  return (
    <OpenSignalShell
      initialPage={initialPage}
      initialConnectors={CONNECTOR_REGISTRY}
    />
  );
}
