import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBase64,
  ArrayMinSize,
  ArrayUnique,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination';

/** Repository-relative path: no leading slash, no '..' segments. */
export const REPO_PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\\]{0,1024}$/;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Same rule as the DB CHECK: no leading dot, no ".git" suffix. */
export const REPOSITORY_NAME_PATTERN = /^(?!\.)(?!.*\.git$)[A-Za-z0-9._-]{1,100}$/i;
/** Conservative subset of git-check-ref-format. */
export const BRANCH_NAME_PATTERN =
  /^(?![-/.])(?!.*(?:\/\/|\.\.|@\{|\.lock$|\/\.|[/.]$))[A-Za-z0-9._/-]{1,255}$/;

// ------------------------------------------------------------ repositories

export class CreateRepositoryDto {
  @ApiProperty({ example: 'windows-detections' })
  @Matches(REPOSITORY_NAME_PATTERN, { message: 'name is not a valid repository name' })
  name!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ enum: ['PRIVATE', 'PUBLIC'], default: 'PRIVATE' })
  @IsOptional()
  @IsIn(['PRIVATE', 'PUBLIC'])
  visibility?: 'PRIVATE' | 'PUBLIC';

  @ApiPropertyOptional({ default: true, description: 'Create an initial commit (README)' })
  @IsOptional()
  @IsBoolean()
  autoInit?: boolean;

  @ApiPropertyOptional({ default: 'main' })
  @IsOptional()
  @Matches(BRANCH_NAME_PATTERN, { message: 'defaultBranch is not a valid branch name' })
  defaultBranch?: string;
}

export class UpdateRepositoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(REPOSITORY_NAME_PATTERN, { message: 'name is not a valid repository name' })
  name?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ enum: ['PRIVATE', 'PUBLIC'] })
  @IsOptional()
  @IsIn(['PRIVATE', 'PUBLIC'])
  visibility?: 'PRIVATE' | 'PUBLIC';

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(BRANCH_NAME_PATTERN, { message: 'defaultBranch is not a valid branch name' })
  defaultBranch?: string;
}

export class ForkRepositoryDto {
  @ApiProperty({ format: 'uuid', description: 'Target workspace' })
  @IsUUID()
  tenantId!: string;

  @ApiProperty({ format: 'uuid', description: 'Target organization' })
  @IsUUID()
  organizationId!: string;

  @ApiPropertyOptional({ description: 'Defaults to the source name' })
  @IsOptional()
  @Matches(REPOSITORY_NAME_PATTERN, { message: 'name is not a valid repository name' })
  name?: string;
}

export class RepositoryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() owner!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ example: 'acme-soc/windows-detections' }) fullName!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ enum: ['PRIVATE', 'PUBLIC'] }) visibility!: string;
  @ApiProperty({ enum: ['ACTIVE', 'ARCHIVED'] }) status!: string;
  @ApiProperty() defaultBranch!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) forkedFromId!: string | null;
  @ApiProperty({
    example: {
      https: 'http://localhost:13000/git/acme/repo.git',
      ssh: 'ssh://git@localhost:12222/acme/repo.git',
    },
  })
  cloneUrls!: { https: string; ssh: string };
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

// ------------------------------------------------------- branches/commits

export class CreateBranchDto {
  @ApiProperty({ example: 'feature/new-rule' })
  @Matches(BRANCH_NAME_PATTERN, { message: 'name is not a valid branch name' })
  name!: string;

  @ApiProperty({ example: 'main', description: 'Branch, tag or commit to branch from' })
  @IsString()
  @Length(1, 255)
  from!: string;
}

export class CommitsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Branch, tag or commit (default branch if omitted)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  ref?: string;

  @ApiPropertyOptional({ description: 'Only commits touching this file or directory', example: 'rules/windows' })
  @IsOptional()
  @Matches(REPO_PATH_PATTERN, { message: 'path is invalid' })
  path?: string;
}

