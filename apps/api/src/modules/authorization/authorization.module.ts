import { Module } from '@nestjs/common';
import { AuthorizationService } from './authorization.service';
import { RolesController } from './roles.controller';

@Module({
  controllers: [RolesController],
  providers: [AuthorizationService],
  exports: [AuthorizationService],
})
export class AuthorizationModule {}
