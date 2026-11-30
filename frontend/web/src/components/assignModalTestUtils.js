import { fireEvent, screen } from '@testing-library/react';

/**
 * Opens the assign modal's "More actions" menu and picks one item by test id
 * (assign-escalate, assign-close-ticket, assign-cancel-ticket). Radix opens the menu on
 * pointer down, not click, so a plain click on the trigger does nothing in jsdom.
 */
export async function chooseMoreAction(testId) {
  openMoreActions();
  fireEvent.click(await screen.findByTestId(testId));
}

export function openMoreActions() {
  fireEvent.pointerDown(screen.getByTestId('assign-more-actions'), { button: 0, ctrlKey: false, pointerType: 'mouse' });
}
