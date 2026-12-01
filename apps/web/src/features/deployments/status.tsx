import { CheckIcon, CircleSlashIcon, ClockIcon, PlayIcon, SyncIcon, XIcon } from '@primer/octicons-react';
import { Label, type Tone } from '@/components/ui/Display';
import type { DeploymentStatus } from '@/lib/api/types';

const META: Record<DeploymentStatus, { tone: Tone; label: string; icon: typeof CheckIcon }> = {
  PENDING_APPROVAL: { tone: 'warning', label: 'Awaiting approval', icon: ClockIcon },
  QUEUED: { tone: 'neutral', label: 'Queued', icon: ClockIcon },
  RUNNING: { tone: 'info', label: 'Running', icon: SyncIcon },
  SUCCEEDED: { tone: 'success', label: 'Succeeded', icon: CheckIcon },
  FAILED: { tone: 'danger', label: 'Failed', icon: XIcon },
  REJECTED: { tone: 'danger', label: 'Rejected', icon: CircleSlashIcon },
  CANCELLED: { tone: 'neutral', label: 'Cancelled', icon: CircleSlashIcon },
};

export const DEPLOYMENT_STATUSES = Object.keys(META) as DeploymentStatus[];
export const deploymentStatusLabel = (s: DeploymentStatus) => META[s].label;
export const isDeploymentFinal = (s: DeploymentStatus) =>
  ['SUCCEEDED', 'FAILED', 'REJECTED', 'CANCELLED'].includes(s);

export function DeploymentStatusLabel({ status }: { status: DeploymentStatus }) {
  const m = META[status];
  return (
    <Label tone={m.tone} icon={m.icon === PlayIcon ? PlayIcon : m.icon}>
      {m.label}
    </Label>
  );
}
