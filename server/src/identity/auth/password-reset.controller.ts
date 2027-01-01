import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { CurrentUserResponse, PasswordResetInfo } from '@devdesigner/shared';
import { Public } from '../../collaboration/access/access-policy';
import { RateLimit } from '../../platform/throttle/rate-limit';
import { AUTH_COOKIE } from './auth.types';
import { sessionCookieOptions } from './cookies';
import { CheckPasswordResetDto, RequestPasswordResetDto, ResetPasswordDto } from './dto/password-reset.dto';
import { PasswordResetService } from './password-reset.service';

/** "Forgot password": ask for a link, look at what a link is for, set the new password. */
@Controller('auth/password-reset')
export class PasswordResetController {
  constructor(
    private readonly resets: PasswordResetService,
    private readonly config: ConfigService,
  ) {}

  /** Whether the sign-in dialog should offer it (this server can send email). */
  @Get()
  @Public()
  available(): { available: boolean } {
    return { available: this.resets.available };
  }

  /** Always 204: whether the address has an account is not anyone's business. */
  @Post()
  @Public()
  @RateLimit('passwordReset')
  @HttpCode(HttpStatus.NO_CONTENT)
  request(@Body() dto: RequestPasswordResetDto): void {
    this.resets.request(dto.email);
  }

  @Post('check')
  @Public()
  @RateLimit('login')
  @HttpCode(HttpStatus.OK)
  check(@Body() dto: CheckPasswordResetDto): Promise<PasswordResetInfo> {
    return this.resets.check(dto.token);
  }

  @Post('confirm')
  @Public()
  @RateLimit('login')
  @HttpCode(HttpStatus.OK)
  async confirm(
    @Body() dto: ResetPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CurrentUserResponse> {
    const session = await this.resets.reset(dto.token, dto.password, {
      revokeTokens: dto.revokeTokens === true,
      clientIp: req.ip,
    });
    res.cookie(AUTH_COOKIE, session.token, sessionCookieOptions(this.config));
    return session.user;
  }
}
