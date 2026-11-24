import { Global, Module } from '@nestjs/common';
import { PasswordHasherService } from './crypto/password-hasher.service';
import { TokenCipherService } from './crypto/token-cipher.service';

@Global()
@Module({
  providers: [PasswordHasherService, TokenCipherService],
  exports: [PasswordHasherService, TokenCipherService],
})
export class CommonModule {}
