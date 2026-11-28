/** @module interface/ws/live-input — LiveInput → CDP `Input.dispatch*Event` parameters (defaults for omitted fields; Enter's `\r` text; macOS editing commands on a macOS browser host). */

import type { KeyInput, MouseInput, TouchInput } from '@browserhive/contracts/ws';
import type { z } from 'zod';
import { macEditingCommands } from './mac-editing-commands.ts';

/** `Input.dispatchMouseEvent` params. */
export interface MouseEventParams {
  readonly type: z.output<typeof MouseInput>['action'];
  readonly x: number;
  readonly y: number;
  readonly button: 'none' | 'left' | 'middle' | 'right';
  readonly clickCount: number;
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly modifiers: number;
}

/** `Input.dispatchKeyEvent` params. */
export interface KeyEventParams {
  readonly type: z.output<typeof KeyInput>['action'];
  readonly key?: string;
  readonly code?: string;
  readonly text?: string;
  readonly windowsVirtualKeyCode?: number;
  /** macOS editing commands (NSResponder selectors without the colon), on a macOS host only. */
  readonly commands?: string[];
  readonly modifiers: number;
}

/** Where the browser runs: it is launched on the daemon's machine, so the daemon's platform. */
export interface KeyHost {
  readonly mac: boolean;
}

/** The daemon's host. */
export const DAEMON_KEY_HOST: KeyHost = { mac: process.platform === 'darwin' };

/** Ctrl, Meta or Alt held (CDP bits 2, 4, 1): a shortcut, not text. */
const SHORTCUT_MODIFIERS = 1 | 2 | 4;

/** `Input.dispatchTouchEvent` params. */
export interface TouchEventParams {
  readonly type: z.output<typeof TouchInput>['action'];
  readonly touchPoints: readonly {
    readonly x: number;
    readonly y: number;
    readonly radiusX?: number;
    readonly radiusY?: number;
    readonly force?: number;
    readonly id?: number;
  }[];
  readonly modifiers: number;
}

/** Mouse: button defaults to `left`, clickCount to 1 for press/release (0 for moves), matching a plain click. */
export function mouseParams(input: z.output<typeof MouseInput>): MouseEventParams {
  const pressOrRelease = input.action === 'mousePressed' || input.action === 'mouseReleased';
  return {
    type: input.action,
    x: input.x,
    y: input.y,
    button: input.button ?? 'left',
    clickCount: input.clickCount ?? (pressOrRelease ? 1 : 0),
    ...(input.deltaX !== undefined && { deltaX: input.deltaX }),
    ...(input.deltaY !== undefined && { deltaY: input.deltaY }),
    modifiers: input.modifiers ?? 0,
  };
}

/**
 * Keyboard. A keyDown of Enter without text gets `\r` (as Playwright's keyboard sends it), because
 * Chromium submits a form and breaks a line on the key's character, not on the key. On a macOS host a
 * keyDown also carries the editing commands for its `code` and modifiers: there Chromium edits text
 * (Backspace, arrows, Cmd+A …) only through those commands.
 */
export function keyParams(
  input: z.output<typeof KeyInput>,
  host: KeyHost = DAEMON_KEY_HOST,
): KeyEventParams {
  const modifiers = input.modifiers ?? 0;
  const down = input.action === 'keyDown' || input.action === 'rawKeyDown';
  const enterText =
    input.action === 'keyDown' &&
    input.text === undefined &&
    input.key === 'Enter' &&
    (modifiers & SHORTCUT_MODIFIERS) === 0;
  const text = enterText ? '\r' : input.text;
  const commands =
    host.mac && down && input.code !== undefined ? macEditingCommands(input.code, modifiers) : [];
  return {
    type: input.action,
    ...(input.key !== undefined && { key: input.key }),
    ...(input.code !== undefined && { code: input.code }),
    ...(text !== undefined && { text }),
    ...(input.windowsVirtualKeyCode !== undefined && {
      windowsVirtualKeyCode: input.windowsVirtualKeyCode,
    }),
    ...(commands.length > 0 && { commands }),
    modifiers,
  };
}

/** Touch. */
export function touchParams(input: z.output<typeof TouchInput>): TouchEventParams {
  return {
    type: input.action,
    touchPoints: input.points.map((p) => ({
      x: p.x,
      y: p.y,
      ...(p.radiusX !== undefined && { radiusX: p.radiusX }),
      ...(p.radiusY !== undefined && { radiusY: p.radiusY }),
      ...(p.force !== undefined && { force: p.force }),
      ...(p.id !== undefined && { id: p.id }),
    })),
    modifiers: input.modifiers ?? 0,
  };
}
