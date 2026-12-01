import { lazy, Suspense, type ComponentType } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import { AppLayout, NotFoundPage, RepositoryLayout, WorkspaceLayout } from '@/components/layout/Layouts';
import { PageSpinner } from '@/components/ui/Feedback';
import { RouteError } from '@/components/layout/RouteError';

/** Code-split page element. */
function page<T>(loader: () => Promise<T>, name: keyof T) {
  const C = lazy(async () => ({ default: (await loader())[name] as ComponentType }));
  return (
    <Suspense fallback={<PageSpinner />}>
      <C />
    </Suspense>
  );
}

const landing = () => import('@/features/landing/LandingPage');
const marketing = () => import('@/features/landing/MarketingPages');
const auth = () => import('@/features/auth/AuthPages');
const dashboard = () => import('@/features/dashboard/DashboardPage');
const workspace = () => import('@/features/workspace/WorkspacePages');
const newWorkspace = () => import('@/features/workspace/NewWorkspacePage');
const teams = () => import('@/features/teams/TeamPages');
const repoCode = () => import('@/features/repository/RepoCodePages');
const search = () => import('@/features/search/SearchPages');
const repoFiles = () => import('@/features/repository/RepoFilePages');
const repoEdit = () => import('@/features/repository/RepoEditPages');
const repoPulls = () => import('@/features/repository/RepoPullPages');
const repoIssues = () => import('@/features/repository/RepoIssuePages');
const repoMore = () => import('@/features/repository/RepoMorePages');
const rules = () => import('@/features/rules/RulePages');
const conversions = () => import('@/features/conversions/ConversionPages');
const integrations = () => import('@/features/integrations/IntegrationPages');
const deployments = () => import('@/features/deployments/DeploymentPages');
const connectors = () => import('@/features/connectors/ConnectorPages');
const wsSettings = () => import('@/features/settings/WorkspaceSettings');
const secSettings = () => import('@/features/settings/SecuritySettings');
const user = () => import('@/features/user/UserPages');
const platform = () => import('@/features/platform/PlatformPages');

