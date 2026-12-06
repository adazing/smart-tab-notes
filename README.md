# Smart Tab Notes

A Chrome extension that explains any line on a page using your other open tabs,
and keeps the answer pinned to the text it explains. The Python backend is in
[backend/](backend/README.md); API shapes are in [docs/api.md](docs/api.md).

## Setup

Node 20.19+ and Chrome 116+.

```bash
npm install
npm run build
```

Load it in Chrome: `chrome://extensions` → turn on **Developer mode** → **Load
unpacked** → pick the `dist/` folder. Click the toolbar icon to open the side panel.

### Backend

Explain, Ask and Chat call the Python backend at `http://localhost:8000`
(setup in [backend/README.md](backend/README.md)). With no OpenAI key, run the
mock instead: `npm run mock-backend` serves canned answers on the same port.
To use another URL, build with `VITE_API_URL=https://...` in `.env.local`, or
set it without rebuilding from the extension's service worker console:
`chrome.storage.local.set({ apiBaseUrl: 'http://localhost:8100' })`.

`npm run dev` rebuilds on save. Chrome doesn't hot-reload extensions, so after a
rebuild click reload on the extension card and reload any open tab you're testing.

| Command | What it does |
| --- | --- |
| `npm run build` | Typecheck, build into `dist/`, check it's loadable |
| `npm run dev` | Rebuild on change |
| `npm test` | Unit tests (Vitest) |
| `npm run test:browser` | Build, then toolbar, chat and extractor tests in a real Chromium against the mock backend (run `npx playwright install chromium` once) |
| `npm run test:sites` | Run the page extractor on 10 real sites |
| `npm run test:anchors` | Save notes in a real Chromium, reload, check they come back; `-- --sites` adds five live sites |
| `npm run test:recap` | Build, then the recap demo in a real Chromium: save notes, close the tab, reopen it, open the recap. Drives Playwright through its library, so it runs on Node 20.17 too |
| `npm run mock-backend` | Fake backend on port 8000 with canned answers for `/explain`, `/chat`, `/rank-tabs` and `/recap` (no API key). A chat question containing "fail" returns an error event |

## Layout

```
src/
  background/   service worker: answers the side panel, relays page events,
                runs Explain/Ask (explain.ts), owns saved notes (notes.ts)
                and builds the page recap (recap.ts)
  content/      runs in every page: selection menu, saved-note highlights and
                cards, and the recap popup
  extract/      page text extractor, injected only when a tab is read
  sidepanel/    React side panel (Chat, Notes, Library, Settings)
  shared/       message bus, types, storage, getTabContext, chunker,
                backend client (api.ts) and its URL (config.ts)
backend/        FastAPI + LangGraph server
```

## Messages

Add a row when you add a message to `MessageContracts` in
[`src/shared/messages.ts`](src/shared/messages.ts). Shapes are in
[`src/shared/types.ts`](src/shared/types.ts).

