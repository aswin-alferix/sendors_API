import { Body, Controller, Patch } from '@nestjs/common';
import type { RequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UpdateMyProfileDto } from './dto/update-my-profile.dto';
import { UsersService } from './users.service';

/**
 * The signed-in user's own profile. Deliberately separate from
 * UsersController, which is admin-only (@Roles('admin')): every signed-in
 * user may edit their own details. The user id always comes from the token.
 */
@Controller('users')
export class MyProfileController {
  constructor(private readonly users: UsersService) {}

  /** Same response shape as GET /auth/me. Request bodies are never logged. */
  @Patch('me')
  async update(
    @CurrentUser() user: RequestUser,
    @Body() dto: UpdateMyProfileDto,
  ) {
    return { user: await this.users.updateMyProfile(user.id, dto) };
  }
}
