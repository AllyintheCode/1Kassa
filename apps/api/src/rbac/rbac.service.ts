import { Global, Injectable, Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { mergeAssignments, type MergedAccess } from './merge-assignments';

export interface EffectiveAccess extends MergedAccess {
  userCompanyId: string;
}

@Injectable()
export class RbacService {
  constructor(private readonly prisma: PrismaService) {}

  /** Loads the user's effective access in a company; null if not an active member. Always server-side. */
  async resolve(userId: string, companyId: string): Promise<EffectiveAccess | null> {
    return this.prisma.withContext({ companyId, userId }, async (tx) => {
      const membership = await tx.userCompany.findUnique({
        where: { userId_companyId: { userId, companyId } },
        include: {
          company: { select: { status: true } },
          roleAssignments: { include: { role: { include: { permissions: { select: { permissionCode: true } } } } } },
        },
      });
      if (!membership || membership.status !== 'ACTIVE' || membership.company.status !== 'ACTIVE') return null;
      return {
        userCompanyId: membership.id,
        ...mergeAssignments(
          membership.roleAssignments.map((a) => ({
            branchId: a.branchId,
            permissions: a.role.permissions.map((p) => p.permissionCode),
          })),
        ),
      };
    });
  }
}

@Global()
@Module({ providers: [RbacService], exports: [RbacService] })
export class RbacModule {}
