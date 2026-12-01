import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import {
  ConversionsController,
  ConverterCatalogController,
  FieldMappingsController,
} from './conversions.controllers';
import { ConversionsService } from './conversions.service';
import { FieldMappingsService } from './field-mappings.service';

/** Query conversions and field mappings (ADR-0014). */
@Module({
  imports: [AuditModule, AuthorizationModule],
  controllers: [ConversionsController, FieldMappingsController, ConverterCatalogController],
  providers: [ConversionsService, FieldMappingsService],
  exports: [ConversionsService],
})
export class ConversionsModule {}