export class FileListQueryDto {
  @ApiPropertyOptional({ description: 'Branch, tag or commit (default branch if omitted)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  ref?: string;
}

export class FileListDto {
  @ApiProperty() ref!: string;
  @ApiProperty({ type: [String], description: 'Every file path (no directories), sorted' })
  paths!: string[];
  @ApiProperty({ description: 'More than 20 000 files; the list is cut' }) truncated!: boolean;
}

export class CommitFileInputDto {
  @ApiProperty({ example: 'rules/windows/new-rule.yml' })
  @Matches(REPO_PATH_PATTERN, { message: 'path is invalid' })
  @Length(1, 1024)
  path!: string;

  @ApiPropertyOptional({ description: 'File content, base64 encoded (omit when deleting)' })
  @IsOptional()
  @IsBase64()
  @MaxLength(14_000_000)
  content?: string;

  @ApiPropertyOptional({
    description:
      'Blob sha the edit is based on; a different current sha means someone else changed the file (409)',
  })
  @IsOptional()
  @Matches(/^[0-9a-f]{40,64}$/, { message: 'sha is invalid' })
  sha?: string;

  @ApiPropertyOptional({ description: 'Rename: the current path of the file' })
  @IsOptional()
  @Matches(REPO_PATH_PATTERN, { message: 'fromPath is invalid' })
  @Length(1, 1024)
  fromPath?: string;

  @ApiPropertyOptional({ description: 'Delete the file at path (needs sha)' })
  @IsOptional()
  @IsBoolean()
  delete?: boolean;
}

export class CommitFilesDto {
  @ApiProperty({ example: 'main', description: 'Branch the commit is based on' })
  @Matches(BRANCH_NAME_PATTERN, { message: 'branch is not a valid branch name' })
  branch!: string;

  @ApiPropertyOptional({
    description: 'Create this branch for the commit (then open a pull request)',
  })
  @IsOptional()
  @Matches(BRANCH_NAME_PATTERN, { message: 'newBranch is not a valid branch name' })
  newBranch?: string;

  @ApiProperty({ example: 'Add LSASS rule' })
  @Transform(trim)
  @IsString()
  @Length(1, 2000)
  message!: string;

  @ApiProperty({ type: [CommitFileInputDto] })
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CommitFileInputDto)
  files!: CommitFileInputDto[];
}

export class CommittedFilesDto {
  @ApiProperty() commitSha!: string;
  @ApiProperty() branch!: string;
  @ApiProperty({ type: [String] }) paths!: string[];
}

export class RepositorySearchQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Matches name, owner and description', example: 'windows' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: 'Only repositories of this owner (workspace namespace)' })
  @IsOptional()
  @Matches(/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/, { message: 'owner is invalid' })
  owner?: string;
}

export class StateQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['open', 'closed', 'all'], default: 'open' })
  @IsOptional()
  @IsIn(['open', 'closed', 'all'])
  state?: 'open' | 'closed' | 'all';
}

export class UserRefDto {
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) id!: string | null;
  @ApiProperty() username!: string;
}

export class BranchDto {
  @ApiProperty() name!: string;
  @ApiProperty() protected!: boolean;
  @ApiProperty() commitSha!: string;
  @ApiProperty() commitMessage!: string;
}

export class CommitDto {
  @ApiProperty() sha!: string;
  @ApiProperty() message!: string;
  @ApiProperty() authorName!: string;
  @ApiProperty() authorEmail!: string;
  @ApiProperty({ format: 'date-time' }) authoredAt!: string;
  @ApiProperty({ type: UserRefDto, nullable: true }) author!: UserRefDto | null;
  @ApiProperty({ type: [String] }) parents!: string[];
}

