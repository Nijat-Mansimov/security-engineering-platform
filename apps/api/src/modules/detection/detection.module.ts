import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { GitModule } from '../git/git.module';
import { AttackCatalogService } from './attack-catalog.service';
import { CoverageService } from './coverage.service';
import { DetectionEventsService } from './detection-events.service';
import {
  MitreController,
  PublicRulesController,
  RepositoryRulesController,
  TenantRulesController,
} from './detection.controllers';
import { RuleSearchService } from './rule-search.service';
import { RulesService } from './rules.service';

/** Detection management (ADR-0013). */
@Module({
  imports: [AuditModule, AuthorizationModule, GitModule],
  controllers: [
    RepositoryRulesController,
    TenantRulesController,
    PublicRulesController,
    MitreController,
  ],
  providers: [
    AttackCatalogService,
    DetectionEventsService,
    RulesService,
    RuleSearchService,
    CoverageService,
  ],
})
export class DetectionModule {}
