import { OpenSignalShell, type WorkspacePageId } from '@/components/opensignal/OpenSignalShell';
import { getAllAgentStatuses } from '@/lib/agents/groq-config';
import { CONNECTOR_REGISTRY } from '@/lib/connectors/registry';
import { getRepository } from '@/lib/db/sqlite';
import { computeDeterministicAnalytics } from '@/lib/opensignal/analytics';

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

  const repo = getRepository();
  const investigations = repo.listInvestigations();
  const activeInv = investigations[0];
  const bundle = repo.getInvestigationBundle(activeInv.id)!;
  const analytics = computeDeterministicAnalytics({
    documents: bundle.documents,
    evidence: bundle.evidence,
    entities: bundle.entities,
    relationships: bundle.relationships,
    claims: bundle.claims,
  });
  const agents = getAllAgentStatuses();
  const globalSettings = repo.getGlobalSettings();

  return (
    <OpenSignalShell
      initialPage={initialPage}
      initialInvestigations={investigations}
      initialBundle={bundle}
      initialAnalytics={analytics}
      initialConnectors={CONNECTOR_REGISTRY}
      initialAgents={agents}
      initialGlobalSettings={globalSettings}
    />
  );
}
