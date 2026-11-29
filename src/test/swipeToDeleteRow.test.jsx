// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import SwipeToDeleteRow from '../components/pos/SwipeToDeleteRow';

vi.mock('../utils/soundNotifications', () => ({
  hapticTap: vi.fn(),
}));

describe('SwipeToDeleteRow — touch cart item swipe actions', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('reveals Delete button on short left swipe and deletes when tapped', () => {
    const onDelete = vi.fn();
    const onRowClick = vi.fn();

    render(
      <SwipeToDeleteRow onDelete={onDelete} itemLabel="Salad">
        <div role="button" onClick={onRowClick}>
          Salad
        </div>
      </SwipeToDeleteRow>
    );

    const rowText = screen.getByText('Salad');
    const wrapper = rowText.closest('.swipe-delete-wrapper');

    expect(screen.queryByRole('button', { name: 'Delete Salad' })).toBeNull();

    // Short left swipe (-60px)
    fireEvent.touchStart(wrapper, { touches: [{ clientX: 200, clientY: 100 }] });
    fireEvent.touchMove(wrapper, { touches: [{ clientX: 140, clientY: 102 }] });
    fireEvent.touchEnd(wrapper);

    // Snaps open to reveal Delete button without calling onDelete yet
    const deleteBtn = screen.getByRole('button', { name: 'Delete Salad' });
    expect(deleteBtn).toBeTruthy();
    expect(onDelete).not.toHaveBeenCalled();

    // Tapping Delete button triggers onDelete
    fireEvent.click(deleteBtn);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('deletes immediately on full left swipe past threshold', () => {
    const onDelete = vi.fn();

    render(
      <SwipeToDeleteRow onDelete={onDelete} itemLabel="Crispy Calamari">
        <div>Crispy Calamari</div>
      </SwipeToDeleteRow>
    );

    const wrapper = screen.getByText('Crispy Calamari').closest('.swipe-delete-wrapper');

    // Deep full left swipe (-145px)
    fireEvent.touchStart(wrapper, { touches: [{ clientX: 250, clientY: 100 }] });
    fireEvent.touchMove(wrapper, { touches: [{ clientX: 105, clientY: 103 }] });
    fireEvent.touchEnd(wrapper);

    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('ignores vertical scroll drags and preserves normal tap when stationary', () => {
    const onDelete = vi.fn();
    const onRowClick = vi.fn();

    render(
      <SwipeToDeleteRow onDelete={onDelete} itemLabel="Pasta">
        <div role="button" onClick={onRowClick}>
          Pasta
        </div>
      </SwipeToDeleteRow>
    );

    const row = screen.getByRole('button', { name: 'Pasta' });
    const wrapper = row.closest('.swipe-delete-wrapper');

    // Vertical scroll gesture should NOT reveal Delete tray
    fireEvent.touchStart(wrapper, { touches: [{ clientX: 150, clientY: 100 }] });
    fireEvent.touchMove(wrapper, { touches: [{ clientX: 145, clientY: 170 }] });
    fireEvent.touchEnd(wrapper);

    expect(screen.queryByRole('button', { name: 'Delete Pasta' })).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();

    // Normal click opens row handler cleanly
    fireEvent.click(row);
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it('closes revealed delete tray when row is tapped instead of opening edit modal', () => {
    const onRowClick = vi.fn();

    render(
      <SwipeToDeleteRow onDelete={vi.fn()} itemLabel="Salad">
        <div role="button" onClick={onRowClick}>
          Salad
        </div>
      </SwipeToDeleteRow>
    );

    const row = screen.getByRole('button', { name: 'Salad' });
    const wrapper = row.closest('.swipe-delete-wrapper');

    fireEvent.touchStart(wrapper, { touches: [{ clientX: 200, clientY: 100 }] });
    fireEvent.touchMove(wrapper, { touches: [{ clientX: 140, clientY: 100 }] });
    fireEvent.touchEnd(wrapper);

    expect(screen.getByRole('button', { name: 'Delete Salad' })).toBeTruthy();

    // Tapping row closes the revealed tray without firing child onClick
    fireEvent.click(row);
    expect(onRowClick).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Delete Salad' })).toBeNull();
  });
});
