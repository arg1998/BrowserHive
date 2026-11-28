/** @module interface/ws/live-input.test — key events: Enter carries `\r`, and on a macOS host a keyDown carries Playwright's editing commands (Backspace → deleteBackward, Cmd+A → selectAll …), never on other hosts. */

import { describe, expect, it } from 'bun:test';
import { keyParams } from './live-input.ts';
import { macEditingCommands } from './mac-editing-commands.ts';

const MAC = { mac: true };
const LINUX = { mac: false };
const SHIFT = 8;
const META = 4;
const ALT = 1;
const CTRL = 2;

describe('macEditingCommands', () => {
  it('maps editing keys to NSResponder selectors without the colon', () => {
    expect(macEditingCommands('Backspace', 0)).toEqual(['deleteBackward']);
    expect(macEditingCommands('Delete', 0)).toEqual(['deleteForward']);
    expect(macEditingCommands('KeyA', META)).toEqual(['selectAll']);
    expect(macEditingCommands('KeyZ', SHIFT | META)).toEqual(['redo']);
    expect(macEditingCommands('ArrowLeft', SHIFT)).toEqual(['moveLeftAndModifySelection']);
    expect(macEditingCommands('ArrowLeft', ALT)).toEqual(['moveWordLeft']);
    expect(macEditingCommands('Backspace', ALT)).toEqual(['deleteWordBackward']);
  });

  it('drops insert… selectors: the text inserts', () => {
    expect(macEditingCommands('Enter', 0)).toEqual([]);
    expect(macEditingCommands('KeyO', CTRL)).toEqual(['moveBackward']);
  });

  it('has nothing for plain characters', () => {
    expect(macEditingCommands('KeyA', 0)).toEqual([]);
    expect(macEditingCommands('KeyA', SHIFT)).toEqual([]);
  });
});

describe('keyParams', () => {
  it('Backspace carries deleteBackward on macOS, nothing elsewhere', () => {
    const input = { type: 'key', action: 'keyDown', key: 'Backspace', code: 'Backspace' } as const;
    expect(keyParams(input, MAC)).toMatchObject({ commands: ['deleteBackward'] });
    expect(keyParams(input, LINUX)).not.toHaveProperty('commands');
  });

  it('Cmd+A selects all on macOS', () => {
    const input = {
      type: 'key',
      action: 'keyDown',
      key: 'a',
      code: 'KeyA',
      modifiers: META,
    } as const;
    expect(keyParams(input, MAC)).toMatchObject({ commands: ['selectAll'], modifiers: META });
    expect(keyParams(input, LINUX)).not.toHaveProperty('commands');
  });

  it('Shift+ArrowLeft extends the selection on macOS', () => {
    const input = {
      type: 'key',
      action: 'rawKeyDown',
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      modifiers: SHIFT,
    } as const;
    expect(keyParams(input, MAC)).toMatchObject({ commands: ['moveLeftAndModifySelection'] });
  });

  it('keyUp never carries commands', () => {
    const input = { type: 'key', action: 'keyUp', key: 'Backspace', code: 'Backspace' } as const;
    expect(keyParams(input, MAC)).not.toHaveProperty('commands');
  });

  it("Enter's keyDown carries \\r (insertNewline: comes from the text, not a command)", () => {
    const input = { type: 'key', action: 'keyDown', key: 'Enter', code: 'Enter' } as const;
    expect(keyParams(input, MAC)).toEqual({
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      text: '\r',
      modifiers: 0,
    });
    expect(keyParams(input, LINUX)).toMatchObject({ text: '\r' });
    expect(keyParams({ ...input, modifiers: SHIFT }, LINUX)).toMatchObject({ text: '\r' });
  });

  it('Enter with Ctrl/Meta/Alt or on keyUp gets no text', () => {
    const input = { type: 'key', action: 'keyDown', key: 'Enter', code: 'Enter' } as const;
    expect(keyParams({ ...input, modifiers: META }, LINUX)).not.toHaveProperty('text');
    expect(keyParams({ ...input, action: 'keyUp' }, LINUX)).not.toHaveProperty('text');
  });

  it('keeps the text a client sent', () => {
    expect(
      keyParams({ type: 'key', action: 'keyDown', key: 'a', code: 'KeyA', text: 'a' }, MAC),
    ).toEqual({ type: 'keyDown', key: 'a', code: 'KeyA', text: 'a', modifiers: 0 });
  });
});
