import {
  Column,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

@Entity({ name: 'notion_receivers' })
@Unique(['guildId', 'email'])
export class NotionReceiverEntity {
  @PrimaryGeneratedColumn({ type: 'integer', name: 'id' })
  id!: number;

  @Column({ type: 'text', name: 'guild_id' })
  guildId!: string;

  @Column({ type: 'text', name: 'email' })
  email!: string;

  @Column({
    type: 'text',
    name: 'created_at',
    default: () => "datetime('now')",
  })
  createdAt!: string;
}