export class ContentQueryDto {
  @ApiPropertyOptional({ description: 'Branch, tag or commit (default branch if omitted)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  ref?: string;

  @ApiPropertyOptional({ example: 'rules/credential-access', default: '' })
  @IsOptional()
  @Matches(REPO_PATH_PATTERN, { message: 'path is invalid' })
  path?: string;
}

export class LastCommitDto {
  @ApiProperty() sha!: string;
  @ApiProperty({ description: 'First line of the commit message' }) message!: string;
  @ApiProperty({ format: 'date-time' }) committedAt!: string;
}

export class TreeEntryDto {
  @ApiProperty() name!: string;
  @ApiProperty() path!: string;
  @ApiProperty({ enum: ['file', 'dir', 'symlink', 'submodule'] }) type!: string;
  @ApiProperty() size!: number;
  @ApiProperty({ type: LastCommitDto, nullable: true }) lastCommit!: LastCommitDto | null;
}

export class TreeDto {
  @ApiProperty() ref!: string;
  @ApiProperty() path!: string;
  @ApiProperty({ type: [TreeEntryDto], description: 'Directories first, then files' })
  entries!: TreeEntryDto[];
}

export class BlobDto {
  @ApiProperty() ref!: string;
  @ApiProperty() path!: string;
  @ApiProperty() name!: string;
  @ApiProperty() sha!: string;
  @ApiProperty() size!: number;
  @ApiProperty({ description: 'Binary files are not returned' }) binary!: boolean;
  @ApiProperty({ description: 'Larger than the 1 MiB display limit' }) tooLarge!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'UTF-8 text, null when binary or too large',
  })
  content!: string | null;
  @ApiProperty({ type: LastCommitDto, nullable: true }) lastCommit!: LastCommitDto | null;
}

export class CommitFileDto {
  @ApiProperty() path!: string;
  @ApiProperty({ example: 'modified' }) status!: string;
  @ApiProperty() additions!: number;
  @ApiProperty() deletions!: number;
}

export class DiffDto {
  @ApiProperty({ description: 'Unified diff (git format)' }) diff!: string;
  @ApiProperty({ description: 'Cut at the 2 MiB limit' }) truncated!: boolean;
}

export class CommitDetailDto extends CommitDto {
  @ApiProperty() additions!: number;
  @ApiProperty() deletions!: number;
  @ApiProperty({ type: [CommitFileDto] }) files!: CommitFileDto[];
  @ApiProperty() diff!: string;
  @ApiProperty() diffTruncated!: boolean;
}

export class BranchNameQueryDto {
  @ApiProperty({ example: 'feature/new-rule' })
  @Matches(BRANCH_NAME_PATTERN, { message: 'name is not a valid branch name' })
  name!: string;
}