| Kind | Direction | Request | Response |
| --- | --- | --- | --- |
| `privacy:update` | side panel → background | `{ action, domain? }` | Persisted privacy settings |
| `data:cleared` | side panel → background → panel/content | `{ url? }` | `Ack` |
| `ping` | any → any | `{ from }` | `{ ok, endpoint, at }` |
| `tabs:list` | side panel → background | `{ currentWindowOnly? }` | `{ tabs, groups }` |
| `tabs:getContext` | side panel → background | `{ tabIds }` | `{ contexts: TabContext[] }` (text and chunks per tab) |
| `tabs:getActive` | side panel → background | `{ windowId? }` | `{ tab }` |
| `tabs:focus` | side panel → background | `{ tabId }` | `Ack` |
| `tabs:changed` | background → side panels | `{ activeTabId, windowId }` | `Ack` |
| `page:getContext` | side panel → content | `{}` | `{ url, title, selection }` (for page text use `tabs:getContext`) |
| `page:getSelection` | side panel → content | `{}` | `{ selection }` |
| `page:selectionChanged` | content → background → side panels | `{ selection, tabId?, windowId? }` | `Ack` |
| `explain:run` | content → background | `{ text, url, question? }` | `{ ok, explanation, sources }` or `{ ok: false, error }` |
| `annotations:save` | content → background | `{ url, title, text, note?, target?, explanation?, question?, sources? }` | `{ ok, annotation?, reason? }` |
| `annotations:list` | content/side panel → background | `{ url }` | `{ annotations, reason? }` |
| `annotations:update` | content/side panel → background | `{ id, note?, explanation?, question?, sources? }` (`note: ''` clears it) | `{ ok, annotation?, reason? }` |
| `annotations:delete` | content/side panel → background | `{ id }` | `Ack` |
| `annotations:anchorState` | content → background | `{ id, orphaned }` | `Ack` |
| `annotations:changed` | background → side panels and tabs on that page | `{ url }` | `Ack` |
| `annotations:focus` | content → background | `{ id }` | `Ack` (opens the side panel if it may, then sends `annotations:focused`) |
| `annotations:focused` | background → side panels | `{ id, tabId, windowId }` | `Ack` (shows that note in Notes) |
| `annotations:reveal` | side panel → content | `{ id }` | `Ack` (scrolls to the highlight and opens its card) |
| `recap:check` | content → background | `{ url }` | `{ show, noteCount, summaryCount }` (`show` is true once per page per session) |
| `recap:open` | content → background | `{ url }` | `Ack` (opens the side panel if it may, then sends `recap:show`) |
| `recap:show` | background → side panels | `{ url, windowId, at }` | `Ack` (shows that page's recap in Notes) |
| `recap:get` | side panel → background | `{ url, refresh? }` | `{ ok, recap?, cached?, reason? }` |
| `sidepanel:navigate` | any → side panel | `{ view }` | `Ack` |
| `sidepanel:ready` | side panel → background | `{}` | `Ack` |

The background only answers `tabs:*` for extension pages, and only accepts page
events from tabs. Every open side panel (one per window) gets every
`tabs:changed` and `page:selectionChanged`; `usePageState` ignores other windows
and tabs.

**Notes are highlights.** The selection menu offers Explain, Ask, Note, and More. More opens Summarize, Define, Translate, and Find in my tabs. Open the side panel to complete privacy onboarding before using them. See [Settings and privacy](docs/settings-privacy.md) and [highlight evaluations](evals/README.md).
Everything saved goes through the annotation layer
([`content/annotationLayer.ts`](src/content/annotationLayer.ts)), so it is drawn
on the page and comes back on every visit. Clicking a highlight opens its card:
note, AI answer, source tabs, Add/Edit note, Explain (if it has no explanation
yet) and Delete. Notes go through the worker
([`background/notes.ts`](src/background/notes.ts)) because a content script's
IndexedDB belongs to the page's origin. A content script may only read or change
notes on its own tab's page; the side panel may change any. On a blocked page a
content script gets nothing at all -- not even `annotations:list` -- so no
highlight is drawn there, while the side panel can still read and delete notes
saved before the block; nobody may add a note to a blocked page.

**Explain and Ask.** For `explain:run` the worker, not the page, picks what to
read: the sender's tab plus up to 8 other loaded tabs in its window (its tab
group first, then most recently used), via `getTabContext`, then calls
`POST /explain`. It refuses if the tab's URL no longer matches the selection's,
and if the sender's page or the URL in the payload is one the user has blocked.
Because page scripts can click inside the open shadow roots of the menu and the
card, Explain, Ask and saving only run within a second of a real (trusted)
pointer or key event inside them.

## Chat

The Chat view ([`views/ChatView.tsx`](src/sidepanel/views/ChatView.tsx)) calls
`POST /chat` and `POST /rank-tabs` straight from the side panel
([`shared/api.ts`](src/shared/api.ts)); docs/api.md has the shapes.

- **Tabs.** The tabs a question uses are tags above the input; the current tab
  is one by default, and **+ Add tab** lists the rest of the window. While you
  type, other tabs are scored by `/rank-tabs` and suggested ones appear as
  one-click **+ title** buttons, used only once clicked. Ranking sends only
  titles and origin + path.
