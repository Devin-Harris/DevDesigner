import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, type JwtSignOptions } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './user.entity';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { OptionalAuthGuard } from './optional-auth.guard';
import { ApiToken } from './api-token.entity';
import { ApiTokenService } from './api-token.service';
import { AdminModule } from '../admin/admin.module';
import { MailModule } from '../../platform/mail/mail.module';
import { PasswordResetController } from './password-reset.controller';
import { PasswordResetService } from './password-reset.service';
import { OAuthController } from './oauth/oauth.controller';
import { OAuthService } from './oauth/oauth.service';

/**
 * Owner authentication (BUILD_INSTRUCTIONS.md sections 5 and 6).
 *
 * Registers the User repository, configures the JWT signer/verifier from env,
 * and installs OptionalAuthGuard globally (APP_GUARD) so every request carries
 * the resolved caller (or null) without any route being forced to log in.
 * Sharing stays anonymous regardless of owner auth.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([User, ApiToken]),
    AdminModule,
    MailModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET', 'change-me-in-production'),
        // jsonwebtoken types the duration as a template literal ("7d"); the env value is validated as text.
        signOptions: { algorithm: 'HS256', expiresIn: config.get<string>('JWT_EXPIRES_IN', '7d') as JwtSignOptions['expiresIn'] },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController, OAuthController, PasswordResetController],
  providers: [AuthService, ApiTokenService, OAuthService, PasswordResetService, { provide: APP_GUARD, useClass: OptionalAuthGuard }],
  exports: [AuthService, ApiTokenService],
})
export class AuthModule {}
