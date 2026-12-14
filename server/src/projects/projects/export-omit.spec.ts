// Perf round 2, RP5.2: desktop sync asks for an export without the media it already has.
import type { ProjectExportFile } from '@devdesigner/shared';
import { omitHashes } from './projects.controller';
import { ProjectsService } from './projects.service';

const H = (c: string) => c.repeat(64);

describe('export without files the caller has (RP5.2)', () => {
  it('reads only sha256 hashes from ?omit=, at most 100', () => {
    expect([...omitHashes(`${H('a')},nope,${H('B')},${H('c')}`)]).toEqual([H('a'), H('c')]);
    expect(omitHashes(undefined).size).toBe(0);
    const many = Array.from({ length: 150 }, (_, i) => i.toString(16).padStart(64, '0')).join(',');
    expect(omitHashes(many).size).toBe(100);
  });

  it("fills left-out images from the project's own files, or reports one missing", async () => {
    const bytes = new Map([[H('a'), Buffer.from('png')]]);
    const self = { images: { bytesInProject: jest.fn(async (_p: string, h: string) => bytes.get(h) ?? null) } };
    const fill = (file: ProjectExportFile) => ProjectsService.prototype.fillOmittedImages.call(self, 'p1', file);
    const file = {
      images: [
        { id: 'i1', mimeType: 'image/png', data: '', sha256: H('a'), omitted: true },
        { id: 'i2', mimeType: 'image/png', data: 'eA==' },
      ],
    } as unknown as ProjectExportFile;
    expect(await fill(file)).toBe(true);
    expect(file.images).toEqual([
      { id: 'i1', mimeType: 'image/png', data: Buffer.from('png').toString('base64') },
      { id: 'i2', mimeType: 'image/png', data: 'eA==' },
    ]);
    expect(self.images.bytesInProject).toHaveBeenCalledWith('p1', H('a'));
    const missing = { images: [{ id: 'i3', mimeType: 'image/png', data: '', sha256: H('d'), omitted: true }] };
    expect(await fill(missing as unknown as ProjectExportFile)).toBe(false);
  });
});
