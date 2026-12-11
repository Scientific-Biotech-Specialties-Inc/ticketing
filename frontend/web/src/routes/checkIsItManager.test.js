import { describe, it, expect } from 'vitest';
import { checkIsItManager as routeCheck, checkIsServiceManager, checkIsEmployee } from './PrivateRoute';
import { checkIsItManager as authCheck } from '@/context/AuthContext';

// PrivateRoute picks the portal and AuthContext labels the user; both must agree on who the IT lead is.
describe.each([
  ['PrivateRoute', routeCheck],
  ['AuthContext', authCheck],
])('checkIsItManager (%s)', (_name, checkIsItManager) => {
  it('recognises an IT lead by position level even when the role name is not a manager role', () => {
    expect(checkIsItManager({ role: 'IT Support', department: 'IT', position_level: 'Manager' })).toBe(true);
  });

  it('still recognises the manager role names', () => {
    expect(checkIsItManager({ role: 'IT Manager', department: 'IT' })).toBe(true);
    expect(checkIsItManager({ role: 'Team Manager', department: 'IT Support' })).toBe(true);
  });

  it('does not treat IT staff or IT admins as the IT lead', () => {
    expect(checkIsItManager({ role: 'IT Support', department: 'IT', position_level: 'Staff' })).toBe(false);
    expect(checkIsItManager({ role: 'IT Admin', department: 'IT', position_level: 'Manager' })).toBe(false);
  });

  it('does not match departments that merely contain the letters "it"', () => {
    expect(checkIsItManager({ role: 'Facilities Manager', department: 'Facilities', position_level: 'Manager' })).toBe(false);
  });
});

describe('portal choice for leads', () => {
  it('sends an IT lead with position level Manager to the IT lead portal, not the employee portal', () => {
    const lead = { role: 'IT Support', department: 'IT', position_level: 'Manager' };
    expect(routeCheck(lead)).toBe(true);
    expect(checkIsEmployee(lead)).toBe(false);
  });

  it('sends a Facilities manager to the Service lead portal', () => {
    const lead = { role: 'Facilities Manager', department: 'Facilities', position_level: 'Manager' };
    expect(routeCheck(lead)).toBe(false);
    expect(checkIsServiceManager(lead)).toBe(true);
  });
});
