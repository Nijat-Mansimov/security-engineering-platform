import { AlertIcon } from '@primer/octicons-react';
import { isRouteErrorResponse, useRouteError } from 'react-router';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Blankslate } from '@/components/ui/Feedback';

/** Last-resort error page for unexpected render errors and failed chunk loads. */
export function RouteError() {
  const error = useRouteError();
  const chunk = error instanceof Error && /dynamically imported module|Loading chunk/i.test(error.message);
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <div className="container-narrow py-20">
      <Blankslate
        icon={AlertIcon}
        title={notFound ? 'Page not found' : chunk ? 'A new version is available' : 'Something went wrong'}
        action={
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => window.location.reload()}>
              Reload
            </Button>
            <ButtonLink to="/dashboard">Go to dashboard</ButtonLink>
          </div>
        }
      >
        {chunk
          ? 'The application was updated. Reload to continue.'
          : 'The error has been logged in your browser console. Reloading usually helps.'}
      </Blankslate>
    </div>
  );
}
