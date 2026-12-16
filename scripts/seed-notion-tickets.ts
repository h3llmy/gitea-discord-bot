#!/usr/bin/env bun
// Seed dummy Notion tickets into the digest's previous-week window.
//
// Usage:
//   bun scripts/seed-notion-tickets.ts
//
// Reads DB_PATH and REPORT_TZ from the environment (Bun loads .env).
// Rows are upserted by id, so running it again just refreshes the data.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DataSource } from 'typeorm';
import { NotionTicketEntity } from '../src/notion/notion-ticket.entity.js';
import { shiftDay, wallToUtc, weekWindow } from '../src/shared/date.js';

type Seed = {
  project: string;
  title: string;
  status: string;
  assignee?: string;
  /** Days after the Monday that starts the digest week (0-6). */
  dayOffset: number;
  hour: number;
};

const seeds: Seed[] = [
  { project: 'MLS', title: 'Fix login redirect loop', status: 'Open', assignee: 'Helmi', dayOffset: 0, hour: 9 },
  { project: 'MLS', title: 'Export fails for large files', status: 'In progress', assignee: 'Ayu', dayOffset: 1, hour: 14 },
  { project: 'MLS', title: 'Update API documentation', status: 'Done', assignee: 'Helmi', dayOffset: 2, hour: 11 },
  { project: 'MLS', title: 'Slow autocomplete on repos', status: 'In review', assignee: 'Ayu', dayOffset: 4, hour: 16 },
  { project: 'Billing', title: 'Invoice rounding error', status: 'In review', assignee: 'Sari', dayOffset: 0, hour: 13 },
  { project: 'Billing', title: 'Add refund flow', status: 'Open', assignee: 'Sari', dayOffset: 2, hour: 10 },
  { project: 'Billing', title: 'Reconcile Stripe webhooks', status: 'Done', dayOffset: 5, hour: 15 },
  { project: 'Platform', title: 'Upgrade Node runtime', status: 'Done', assignee: 'Budi', dayOffset: 1, hour: 8 },
  { project: 'Platform', title: 'Flaky CI tests', status: 'Open', assignee: 'Budi', dayOffset: 3, hour: 17 },
  { project: 'Platform', title: 'Rotate SMTP credentials', status: 'Blocked', assignee: 'Budi', dayOffset: 6, hour: 9 },
  { project: 'Uncategorized', title: 'Investigate webhook retries', status: 'Unknown', dayOffset: 6, hour: 12 },
];

const dbPath = process.env.DB_PATH ?? 'data/bot.sqlite';
const tz = process.env.REPORT_TZ ?? 'UTC';
const week = weekWindow(new Date(), tz);

mkdirSync(dirname(dbPath), { recursive: true });

const datasource = new DataSource({
  type: 'better-sqlite3',
  database: dbPath,
  entities: [NotionTicketEntity],
  synchronize: true,
});
await datasource.initialize();

const rows = seeds.map((seed, index) => {
  const id = `seed-${index + 1}`;
  const url = `https://www.notion.so/${id}`;
  const receivedAt = wallToUtc(
    shiftDay(week.fromDay, seed.dayOffset),
    `${String(seed.hour).padStart(2, '0')}:00`,
    tz,
  ).toISOString();
  return {
    id,
    project: seed.project,
    title: seed.title,
    status: seed.status,
    assignee: seed.assignee ?? null,
    url,
    notionUpdatedAt: receivedAt,
    firstReceivedAt: receivedAt,
    lastReceivedAt: receivedAt,
    raw: JSON.stringify({
      id,
      project: seed.project,
      title: seed.title,
      status: seed.status,
      assignee: seed.assignee,
      url,
    }),
  };
});

await datasource.getRepository(NotionTicketEntity).save(rows);
await datasource.destroy();

console.log(`Seeded ${rows.length} dummy tickets into ${dbPath}`);
console.log(
  `Digest window: ${week.fromDay} 00:00 -> ${week.toDay} 00:00 (${tz})`,
);
console.log(
  'Next: add a receiver with /notion receiver-add and make sure SMTP is configured.',
);
