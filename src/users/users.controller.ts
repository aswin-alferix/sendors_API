import { Controller, Get } from '@nestjs/common';
import type { RequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/roles';
import { UsersService } from './users.service';

@Roles('admin')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** Other admins, for "share contacts with…". Only names and emails. */
  @Get('admins')
  async admins(@CurrentUser() user: RequestUser) {
    const admins = await this.users.listByRole('admin', user.id);
    return {
      items: admins.map((u) => ({ id: u.id, name: u.name, email: u.email })),
    };
  }
}
