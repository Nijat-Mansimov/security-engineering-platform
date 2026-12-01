import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  type PipeTransform,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Permission } from '@sep/shared-types';
import { Authenticated, RequirePermission } from '../../common/auth/auth.decorators';
import {
  CurrentAuthz,
  CurrentPrincipal,
  CurrentRequestMeta,
  type AuthenticatedPrincipal,
  type AuthorizationContext,
  type RequestMeta,
} from '../../common/auth/principal';
import { PaginationQueryDto } from '../../common/pagination/pagination';
import { CollaborationService } from './collaboration.service';
import {
  BranchDto,
  BranchNameQueryDto,
  BranchProtectionDto,
  BranchProtectionResponseDto,
  CommentDto,
  CommitDetailDto,
  CommitFilesDto,
  CommittedFilesDto,
  FileListDto,
  FileListQueryDto,
  CommitsQueryDto,
  ContentQueryDto,
  DiffDto,
  BlobDto,
  TreeDto,
  CreateBranchDto,
  CreateCommentDto,
  CreatedGitTokenDto,
  CreateGitTokenDto,
  CreateIssueDto,
  CreatePullRequestDto,
  CreateRepositoryDto,
  CreateReviewDto,
  CreateSshKeyDto,
  ForkRepositoryDto,
  GitTokenDto,
  IssueDto,
  MergePullRequestDto,
  ProtectionPatternQueryDto,
  PullRequestDto,
  RepositoryDto,
  RepositorySearchQueryDto,
  ReviewDto,
  SshKeyDto,
  StateQueryDto,
  UpdateIssueDto,
  UpdatePullRequestDto,
  UpdateRepositoryDto,
} from './dto/git.dto';
import { GitCredentialsService } from './git-credentials.service';
import { RepositoriesService } from './repositories.service';
import { RepositoryContentService } from './repository-content.service';

const ORG = { organization: 'organizationId' } as const;
const REPO = { repository: 'repositoryId' } as const;
const index = new ParseIntPipe({ errorHttpStatusCode: HttpStatus.NOT_FOUND });

/** Commit ids: 4–64 hex characters (abbreviated or full SHA-1/SHA-256). */
class ParseCommitShaPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!/^[0-9a-f]{4,64}$/i.test(value)) throw new NotFoundException('Commit not found');
    return value.toLowerCase();
  }
}

@ApiTags('repositories')
@Controller()
export class RepositoriesController {
  constructor(private readonly repositories: RepositoriesService) {}

  @Post('tenants/:tenantId/organizations/:organizationId/repositories')
  @RequirePermission(Permission.REPOSITORY_CREATE, ORG)
  @ApiCreatedResponse({ type: RepositoryDto })
  create(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreateRepositoryDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.repositories.create(authz, principal, dto, meta);
  }

  @Get('tenants/:tenantId/organizations/:organizationId/repositories')
  @RequirePermission(Permission.ORGANIZATION_READ, ORG)
  list(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ) {
    return this.repositories.list(authz, principal.userId, query);
  }

  @Get('search/repositories')
  @Authenticated()
  search(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: RepositorySearchQueryDto,
  ) {
    return this.repositories.search(principal.userId, query);
  }

  /** Resolves a repository by its URL path (own workspaces and public repositories). */
  @Get('repositories/by-path/:owner/:name')
  @Authenticated()
  @ApiOkResponse({ type: RepositoryDto })
  byPath(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('owner') owner: string,
    @Param('name') name: string,
  ) {
    return this.repositories.findByPath(principal.userId, owner.toLowerCase(), name);
  }

