import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CryptoService } from '../shared/services/crypto.service.js';
import { UserRepoEntity } from './user-repo.entity.js';
import { UserEntity } from './user.entity.js';
import type { ICryptoService } from './users.types.js';
import type { IUsersService, TrackedRepo, UserRecord } from './users.types.js';

@Injectable()
export class UsersService implements IUsersService {
  private readonly logger = new Logger(UsersService.name);

  public constructor(
    @InjectRepository(UserEntity)
    private readonly users: Repository<UserEntity>,
    @InjectRepository(UserRepoEntity)
    private readonly repos: Repository<UserRepoEntity>,
    @Inject(CryptoService) private readonly crypto: ICryptoService,
  ) {}

  async register(
    discordId: string,
    giteaLogin: string,
    giteaToken: string,
  ): Promise<void> {
    await this.users.save({
      discordId,
      giteaLogin,
      giteaTokenEnc: this.crypto.encrypt(giteaToken),
    });
    this.logger.log(
      `Linked Gitea account ${giteaLogin} to Discord user ${discordId}`,
    );
  }

  async getUser(discordId: string): Promise<UserRecord | undefined> {
    const row = await this.users.findOneBy({ discordId });
    if (!row) return undefined;
    return {
      discordId: row.discordId,
      giteaLogin: row.giteaLogin,
      giteaToken: this.crypto.decrypt(row.giteaTokenEnc),
      repos: await this.listRepos(discordId),
    };
  }

  async addRepo(
    discordId: string,
    fullName: string,
    branch?: string,
  ): Promise<void> {
    if (!(await this.getUser(discordId))) {
      throw new Error('User not registered. Run /gitea connect first.');
    }
    const existing = await this.repos.findOneBy({ discordId, fullName });
    if (existing) {
      existing.branch = branch ?? existing.branch ?? null;
      await this.repos.save(existing);
      this.logger.log(
        `Updated tracked repo ${fullName}${existing.branch ? ` [${existing.branch}]` : ''} for Discord user ${discordId}`,
      );
      return;
    }
    await this.repos.save({ discordId, fullName, branch: branch ?? null });
    this.logger.log(
      `Tracking repo ${fullName}${branch ? ` [${branch}]` : ''} for Discord user ${discordId}`,
    );
  }

  async removeRepo(discordId: string, fullName: string): Promise<void> {
    const result = await this.repos.delete({ discordId, fullName });
    if ((result.affected ?? 0) > 0) {
      this.logger.log(
        `Stopped tracking repo ${fullName} for Discord user ${discordId}`,
      );
    } else {
      this.logger.warn(
        `Remove requested for untracked repo ${fullName} (Discord user ${discordId})`,
      );
    }
  }

  async listRepos(discordId: string): Promise<TrackedRepo[]> {
    const rows = await this.repos.find({
      where: { discordId },
      order: { fullName: 'ASC' },
    });
    return rows.map((r) => ({
      fullName: r.fullName,
      ...(r.branch ? { branch: r.branch } : {}),
    }));
  }

  async listAllUsers(): Promise<UserRecord[]> {
    const rows = await this.users.find();
    const out: UserRecord[] = [];
    for (const r of rows) {
      out.push({
        discordId: r.discordId,
        giteaLogin: r.giteaLogin,
        giteaToken: this.crypto.decrypt(r.giteaTokenEnc),
        repos: await this.listRepos(r.discordId),
      });
    }
    return out;
  }
}
