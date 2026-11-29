import { Body, Controller, Get, Injectable, Module, Patch } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { updateCompanySchema, type CompanyDto, type MembershipDto, type UpdateCompanyInput } from '@birkassa/contracts';
import type { Company } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthModule } from '../auth/auth.module';
import { AuthService } from '../auth/auth.service';
import type { AppCls } from '../common/context';
import { NoTenant, RequirePermissions } from '../common/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { TenantDb } from '../prisma/tenant-db.service';

export function toCompanyDto(c: Company): CompanyDto {
  return {
    id: c.id,
    name: c.name,
    legalName: c.legalName,
    voen: c.voen,
    legalAddress: c.legalAddress,
    phone: c.phone,
    email: c.email,
    website: c.website,
    vatStatus: c.vatStatus,
    currency: c.currency,
    timezone: c.timezone,
    locale: c.locale,
    status: c.status,
  };
}

@Injectable()
export class CompaniesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  current(): Promise<CompanyDto> {
    return this.db.run(async (tx) => toCompanyDto(await tx.company.findUniqueOrThrow({ where: { id: this.db.companyId } })));
  }

  update(input: UpdateCompanyInput): Promise<CompanyDto> {
    return this.db.run(async (tx) => {
      const before = await tx.company.findUniqueOrThrow({ where: { id: this.db.companyId } });
      const after = await tx.company.update({ where: { id: before.id }, data: input });
      await this.audit.record(tx, {
        action: 'company.updated',
        module: 'company',
        entityType: 'Company',
        entityId: after.id,
        before: toCompanyDto(before),
        after: toCompanyDto(after),
      });
      return toCompanyDto(after);
    });
  }
}

@Controller('companies')
export class CompaniesController {
  constructor(
    private readonly companies: CompaniesService,
    private readonly auth: AuthService,
    private readonly cls: ClsService<AppCls>,
  ) {}

  /** Companies the current user belongs to (company switcher). */
  @NoTenant()
  @Get()
  async mine(): Promise<MembershipDto[]> {
    return (await this.auth.me(this.cls.get('userId')!)).memberships;
  }

  @Get('current')
  @RequirePermissions('company.read')
  current(): Promise<CompanyDto> {
    return this.companies.current();
  }

  @Patch('current')
  @RequirePermissions('company.manage')
  update(@Body(new ZodPipe(updateCompanySchema)) body: UpdateCompanyInput): Promise<CompanyDto> {
    return this.companies.update(body);
  }
}

@Module({ imports: [AuthModule], controllers: [CompaniesController], providers: [CompaniesService] })
export class CompaniesModule {}