export class ProtectionPatternQueryDto {
  @ApiProperty({ example: 'main', description: 'Branch name or glob pattern, e.g. release/*' })
  @Matches(/^[A-Za-z0-9._/*-]{1,255}$/, { message: 'pattern is invalid' })
  pattern!: string;
}

export class BranchProtectionDto {
  @ApiProperty({ example: 'main', description: 'Branch name or glob pattern, e.g. release/*' })
  @Matches(/^[A-Za-z0-9._/*-]{1,255}$/, { message: 'pattern is invalid' })
  pattern!: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 10, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  requiredApprovals?: number;

  @ApiPropertyOptional({ default: false, description: 'Allow pushes without a pull request' })
  @IsOptional()
  @IsBoolean()
  allowDirectPush?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  blockOnRejectedReviews?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  dismissStaleApprovals?: boolean;
}

export class BranchProtectionResponseDto {
  @ApiProperty({ example: 'main' }) pattern!: string;
  @ApiProperty() requiredApprovals!: number;
  @ApiProperty() allowDirectPush!: boolean;
  @ApiProperty() blockOnRejectedReviews!: boolean;
  @ApiProperty() dismissStaleApprovals!: boolean;
}

// --------------------------------------------------------- pull requests

export class CreatePullRequestDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 255) title!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(65_535) body?: string;

  @ApiProperty({ example: 'feature/new-rule', description: 'Branch, or "owner:branch" for forks' })
  @Matches(/^(?:[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?:)?[A-Za-z0-9._/-]{1,255}$/, {
    message: 'head is invalid',
  })
  head!: string;

  @ApiProperty({ example: 'main' })
  @Matches(BRANCH_NAME_PATTERN, { message: 'base is not a valid branch name' })
  base!: string;
}

export class UpdatePullRequestDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 255) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(65_535) body?: string;
  @ApiPropertyOptional({ enum: ['open', 'closed'] })
  @IsOptional()
  @IsIn(['open', 'closed'])
  state?: 'open' | 'closed';
}

export class MergePullRequestDto {
  @ApiPropertyOptional({ enum: ['merge', 'squash', 'rebase'], default: 'merge' })
  @IsOptional()
  @IsIn(['merge', 'squash', 'rebase'])
  method?: 'merge' | 'squash' | 'rebase';

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10_000) message?: string;
}

export class ReviewCommentInputDto {
  @ApiProperty({ example: 'rules/windows/lsass_access.yml' })
  @IsString()
  @Length(1, 1024)
  path!: string;
  @ApiProperty() @IsString() @Length(1, 65_535) body!: string;

  @ApiPropertyOptional({ description: 'Line number on the new side of the diff' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  line?: number;

  @ApiPropertyOptional({ description: 'Line number on the old side of the diff' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  oldLine?: number;
}

export class CreateReviewDto {
  @ApiProperty({ enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'] })
  @IsIn(['APPROVE', 'REQUEST_CHANGES', 'COMMENT'])
  event!: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(65_535) body?: string;

  @ApiPropertyOptional({ type: [ReviewCommentInputDto], description: 'Inline comments' })
  @IsOptional()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ReviewCommentInputDto)
  comments?: ReviewCommentInputDto[];
}

export class PullRequestDto {
  @ApiProperty() number!: number;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ enum: ['open', 'closed', 'merged'] }) state!: string;
  @ApiProperty({ type: UserRefDto }) author!: UserRefDto;
  @ApiProperty() head!: string;
  @ApiProperty() headSha!: string;
  @ApiProperty() base!: string;
  @ApiProperty({ description: 'False when there are conflicts with the base branch' })
  mergeable!: boolean;
  @ApiProperty({ nullable: true, type: String }) mergeCommitSha!: string | null;
  @ApiProperty({ type: UserRefDto, nullable: true }) mergedBy!: UserRefDto | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) mergedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ChangedFileDto {
  @ApiProperty() path!: string;
  @ApiProperty() status!: string;
  @ApiProperty() additions!: number;
  @ApiProperty() deletions!: number;
  @ApiProperty({ nullable: true, type: String }) previousPath!: string | null;
}

export class ReviewCommentDto {
  @ApiProperty() id!: number;
  @ApiProperty() path!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ nullable: true, type: Number }) line!: number | null;
  @ApiProperty({ type: UserRefDto }) author!: UserRefDto;
}

export class ReviewDto {
  @ApiProperty() id!: number;
  @ApiProperty({ enum: ['APPROVED', 'REQUEST_CHANGES', 'COMMENT', 'PENDING'] }) state!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ type: UserRefDto }) author!: UserRefDto;
  @ApiProperty() commitSha!: string;
  @ApiProperty({ description: 'Review was made on an older commit' }) stale!: boolean;
  @ApiProperty({ format: 'date-time' }) submittedAt!: string;
  @ApiProperty({ type: [ReviewCommentDto] }) comments!: ReviewCommentDto[];
}

// ---------------------------------------------------------------- issues

export class CreateIssueDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 255) title!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(65_535) body?: string;
}

export class UpdateIssueDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 255) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(65_535) body?: string;
  @ApiPropertyOptional({ enum: ['open', 'closed'] })
  @IsOptional()
  @IsIn(['open', 'closed'])
  state?: 'open' | 'closed';
}

export class CreateCommentDto {
  @ApiProperty() @IsString() @Length(1, 65_535) body!: string;
}

export class IssueDto {
  @ApiProperty() number!: number;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ enum: ['open', 'closed'] }) state!: string;
  @ApiProperty({ type: UserRefDto }) author!: UserRefDto;
  @ApiProperty() comments!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) closedAt!: string | null;
}

export class CommentDto {
  @ApiProperty() id!: number;
  @ApiProperty() body!: string;
  @ApiProperty({ type: UserRefDto }) author!: UserRefDto;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

// ---------------------------------------------------------- credentials

export class CreateGitTokenDto {
  @ApiProperty({ example: 'laptop' }) @Transform(trim) @IsString() @Length(1, 100) name!: string;

  @ApiProperty({
    enum: ['git:read', 'git:write'],
    isArray: true,
    example: ['git:read', 'git:write'],
  })
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(['git:read', 'git:write'], { each: true })
  scopes!: ('git:read' | 'git:write')[];

  @ApiPropertyOptional({ minimum: 1, maximum: 365, default: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  expiresInDays?: number;
}

export class GitTokenDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ example: 'sep_git_AbCd' }) displayPrefix!: string;
  @ApiProperty({ type: [String] }) scopes!: string[];
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) lastUsedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class CreatedGitTokenDto extends GitTokenDto {
  @ApiProperty({ description: 'Shown once. Use as the password for Git over HTTPS.' })
  token!: string;
}

export class CreateSshKeyDto {
  @ApiProperty({ example: 'work laptop' })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  title!: string;
  @ApiProperty({ example: 'ssh-ed25519 AAAAC3Nz... user@host' })
  @Transform(trim)
  @IsString()
  @MaxLength(16_384)
  publicKey!: string;
}

export class SshKeyDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ example: 'SHA256:...' }) fingerprint!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

// ------------------------------------------------------------ transfer

export class TransferRepositoryDto {
  @ApiProperty({ format: 'uuid', description: 'Target workspace (may be the same workspace)' })
  @IsUUID()
  tenantId!: string;

  @ApiProperty({ format: 'uuid', description: 'Target organization' })
  @IsUUID()
  organizationId!: string;
}

// ------------------------------------------------------ labels/milestones

const COLOR_PATTERN = /^#?[0-9a-fA-F]{6}$/;

export class CreateLabelDto {
  @ApiProperty({ example: 'false-positive' })
  @Transform(trim)
  @IsString()
  @Length(1, 50)
  name!: string;
  @ApiProperty({ example: '#d73a4a' })
  @Matches(COLOR_PATTERN, { message: 'color must be a hex colour' })
  color!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) description?: string;
}

export class UpdateLabelDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 50) name?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(COLOR_PATTERN, { message: 'color must be a hex colour' })
  color?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) description?: string;
}

export class SetLabelsDto {
  @ApiProperty({ type: [Number], description: 'Replaces all labels of the issue / pull request' })
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(1, { each: true })
  labelIds!: number[];
}

export class LabelDto {
  @ApiProperty() id!: number;
  @ApiProperty() name!: string;
  @ApiProperty({ example: '#d73a4a' }) color!: string;
  @ApiProperty() description!: string;
}

export class CreateMilestoneDto {
  @ApiProperty() @Transform(trim) @IsString() @Length(1, 100) title!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  dueOn?: string;
}

export class UpdateMilestoneDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 100) title?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  dueOn?: string;
  @ApiPropertyOptional({ enum: ['open', 'closed'] })
  @IsOptional()
  @IsIn(['open', 'closed'])
  state?: 'open' | 'closed';
}

export class MilestoneDto {
  @ApiProperty() id!: number;
  @ApiProperty() title!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ enum: ['open', 'closed'] }) state!: string;
  @ApiProperty() openIssues!: number;
  @ApiProperty() closedIssues!: number;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) dueOn!: string | null;
}

export class MilestoneQueryDto {
  @ApiPropertyOptional({ enum: ['open', 'closed', 'all'], default: 'open' })
  @IsOptional()
  @IsIn(['open', 'closed', 'all'])
  state?: 'open' | 'closed' | 'all';
}

export class SetMilestoneDto {
  @ApiProperty({ nullable: true, type: Number, description: 'Milestone id, or null to clear' })
  @IsOptional()
  @IsInt()
  @Min(1)
  milestoneId!: number | null;
}

// ------------------------------------------------------- tags/releases

export class CreateTagDto {
  @ApiProperty({ example: 'v1.0.0' })
  @Matches(BRANCH_NAME_PATTERN, { message: 'name is not a valid tag name' })
  name!: string;
  @ApiProperty({ example: 'main' }) @IsString() @Length(1, 255) target!: string;
  @ApiPropertyOptional({ description: 'Annotated tag message' })
  @IsOptional()
  @IsString()
  @MaxLength(10_000)
  message?: string;
}

export class TagNameQueryDto {
  @ApiProperty()
  @Matches(BRANCH_NAME_PATTERN, { message: 'name is not a valid tag name' })
  name!: string;
}

export class TagDto {
  @ApiProperty() name!: string;
  @ApiProperty() commitSha!: string;
  @ApiProperty() message!: string;
}

export class CreateReleaseDto {
  @ApiProperty({ example: 'v1.0.0' })
  @Matches(BRANCH_NAME_PATTERN, { message: 'tag is not a valid tag name' })
  tag!: string;
  @ApiPropertyOptional({ description: 'Branch/commit used if the tag does not exist yet' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  target?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(255) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(65_535) body?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() draft?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() prerelease?: boolean;
}

export class UpdateReleaseDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(255) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(65_535) body?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() draft?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() prerelease?: boolean;
}

export class ReleaseDto {
  @ApiProperty() id!: number;
  @ApiProperty() tag!: string;
  @ApiProperty() name!: string;
  @ApiProperty() body!: string;
  @ApiProperty() draft!: boolean;
  @ApiProperty() prerelease!: boolean;
  @ApiProperty({ type: UserRefDto }) author!: UserRefDto;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) publishedAt!: string | null;
}

// ------------------------------------------------------------------ wiki

/** Wiki page names/titles: no path separators and no control characters. */
// eslint-disable-next-line no-control-regex -- control characters are rejected on purpose
const SAFE_PAGE_NAME = /^[^/\\\u0000-\u001f]+$/;

export class WikiPageQueryDto {
  @ApiProperty({ description: 'Page identifier (slug returned by the list endpoint)' })
  @IsString()
  @Length(1, 255)
  @Matches(SAFE_PAGE_NAME, { message: 'page is invalid' })
  page!: string;
}

export class CreateWikiPageDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  @Matches(SAFE_PAGE_NAME, { message: 'title is invalid' })
  title!: string;
  @ApiProperty({ description: 'Markdown' }) @IsString() @MaxLength(512_000) content!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) message?: string;
}

export class UpdateWikiPageDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  @Matches(SAFE_PAGE_NAME, { message: 'title is invalid' })
  title?: string;
  @ApiProperty({ description: 'Markdown' }) @IsString() @MaxLength(512_000) content!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) message?: string;
}

export class WikiPageSummaryDto {
  @ApiProperty() page!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ nullable: true, type: String }) lastCommitSha!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) updatedAt!: string | null;
}

export class WikiPageDto extends WikiPageSummaryDto {
  @ApiProperty({ description: 'Markdown' }) content!: string;
}

// ----------------------------------------------------- stars/watch/inbox

export class StarStatusDto {
  @ApiProperty() starred!: boolean;
}

export class WatchStatusDto {
  @ApiProperty() watching!: boolean;
}

export class NotificationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Include read notifications', default: false })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  all?: boolean;
}

export class NotificationDto {
  @ApiProperty() id!: number;
  @ApiProperty() unread!: boolean;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ example: { type: 'Issue', title: 'False positives', state: 'open' } })
  subject!: { type: string; title: string; state: string };
  @ApiProperty({
    nullable: true,
    example: { id: 'uuid', tenantId: 'uuid', fullName: 'acme/rules' },
  })
  repository!: { id: string; tenantId: string; fullName: string } | null;
}
