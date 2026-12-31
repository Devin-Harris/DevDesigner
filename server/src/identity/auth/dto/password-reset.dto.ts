import { IsBoolean, IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { ResetPasswordDto as ResetPasswordDtoShape } from '@devdesigner/shared';

/** Body for POST /auth/password-reset. */
export class RequestPasswordResetDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

/** Body for POST /auth/password-reset/check. */
export class CheckPasswordResetDto {
  @IsString()
  @MaxLength(300)
  token!: string;
}

/** Body for POST /auth/password-reset/confirm. */
export class ResetPasswordDto extends CheckPasswordResetDto implements ResetPasswordDtoShape {
  @IsString()
  @MinLength(8)
  @MaxLength(200)
  password!: string;

  @IsOptional()
  @IsBoolean()
  revokeTokens?: boolean;
}
