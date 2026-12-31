import { promisify } from 'node:util';
import { gzip as gzipCb } from 'node:zlib';
import { Injectable, Optional, StreamableFile } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { AccessLevel, GraphCacheStats, ProjectGraphResponse, UpdateViewportDto } from '@devdesigner/shared';
import type { Request, Response } from 'express';
import {
  etagMatches,
  projectGraphTag,
  projectRevision,
  setGraphCacheHeaders,
} from '../http/project-revision';

const gzip = promisify(gzipCb);

/** Same threshold as the compression middleware in main.ts. */
const GZIP_MIN_BYTES = 1024;

/** Someone opened a project (its graph was asked for, changed or not). */
export const PROJECT_READ_EVENT = 'project.read';
export interface ProjectReadEvent {
  projectId: string;
  accessLevel: AccessLevel;
}

interface Entry {
  projectId: string;
  revision: number;
  json: Buffer;
  gzip?: Buffer;
  /** A viewport saved since the body was built; patched in on the next read. */
  viewport?: UpdateViewportDto;
}

/**
 * Serialized project graphs keyed by project + revision + access level (perf
 * P3.4 / S8), bounded by total bytes (GRAPH_CACHE_MAX_BYTES, default 64 MB; 0 =
 * off). A hit skips the ~9 queries, the mapping, JSON.stringify and gzip: the
 * gzipped body is computed once per entry and sent with Content-Encoding set, which
 * the compression middleware leaves alone. A new revision makes older entries of
 * that project unreachable, and they are dropped as soon as the new one is stored.
 */
@Injectable()
export class GraphCache {
  private readonly entries = new Map<string, Entry>();
  private bytes = 0;
  readonly maxBytes: number;
  /** Since boot (perf round 2, RP0.2): body served from cache / built / answered 304. */
  private readonly counts = { hits: 0, misses: 0, notModified: 0 };

  constructor(
    config: ConfigService,
    @Optional() private readonly events?: EventEmitter2,
  ) {
    this.maxBytes = Number(config.get<number>('GRAPH_CACHE_MAX_BYTES', 64 * 1024 * 1024));
  }

  get size(): number {
    return this.entries.size;
  }

  get totalBytes(): number {
    return this.bytes;
  }

  /** Counters for the admin realtime page. */
  stats(): GraphCacheStats {
    return { entries: this.entries.size, bytes: this.bytes, maxBytes: this.maxBytes, ...this.counts };
  }

  /**
   * Answer a graph GET: 304 when the caller's tag is current, else the (cached or
   * freshly built) body. The revision is taken BEFORE building, so a write landing
   * mid-read leaves the tag outdated rather than the body.
   */
  async respond(
    projectId: string,
    accessLevel: AccessLevel,
    req: Request,
    res: Response,
    build: () => Promise<ProjectGraphResponse>,
  ): Promise<StreamableFile | undefined> {
    const revision = projectRevision(projectId);
    const tag = projectGraphTag(projectId, accessLevel, revision);
    setGraphCacheHeaders(res, tag);
    this.events?.emit(PROJECT_READ_EVENT, { projectId, accessLevel } satisfies ProjectReadEvent);
    if (etagMatches(req.headers['if-none-match'], tag)) {
      this.counts.notModified++;
      res.status(304);
      return undefined;
    }
    const key = `${projectId}:${revision}:${accessLevel}`;
    let entry = this.get(key);
    if (entry) this.counts.hits++;
    else this.counts.misses++;
    if (entry?.viewport) this.applyViewport(key, entry);
    if (!entry) {
      const graph = await build();
      entry = { projectId, revision, json: Buffer.from(JSON.stringify(graph)) };
      // Only a body read at the still-current revision may be reused.
      if (projectRevision(projectId) === revision) this.set(key, entry);
    }
    const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''));
    if (acceptsGzip && entry.json.length >= GZIP_MIN_BYTES) {
      if (!entry.gzip) {
        entry.gzip = await gzip(entry.json);
        if (this.entries.get(key) === entry) this.account(entry.gzip.length);
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      return new StreamableFile(entry.gzip, { type: 'application/json; charset=utf-8', length: entry.gzip.length });
    }
    return new StreamableFile(entry.json, { type: 'application/json; charset=utf-8', length: entry.json.length });
  }

  /** Drop every cached body of a project (delete, replace). */
  invalidateProject(projectId: string): void {
    for (const [key, entry] of this.entries) if (entry.projectId === projectId) this.remove(key);
  }

  /**
   * The project's saved viewport changed (it rides in the graph body but does not
   * bump the revision). Cached bodies are kept and patched on their next read, which
   * costs a parse + stringify instead of a rebuild (perf round 2, PS-4: every pan
   * save used to evict them).
   */
  updateViewport(projectId: string, viewport: UpdateViewportDto): void {
    for (const entry of this.entries.values()) {
      if (entry.projectId === projectId) entry.viewport = { ...viewport };
    }
  }

  private applyViewport(key: string, entry: Entry): void {
    const graph = JSON.parse(entry.json.toString('utf8')) as ProjectGraphResponse;
    Object.assign(graph.project, entry.viewport);
    const json = Buffer.from(JSON.stringify(graph));
    const delta = json.length - entry.json.length - (entry.gzip?.length ?? 0);
    entry.json = json;
    entry.gzip = undefined;
    entry.viewport = undefined;
    if (this.entries.get(key) === entry) this.account(delta);
  }

  private get(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  private set(key: string, entry: Entry): void {
    const size = entry.json.length;
    if (this.maxBytes <= 0 || size > this.maxBytes / 4) return;
    // Older revisions of this project can never be asked for again; the same
    // revision at another access level can (owner and link viewers), so it stays.
    for (const [other, cached] of this.entries) {
      if (cached.projectId === entry.projectId && cached.revision !== entry.revision) this.remove(other);
    }
    this.remove(key);
    this.entries.set(key, entry);
    this.account(size);
  }

  private account(delta: number): void {
    this.bytes += delta;
    for (const key of this.entries.keys()) {
      if (this.bytes <= this.maxBytes) break;
      this.remove(key);
    }
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.json.length + (entry.gzip?.length ?? 0);
  }
}
