import { CheckCircleIcon, KeyIcon } from '@primer/octicons-react';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { PublicPage } from '@/components/layout/Public';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Blankslate, Flash, PageSpinner } from '@/components/ui/Feedback';
import { Field, Input } from '@/components/ui/Form';
import { isStatus } from '@/lib/api/client';
import { completeSilentRenew, useAuth } from '@/lib/auth/AuthProvider';

/** OIDC redirect target: exchanges the code (PKCE) and returns to the saved page. */
export function CallbackPage() {
  const { completeSignIn, signIn } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    completeSignIn()
      .then((to) => navigate(to, { replace: true }))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Sign-in failed'));
  }, [completeSignIn, navigate]);
  if (!error) return <PageSpinner label="Completing sign-in…" />;
  return (
    <div className="container-narrow py-16">
      <Flash variant="danger" title="Sign-in could not be completed">
        {error}
      </Flash>
      <div className="mt-4 flex gap-2">
        <Button variant="primary" onClick={() => void signIn('/dashboard')}>
          Try again
        </Button>
        <ButtonLink to="/">Back to home</ButtonLink>
      </div>
    </div>
  );
}

/** Hidden iframe target for silent token renewal. */
export function SilentRenewPage() {
  useEffect(() => {
    void completeSilentRenew().catch(() => undefined);
  }, []);
  return null;
}

export function SignedOutPage() {
  const { signIn } = useAuth();
  return (
    <PublicPage>
      <div className="container-narrow py-20">
        <Blankslate
          icon={CheckCircleIcon}
          title="You have signed out"
          action={
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => void signIn('/dashboard')}>
                Sign in again
              </Button>
              <ButtonLink to="/">Home</ButtonLink>
            </div>
          }
        >
          Your session on this device has ended. Tokens were held in memory only and have been discarded.
        </Blankslate>
      </div>
    </PublicPage>
  );
}

/**
 * "Sign in with SSO": the shared login page does not list tenant identity
 * providers, so users name their workspace and are sent straight to its IdP.
 */
export function SsoSignInPage() {
  const { api, signIn } = useAuth();
  const [params] = useSearchParams();
  const [workspace, setWorkspace] = useState(params.get('workspace') ?? '');
  const slug = workspace.trim().toLowerCase();
  const discover = useMutation({
    mutationFn: () => api.discoverSso(slug),
    onSuccess: (sso) => void signIn(`/${sso.workspace}`, sso.identityProvider),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (slug) discover.mutate();
  };
  const notFound = isStatus(discover.error, 404) || isStatus(discover.error, 400);
  return (
    <PublicPage>
      <div className="container-narrow flex justify-center py-16">
        <div className="w-full max-w-[400px]">
          <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-subtle text-brand-fg">
            <KeyIcon size={24} />
          </div>
          <h1 className="mb-2 text-2xl font-semibold">Sign in with SSO</h1>
          <p className="mb-6 text-sm text-muted">
            Enter your workspace&apos;s URL namespace and you will be sent to your organization&apos;s
            identity provider.
          </p>
          <form onSubmit={submit} className="space-y-4">
            <Field
              label="Workspace"
              hint="The name after the domain in your workspace URL, e.g. acme-soc"
              error={notFound ? 'Single sign-on is not set up for this workspace' : null}
            >
              <Input
                value={workspace}
                onChange={(e) => setWorkspace(e.target.value)}
                autoFocus
                autoComplete="organization"
                placeholder="acme-soc"
                className="font-mono"
                maxLength={39}
              />
            </Field>
            {discover.error && !notFound ? <Flash variant="danger">{discover.error.message}</Flash> : null}
            <Button
              type="submit"
              variant="primary"
              block
              disabled={!slug}
              loading={discover.isPending || discover.isSuccess}
            >
              Continue
            </Button>
          </form>
          <p className="mt-6 text-center text-sm text-muted">
            Not using SSO?{' '}
            <button type="button" className="link" onClick={() => void signIn('/dashboard')}>
              Sign in with a password
            </button>{' '}
            ·{' '}
            <Link to="/" className="link">
              Home
            </Link>
          </p>
        </div>
      </div>
    </PublicPage>
  );
}
