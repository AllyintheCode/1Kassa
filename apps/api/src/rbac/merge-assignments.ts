export interface AssignmentInput {
  branchId: string | null;
  permissions: string[];
}

export interface MergedAccess {
  permissions: string[];
  /** null = all branches */
  branchIds: string[] | null;
}

/**
 * Union of permissions over all role assignments.
 * Branch scope: any company-wide assignment (branchId = null) grants all branches;
 * otherwise the user is limited to the union of assigned branches.
 */
export function mergeAssignments(assignments: AssignmentInput[]): MergedAccess {
  const permissions = new Set<string>();
  const branches = new Set<string>();
  let companyWide = false;
  for (const a of assignments) {
    for (const p of a.permissions) permissions.add(p);
    if (a.branchId === null) companyWide = true;
    else branches.add(a.branchId);
  }
  return {
    permissions: [...permissions].sort(),
    branchIds: companyWide ? null : [...branches].sort(),
  };
}
