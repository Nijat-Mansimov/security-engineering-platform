import { Module } from '@nestjs/common';
import { AuthorizationModule } from '../authorization/authorization.module';
import { ContributionsService } from './contributions.service';
import { UsersController } from './users.controller';

@Module({
  imports: [AuthorizationModule],
  controllers: [UsersController],
  providers: [ContributionsService],
})
export class UsersModule {}
