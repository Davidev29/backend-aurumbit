import { allowedStaffEmails, staffRolesForEmail } from './staff-roles';

describe('staffRolesForEmail', () => {
  const prev = process.env.ADMIN_STAFF_EMAILS;
  afterEach(() => {
    if (prev === undefined) delete process.env.ADMIN_STAFF_EMAILS;
    else process.env.ADMIN_STAFF_EMAILS = prev;
  });

  it('sem allowlist não concede nada a ninguém', () => {
    delete process.env.ADMIN_STAFF_EMAILS;
    expect(staffRolesForEmail('staff@aurum.test')).toEqual([]);
  });

  it('e-mail fora da allowlist (ou ausente) não ganha papel', () => {
    process.env.ADMIN_STAFF_EMAILS = 'staff@aurum.test';
    expect(staffRolesForEmail('cliente@aurum.test')).toEqual([]);
    expect(staffRolesForEmail(null)).toEqual([]);
    expect(staffRolesForEmail(undefined)).toEqual([]);
  });

  it('e-mail na allowlist ganha STAFF_ADMIN + permissões (case/espaço normalizados)', () => {
    process.env.ADMIN_STAFF_EMAILS = ' Staff@Aurum.test , outro@x.test ';
    const roles = staffRolesForEmail('staff@aurum.test');
    expect(roles).toContain('STAFF_ADMIN');
    expect(roles).toContain('billing.manage');
    expect(roles).toContain('finance.manage');
    expect(roles).toContain('finance.read');
    expect(roles).toContain('product.manage');
  });

  it('allowedStaffEmails normaliza e descarta vazios', () => {
    process.env.ADMIN_STAFF_EMAILS = ' a@x.test , ,b@x.test ';
    expect([...allowedStaffEmails()].sort()).toEqual(['a@x.test', 'b@x.test']);
  });
});
