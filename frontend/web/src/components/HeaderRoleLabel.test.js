import { describe, it, expect, vi } from 'vitest';
vi.mock('@/services/ticketService', () => ({}));
vi.mock('@/services/configurationService', () => ({ getSystemStatus: vi.fn() }));
import { headerRoleLabel, headerDisplayName } from './Header';

describe('headerDisplayName', () => {
  it('uses client_name when a customer payload has no name field', () => {
    expect(headerDisplayName({ id: 9, client_name: "St. Luke's Medical Center", email: 'a@b.test' })).toBe("St. Luke's Medical Center");
  });

  it('uses name or falls back to first_name + last_name, then User', () => {
    expect(headerDisplayName({ name: 'Jane Doe' })).toBe('Jane Doe');
    expect(headerDisplayName({ first_name: 'Juan', last_name: 'Dela Cruz' })).toBe('Juan Dela Cruz');
    expect(headerDisplayName(null)).toBe('User');
  });
});

// Payloads mirror live /api/me responses (spec 0045).
describe('headerRoleLabel', () => {
  it('shows the department for requestors and generic "service" staff', () => {
    expect(headerRoleLabel({ department: 'Finance', role: 'service', is_ticketing_employee: false })).toBe('Finance');
    expect(headerRoleLabel({ department: 'IT', role: 'service', is_ticketing_employee: true })).toBe('IT');
    expect(headerRoleLabel({ department: 'Service', role: 'service' })).toBe('Service');
  });
  it('keeps specific roles and falls back when the department is empty', () => {
    expect(headerRoleLabel({ department: 'Customer Service', role: 'customer service', is_ticketing_employee: true })).toBe('customer service');
    expect(headerRoleLabel({ department: 'Super Admin', role: 'superadmin' })).toBe('superadmin');
    expect(headerRoleLabel({ department: 'Admin', role: 'admin', is_ticketing_employee: false })).toBe('admin');
    expect(headerRoleLabel({ department: '', role: 'service' })).toBe('service');
    expect(headerRoleLabel(null)).toBe('');
  });
});