const tree: RouteObject[] = [
  { path: '/', element: page(landing, 'LandingPage') },
  { path: '/pricing', element: page(marketing, 'PricingPage') },
  { path: '/security', element: page(marketing, 'SecurityPage') },
  { path: '/auth/callback', element: page(auth, 'CallbackPage') },
  { path: '/auth/silent', element: page(auth, 'SilentRenewPage') },
  { path: '/signed-out', element: page(auth, 'SignedOutPage') },
  { path: '/login/sso', element: page(auth, 'SsoSignInPage') },
  { path: '/search', element: <Navigate to="/search/repositories" replace /> },
  { path: '/search/repositories', element: page(search, 'SearchRepositoriesPage') },
  { path: '/search/users', element: page(search, 'SearchUsersPage') },
  { path: '/search/rules', element: page(rules, 'PublicRuleSearchPage') },
  { path: '/users/:username', element: page(search, 'UserProfilePage') },
  {
    element: <AppLayout title="Dashboard" />,
    children: [
      { path: '/dashboard', element: page(dashboard, 'DashboardPage') },
      { path: '/new/workspace', element: page(newWorkspace, 'NewWorkspacePage') },
      { path: '/new/repository', element: page(newWorkspace, 'ChooseWorkspaceForRepository') },
      { path: '/new/conversion', element: page(newWorkspace, 'ChooseWorkspaceForConversion') },
      { path: '/notifications', element: page(user, 'NotificationsPage') },
      {
        path: '/settings',
        element: page(user, 'UserSettingsLayout'),
        children: [
          { index: true, element: page(user, 'ProfilePage') },
          { path: 'profile', element: page(user, 'ProfilePage') },
          { path: 'tokens', element: page(user, 'GitTokensPage') },
          { path: 'ssh-keys', element: page(user, 'SshKeysPage') },
          { path: 'sessions', element: page(user, 'SessionsPage') },
        ],
      },
    ],
  },
  {
    path: '/_platform',
    element: page(platform, 'PlatformLayout'),
    children: [
      { index: true, element: page(platform, 'PlatformPlansPage') },
      { path: 'plans', element: page(platform, 'PlatformPlansPage') },
      { path: 'tenants', element: page(platform, 'PlatformTenantsPage') },
      { path: 'git-instances', element: page(platform, 'PlatformGitInstancesPage') },
    ],
  },
  {
    path: '/:owner',
    element: <WorkspaceLayout />,
    children: [
      { index: true, element: page(workspace, 'WorkspaceOverviewPage') },
      { path: 'repositories', element: page(workspace, 'RepositoriesPage') },
      { path: 'new', element: page(workspace, 'NewRepositoryPage') },
      { path: 'people', element: page(workspace, 'PeoplePage') },
      { path: 'teams', element: page(teams, 'TeamsPage') },
      { path: 'teams/:teamId', element: page(teams, 'TeamDetailPage') },
      { path: 'rules', element: page(rules, 'WorkspaceRuleSearchPage') },
      { path: 'coverage', element: page(rules, 'CoveragePage') },
      { path: 'conversions', element: page(conversions, 'ConversionsPage') },
      { path: 'conversions/new', element: page(conversions, 'NewConversionPage') },
      { path: 'conversions/:conversionId', element: page(conversions, 'ConversionDetailPage') },
      { path: 'field-mappings', element: page(conversions, 'FieldMappingsPage') },
      { path: 'field-mappings/:mappingId', element: page(conversions, 'FieldMappingEditorPage') },
      { path: 'integrations', element: page(integrations, 'IntegrationsPage') },
      { path: 'integrations/new', element: page(integrations, 'NewIntegrationPage') },
      { path: 'integrations/:integrationId', element: page(integrations, 'IntegrationDetailPage') },
      { path: 'deployments', element: page(deployments, 'DeploymentsPage') },
      { path: 'deployments/new', element: page(deployments, 'NewDeploymentPage') },
      { path: 'deployments/:deploymentId', element: page(deployments, 'DeploymentDetailPage') },
      { path: 'connectors', element: page(connectors, 'ConnectorsPage') },
      { path: 'connectors/:connectorId', element: page(connectors, 'ConnectorDetailPage') },
      {
        path: 'settings',
        element: page(wsSettings, 'WorkspaceSettingsLayout'),
        children: [
          { index: true, element: page(wsSettings, 'GeneralSettingsPage') },
          { path: 'roles', element: page(wsSettings, 'RolesSettingsPage') },
          { path: 'service-accounts', element: page(wsSettings, 'ServiceAccountsPage') },
          {
            path: 'service-accounts/:serviceAccountId',
            element: page(wsSettings, 'ServiceAccountDetailPage'),
          },
          { path: 'deployment-policy', element: page(wsSettings, 'DeploymentPolicyPage') },
          { path: 'webhooks', element: page(wsSettings, 'WebhooksPage') },
          { path: 'webhooks/:webhookId', element: page(wsSettings, 'WebhookDetailPage') },
          { path: 'security', element: page(secSettings, 'SecurityPolicyPage') },
          { path: 'sso', element: page(secSettings, 'SsoSettingsPage') },
          { path: 'scim', element: page(secSettings, 'ScimSettingsPage') },
          { path: 'billing', element: page(secSettings, 'BillingPage') },
          { path: 'audit-log', element: page(secSettings, 'AuditLogPage') },
        ],
      },
    ],
  },
  {
    path: '/:owner/:repo',
    element: <RepositoryLayout />,
    children: [
      { index: true, element: page(repoCode, 'RepoCodePage') },
      { path: 'commits', element: page(repoCode, 'CommitsPage') },
      { path: 'commit/:sha', element: page(repoFiles, 'CommitDetailPage') },
      { path: 'tree/*', element: page(repoFiles, 'TreePage') },
      { path: 'blob/*', element: page(repoFiles, 'BlobPage') },
      { path: 'new/*', element: page(repoEdit, 'NewFilePage') },
      { path: 'upload/*', element: page(repoEdit, 'UploadFilesPage') },
      { path: 'edit/*', element: page(repoEdit, 'EditFilePage') },
      { path: 'delete/*', element: page(repoEdit, 'DeleteFilePage') },
      { path: 'branches', element: page(repoCode, 'BranchesPage') },
      { path: 'tags', element: page(repoCode, 'TagsPage') },
      { path: 'stargazers', element: page(repoCode, 'StargazersPage') },
      { path: 'watchers', element: page(repoCode, 'WatchersPage') },
      { path: 'rules', element: page(rules, 'RepoRulesPage') },
      { path: 'rules/status', element: page(rules, 'RulesStatusPage') },
      { path: 'rules/validate', element: page(rules, 'RuleValidatorPage') },
      { path: 'rules/:ruleId', element: page(rules, 'RuleDetailPage') },
      { path: 'rules/:ruleId/versions', element: page(rules, 'RuleVersionsPage') },
      { path: 'pulls', element: page(repoPulls, 'PullsPage') },
      { path: 'pulls/new', element: page(repoPulls, 'NewPullPage') },
      { path: 'pulls/:number', element: page(repoPulls, 'PullDetailPage') },
      { path: 'pulls/:number/files', element: page(repoPulls, 'PullFilesPage') },
      { path: 'issues', element: page(repoIssues, 'IssuesPage') },
      { path: 'issues/new', element: page(repoIssues, 'NewIssuePage') },
      { path: 'issues/:number', element: page(repoIssues, 'IssueDetailPage') },
      { path: 'labels', element: page(repoIssues, 'LabelsPage') },
      { path: 'milestones', element: page(repoIssues, 'MilestonesPage') },
      { path: 'releases', element: page(repoMore, 'ReleasesPage') },
      { path: 'releases/:releaseId', element: page(repoMore, 'ReleaseDetailPage') },
      { path: 'wiki', element: page(repoMore, 'WikiIndexPage') },
      { path: 'wiki/:page', element: page(repoMore, 'WikiPageView') },
      {
        path: 'settings',
        element: page(repoMore, 'RepoSettingsLayout'),
        children: [
          { index: true, element: page(repoMore, 'RepoSettingsGeneralPage') },
          { path: 'branches', element: page(repoMore, 'RepoSettingsBranchesPage') },
          { path: 'transfer', element: page(repoMore, 'RepoSettingsTransferPage') },
        ],
      },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
];

/** Every route is wrapped by an error boundary. */
export const routes: RouteObject[] = [{ errorElement: <RouteError />, children: tree }];
