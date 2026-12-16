import { Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { McpTransport } from './mcp.types.js';

@Entity({ name: 'mcp_servers' })
@Unique(['guildId', 'name'])
export class McpServerEntity {
  @PrimaryGeneratedColumn({ type: 'integer', name: 'id' })
  id!: number;

  @Column({ type: 'text', name: 'guild_id' })
  guildId!: string;

  @Column({ type: 'text', name: 'name' })
  name!: string;

  @Column({ type: 'text', name: 'transport' })
  transport!: McpTransport;

  @Column({ type: 'text', name: 'command', nullable: true })
  command!: string | null;

  @Column({ type: 'text', name: 'args', default: '[]' })
  args!: string;

  @Column({ type: 'text', name: 'env_enc', nullable: true })
  envEnc!: string | null;

  @Column({ type: 'text', name: 'url', nullable: true })
  url!: string | null;

  @Column({ type: 'text', name: 'headers_enc', nullable: true })
  headersEnc!: string | null;

  @Column({ type: 'boolean', name: 'enabled', default: true })
  enabled!: boolean;

  @Column({
    type: 'text',
    name: 'created_at',
    default: () => "datetime('now')",
  })
  createdAt!: string;
}
