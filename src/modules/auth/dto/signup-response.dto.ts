import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SignupResponseDto {
  @ApiProperty({
    description:
      'True: the user is signed in (session cookie set), use accessToken. ' +
      'False: the account exists but sign-in failed; show the sign-in form.',
  })
  signedIn: boolean;

  @ApiPropertyOptional({
    description: 'Send as `Authorization: Bearer <token>`',
  })
  accessToken?: string;

  @ApiPropertyOptional({
    description: 'Seconds until the access token expires',
  })
  expiresIn?: number;
}
