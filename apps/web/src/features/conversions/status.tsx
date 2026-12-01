import { AlertIcon, CheckIcon, ClockIcon, SyncIcon, XIcon } from '@primer/octicons-react';
import { Label, type Tone } from '@/components/ui/Display';
import type { ConversionStatus } from '@/lib/api/types';

const META: Record<ConversionStatus, { tone: Tone; label: string; icon: typeof CheckIcon }> = {
  QUEUED: { tone: 'neutral', label: 'Queued', icon: ClockIcon },
  RUNNING: { tone: 'info', label: 'Running', icon: SyncIcon },
  SUCCEEDED: { tone: 'success', label: 'Succeeded', icon: CheckIcon },
  SUCCEEDED_WITH_WARNINGS: { tone: 'warning', label: 'Succeeded with warnings', icon: AlertIcon },
  FAILED: { tone: 'danger', label: 'Failed', icon: XIcon },
};

export const isConversionFinal = (s: ConversionStatus) => s !== 'QUEUED' && s !== 'RUNNING';

export function ConversionStatusLabel({ status }: { status: ConversionStatus }) {
  const m = META[status];
  return (
    <Label tone={m.tone} icon={m.icon}>
      {m.label}
    </Label>
  );
}
