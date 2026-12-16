import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'notion_tickets' })
export class NotionTicketEntity {
  @PrimaryColumn({ type: 'text', name: 'id' })
  id!: string;

  @Column({ type: 'text', name: 'project' })
  project!: string;

  @Column({ type: 'text', name: 'title' })
  title!: string;

  @Column({ type: 'text', name: 'status' })
  status!: string;

  @Column({ type: 'text', name: 'assignee', nullable: true })
  assignee!: string | null;

  @Column({ type: 'text', name: 'url', nullable: true })
  url!: string | null;

  @Column({ type: 'text', name: 'notion_updated_at', nullable: true })
  notionUpdatedAt!: string | null;

  @Column({ type: 'text', name: 'first_received_at' })
  firstReceivedAt!: string;

  @Column({ type: 'text', name: 'last_received_at' })
  lastReceivedAt!: string;

  @Column({ type: 'text', name: 'raw' })
  raw!: string;
}
