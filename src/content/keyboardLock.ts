/**
 * Keeping the keyboard in our own text boxes.
 *
 * The note box and the Ask field live in a shadow root we hang on the page,
 * so every key pressed in one of them also travels out through the page,
 * retargeted to the shadow host. A page with single-key shortcuts -- "/" or
 * "s" for its search box, "j" and "k" to move down a list -- normally
 * guards them by ignoring keys typed in a text box, and what it sees here is
 * a key pressed on a `<div>`. So a few characters in, the page opens its
 * search box, focus goes with it, and the rest of the note is typed into the
 * page instead.
 *
 * While the caret is in one of our fields we therefore keep those events to
 * ourselves, hold Tab inside the card, and take focus back if the page
 * moves it anyway. The user still leaves whenever they mean to: clicking
 * outside, Escape, or a button on the card -- each of which releases the
 * lock through the code that closes the editor.
 *
 * Events are stopped on the host, on their way out of the shadow root, so
 * everything inside it still sees them in full. A page listening in the
 * capture phase on the document or the window sits ahead of the host in the
 * path and still sees the key; taking focus back is what covers that, and
 * it costs at most the one character the page caught.
 */

/** Events a page shortcut listens for, and that our own field needs. */
const KEPT = [
  'keydown', 'keypress', 'keyup', 'beforeinput', 'input',
  'compositionstart', 'compositionupdate', 'compositionend',
  'copy', 'cut', 'paste',
] as const;

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Focus take-backs allowed per hold. A page that refocuses its own box on
 * every change would otherwise have us fighting it for as long as the card
 * is open, with the keyboard useful to neither of us.
 */
const MAX_RECOVERIES = 10;

export interface KeyboardLock {
  /** Focus `field` and keep the keyboard on it until something releases it. */
  hold(field: HTMLElement): void;
  /** Give the page its keyboard back. Does not move focus. */
  release(): void;
  /** True while a field is held. */
  readonly held: boolean;
}

/**
 * One lock per shadow host. `host` must have an open shadow root, which is
 * how the lock reads where focus is inside our own UI.
 */
export function installKeyboardLock(host: HTMLElement, signal: AbortSignal): KeyboardLock {
  let field: HTMLElement | null = null;
  let recoveries = 0;
  let pending: number | undefined;

  /**
   * True while we are holding a field that is still part of the card. A
   * card rebuilt without a word to us is not holding anything: the field
   * the user was typing in is gone.
   */
  function holding(): boolean {
    return field !== null && field.isConnected;
  }

  /** The element focused inside our UI, or null when focus is elsewhere. */
  function focused(): Element | null {
    return host.shadowRoot?.activeElement ?? null;
  }

  function release(): void {
    window.clearTimeout(pending);
    pending = undefined;
    field = null;
    recoveries = 0;
  }

  function hold(next: HTMLElement): void {
    window.clearTimeout(pending);
    pending = undefined;
    if (next !== field) recoveries = 0;
    field = next;
    next.focus();
  }

  /** Focus has left the field; decide whether the page took it. */
  function recover(): void {
    pending = undefined;
    if (!field) return;
    // The card was rebuilt or closed under us; whoever did that owns focus.
    if (!field.isConnected) { release(); return; }
    // A button of ours (Save, Cancel, Close) or Tab within the card.
    if (focused()) return;
    if (recoveries >= MAX_RECOVERIES) { release(); return; }
    recoveries += 1;
    field.focus();
  }

  function stops(): HTMLElement[] {
    const root = host.shadowRoot;
    if (!root) return [];
    return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) =>
      !element.matches(':disabled') && element.closest('[hidden]') === null);
  }

  for (const type of KEPT) {
    host.addEventListener(type, (event) => { if (holding()) event.stopPropagation(); }, { signal });
  }

  // Tab cycles within the card while we hold it. Inside the shadow tree the
  // browser does that itself; only the two ends need handling, where it
  // would otherwise step out into the page.
  host.addEventListener('keydown', (event) => {
    if (!holding() || event.key !== 'Tab' || event.defaultPrevented) return;
    const ring = stops();
    const at = ring.indexOf(focused() as HTMLElement);
    // Focus is somewhere the ring does not cover; leave Tab alone.
    if (at === -1) return;
    const next = event.shiftKey ? at - 1 : at + 1;
    if (next >= 0 && next < ring.length) return;
    event.preventDefault();
    ring[event.shiftKey ? ring.length - 1 : 0]!.focus();
  }, { signal });

  // Focus leaving the field is read after the dust settles: a page script
  // that calls focus() on its own box, or blur() on ours, leaves
  // relatedTarget empty, so the event itself does not say where it went.
  host.addEventListener('focusout', () => {
    if (field === null) return;
    window.clearTimeout(pending);
    pending = window.setTimeout(recover, 0);
  }, { signal });

  // Clicking outside is the user leaving on purpose. The page gets the
  // keyboard back before the click lands, so the field it opens keeps focus.
  document.addEventListener('pointerdown', (event) => {
    if (holding() && !event.composedPath().includes(host)) release();
  }, { signal, capture: true });

  signal.addEventListener('abort', release, { once: true });

  return { hold, release, get held() { return holding(); } };
}
