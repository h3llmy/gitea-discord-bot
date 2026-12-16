import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  parseNotionTicket,
  propertyText,
} from '../src/notion/notion.webhook.service.js';

function raw(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value));
}

describe('parseNotionTicket', () => {
  it('parses the flat automation payload', () => {
    const payload = {
      id: 'page-1',
      project: 'MLS',
      title: 'Fix login',
      status: 'Open',
      assignee: 'Helmi',
      url: 'https://notion.so/page-1',
      updated_at: '2026-12-10T09:00:00Z',
    };
    expect(parseNotionTicket(payload, raw(payload))).toEqual({
      id: 'page-1',
      project: 'MLS',
      title: 'Fix login',
      status: 'Open',
      assignee: 'Helmi',
      url: 'https://notion.so/page-1',
      notionUpdatedAt: '2026-12-10T09:00:00Z',
    });
  });

  it('parses a native Notion page event', () => {
    const payload = {
      type: 'page.properties_updated',
      entity: { id: 'page-2', type: 'page' },
      data: {
        properties: {
          Name: { title: [{ plain_text: 'Broken export' }] },
          Status: { status: { name: 'In progress' } },
          Assignee: { people: [{ name: 'Helmi' }] },
          Project: { select: { name: 'Billing' } },
        },
      },
    };
    expect(parseNotionTicket(payload, raw(payload))).toMatchObject({
      id: 'page-2',
      project: 'Billing',
      title: 'Broken export',
      status: 'In progress',
      assignee: 'Helmi',
    });
  });

  it('falls back to a stable hash when no id is present', () => {
    const payload = { title: 'No id' };
    const body = raw(payload);
    const expected = createHash('sha256').update(body).digest('hex');
    expect(parseNotionTicket(payload, body).id).toBe(expected);
    expect(parseNotionTicket(payload, body).id).toBe(expected);
  });

  it('prefers the page id over the event id', () => {
    const payload = {
      id: 'event-id',
      entity: { id: 'page-id', type: 'page' },
    };
    expect(parseNotionTicket(payload, raw(payload)).id).toBe('page-id');
  });
});

describe('propertyText', () => {
  it('reads rich text, select, status and people values', () => {
    expect(
      propertyText({
        rich_text: [{ plain_text: 'a' }, { plain_text: 'b' }],
      }),
    ).toBe('ab');
    expect(propertyText({ select: { name: 'Done' } })).toBe('Done');
    expect(propertyText({ status: { name: 'Blocked' } })).toBe('Blocked');
    expect(propertyText({ people: [{ name: 'A' }, { name: 'B' }] })).toBe(
      'A, B',
    );
    expect(propertyText('plain')).toBe('plain');
    expect(propertyText({})).toBeUndefined();
  });
});
