import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import type {
  PatchThemesDto as IPatchThemesDto,
  SlideTheme,
  UpdateThemesDto as IUpdateThemesDto,
} from '@devdesigner/shared';
import { SlideThemeDto } from '../../canvas/elements/dto/slide.dto';

/** Body for PUT /projects/:projectId/themes: the whole custom theme library. */
export class UpdateThemesDto implements IUpdateThemesDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SlideThemeDto)
  themes!: SlideTheme[];
}

/** Body for PATCH /projects/:projectId/themes: records to upsert and ids to drop. */
export class PatchThemesDto implements IPatchThemesDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SlideThemeDto)
  upsert?: SlideTheme[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  remove?: string[];
}
