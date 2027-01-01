import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Relation,
} from 'typeorm';
import type { ProjectVersionKind } from '@devdesigner/shared';
import { Project } from '../projects/project.entity';

/**
 * What a project looked like at one moment (see VersionsService). The content is a gzipped
 * project file without its images: those stay in the media store, which keeps a file as long as
 * a version refers to it (`project_version_files`).
 */
@Entity('project_versions')
@Index('idx_project_versions_project_created', ['projectId', 'createdAt'])
export class ProjectVersionEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar' })
  projectId!: string;

  @ManyToOne(() => Project, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'projectId' })
  project?: Relation<Project>;

  @Column({ type: 'varchar', length: 16 })
  kind!: ProjectVersionKind;

  /** Given by a person; a version with a name is never thinned out. */
  @Column({ type: 'varchar', nullable: true })
  name!: string | null;

  /** The project's revision this shows: still current means there is nothing new to record. */
  @Column({ type: 'integer' })
  revision!: number;

  /** SHA-256 of the content before compression, so the same content is not stored twice in a row. */
  @Column({ type: 'varchar', length: 64 })
  hash!: string;

  @Column({ type: 'blob', select: false })
  content!: Buffer;

  @Column({ type: 'integer' })
  contentBytes!: number;

  // What was in it, for the list.
  @Column({ type: 'integer', default: 0 })
  tables!: number;

  @Column({ type: 'integer', default: 0 })
  elements!: number;

  @Column({ type: 'integer', default: 0 })
  slides!: number;

  @Column({ type: 'integer', default: 0 })
  sequences!: number;

  @CreateDateColumn()
  createdAt!: Date;
}

/** A media file a version's content uses, by the image id the content knows it by. */
@Entity('project_version_files')
@Index('idx_project_version_files_sha', ['sha256'])
export class ProjectVersionFileEntity {
  @PrimaryColumn({ type: 'varchar' })
  versionId!: string;

  @PrimaryColumn({ type: 'varchar' })
  imageId!: string;

  @ManyToOne(() => ProjectVersionEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'versionId' })
  version?: Relation<ProjectVersionEntity>;

  @Column({ type: 'varchar', length: 64 })
  sha256!: string;

  @Column({ type: 'varchar' })
  mimeType!: string;

  @Column({ type: 'integer' })
  byteSize!: number;
}
