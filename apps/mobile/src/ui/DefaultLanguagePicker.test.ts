/** @file Checks native language sheet dismissal, accessible selection and change notifications. */
import React, { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { DefaultLanguagePicker } from './DefaultLanguagePicker';

vi.mock('react-native', () => ({ Pressable: 'Pressable', Text: 'Text', StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock('lucide-react-native', () => ({ Check: 'Check', ChevronDown: 'ChevronDown' }));
vi.mock('./components', () => ({ Sheet: 'Sheet' }));

let screen: ReactTestRenderer;
afterEach(async () => { await act(async () => screen.unmount()); vi.unstubAllGlobals(); });

it('dismisses without saving and reports only a changed language, closing the sheet after selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const onChange = vi.fn();
  await act(async () => {
    screen = create(React.createElement(DefaultLanguagePicker, {
      languages: ['en-US', 'es-ES'], value: 'en-US', disabled: false, onChange,
    }));
  });
  const press = (accessibilityLabel: string) => act(async () => screen.root.findByProps({ accessibilityLabel }).props.onPress());
  const options = () => screen.root.findAllByProps({ accessibilityRole: 'radio' });
  await press('Default language, English');
  expect(options().map(({ props }) => [props.accessibilityLabel, props.accessibilityState.checked]))
    .toEqual([['English', true], ['Spanish', false]]);
  await act(async () => screen.root.findByProps({ title: 'Default language' }).props.onClose());
  expect(options()).toHaveLength(0);
  await press('Default language, English');
  await press('English');
  expect(options()).toHaveLength(0);
  expect(onChange).not.toHaveBeenCalled();
  await press('Default language, English');
  await press('Spanish');
  expect(onChange).toHaveBeenCalledExactlyOnceWith('es-ES');
  expect(options()).toHaveLength(0);
});
