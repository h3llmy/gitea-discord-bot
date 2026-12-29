import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import {
  asRecord,
  firstString,
  propertyText,
} from './notion.webhook.service.js';
import type {
  INotionApiService,
  NotionPageCandidate,
  NotionStatusUpdateResult,
} from './notion.types.js';

const NOTION_API_BASE = 'https://api.notion.com/v1';
const NOTION_API_VERSION = '2022-06-28';
const NOTION_PAGE_SIZE = 100;
const MAX_SEARCH_PAGES = 10;
const MAX_DATABASE_PAGES = 20;

type NotionListResponse = {
  results?: unknown[];
  has_more?: boolean;
  next_cursor?: string | null;
};

/** Every readable property value of a Notion page, for ticket key matching. */
export function candidateFromPage(
  page: unknown,
): NotionPageCandidate | undefined {
  const rec = asRecord(page);
  const id = firstString(rec?.['id']);
  if (!id) return undefined;
  const properties = asRecord(rec?.['properties']) ?? {};
  const text = Object.values(properties)
    .map((value) => propertyText(value))
    .filter((value): value is string => Boolean(value))
    .join(' ');
  return { id, text };
}

export function pageTitle(
  properties: Record<string, unknown>,
): string | undefined {
  for (const value of Object.values(properties)) {
    const prop = asRecord(value);
    if (prop?.['type'] !== 'title') continue;
    const text = propertyText(value);
    if (text) return text;
  }
  return undefined;
}

@Injectable()
export class NotionApiService implements INotionApiService {
  private readonly logger = new Logger(NotionApiService.name);

  public constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}

  private headers(): Record<string, string> {
    const token = this.config.get<string>('NOTION_TOKEN');
    if (!token) {
      throw new Error(
        'NOTION_TOKEN is not configured, cannot update Notion ticket status.',
      );
    }
    return {
      Authorization: `Bearer ${token}`,
      'Notion-Version': NOTION_API_VERSION,
      'Content-Type': 'application/json',
    };
  }

  private toNotionError(path: string, err: unknown): Error {
    if (err instanceof AxiosError) {
      const status = err.response?.status;
      const data = asRecord(err.response?.data);
      const detail = firstString(data?.['message'], data?.['code']);
      this.logger.warn(
        `Notion request failed (${status ?? 'network error'}): ${path}`,
      );
      if (status === 401) {
        return new Error(
          'Notion rejected NOTION_TOKEN. Check the token and integration access.',
        );
      }
      if (status === 404) {
        return new Error(
          `Notion resource not found or not shared with the integration: ${path}`,
        );
      }
      if (status === 400) {
        return new Error(
          `Notion rejected the request on ${path}${detail ? `: ${detail}` : ''}`,
        );
      }
      return new Error(
        `Notion request failed${status ? ` (${status})` : ''} on ${path}${detail ? `: ${detail}` : ''}`,
      );
    }
    return new Error(`Notion request failed on ${path}`);
  }

  private async request<T>(
    method: 'get' | 'post' | 'patch',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${NOTION_API_BASE}${path}`;
    const headers = this.headers();
    this.logger.debug(`${method.toUpperCase()} ${path}`);
    try {
      const response =
        method === 'get'
          ? await firstValueFrom(this.http.get<T>(url, { headers }))
          : method === 'post'
            ? await firstValueFrom(this.http.post<T>(url, body, { headers }))
            : await firstValueFrom(this.http.patch<T>(url, body, { headers }));
      return response.data;
    } catch (err) {
      throw this.toNotionError(path, err);
    }
  }

  async updateStatus(
    pageId: string,
    propertyName: string,
    value: string,
  ): Promise<NotionStatusUpdateResult> {
    const path = `/pages/${encodeURIComponent(pageId)}`;
    const page = await this.request<unknown>('get', path);
    const properties = asRecord(asRecord(page)?.['properties']);
    if (!properties) {
      throw new Error(`Notion page ${pageId} has no properties.`);
    }
    const title = pageTitle(properties);

    const wanted = propertyName.trim().toLowerCase();
    const propertyKey = Object.keys(properties).find(
      (name) => name.toLowerCase() === wanted,
    );
    if (!propertyKey) {
      throw new Error(
        `Notion page ${pageId} has no property "${propertyName}" (found: ${Object.keys(properties).join(', ') || 'none'}).`,
      );
    }

    const property = asRecord(properties[propertyKey]);
    const type = firstString(property?.['type']);
    const current = type
      ? firstString(asRecord(property?.[type])?.['name'])
      : undefined;
    const currentText = current ?? propertyText(properties[propertyKey]) ?? '';

    if (currentText === value) {
      this.logger.debug(
        `Notion page ${pageId} property "${propertyKey}" is already "${value}"`,
      );
      return { outcome: 'unchanged', previousStatus: currentText, title };
    }

    if (type !== 'status' && type !== 'select') {
      throw new Error(
        `Notion property "${propertyKey}" on page ${pageId} has unsupported type "${type ?? 'unknown'}" (expected status or select).`,
      );
    }

    await this.request<unknown>('patch', path, {
      properties: {
        [propertyKey]: { [type]: { name: value } },
      },
    });
    return { outcome: 'updated', previousStatus: currentText, title };
  }

  async searchPages(query: string): Promise<NotionPageCandidate[]> {
    const out: NotionPageCandidate[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
      const data = await this.request<NotionListResponse>('post', '/search', {
        query,
        filter: { value: 'page', property: 'object' },
        page_size: NOTION_PAGE_SIZE,
        ...(cursor ? { start_cursor: cursor } : {}),
      });
      for (const item of data.results ?? []) {
        const candidate = candidateFromPage(item);
        if (candidate) out.push(candidate);
      }
      if (!data.has_more || !data.next_cursor) return out;
      cursor = data.next_cursor;
    }
    this.logger.warn(
      `Stopped searching Notion for "${query}" after ${MAX_SEARCH_PAGES} pages, result may be truncated`,
    );
    return out;
  }

  async queryDatabase(databaseId: string): Promise<NotionPageCandidate[]> {
    const path = `/databases/${encodeURIComponent(databaseId.trim())}/query`;
    const out: NotionPageCandidate[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_DATABASE_PAGES; page++) {
      const data = await this.request<NotionListResponse>('post', path, {
        page_size: NOTION_PAGE_SIZE,
        ...(cursor ? { start_cursor: cursor } : {}),
      });
      for (const item of data.results ?? []) {
        const candidate = candidateFromPage(item);
        if (candidate) out.push(candidate);
      }
      if (!data.has_more || !data.next_cursor) return out;
      cursor = data.next_cursor;
    }
    this.logger.warn(
      `Stopped querying Notion database ${databaseId} after ${MAX_DATABASE_PAGES} pages, result may be truncated`,
    );
    return out;
  }
}
