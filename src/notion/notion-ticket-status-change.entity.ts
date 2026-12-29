import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'notion_ticket_status_changes' })
@Index(['changedAt'])
export class NotionTicketStatusChangeEntity {
  @PrimaryGeneratedColumn({ type: 'integer', name: 'id' })
  id!: number;

  @Column({ type: 'text', name: 'ticket_id' })
  ticketId!: string;

  @Column({ type: 'text', name: 'project', nullable: true })
  project!: string | null;

  @Column({ type: 'text', name: 'title' })
  title!: string;

  @Column({ type: 'text', name: 'url', nullable: true })
  url!: string | null;

  @Column({ type: 'text', name: 'from_status' })
  fromStatus!: string;

  @Column({ type: 'text', name: 'to_status' })
  toStatus!: string;

  @Column({ type: 'text', name: 'source' })
  source!: string;

  @Column({ type: 'text', name: 'repo', nullable: true })
  repo!: string | null;

  @Column({ type: 'text', name: 'branch', nullable: true })
  branch!: string | null;

  @Column({ type: 'text', name: 'changed_at' })
  changedAt!: string;
}
