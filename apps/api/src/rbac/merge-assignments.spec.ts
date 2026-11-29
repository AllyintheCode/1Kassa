import { mergeAssignments } from './merge-assignments';

describe('mergeAssignments', () => {
  it('unions permissions across roles', () => {
    const r = mergeAssignments([
      { branchId: null, permissions: ['sales.read', 'branches.read'] },
      { branchId: null, permissions: ['sales.read', 'pos.sell'] },
    ]);
    expect(r.permissions).toEqual(['branches.read', 'pos.sell', 'sales.read']);
    expect(r.branchIds).toBeNull();
  });

  it('limits to assigned branches when every assignment is branch-scoped', () => {
    const r = mergeAssignments([
      { branchId: 'b2', permissions: ['pos.sell'] },
      { branchId: 'b1', permissions: ['pos.sell'] },
    ]);
    expect(r.branchIds).toEqual(['b1', 'b2']);
  });

  it('a company-wide assignment grants all branches', () => {
    const r = mergeAssignments([
      { branchId: 'b1', permissions: ['pos.sell'] },
      { branchId: null, permissions: ['reports.read'] },
    ]);
    expect(r.branchIds).toBeNull();
  });

  it('no assignments means no permissions and no branches', () => {
    expect(mergeAssignments([])).toEqual({ permissions: [], branchIds: [] });
  });
});
