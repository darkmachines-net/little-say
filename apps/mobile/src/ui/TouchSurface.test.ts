/** @file Checks native touch coordinates and the handoff from raw board contacts to screen reader actions. */

import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { starterLibrary } from '../../../../tests/fixtures/library';
import { TouchSurface } from './TouchSurface';

const accessibility = vi.hoisted(() => ({ addEventListener: vi.fn(), isScreenReaderEnabled: vi.fn() }));
vi.mock('react-native', () => ({ View: 'View', AccessibilityInfo: accessibility }));
vi.mock('./TileFace', () => ({ TileFace: 'TileFace' }));

const tiles = starterLibrary().boards[0].tiles.slice(0, 2);
const rects = tiles.map(({ id }, i) => ({ id, x: i * 100, y: 0, width: 80, height: 80 }));
const onActivate = vi.fn(), onContact = vi.fn();
let screen: ReactTestRenderer;
const surface = () => screen.root.findByProps({ collapsable: false }).props;
const touch = { nativeEvent: { identifier: 1, pageX: 220, pageY: 320 } };

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  accessibility.isScreenReaderEnabled.mockResolvedValue(false);
  accessibility.addEventListener.mockReturnValue({ remove: vi.fn() });
  await act(async () => {
    screen = create(React.createElement(TouchSurface, {
      tiles, rects, onActivate, onContact, playingId: null, pendingId: null, tappedId: null,
    }), { createNodeMock: () => ({ measureInWindow: (measure: (x: number, y: number) => void) => measure(200, 300) }) });
  });
});
afterEach(async () => { await act(async () => screen.unmount()); vi.resetAllMocks(); vi.unstubAllGlobals(); });

it('maps each changed touch relative to the measured board and cancels the parent hold', () => {
  const event = { nativeEvent: { changedTouches: [touch.nativeEvent, { identifier: 2, pageX: 320, pageY: 320 }] } };
  surface().onTouchStart(event);
  surface().onTouchEnd(event);
  expect(onContact).toHaveBeenCalledOnce();
  expect(onActivate.mock.calls).toEqual(tiles.map(tile => [tile.id]));
});

it('avoids double playback when a screen reader supplies both raw touches and an activation', async () => {
  const [event, changed] = accessibility.addEventListener.mock.calls[0];
  expect(event).toBe('screenReaderChanged');
  await act(async () => changed(true));
  surface().onTouchStart(touch);
  surface().onTouchEnd(touch);
  expect(onContact).not.toHaveBeenCalled();
  const card = screen.root.findByProps({ accessibilityLabel: tiles[0].label });
  card.props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } });
  expect(onActivate).toHaveBeenCalledExactlyOnceWith(tiles[0].id);
  await act(async () => changed(false));
  surface().onTouchStart(touch);
  expect(onActivate).toHaveBeenCalledTimes(2);
});
