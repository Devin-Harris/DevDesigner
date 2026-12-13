import { Column, Entity, JoinColumn, OneToOne, PrimaryColumn, Relation } from 'typeorm';
import { Project } from './project.entity';

/**
 * A project's custom presentation themes (JSON array of SlideTheme), kept out of the
 * `projects` row (perf round 2, PS-2). That row is rewritten on every edit (revision
 * bump), and a theme library can be megabytes; here it is only written when the themes
 * change. No row = no custom themes.
 */
@Entity('project_themes')
export class ProjectThemesEntity {
  @PrimaryColumn({ type: 'varchar' })
  projectId!: string;

  @OneToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'projectId' })
  project!: Relation<Project>;

  @Column({ type: 'text' })
  themesJson!: string;
}