  @Get('tenants/:tenantId/repositories/:repositoryId')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: RepositoryDto })
  get(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ) {
    return this.repositories.get(authz, principal.userId);
  }

  @Patch('tenants/:tenantId/repositories/:repositoryId')
  @RequirePermission(Permission.REPOSITORY_ADMIN, REPO)
  @ApiOkResponse({ type: RepositoryDto })
  update(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: UpdateRepositoryDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.repositories.update(authz, principal, dto, meta);
  }

  @Delete('tenants/:tenantId/repositories/:repositoryId')
  @RequirePermission(Permission.REPOSITORY_DELETE, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  delete(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.repositories.delete(authz, principal, meta);
  }

  @Post('tenants/:tenantId/repositories/:repositoryId/archive')
  @RequirePermission(Permission.REPOSITORY_ADMIN, REPO)
  @HttpCode(HttpStatus.OK)
  archive(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.repositories.setArchived(authz, principal, true, meta);
  }

  @Post('tenants/:tenantId/repositories/:repositoryId/unarchive')
  @RequirePermission(Permission.REPOSITORY_ADMIN, REPO)
  @HttpCode(HttpStatus.OK)
  unarchive(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.repositories.setArchived(authz, principal, false, meta);
  }

  /** Target permissions (repository.create there) are checked by the service. */
  @Post('tenants/:tenantId/repositories/:repositoryId/forks')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiCreatedResponse({ type: RepositoryDto })
  fork(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: ForkRepositoryDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.repositories.fork(authz, principal, dto, meta);
  }
}

@ApiTags('repository content')
@Controller('tenants/:tenantId/repositories/:repositoryId')
export class RepositoryContentController {
  constructor(private readonly content: RepositoryContentService) {}

  @Get('branches')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  listBranches(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: PaginationQueryDto,
  ) {
    return this.content.listBranches(authz, principal.userId, query);
  }

  @Post('branches')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiCreatedResponse({ type: BranchDto })
  createBranch(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreateBranchDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.content.createBranch(authz, principal, dto, meta);
  }

  @Delete('branches')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteBranch(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: BranchNameQueryDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.content.deleteBranch(authz, principal, query.name, meta);
  }

  @Get('commits')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  listCommits(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: CommitsQueryDto,
  ) {
    return this.content.listCommits(authz, principal.userId, query);
  }

  @Get('commits/:sha')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: CommitDetailDto })
  getCommit(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('sha', new ParseCommitShaPipe()) sha: string,
  ) {
    return this.content.getCommit(authz, principal.userId, sha);
  }

  @Get('files')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: FileListDto })
  listFiles(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: FileListQueryDto,
  ) {
    return this.content.listFiles(authz, principal.userId, query);
  }

  /** "Add file" / "Upload files": one commit, body limit raised for this route only. */
  @Post('contents')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiCreatedResponse({ type: CommittedFilesDto })
  commitFiles(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CommitFilesDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.content.commitFiles(authz, principal, dto, meta);
  }

  @Get('tree')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: TreeDto })
  getTree(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: ContentQueryDto,
  ) {
    return this.content.getTree(authz, principal.userId, query);
  }

  @Get('blob')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: BlobDto })
  getBlob(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: ContentQueryDto,
  ) {
    return this.content.getBlob(authz, principal.userId, query);
  }

  @Get('branch-protections')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: [BranchProtectionResponseDto] })
  listProtections(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ) {
    return this.content.listProtections(authz, principal.userId);
  }

  @Put('branch-protections')
  @RequirePermission(Permission.REPOSITORY_ADMIN, REPO)
  @ApiOkResponse({ type: BranchProtectionResponseDto })
  putProtection(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: BranchProtectionDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.content.putProtection(authz, principal, dto, meta);
  }

  @Delete('branch-protections')
  @RequirePermission(Permission.REPOSITORY_ADMIN, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteProtection(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: ProtectionPatternQueryDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.content.deleteProtection(authz, principal, query.pattern, meta);
  }
}

@ApiTags('pull requests')
@Controller('tenants/:tenantId/repositories/:repositoryId/pulls')
export class PullRequestsController {
  constructor(
    private readonly collaboration: CollaborationService,
    private readonly content: RepositoryContentService,
  ) {}

