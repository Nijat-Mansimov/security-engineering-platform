import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
export const NAME_ID_FORMATS = [
  'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
  'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
] as const;

export class UpsertSsoConnectionDto {
  @ApiProperty({ example: 'Acme Corp SSO' })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  displayName!: string;

  @ApiProperty({ example: 'https://idp.acme.example/saml/metadata' })
  @IsString()
  @Length(1, 512)
  idpEntityId!: string;

  @ApiProperty({ example: 'https://idp.acme.example/saml/sso' })
  @Matches(/^https:\/\/[^\s]{1,2040}$/)
  ssoUrl!: string;

  @ApiProperty({ description: 'IdP signing certificate (PEM)' })
  @IsString()
  @Length(100, 16384)
  signingCertificate!: string;

  @ApiPropertyOptional({ enum: NAME_ID_FORMATS })
  @IsOptional()
  @IsIn(NAME_ID_FORMATS)
  nameIdFormat?: (typeof NAME_ID_FORMATS)[number];

  @ApiPropertyOptional({ type: [String], example: ['acme.example'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @Matches(/^[a-z0-9.-]{1,253}$/, { each: true })
  allowedDomains?: string[];

  @ApiPropertyOptional({
    default: false,
    description: 'Require members to sign in through this IdP',
  })
  @IsOptional()
  @IsBoolean()
  enforced?: boolean;

  @ApiPropertyOptional({
    default: true,
    description: 'Owners may still sign in otherwise (break-glass)',
  })
  @IsOptional()
  @IsBoolean()
  ownerBypass?: boolean;
}

export class UpdateSecurityPolicyDto {
  @ApiProperty()
  @IsBoolean()
  requireMfa!: boolean;

  @ApiPropertyOptional({ type: [String], description: 'acr values accepted as MFA' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(/^[A-Za-z0-9:._-]{1,64}$/, { each: true })
  acceptedAcr?: string[];
}

export class CreateScimTokenDto {
  @ApiProperty({ example: 'okta' })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 730 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(730)
  expiresInDays?: number;
}

export class ScimNoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(10)
  note?: string;
}
