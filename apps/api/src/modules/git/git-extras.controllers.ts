import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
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
import {
  CreateLabelDto,
  CreateMilestoneDto,
  CreateReleaseDto,
  CreateTagDto,
  CreateWikiPageDto,
  LabelDto,
  MilestoneDto,
  MilestoneQueryDto,
  NotificationsQueryDto,
  ReleaseDto,
  RepositoryDto,
  SetLabelsDto,
  SetMilestoneDto,
  StarStatusDto,
  TagDto,
  TagNameQueryDto,
  TransferRepositoryDto,
  UpdateLabelDto,
  UpdateMilestoneDto,
  UpdateReleaseDto,
  UpdateWikiPageDto,
  WatchStatusDto,
  WikiPageDto,
  WikiPageQueryDto,
  WikiPageSummaryDto,
} from './dto/git.dto';
import { RepositoriesService } from './repositories.service';
import { RepositoryExtrasService } from './repository-extras.service';
import { SocialService } from './social.service';

const REPO = { repository: 'repositoryId' } as const;
const id = new ParseIntPipe({ errorHttpStatusCode: HttpStatus.NOT_FOUND });

@ApiTags('repositories')
@Controller('tenants/:tenantId/repositories/:repositoryId')
export class RepositoryTransferController {
  constructor(private readonly repositories: RepositoriesService) {}

  /** Requires repository.admin here and repository.create in the target organization. */
  @Post('transfer')
  @RequirePermission(Permission.REPOSITORY_ADMIN, REPO)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: RepositoryDto })
  transfer(
    @CurrentAuthz() authz: AuthorizationContext,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Body() dto: TransferRepositoryDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.repositories.transfer(authz, principal, dto, meta);
  }
}

@ApiTags('labels & milestones')
@Controller('tenants/:tenantId/repositories/:repositoryId')
export class LabelsMilestonesController {
  constructor(private readonly extras: RepositoryExtrasService) {}

  @Get('labels')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: [LabelDto] })
  listLabels(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
  ) {
    return this.extras.listLabels(a, p.userId);
  }

  @Post('labels')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiCreatedResponse({ type: LabelDto })
  createLabel(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Body() dto: CreateLabelDto,
  ) {
    return this.extras.createLabel(a, p, dto);
  }

  @Patch('labels/:labelId')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiOkResponse({ type: LabelDto })
  updateLabel(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('labelId', id) labelId: number,
    @Body() dto: UpdateLabelDto,
  ) {
    return this.extras.updateLabel(a, p, labelId, dto);
  }

  @Delete('labels/:labelId')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteLabel(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('labelId', id) labelId: number,
  ) {
    return this.extras.deleteLabel(a, p, labelId);
  }

  /** Issues and pull requests share numbering; this works for both. */
  @Put('issues/:number/labels')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiOkResponse({ type: [LabelDto] })
  setLabels(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('number', id) number: number,
    @Body() dto: SetLabelsDto,
  ) {
    return this.extras.setLabels(a, p, number, dto.labelIds);
  }

  @Put('issues/:number/milestone')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  setMilestone(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('number', id) number: number,
    @Body() dto: SetMilestoneDto,
  ) {
    return this.extras.setMilestone(a, p, number, dto.milestoneId ?? null);
  }

  @Get('milestones')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: [MilestoneDto] })
  listMilestones(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: MilestoneQueryDto,
  ) {
    return this.extras.listMilestones(a, p.userId, q.state ?? 'open');
  }

  @Post('milestones')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiCreatedResponse({ type: MilestoneDto })
  createMilestone(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Body() dto: CreateMilestoneDto,
  ) {
    return this.extras.createMilestone(a, p, dto);
  }

  @Patch('milestones/:milestoneId')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiOkResponse({ type: MilestoneDto })
  updateMilestone(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('milestoneId', id) milestoneId: number,
    @Body() dto: UpdateMilestoneDto,
  ) {
    return this.extras.updateMilestone(a, p, milestoneId, dto);
  }

  @Delete('milestones/:milestoneId')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteMilestone(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('milestoneId', id) milestoneId: number,
  ) {
    return this.extras.deleteMilestone(a, p, milestoneId);
  }
}

@ApiTags('tags & releases')
@Controller('tenants/:tenantId/repositories/:repositoryId')
export class TagsReleasesController {
  constructor(private readonly extras: RepositoryExtrasService) {}

  @Get('tags')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  listTags(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: PaginationQueryDto,
  ) {
    return this.extras.listTags(a, p.userId, q);
  }

  @Post('tags')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiCreatedResponse({ type: TagDto })
  createTag(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Body() dto: CreateTagDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.extras.createTag(a, p, dto, meta);
  }

