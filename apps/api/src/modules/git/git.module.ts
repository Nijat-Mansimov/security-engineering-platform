import { Module } from '@nestjs/common';
import { AesGcmSecretCipher } from '@sep/crypto';
import { API_CONFIG, type ApiConfig } from '../../config/api-config';
import { AuditModule } from '../audit/audit.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { CollaborationService } from './collaboration.service';
import { ForgejoWebhookController } from './forgejo-webhook.controller';
import { GitAccessSyncService } from './git-access-sync.service';
import {
  GitCredentialsController,
  IssuesController,
  PullRequestsController,
  RepositoriesController,
  RepositoryContentController,
} from './git.controllers';
import { GitCredentialsService } from './git-credentials.service';
import {
  LabelsMilestonesController,
  NotificationsController,
  RepositoryTransferController,
  StarsWatchController,
  TagsReleasesController,
  WikiController,
} from './git-extras.controllers';
import { RepositoryExtrasService } from './repository-extras.service';
import { SocialService } from './social.service';
import { GitGatewayService } from './git-gateway.service';
import { GitInfrastructureService, SECRET_CIPHER } from './git-infrastructure.service';
import { RepositoriesService } from './repositories.service';
import { RepositoryContentService } from './repository-content.service';
import { UserDirectoryService } from './user-directory.service';

/** Git hosting integration (ADR-0008, ADR-0012). */
@Module({
  imports: [AuditModule, AuthorizationModule],
  controllers: [
    RepositoriesController,
    RepositoryContentController,
    PullRequestsController,
    IssuesController,
    GitCredentialsController,
    ForgejoWebhookController,
    RepositoryTransferController,
    LabelsMilestonesController,
    TagsReleasesController,
    WikiController,
    StarsWatchController,
    NotificationsController,
  ],
  providers: [
    {
      provide: SECRET_CIPHER,
      inject: [API_CONFIG],
      useFactory: (config: ApiConfig) =>
        AesGcmSecretCipher.fromHexKey(config.SECRETS_ENCRYPTION_KEY),
    },
    GitInfrastructureService,
    GitAccessSyncService,
    UserDirectoryService,
    RepositoriesService,
    RepositoryContentService,
    CollaborationService,
    GitCredentialsService,
    GitGatewayService,
    RepositoryExtrasService,
    SocialService,
  ],
  exports: [GitGatewayService, GitInfrastructureService],
})
export class GitModule {}
