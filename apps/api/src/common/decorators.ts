import { SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '@birkassa/contracts';

export const IS_PUBLIC = 'isPublic';
export const NO_TENANT = 'noTenant';
export const REQUIRED_PERMISSIONS = 'requiredPermissions';

/** Route needs no authentication. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Authenticated route that does not operate inside a company (no X-Company-Id). */
export const NoTenant = () => SetMetadata(NO_TENANT, true);

/** All listed permissions are required in the active company. */
export const RequirePermissions = (...codes: PermissionCode[]) => SetMetadata(REQUIRED_PERMISSIONS, codes);
