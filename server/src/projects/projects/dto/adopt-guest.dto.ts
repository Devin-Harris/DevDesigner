import { IsString, MaxLength } from 'class-validator';

/** Body for POST /projects/adopt-guest: a guest id an older client kept in localStorage. */
export class AdoptGuestDto {
  @IsString()
  @MaxLength(64)
  guestId!: string;
}