- **Reading.** Tabs are read (`tabs:getContext`) only when you send. Tabs that
  can't be read are listed under the answer as skipped, with the reason.
- **Citations.** `[chunk_id]` markers become numbered chips as they stream in
  ([`citations.ts`](src/sidepanel/citations.ts)); the `done` event's numbers win.
  Clicking a chip focuses that tab, or reopens its URL if it has closed.
- The last 5 answered exchanges go with each question. The conversation lives in
  memory: it survives switching views, not closing the panel.

## Storage

[`src/shared/storage.ts`](src/shared/storage.ts) (IndexedDB via Dexie). Every
record has a UUID `id`, `createdAt`, `updatedAt` and a `deleted` flag. URLs are
normalized (no `#hash`, tracking params or trailing slash).

| Function | Returns |
| --- | --- |
| `savePage({ url, title })` | The page, inserted or updated by normalized URL |
| `getPageByUrl(url)` | The page, or `undefined` |
| `addAnnotation({ pageId, text, note?, target?, explanation?, question?, sources? })` | The new annotation |
| `listAnnotations(pageId)` | Annotations, oldest first |
| `updateAnnotation(id, { text?, note?, target?, explanation? })` | The annotation, or `undefined` |
| `setAnnotationOrphaned(id, orphaned)` | The stored flag. Derived from the page, so it leaves `updatedAt` alone |
| `softDelete(table, id)` | `false` if missing or already deleted |
| `addChatSummary({ pageId, summary })` | The new summary |
| `listChatSummaries(pageId?)` | Summaries, newest first |
| `createCollection({ name })` | The new collection |
| `listCollections()` | Collections, oldest first |

## Saved notes

Note in the selection toolbar, and Save as note under an Explain or Ask
answer, both save a note and draw it. Each note stores the W3C selector pair
in `target`: a TextQuoteSelector (the quote plus 32 characters either side)
and a TextPositionSelector. Both come from the page's
text with whitespace collapsed, which
[`src/content/textIndex.ts`](src/content/textIndex.ts) builds along with a map
back to the DOM.

On load, [`findAnchor`](src/shared/anchor.ts) looks for the quote where it was
saved, then anywhere the surrounding text agrees best, then fuzzily with
diff-match-patch (70% of it has to survive). What it finds is wrapped in
highlight spans, one per text node, styled inline with paint-only properties so
the page's layout and links are untouched. Hovering, clicking or tabbing to one
opens a card with the note, the AI answer and the tabs it drew on, and buttons
for Write/Edit note, Explain (when there is no explanation yet) and Delete.
A quote that cannot be found is marked `orphaned` rather than deleted, and the
side panel's **Notes** view lists those.

Known rough edges:
- A fuzzy match can start or end a word or two off; the card says it's approximate.
- Overlapping highlights nest rather than merge.
- Only the page's own DOM: no PDFs, iframes or other shadow roots.
- Stack Overflow blocks `npm run test:anchors -- --sites`, like `test:sites`.

## Recap

When a page you have notes on loads, the content script asks the worker what
is saved against its normalized URL (`recap:check`) and offers a recap in the
corner of the page: **You have 3 notes here. See what you learned?**, with
buttons to open it or dismiss it. The offer is made once per page per browser
session, whether you take it up or not -- the worker records it when it
answers the check, so a reload does not bring it back. A page with nothing
saved is never asked about, and is not recorded, so saving a note there and
coming back later still gets the offer.

Opening it (`recap:open`) opens the side panel on **Notes**, where **What you
learned here** shows a short paragraph and up to five points from a new
`POST /recap` ([docs/api.md](docs/api.md)), built from the page's notes and
its chat summaries. The worker makes that call, not the page and not the
panel, because it owns storage; the panel asks for the result with
`recap:get`. The same card offers the recap to a reader who never saw the
popup, and **Build it again** rebuilds it on demand.

