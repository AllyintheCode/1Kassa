import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma, type Branch } from '@prisma/client';
import {
  createBranchSchema,
  listQuerySchema,
  updateBranchSchema,
  type BranchDto,
  type CreateBranchInput,
  type ListQuery,
  type UpdateBranchInput,
} from '@birkassa/contracts';
import { AuditService } from '../audit/audit.service';
import { RequirePermissions } from '../common/decorators';
import { Paged } from '../common/envelope';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { TenantDb } from '../prisma/tenant-db.service';

export function toBranchDto(b: Branch): BranchDto {
  return {
    id: b.id,
    code: b.code,
    name: b.name,
    address: b.address,
    phone: b.phone,
    email: b.email,
    status: b.status,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

const codeConflict = () => Errors.conflict('BRANCH_CODE_EXISTS', 'Bu kodla filial artıq mövcuddur');
const notFound = () => Errors.notFound('BRANCH_NOT_FOUND', 'Filial tapılmadı');

@Injectable()
export class BranchesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  /** RLS already isolates the tenant; companyId and branch scope are also applied here (defence in depth). */
  private scope(): Prisma.BranchWhereInput {
    const ids = this.db.branchScope;
    return { companyId: this.db.companyId, ...(ids ? { id: { in: ids } } : {}) };
  }

  async list(q: ListQuery): Promise<Paged<BranchDto>> {
    const where: Prisma.BranchWhereInput = {
      ...this.scope(),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [total, rows] = await this.db.run((tx) =>
      Promise.all([
        tx.branch.count({ where }),
        tx.branch.findMany({ where, orderBy: { code: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      ]),
    );
    return new Paged(rows.map(toBranchDto), q.page, q.pageSize, total);
  }

  async get(id: string): Promise<BranchDto> {
    // AND (not object spread): spreading `id` would overwrite the scope's `id: { in: [...] }`.
    const b = await this.db.run((tx) => tx.branch.findFirst({ where: { AND: [this.scope(), { id }] } }));
    if (!b) throw notFound();
    return toBranchDto(b);
  }

  async create(input: CreateBranchInput): Promise<BranchDto> {
    try {
      return await this.db.run(async (tx) => {
        const b = await tx.branch.create({
          data: {
            companyId: this.db.companyId,
            code: input.code,
            name: input.name,
            address: input.address ?? null,
            phone: input.phone ?? null,
            email: input.email ?? null,
          },
        });
        await this.audit.record(tx, { action: 'branch.created', module: 'branches', entityType: 'Branch', entityId: b.id, after: toBranchDto(b) });
        return toBranchDto(b);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw codeConflict();
      throw e;
    }
  }

  async update(id: string, input: UpdateBranchInput): Promise<BranchDto> {
    try {
      return await this.db.run(async (tx) => {
        const before = await tx.branch.findFirst({ where: { AND: [this.scope(), { id }] } });
        if (!before) throw notFound();
        const after = await tx.branch.update({ where: { id }, data: input });
        await this.audit.record(tx, {
          action: 'branch.updated',
          module: 'branches',
          entityType: 'Branch',
          entityId: id,
          before: toBranchDto(before),
          after: toBranchDto(after),
        });
        return toBranchDto(after);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw codeConflict();
      throw e;
    }
  }
}

@Controller('branches')
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Get()
  @RequirePermissions('branches.read')
  list(@Query(new ZodPipe(listQuerySchema)) q: ListQuery): Promise<Paged<BranchDto>> {
    return this.branches.list(q);
  }

  @Get(':id')
  @RequirePermissions('branches.read')
  get(@Param('id', new ParseUUIDPipe()) id: string): Promise<BranchDto> {
    return this.branches.get(id);
  }

  @Post()
  @RequirePermissions('branches.manage')
  create(@Body(new ZodPipe(createBranchSchema)) body: CreateBranchInput): Promise<BranchDto> {
    return this.branches.create(body);
  }

  @Patch(':id')
  @RequirePermissions('branches.manage')
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(updateBranchSchema)) body: UpdateBranchInput,
  ): Promise<BranchDto> {
    return this.branches.update(id, body);
  }
}

@Module({ controllers: [BranchesController], providers: [BranchesService] })
export class BranchesModule {}
