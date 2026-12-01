import { useQuery, useQueryClient } from '@tanstack/react-query';
import { InMemoryWebStorage, UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { config } from '@/config';
import { createSepClient, type SepClient } from '@/lib/api/client';
import type { MeDto, RoleDto } from '@/lib/api/types';
import { getAccessToken, setAccessToken } from './tokenStore';

/**
 * OIDC Authorization Code + PKCE (oidc-client-ts). Tokens live in memory only
 * (InMemoryWebStorage); a page reload restores the session silently with
 * prompt=none against the identity provider's session cookie.
 */
type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: AuthStatus;
  api: SepClient;
  me: MeDto | undefined;
  roles: RoleDto[];
  /** `identityProvider` skips the login page and goes to that SSO broker (kc_idp_hint). */
  signIn: (returnTo?: string, identityProvider?: string) => Promise<void>;
  /** Opens the identity provider's registration page (OIDC prompt=create). */
  signUp: (returnTo?: string) => Promise<void>;
  signOut: () => Promise<void>;
  completeSignIn: () => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const RETURN_KEY = 'sep.returnTo';

function createUserManager() {
  const origin = window.location.origin;
  return new UserManager({
    authority: config.oidcAuthority,
    client_id: config.oidcClientId,
    redirect_uri: `${origin}/auth/callback`,
    silent_redirect_uri: `${origin}/auth/silent`,
    post_logout_redirect_uri: `${origin}/signed-out`,
    response_type: 'code',
    scope: config.oidcScope,
    automaticSilentRenew: true,
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    // Transient PKCE state must survive the redirect: sessionStorage holds only
    // the code verifier/state for the duration of the login round trip.
    stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
  });
}

const isCallbackPath = () => /^\/auth\/(callback|silent)/.test(window.location.pathname);

/** Only same-origin relative paths are accepted as post-login destinations. */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/auth/'))
    return '/dashboard';
  return value;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [manager] = useState(() => createUserManager());
  const [status, setStatus] = useState<AuthStatus>(() => (isCallbackPath() ? 'anonymous' : 'loading'));

  const applyUser = useCallback((user: User | null) => {
    setAccessToken(user && !user.expired ? user.access_token : null);
    setStatus(getAccessToken() ? 'authenticated' : 'anonymous');
  }, []);

  const [api] = useState(() =>
    createSepClient({
      baseUrl: config.apiBase,
      getToken: getAccessToken,
      onUnauthorized: () => {
        setAccessToken(null);
        setStatus('anonymous');
      },
    }),
  );

  useEffect(() => {
    const onLoaded = (user: User) => applyUser(user);
    const onUnloaded = () => applyUser(null);
    const onExpired = () => applyUser(null);
    manager.events.addUserLoaded(onLoaded);
    manager.events.addUserUnloaded(onUnloaded);
    manager.events.addAccessTokenExpired(onExpired);
    manager.events.addSilentRenewError(onExpired);

    // The callback routes finish the flow themselves.
    if (!isCallbackPath()) {
      manager
        .signinSilent()
        .then((user) => applyUser(user))
        .catch(() => applyUser(null));
    }
    return () => {
      manager.events.removeUserLoaded(onLoaded);
      manager.events.removeUserUnloaded(onUnloaded);
      manager.events.removeAccessTokenExpired(onExpired);
      manager.events.removeSilentRenewError(onExpired);
    };
  }, [manager, applyUser]);

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: () => api.getMe(),
    enabled: status === 'authenticated',
    staleTime: 60_000,
  });
  const rolesQuery = useQuery({
    queryKey: ['roles'],
    queryFn: () => api.listRoles(),
    enabled: status === 'authenticated',
    staleTime: 10 * 60_000,
  });

  const signIn = useCallback(
    async (returnTo?: string, identityProvider?: string) => {
      window.sessionStorage.setItem(RETURN_KEY, safeReturnTo(returnTo ?? window.location.pathname));
      await manager.signinRedirect(
        identityProvider ? { extraQueryParams: { kc_idp_hint: identityProvider } } : undefined,
      );
    },
    [manager],
  );

  const signUp = useCallback(
    async (returnTo?: string) => {
      window.sessionStorage.setItem(RETURN_KEY, safeReturnTo(returnTo ?? '/dashboard'));
      await manager.signinRedirect({ prompt: 'create' });
    },
    [manager],
  );

  const completeSignIn = useCallback(async () => {
    const user = await manager.signinRedirectCallback();
    applyUser(user);
    const target = safeReturnTo(window.sessionStorage.getItem(RETURN_KEY));
    window.sessionStorage.removeItem(RETURN_KEY);
    return target;
  }, [manager, applyUser]);

  const signOut = useCallback(async () => {
    const user = await manager.getUser();
    setAccessToken(null);
    queryClient.clear();
    await manager.removeUser();
    setStatus('anonymous');
    await manager.signoutRedirect(user?.id_token ? { id_token_hint: user.id_token } : undefined);
  }, [manager, queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status: status === 'authenticated' && meQuery.isPending ? 'loading' : status,
      api,
      me: meQuery.data,
      roles: rolesQuery.data ?? [],
      signIn,
      signUp,
      signOut,
      completeSignIn,
    }),
    [status, meQuery.isPending, meQuery.data, rolesQuery.data, api, signIn, signUp, signOut, completeSignIn],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** The typed API client of the signed-in session. */
export const useApi = () => useAuth().api;

/** Completes a silent renew inside the hidden iframe (route /auth/silent). */
export async function completeSilentRenew() {
  await createUserManager().signinSilentCallback();
}
