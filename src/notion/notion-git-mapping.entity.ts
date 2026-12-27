import { Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity({ name: 'notion_git_mappings' })
@Unique(['repo', 'branch'])
export class NotionGitMappingEntity {
  @PrimaryGeneratedColumn({ type: 'integer', name: 'id' })
  id!: number;

  @Column({ type: 'text', name: 'repo' })
  repo!: string;

  @Column({ type: 'text', name: 'branch' })
  branch!: string;

  @Column({ type: 'text', name: 'status' })
  status!: string;

  @Column({
    type: 'text',
    name: 'created_at',
    default: () => "datetime('now')",
  })
  createdAt!: string;

  @Column({
    type: 'text',
    name: 'updated_at',
    default: () => "datetime('now')",
  })
  updatedAt!: string;
}