  @Get(':number/diff')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: DiffDto })
  diff(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
  ) {
    return this.content.getPullDiff(authz, principal.userId, number);
  }

  @Get()
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  list(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: StateQueryDto,
  ) {
    return this.collaboration.listPulls(authz, principal.userId, query);
  }

  @Post()
  @RequirePermission(Permission.PULL_REQUEST_CREATE, REPO)
  @ApiCreatedResponse({ type: PullRequestDto })
  create(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreatePullRequestDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.collaboration.createPull(authz, principal, dto, meta);
  }

  @Get(':number')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: PullRequestDto })
  get(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
  ) {
    return this.collaboration.getPull(authz, principal.userId, number);
  }

  @Patch(':number')
  @RequirePermission(Permission.PULL_REQUEST_CREATE, REPO)
  @ApiOkResponse({ type: PullRequestDto })
  update(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
    @Body() dto: UpdatePullRequestDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.collaboration.updatePull(authz, principal, number, dto, meta);
  }

  @Post(':number/merge')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: PullRequestDto })
  merge(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
    @Body() dto: MergePullRequestDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.collaboration.mergePull(authz, principal, number, dto, meta);
  }

  @Get(':number/files')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  files(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
    @Query() query: PaginationQueryDto,
  ) {
    return this.collaboration.listPullFiles(authz, principal.userId, number, query);
  }

  @Get(':number/reviews')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: [ReviewDto] })
  reviews(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
  ) {
    return this.collaboration.listReviews(authz, principal.userId, number);
  }

  /** APPROVE / REQUEST_CHANGES additionally require pull_request.approve. */
  @Post(':number/reviews')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiCreatedResponse({ type: ReviewDto })
  review(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
    @Body() dto: CreateReviewDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.collaboration.createReview(authz, principal, number, dto, meta);
  }
}

@ApiTags('issues')
@Controller('tenants/:tenantId/repositories/:repositoryId/issues')
export class IssuesController {
  constructor(private readonly collaboration: CollaborationService) {}

  @Get()
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  list(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query() query: StateQueryDto,
  ) {
    return this.collaboration.listIssues(authz, principal.userId, query);
  }

  @Post()
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiCreatedResponse({ type: IssueDto })
  create(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreateIssueDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.collaboration.createIssue(authz, principal, dto, meta);
  }

  @Get(':number')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: IssueDto })
  get(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
  ) {
    return this.collaboration.getIssue(authz, principal.userId, number);
  }

  /** Forgejo restricts edits to the author or repository writers. */
  @Patch(':number')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: IssueDto })
  update(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
    @Body() dto: UpdateIssueDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.collaboration.updateIssue(authz, principal, number, dto, meta);
  }

  @Get(':number/comments')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: [CommentDto] })
  comments(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
  ) {
    return this.collaboration.listComments(authz, principal.userId, number);
  }

  @Post(':number/comments')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiCreatedResponse({ type: CommentDto })
  comment(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('number', index) number: number,
    @Body() dto: CreateCommentDto,
  ) {
    return this.collaboration.createComment(authz, principal, number, dto);
  }
}

@ApiTags('git credentials')
@Controller('users/me')
export class GitCredentialsController {
  constructor(private readonly credentials: GitCredentialsService) {}

  @Get('git-tokens')
  @Authenticated()
  @ApiOkResponse({ type: [GitTokenDto] })
  listTokens(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.credentials.listTokens(principal.userId);
  }

  @Post('git-tokens')
  @Authenticated()
  @ApiCreatedResponse({ type: CreatedGitTokenDto })
  createToken(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreateGitTokenDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.credentials.createToken(principal.userId, dto, meta);
  }

  @Delete('git-tokens/:tokenId')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeToken(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('tokenId', new ParseUUIDPipe()) tokenId: string,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.credentials.revokeToken(principal.userId, tokenId, meta);
  }

  @Get('ssh-keys')
  @Authenticated()
  @ApiOkResponse({ type: [SshKeyDto] })
  listKeys(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.credentials.listSshKeys(principal.userId);
  }

  @Post('ssh-keys')
  @Authenticated()
  @ApiCreatedResponse({ type: SshKeyDto })
  addKey(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: CreateSshKeyDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.credentials.addSshKey(principal.userId, dto, meta);
  }

  @Delete('ssh-keys/:keyId')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  removeKey(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param('keyId', new ParseUUIDPipe()) keyId: string,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.credentials.removeSshKey(principal.userId, keyId, meta);
  }
}
