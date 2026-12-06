import 'fake-indexeddb/auto';
import { clearAllData, clearPageNotes } from './storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, StorageDatabase } from './database';
import {
  addAnnotation, addChatSummary, createCollection, getPageByUrl, listAnnotations,
  listChatSummaries, listCollections, normalizeUrl, savePage, setAnnotationOrphaned,
  softDelete, updateAnnotation,
} from './storage';
import type { AnnotationTarget } from './types';

/** What the anchoring layer stores so a highlight can be found again. */
const TARGET: AnnotationTarget = {
  source: 'https://example.com/',
  quote: { exact: 'all you need', prefix: 'Attention is ', suffix: '.' },
  position: { start: 13, end: 25 },
};

beforeEach(async () => { await db.delete(); await db.open(); });
afterEach(async () => { await db.delete(); });

describe('database', () => {
  it('opens version one with four tables and intended indexes', () => {
    expect(db.isOpen()).toBe(true);
    expect(db.verno).toBe(1);
    expect(db.tables.map(table => table.name).sort()).toEqual([
      'annotations', 'chatSummaries', 'collections', 'pages',
    ]);
    expect(db.pages.schema.indexes.find(index => index.name === 'url')?.unique).toBe(true);
    expect(db.annotations.schema.idxByName.pageId).toBeDefined();
    expect(db.chatSummaries.schema.idxByName.pageId).toBeDefined();
  });

  it('persists through closing and reopening a separate connection', async () => {
    const page = await savePage({ url: 'https://example.com', title: 'Example' });
    db.close();
    const connection = new StorageDatabase();
    try {
      await connection.open();
      expect(await connection.pages.get(page.id)).toEqual(page);
    } finally { connection.close(); }
  });
});

