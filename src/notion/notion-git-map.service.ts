import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotionGitMappingEntity } from './notion-git-mapping.entity.js';
import { statusForBranch } from './notion-git.constants.js';
import type {
  INotionGitMapService,
  NotionGitMappingRecord,
} from './notion.types.js';

/** Canonical repository key, matching Gitea's owner/repo form case-insensitively. */
export function normalizeRepoName(repo: string): string {
  return repo.trim().toLowerCase();
}

@Injectable()
export class NotionGitMapService implements INotionGitMapService {
  private readonly logger = new Logger(NotionGitMapService.name);

  public constructor(
    @InjectRepository(NotionGitMappingEntity)
    private readonly mappings: Repository<NotionGitMappingEntity>,
  ) {}

  async setMapping(
    repo: string,
    branch: string,
    status: string,
  ): Promise<'created' | 'updated'> {
    const normalizedRepo = normalizeRepoName(repo);
    const normalizedBranch = branch.trim();
    const normalizedStatus = status.trim();

    const existing = await this.mappings.findOneBy({
      repo: normalizedRepo,
      branch: normalizedBranch,
    });
    if (existing) {
      existing.status = normalizedStatus;
      existing.updatedAt = new Date().toISOString();
      await this.mappings.save(existing);
      this.logger.log(
        `Updated Notion git mapping ${normalizedRepo} [${normalizedBranch}] -> ${normalizedStatus}`,
      );
      return 'updated';
    }

    await this.mappings.save({
      repo: normalizedRepo,
      branch: normalizedBranch,
      status: normalizedStatus,
    });
    this.logger.log(
      `Created Notion git mapping ${normalizedRepo} [${normalizedBranch}] -> ${normalizedStatus}`,
    );
    return 'created';
  }

  async removeMapping(repo: string, branch: string): Promise<boolean> {
    const normalizedRepo = normalizeRepoName(repo);
    const normalizedBranch = branch.trim();
    const result = await this.mappings.delete({
      repo: normalizedRepo,
      branch: normalizedBranch,
    });
    const removed = (result.affected ?? 0) > 0;
    if (removed) {
      this.logger.log(
        `Removed Notion git mapping ${normalizedRepo} [${normalizedBranch}]`,
      );
    }
    return removed;
  }

  async clearMappings(repo: string): Promise<number> {
    const normalizedRepo = normalizeRepoName(repo);
    const result = await this.mappings.delete({ repo: normalizedRepo });
    const removed = result.affected ?? 0;
    this.logger.log(
      `Cleared ${removed} Notion git mapping(s) for ${normalizedRepo}`,
    );
    return removed;
  }

  async listMappings(repo?: string): Promise<NotionGitMappingRecord[]> {
    const normalizedRepo = repo ? normalizeRepoName(repo) : undefined;
    const rows = await this.mappings.find({
      ...(normalizedRepo ? { where: { repo: normalizedRepo } } : {}),
      order: { repo: 'ASC', branch: 'ASC' },
    });
    return rows.map((row) => ({
      repo: row.repo,
      branch: row.branch,
      status: row.status,
    }));
  }

  async resolveStatus(
    repo: string | undefined,
    branch: string,
  ): Promise<string | undefined> {
    const normalizedBranch = branch.trim();
    if (repo && repo.trim().length > 0) {
      const custom = await this.mappings.findOneBy({
        repo: normalizeRepoName(repo),
        branch: normalizedBranch,
      });
      if (custom) return custom.status;
    }
    return statusForBranch(normalizedBranch);
  }
}
