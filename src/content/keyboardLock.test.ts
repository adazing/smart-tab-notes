// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installKeyboardLock, type KeyboardLock } from './keyboardLock';

let controller: AbortController;
/** The page's own listeners, taken off again after each test. */
let page: AbortController;
let host: HTMLDivElement;
let root: ShadowRoot;
let field: HTMLTextAreaElement;
let save: HTMLButtonElement;
let close: HTMLButtonElement;
let lock: KeyboardLock;
/** A page search box, and the shortcut handler that pages use to focus it. */
let search: HTMLInputElement;
let seen: string[];

/** Our own UI: a card in an open shadow root, like the note card. */
function buildHost(): void {
  host = document.createElement('div');
  root = host.attachShadow({ mode: 'open' });
  const card = document.createElement('section');
  field = document.createElement('textarea');
  save = document.createElement('button');
  save.textContent = 'Save note';
  close = document.createElement('button');
  close.textContent = 'Close';
  card.append(field, save, close);
  root.append(card);
  document.documentElement.append(host);
}

function type(key: string, target: EventTarget = field): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<input id="search"><p>Page text</p>';
  search = document.querySelector('#search')!;
  seen = [];
  buildHost();
  page = new AbortController();
  controller = new AbortController();
  lock = installKeyboardLock(host, controller.signal);
});

afterEach(() => {
  page.abort();
  controller.abort();
  host.remove();
  vi.useRealTimers();
});

/** The shortcut handler a page registers: a letter key focuses its search. */
function pageShortcuts(phase: 'bubble' | 'capture' = 'bubble'): void {
  document.addEventListener('keydown', (event) => {
    seen.push(event.key);
    search.focus();
  }, { capture: phase === 'capture', signal: page.signal });
}

describe('holding the keyboard', () => {
  it('keeps keys typed in the field from reaching the page', () => {
    pageShortcuts();
    lock.hold(field);

    type('s');
    type('/');

    expect(seen).toEqual([]);
    expect(root.activeElement).toBe(field);
    expect(lock.held).toBe(true);
  });

  it('keeps the page from seeing what is typed, pasted or composed', () => {
    const kinds = ['keypress', 'keyup', 'beforeinput', 'input', 'paste', 'compositionstart'];
    for (const kind of kinds) {
      document.addEventListener(kind, () => seen.push(kind), { signal: page.signal });
    }
    lock.hold(field);

    for (const kind of kinds) {
      field.dispatchEvent(new Event(kind, { bubbles: true, composed: true }));
    }

    expect(seen).toEqual([]);
  });

  it('leaves the page its own keyboard before and after the hold', () => {
    pageShortcuts();

    type('s', document.querySelector('p')!);
    lock.hold(field);
    lock.release();
    type('k');

    expect(seen).toEqual(['s', 'k']);
    expect(lock.held).toBe(false);
  });

  it('takes focus back when the page moves it mid-note', () => {
    // A page listening in the capture phase is ahead of our host in the
    // path, so it still sees the key. It gets that one character, not the
    // rest of the note.
    pageShortcuts('capture');
    lock.hold(field);

    type('s');
    expect(document.activeElement).toBe(search);
    vi.advanceTimersByTime(1);

    expect(root.activeElement).toBe(field);
    expect(seen).toEqual(['s']);
  });

  it('takes focus back when a page script blurs the field outright', () => {
    lock.hold(field);
    field.blur();
    vi.advanceTimersByTime(1);
    expect(root.activeElement).toBe(field);
  });

  it('stops fighting a page that keeps taking focus', () => {
    // A page that pulls focus back on every change would otherwise have us
    // trading it with the page for as long as the card is open, with the
    // keyboard no use to either.
    lock.hold(field);

    for (let round = 0; round < 12; round += 1) {
      search.focus();            // the page takes the keyboard
      vi.advanceTimersByTime(1); // and we take it back, up to a point
    }

    expect(lock.held).toBe(false);
    expect(document.activeElement).toBe(search);
  });

  it('leaves focus alone when it moves to a button of ours', () => {
    lock.hold(field);
    save.focus();
    vi.advanceTimersByTime(1);

    expect(root.activeElement).toBe(save);
    expect(lock.held).toBe(true);
  });

  it('gives up the keyboard when the user clicks out, before the click lands', () => {
    pageShortcuts();
    lock.hold(field);

    search.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    expect(lock.held).toBe(false);
    search.focus();
    vi.advanceTimersByTime(1);

    expect(document.activeElement).toBe(search);
    type('s', search);
    expect(seen).toEqual(['s']);
  });

  it('keeps holding when the click is on our own card', () => {
    lock.hold(field);
    save.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    expect(lock.held).toBe(true);
  });

  it('cycles Tab inside the card instead of stepping into the page', () => {
    lock.hold(field);
    close.focus();

    const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true });
    close.dispatchEvent(forward);
    expect(forward.defaultPrevented).toBe(true);
    expect(root.activeElement).toBe(field);

    const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, composed: true, cancelable: true });
    field.dispatchEvent(back);
    expect(back.defaultPrevented).toBe(true);
    expect(root.activeElement).toBe(close);
  });

  it('leaves Tab between our own fields to the browser', () => {
    lock.hold(field);
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('releases itself, and stops listening, when the layer is disposed', () => {
    pageShortcuts();
    lock.hold(field);
    controller.abort();

    expect(lock.held).toBe(false);
    type('s');
    expect(seen).toEqual(['s']);
  });

  it('lets go of a field the card has thrown away', () => {
    pageShortcuts();
    lock.hold(field);
    field.remove();

    expect(lock.held).toBe(false);
    type('s', close);
    expect(seen).toEqual(['s']);
  });
});
