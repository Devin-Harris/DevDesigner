import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { ChangePasswordDto as ChangePasswordDtoShape } from '@devdesigner/shared';

/** Body for POST /auth/password. */
export class ChangePasswordDto implements ChangePasswordDtoShape {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  currentPassword?: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  newPassword!: string;
}
