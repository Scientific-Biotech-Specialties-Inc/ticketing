import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import StaffNotesTab from './StaffNotesTab';

const noteTexts = () => screen.getAllByText(/^Note /).map((el) => el.textContent);

describe('StaffNotesTab note order', () => {
  it('lists the most recent internal note first', () => {
    render(
      <StaffNotesTab
        readOnly
        notes={[
          { id: 1, text: 'Note oldest', created_at: '2026-12-10 08:00:00' },
          { id: 3, text: 'Note newest', created_at: '2026-12-11 09:30:00' },
          { id: 2, text: 'Note middle', created_at: '2026-12-11 01:00:00' },
        ]}
      />,
    );

    expect(noteTexts()).toEqual(['Note newest', 'Note middle', 'Note oldest']);
  });

  it('puts a note just added in the browser above older server notes', () => {
    render(
      <StaffNotesTab
        readOnly
        notes={[
          { id: 1, text: 'Note from server', created_at: '2026-12-11 05:00:00' },
          { id: 'note-local', text: 'Note just added', timestamp: '2026-12-11T05:10:00.000Z' },
        ]}
      />,
    );

    expect(noteTexts()).toEqual(['Note just added', 'Note from server']);
  });
});
