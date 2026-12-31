import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** Body for POST /projects/:projectId/versions. */
export class CreateVersionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;
}

/** Body for PATCH /projects/:projectId/versions/:versionId; null takes the name away. */
export class RenameVersionDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string | null;
}