describe('pages', () => {
  it('saves and retrieves metadata and normalized URLs', async () => {
    const page = await savePage({ url: 'https://example.com/a/?utm_source=x#b', title: 'A' });
    expect(page.url).toBe('https://example.com/a');
    expect(page.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(page.createdAt).toBe(page.updatedAt);
    expect(page.deleted).toBe(false);
    expect(await getPageByUrl('https://example.com/a?fbclid=y')).toEqual(page);
    expect(await getPageByUrl('https://example.com/missing')).toBeUndefined();
  });

  it('updates without duplicates and preserves creation metadata', async () => {
    const first = await savePage({ url: 'https://example.com/a', title: 'Old' });
    const updated = await savePage({ url: 'https://example.com/a/?UTM_source=x', title: 'New' });
    expect(updated).toMatchObject({ id: first.id, createdAt: first.createdAt, title: 'New' });
    expect(updated.updatedAt).toBeGreaterThan(first.updatedAt);
    expect(await db.pages.count()).toBe(1);
  });

  it('serializes concurrent saves and restores tombstones', async () => {
    const input = { url: 'https://example.com', title: 'Example' };
    const [a, b] = await Promise.all([savePage(input), savePage(input)]);
    expect(a.id).toBe(b.id);
    await softDelete('pages', a.id);
    expect(await getPageByUrl(input.url)).toBeUndefined();
    const restored = await savePage(input);
    expect(restored.id).toBe(a.id);
    expect(restored.createdAt).toBe(a.createdAt);
    expect(restored.deleted).toBe(false);
  });
});

describe('annotations', () => {
  it('lists by page and updates only mutable fields', async () => {
    const page = await savePage({ url: 'https://example.com', title: 'Example' });
    const annotation = await addAnnotation({ pageId: page.id, text: 'Highlight', note: 'Note' });
    expect(await listAnnotations(page.id)).toEqual([annotation]);
    expect(await listAnnotations('missing')).toEqual([]);
    const patch = { text: 'Changed', note: '', id: 'tamper', createdAt: 0, pageId: 'tamper', deleted: true };
    const updated = await updateAnnotation(annotation.id, patch);
    expect(updated).toMatchObject({ ...annotation, text: 'Changed', note: '', updatedAt: expect.any(Number) });
    expect(updated!.updatedAt).toBeGreaterThan(annotation.updatedAt);
    expect(await updateAnnotation('missing', {})).toBeUndefined();
    await softDelete('annotations', annotation.id);
    expect(await listAnnotations(page.id)).toEqual([]);
    expect(await updateAnnotation(annotation.id, { text: 'No' })).toBeUndefined();
  });

  it('keeps the anchoring selectors and the explanation it was given', async () => {
    const page = await savePage({ url: 'https://example.com', title: 'Example' });
    const annotation = await addAnnotation({
      pageId: page.id, text: 'all you need', target: TARGET, explanation: 'Why it matters.',
    });
    expect(annotation.target).toEqual(TARGET);
    expect(annotation.orphaned).toBeUndefined();
    expect((await listAnnotations(page.id))[0]).toEqual(annotation);

    // Re-anchoring on a changed page replaces the selectors.
    const moved = { ...TARGET, position: { start: 99, end: 111 } };
    const updated = await updateAnnotation(annotation.id, { target: moved, explanation: undefined });
    expect(updated).toMatchObject({ target: moved, explanation: undefined });
  });

  it('records whether a quote could be found, without touching updatedAt', async () => {
    const page = await savePage({ url: 'https://example.com', title: 'Example' });
    const annotation = await addAnnotation({ pageId: page.id, text: 'Quote', target: TARGET });

    expect(await setAnnotationOrphaned(annotation.id, true)).toBe(true);
    const orphaned = (await listAnnotations(page.id))[0]!;
    expect(orphaned.orphaned).toBe(true);
    // Derived from the page, not an edit by the user: order is left alone.
    expect(orphaned.updatedAt).toBe(annotation.updatedAt);

    expect(await setAnnotationOrphaned(annotation.id, false)).toBe(false);
    expect((await listAnnotations(page.id))[0]!.orphaned).toBe(false);
    expect(await setAnnotationOrphaned('missing', true)).toBeUndefined();
    await softDelete('annotations', annotation.id);
    expect(await setAnnotationOrphaned(annotation.id, true)).toBeUndefined();
  });

  it('stores the AI explanation, question and sources with a note', async () => {
    const page = await savePage({ url: 'https://example.com', title: 'Example' });
    const annotation = await addAnnotation({
      pageId: page.id, text: 'Quote', note: 'Mine', explanation: 'It means X.', question: 'What?',
      sources: [{ title: 'Other', url: 'https://other.example', tabId: 7 } as never],
      id: 'tamper', deleted: true,
    } as never);
    expect(annotation).toMatchObject({
      text: 'Quote', note: 'Mine', explanation: 'It means X.', question: 'What?',
      sources: [{ title: 'Other', url: 'https://other.example' }], deleted: false,
    });
    expect(annotation.id).not.toBe('tamper');
    expect(annotation.sources![0]).not.toHaveProperty('tabId');
    expect(await listAnnotations(page.id)).toEqual([annotation]);
    const bare = await addAnnotation({ pageId: page.id, text: 'Only a quote' });
    expect(Object.keys(bare)).not.toContain('explanation');
  });

  it('rejects missing or deleted parent pages without inserting children', async () => {
    await expect(addAnnotation({ pageId: 'missing', text: 'Text' })).rejects.toThrow('Active page not found');
    const page = await savePage({ url: 'https://example.com', title: 'Example' });
    await softDelete('pages', page.id);
    await expect(addChatSummary({ pageId: page.id, summary: 'Summary' })).rejects.toThrow('Active page not found');
    expect(await db.annotations.count()).toBe(0);
    expect(await db.chatSummaries.count()).toBe(0);
  });
});

describe('summaries and collections', () => {
  it('lists summaries newest first and filters by page', async () => {
    expect(await listChatSummaries()).toEqual([]);
    const page = await savePage({ url: 'https://example.com', title: 'Example' });
    const first = await addChatSummary({ pageId: page.id, summary: 'First' });
    // Explicit times avoid depending on wall-clock resolution for ordering.
    await db.chatSummaries.update(first.id, { createdAt: 1 });
    const second = await addChatSummary({ pageId: page.id, summary: 'Second' });
    expect((await listChatSummaries(page.id)).map(record => record.id)).toEqual([second.id, first.id]);
    expect(await listChatSummaries('missing')).toEqual([]);
    await softDelete('chatSummaries', second.id);
    expect((await listChatSummaries()).map(record => record.id)).toEqual([first.id]);
  });

  it('lists collections oldest first and excludes tombstones', async () => {
    expect(await listCollections()).toEqual([]);
    const first = await createCollection({ name: 'First' });
    await db.collections.update(first.id, { createdAt: 1 });
    const second = await createCollection({ name: 'Second' });
    expect((await listCollections()).map(record => record.id)).toEqual([first.id, second.id]);
    await softDelete('collections', first.id);
    expect(await listCollections()).toEqual([second]);
  });
});

describe('soft deletion', () => {
  it('retains all record types, advances timestamps, and never cascades', async () => {
    const page = await savePage({ url: 'https://example.com', title: 'Example' });
    const annotation = await addAnnotation({ pageId: page.id, text: 'Text' });
    const summary = await addChatSummary({ pageId: page.id, summary: 'Summary' });
    const collection = await createCollection({ name: 'Collection' });
    await softDelete('pages', page.id);
    expect(await listAnnotations(page.id)).toEqual([annotation]);
    expect(await listChatSummaries(page.id)).toEqual([summary]);
    for (const [table, record] of [
      ['pages', page], ['annotations', annotation], ['chatSummaries', summary], ['collections', collection],
    ] as const) {
      if (table !== 'pages') expect(await softDelete(table, record.id)).toBe(true);
      const stored = await db.table(table).get(record.id);
      expect(stored.deleted).toBe(true);
      expect(stored.updatedAt).toBeGreaterThan(record.updatedAt);
      expect(stored.createdAt).toBe(record.createdAt);
      expect(await softDelete(table, record.id)).toBe(false);
      expect(await softDelete(table, 'missing')).toBe(false);
    }
  });

  it('propagates database failures', async () => {
    db.close({ disableAutoOpen: true });
    await expect(listCollections()).rejects.toThrow();
  });
});

describe('URL normalization', () => {
  it.each([
    ['https://EXAMPLE.com/article/?utm_source=google#section2', 'https://example.com/article'],
    ['https://example.com/search?q=typescript&utm_campaign=test', 'https://example.com/search?q=typescript'],
    // Removing a tracking parameter must not re-encode the others.
    ['https://a.com/s?q=a%20b&utm_source=x', 'https://a.com/s?q=a%20b'],
    ['https://a.com/s?q=~&fbclid=1', 'https://a.com/s?q=~'],
    ['https://a.com/s?q=a,b&gclid=1&page=2', 'https://a.com/s?q=a,b&page=2'],
    ['https://a.com/s?UTM_Source=x&q=1', 'https://a.com/s?q=1'],
    ['https://a.com/s?utm%5Fsource=x&q=1', 'https://a.com/s?q=1'],
    ['https://a.com/s?q=1&&', 'https://a.com/s?q=1'],
    // Hash routes are separate pages of a single-page app; other fragments aren't.
    ['https://app.com/#/inbox', 'https://app.com/#/inbox'],
    ['https://app.com/#!/settings?utm_source=x', 'https://app.com/#!/settings?utm_source=x'],
    ['https://app.com/docs#section-2', 'https://app.com/docs'],
    ['https://example.com/?UTM_SOURCE=a&fbclid=b&gclid=c&msclkid=d&mc_eid=e', 'https://example.com/'],
    ['https://example.com/a/b///#hash', 'https://example.com/a/b'],
    ['https://example.com', 'https://example.com/'],
    ['http://EXAMPLE.com/Path?id=1&id=2&ref=book', 'http://example.com/Path?id=1&id=2&ref=book'],
    ['https://example.com/a%2Fb?q=x%2Fy', 'https://example.com/a%2Fb?q=x%2Fy'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeUrl(input)).toBe(expected);
    expect(normalizeUrl(expected)).toBe(expected);
  });

  it.each(['bad URL', '/relative', 'file:///tmp/file', 'javascript:alert(1)'])('rejects %s', input => {
    expect(() => normalizeUrl(input)).toThrow(TypeError);
  });
});

it('permanently clears only the current page annotations including tombstones', async () => {
  const first = await savePage({ url: 'https://example.com/a', title: 'A' });
  const other = await savePage({ url: 'https://example.com/b', title: 'B' });
  const a = await addAnnotation({ pageId: first.id, text: 'secret' });
  await softDelete('annotations', a.id);
  await addAnnotation({ pageId: other.id, text: 'keep' });
  await addChatSummary({ pageId: first.id, summary: 'keep summary' });
  await createCollection({ name: 'keep collection' });
  expect(await clearPageNotes('https://example.com/a?utm_source=test#part')).toBe(1);
  expect(await db.annotations.get(a.id)).toBeUndefined();
  expect(await listAnnotations(other.id)).toHaveLength(1);
  expect(await db.pages.count()).toBe(2);
  expect(await db.chatSummaries.count()).toBe(1);
  expect(await db.collections.count()).toBe(1);
  expect(await clearPageNotes('https://example.com/missing')).toBe(0);
});
it('physically clears every table and rolls back failures', async () => {
  const page = await savePage({ url: 'https://example.com', title: 'secret' });
  await addAnnotation({ pageId: page.id, text: 'secret' });
  await addChatSummary({ pageId: page.id, summary: 'secret' });
  await createCollection({ name: 'secret' });
  const spy = vi.spyOn(db.collections, 'clear').mockRejectedValueOnce(new Error('failed'));
  await expect(clearAllData()).rejects.toThrow('failed');
  expect(await db.pages.count()).toBe(1);
  spy.mockRestore();
  await clearAllData();
  for (const table of db.tables) expect(await table.count()).toBe(0);
});

describe('getPageByUrl for pages that can never be saved', () => {
  it('returns undefined instead of throwing', async () => {
    await expect(getPageByUrl('chrome://newtab/')).resolves.toBeUndefined();
    await expect(getPageByUrl('not a url')).resolves.toBeUndefined();
  });
});