  @Delete('tags')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteTag(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: TagNameQueryDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.extras.deleteTag(a, p, q.name, meta);
  }

  @Get('releases')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  listReleases(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: PaginationQueryDto,
  ) {
    return this.extras.listReleases(a, p.userId, q);
  }

  @Post('releases')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiCreatedResponse({ type: ReleaseDto })
  createRelease(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Body() dto: CreateReleaseDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.extras.createRelease(a, p, dto, meta);
  }

  @Get('releases/:releaseId')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: ReleaseDto })
  getRelease(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('releaseId', id) releaseId: number,
  ) {
    return this.extras.getRelease(a, p.userId, releaseId);
  }

  @Patch('releases/:releaseId')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiOkResponse({ type: ReleaseDto })
  updateRelease(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('releaseId', id) releaseId: number,
    @Body() dto: UpdateReleaseDto,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.extras.updateRelease(a, p, releaseId, dto, meta);
  }

  @Delete('releases/:releaseId')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteRelease(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('releaseId', id) releaseId: number,
    @CurrentRequestMeta() meta: RequestMeta,
  ) {
    return this.extras.deleteRelease(a, p, releaseId, meta);
  }
}

@ApiTags('wiki')
@Controller('tenants/:tenantId/repositories/:repositoryId/wiki')
export class WikiController {
  constructor(private readonly extras: RepositoryExtrasService) {}

  @Get('pages')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: [WikiPageSummaryDto] })
  list(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.extras.listWikiPages(a, p.userId);
  }

  @Get('page')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: WikiPageDto })
  get(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: WikiPageQueryDto,
  ) {
    return this.extras.getWikiPage(a, p.userId, q.page);
  }

  @Post('pages')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiCreatedResponse({ type: WikiPageDto })
  create(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Body() dto: CreateWikiPageDto,
  ) {
    return this.extras.createWikiPage(a, p, dto);
  }

  @Put('page')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @ApiOkResponse({ type: WikiPageDto })
  update(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: WikiPageQueryDto,
    @Body() dto: UpdateWikiPageDto,
  ) {
    return this.extras.updateWikiPage(a, p, q.page, dto);
  }

  @Delete('page')
  @RequirePermission(Permission.REPOSITORY_WRITE, REPO)
  @HttpCode(HttpStatus.NO_CONTENT)
  delete(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: WikiPageQueryDto,
  ) {
    return this.extras.deleteWikiPage(a, p, q.page);
  }
}

@ApiTags('stars & watching')
@Controller('tenants/:tenantId/repositories/:repositoryId')
export class StarsWatchController {
  constructor(private readonly social: SocialService) {}

  @Get('star')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: StarStatusDto })
  starStatus(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
  ) {
    return this.social.starStatus(a, p.userId);
  }

  @Put('star')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: StarStatusDto })
  star(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.social.setStar(a, p, true);
  }

  @Delete('star')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: StarStatusDto })
  unstar(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.social.setStar(a, p, false);
  }

  @Get('stargazers')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  stargazers(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: PaginationQueryDto,
  ) {
    return this.social.stargazers(a, p.userId, q);
  }

  @Get('subscription')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: WatchStatusDto })
  watchStatus(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
  ) {
    return this.social.watchStatus(a, p.userId);
  }

  @Put('subscription')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: WatchStatusDto })
  watch(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.social.setWatch(a, p, true);
  }

  @Delete('subscription')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  @ApiOkResponse({ type: WatchStatusDto })
  unwatch(@CurrentAuthz() a: AuthorizationContext, @CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.social.setWatch(a, p, false);
  }

  @Get('watchers')
  @RequirePermission(Permission.REPOSITORY_READ, REPO)
  watchers(
    @CurrentAuthz() a: AuthorizationContext,
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Query() q: PaginationQueryDto,
  ) {
    return this.social.watchers(a, p.userId, q);
  }
}

@ApiTags('notifications')
@Controller('users/me/notifications')
export class NotificationsController {
  constructor(private readonly social: SocialService) {}

  @Get()
  @Authenticated()
  list(@CurrentPrincipal() p: AuthenticatedPrincipal, @Query() q: NotificationsQueryDto) {
    return this.social.notifications(p.userId, q);
  }

  @Post('mark-all-read')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  markAll(@CurrentPrincipal() p: AuthenticatedPrincipal) {
    return this.social.markAllRead(p.userId);
  }

  @Patch(':notificationId')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  markRead(
    @CurrentPrincipal() p: AuthenticatedPrincipal,
    @Param('notificationId', id) notificationId: number,
  ) {
    return this.social.markRead(p.userId, notificationId);
  }
}