A recap is cached in `chrome.storage.session` against a fingerprint of the
notes and chat summaries it was built from, so reopening the panel costs
nothing while a changed note gets a new recap. `setAnnotationOrphaned` leaves
`updatedAt` alone, so whether a highlight could be placed on the page does not
invalidate anything. Both the offer and the cache are session state: a new
browser session is a new reading session.

## Page text extraction

`getTabContext(tabIds)` in [`src/shared/tabContext.ts`](src/shared/tabContext.ts)
returns each tab's text and ~500-token chunks, or a `status` saying why it
couldn't (`restricted`, `pdf`, `not_loaded`, `error`).

Sites that extract badly:
- **List pages** (e.g. the Hacker News front page) come out as a flat list of links.
- **PDFs** aren't supported yet.
- **Medium and Stack Overflow** block `npm run test:sites`; check them in the browser with **Notes → Developer tools → Extract text**.


## Settings and privacy

Open **Settings** in the side panel to add or remove blocked websites, delete saved
content, or reopen privacy information. First-run **Continue** is required before
page reading and selection actions are enabled: until then, and on any blocked
page, the content script installs no UI at all -- no selection toolbar and no
saved-note layer.

The default blocklist includes `mail.google.com`, `outlook.live.com`,
`outlook.office.com`, `mail.yahoo.com`, `chase.com`, `bankofamerica.com`,
`wellsfargo.com`, `capitalone.com`, and `citi.com`. This starter list is not
exhaustive. Add a hostname or HTTP(S) URL. Matching ignores casing, `www.`, ports,
paths, queries and fragments; it covers exact hosts and subdomains, so
`secure.chase.com` is blocked by `chase.com` but `notchase.com` is allowed.
Invalid and duplicate entries are rejected.

`shared/privacy.ts` centralizes settings, matching and subscriptions. Preferences
live in `chrome.storage.local` under `privacySettings`. Updates preserve users'
changes, including removed defaults. Missing or unavailable settings prevent
reading until privacy settings and onboarding permit it. Storage changes refresh
panels and dismiss blocked toolbars immediately.

Privacy checks protect extraction before injection, in the injected reader and
before returning content. They also protect selection/action messages, tab/group
listing, `explain:run` (by the sender's page and by the URL in the payload) and
every saved-note message, through `mayUse` in
[`background/notes.ts`](src/background/notes.ts) -- the one place that already
decided who may touch which page's notes. The gate fails closed: settings that
cannot be read mean no tab may read or write anything. Content from newly blocked
or closed tabs is discarded. Existing sender validation and window-specific
side-panel routing remain enforced. All context must still pass through
`tabs:getContext`.

`annotations:focus` is the one message from a page that is not gated: it must call
`chrome.sidePanel.open` before its first `await` or the browser treats the panel as
opening without a user gesture. It carries only a note id, and a blocked page has
no highlight to click.

Still open: the tab picker reloads `tabs:list` when the active tab or its page
changes, but does not subscribe with `subscribePrivacy()`, so blocking a domain
while the picker is open leaves its list until the next reload.

**Clear This Page's Notes** confirms the active page URL, normalizes it with the
storage utility, and permanently deletes only that page's annotations, including
tombstones. Other pages, saved page records, summaries and collections remain.
**Clear All Data** permanently clears all four Dexie tables. Both actions require
in-panel confirmation, disable repeated submissions, and roll back transaction
failures. Privacy preferences and onboarding status remain. After deletion the
panel's content is invalidated and matching open pages restart their UI, so no
highlight is left drawn for a note that no longer exists. Toolbar saves are
stored, not temporary: future sync writers must not restore privacy-deleted
records.

Tests cover matching, persistence, extraction races, toolbar changes, deletion,
confirmation/cancel/error states, onboarding, the saved-note and Explain gates
(including the fail-closed path), and -- in the browser -- a blocked page losing
its highlights and getting them back when it is unblocked. Run `npm test`,
`npm run build` and `npm run test:browser`. No lint command is configured. See
[the implementation record](docs/settings-privacy.md) for details and demo steps.

