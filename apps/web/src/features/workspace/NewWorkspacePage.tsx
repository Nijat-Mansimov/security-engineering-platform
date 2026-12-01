import { OrganizationIcon, RepoIcon, SyncIcon } from '@primer/octicons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Avatar, Box } from '@/components/ui/Display';
import { ErrorState } from '@/components/ui/Feedback';
import { Field, Input, Textarea, fieldError, toSlug } from '@/components/ui/Form';
import { PageHeader } from '@/components/ui/Navigation';
import { useAuth } from '@/lib/auth/AuthProvider';
import { useMyWorkspaces } from '@/lib/workspace';

export function NewWorkspacePage() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState('');
  const effectiveSlug = slugTouched ? slug : toSlug(name);
  const create = useMutation({
    mutationFn: () =>
      api.createOrganization({
        name: name.trim(),
        slug: effectiveSlug,
        description: description.trim() || undefined,
      }),
    onSuccess: async (ws) => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast.success(`Workspace ${ws.tenant.name} created`);
      navigate(`/${ws.organization.slug}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  const slugValid = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(effectiveSlug);
  return (
    <div className="container-narrow max-w-[720px] py-8">
      <PageHeader
        title="Create a team workspace"
        description="Workspaces hold repositories, integrations, deployments and members. New workspaces start on the Community plan."
      />
      <form onSubmit={submit} className="space-y-6">
        <Field label="Workspace name" required error={fieldError(create.error, 'name')}>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            placeholder="Acme SOC"
            maxLength={100}
          />
        </Field>
        <Field
          label="URL namespace"
          required
          error={
            fieldError(create.error, 'slug') ??
            (effectiveSlug && !slugValid ? 'Lowercase letters, digits and dashes (max 39)' : null)
          }
          hint={`Repositories will live at /${effectiveSlug || 'namespace'}/repository`}
        >
          <Input
            value={effectiveSlug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value.toLowerCase());
            }}
            className="font-mono"
          />
        </Field>
        <Field label="Description" hint="Optional">
          <Textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
          />
        </Field>
        {create.error && !fieldError(create.error, 'slug') && !fieldError(create.error, 'name') ? (
          <ErrorState error={create.error} />
        ) : null}
        <div className="flex justify-end border-t border-default pt-5">
          <Button
            type="submit"
            variant="primary"
            disabled={!name.trim() || !slugValid}
            loading={create.isPending}
          >
            Create workspace
          </Button>
        </div>
      </form>
    </div>
  );
}

/** `/new/repository` and `/new/conversion` without a workspace in the URL. */
export function ChooseWorkspacePage({ purpose }: { purpose: 'repository' | 'conversion' }) {
  const workspaces = useMyWorkspaces();
  const target = purpose === 'repository' ? 'new' : 'conversions/new';
  const I = purpose === 'repository' ? RepoIcon : SyncIcon;
  return (
    <div className="container-narrow max-w-[640px] py-8">
      <PageHeader
        title={purpose === 'repository' ? 'Create a new repository' : 'Convert a query'}
        description="Choose the workspace it belongs to."
      />
      <Box>
        {workspaces.map((m) => (
          <Link
            key={m.tenant.id}
            to={`/${m.tenant.slug}/${target}`}
            className="box-row flex items-center gap-3 hover:bg-subtle"
          >
            <Avatar name={m.tenant.name} size={28} square />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{m.tenant.name}</p>
              <p className="text-xs text-muted">
                {m.tenant.kind === 'INDIVIDUAL' ? 'Personal workspace' : 'Team workspace'}
              </p>
            </div>
            <I size={16} className="text-muted" />
          </Link>
        ))}
        <Link to="/new/workspace" className="box-row flex items-center gap-3 text-brand-fg hover:bg-subtle">
          <OrganizationIcon size={16} /> Create a new workspace
        </Link>
      </Box>
    </div>
  );
}

export const ChooseWorkspaceForRepository = () => <ChooseWorkspacePage purpose="repository" />;
export const ChooseWorkspaceForConversion = () => <ChooseWorkspacePage purpose="conversion" />;
