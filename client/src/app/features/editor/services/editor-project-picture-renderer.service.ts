import { Injectable, inject } from '@angular/core';
import {
   layoutOf,
   masterOf,
   resolveThemedElements,
   resolveThemedSequences,
   slideSequence,
   type CanvasElementModel,
   type SchemaModel,
} from '@devdesigner/shared';
import { ProjectPictureRenderer } from '../../../shared/features/projects-overlay/services/project-picture-renderer';
import { FramePictureIndex } from '../helpers/frame-picture.helper';
import type { Box } from '../models/geometry.model';
import { elementBox, tableBox } from '../helpers/element-geometry.helper';
import { sequenceDiagramBox } from '../helpers/frame-contents.helper';
import { buildDiagramSvg } from '../helpers/diagram-svg.helper';
import { ElementImagesService } from './element-images.service';

/** One picture of a project: a slide, or the canvas around the slides. */
export interface ProjectPage {
   key: string;
   title: string;
   /** Width / height, to keep its place until it is drawn. */
   aspect: number | null;
   draw: () => Promise<string>;
}

/**
 * The editor's project thumbnails: the same SVG builder the image export uses, so the
 * preview matches the canvas. Bound to `ProjectPictureRenderer` in `app.config.ts`.
 */
@Injectable({ providedIn: 'root' })
export class EditorProjectPictureRenderer extends ProjectPictureRenderer {
   private readonly images = inject(ElementImagesService);

   /**
    * A project with a presentation previews as its first slide, rendered the
    * way the slide player draws it (cropped to the frame, with its layout and
    * master underneath). Drawing the whole canvas instead shrinks the slides to
    * specks among layouts and off-slide scratch content.
    */
   async svgOf(schema: SchemaModel): Promise<string> {
      const frames = slideSequence(schema.elements.filter((e) => e.type === 'frame'));
      const first = shownSlides(frames)[0];
      return first ? this.slideSvg(schema, indexOf(schema), first, frames) : this.canvasSvg(schema, schema);
   }

   /** Everything in the project: every slide in order, then what is on the canvas beside them. */
   pagesOf(schema: SchemaModel): ProjectPage[] {
      const frames = slideSequence(schema.elements.filter((e) => e.type === 'frame'));
      const index = indexOf(schema);
      const pages: ProjectPage[] = shownSlides(frames).map((frame, i) => ({
         key: frame.id,
         title: `Slide ${i + 1}`,
         aspect: frame.width / frame.height,
         draw: () => this.slideSvg(schema, index, frame, frames),
      }));
      const slides = frames.filter((f) => f.slide);
      const beside = (row: { slideId?: string | null }, box: Box | null): boolean => {
         if (!box) return !row.slideId;
         const [x, y] = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
         return !row.slideId && !slides.some((f) => x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height);
      };
      const elements = schema.elements.filter((e) => !(e.type === 'frame' && e.slide) && beside(e, elementBox(e)));
      const tables = schema.tables.filter((t) => beside(t, tableBox(t)));
      const sequenceDiagrams = schema.sequenceDiagrams.filter((d) =>
         beside(
            d,
            sequenceDiagramBox(
               d,
               schema.lifelines.filter((l) => l.diagramId === d.id),
               schema.sequenceMessages.filter((m) => m.diagramId === d.id)
            )
         )
      );
      if (elements.length || tables.length || sequenceDiagrams.length) {
         const rest = { ...schema, elements, tables, sequenceDiagrams };
         pages.push({
            key: 'canvas',
            title: pages.length ? 'Beside the slides' : 'Canvas',
            aspect: null,
            draw: () => this.canvasSvg(rest, schema),
         });
      }
      return pages;
   }

   /** The whole canvas; `schema` holds the themes the shown content follows. */
   private async canvasSvg(shown: SchemaModel, schema: SchemaModel): Promise<string> {
      const diagrams = new Set(shown.sequenceDiagrams.map((d) => d.id));
      const mine = (row: { diagramId?: string | null }): boolean => !row.diagramId || diagrams.has(row.diagramId);
      return buildDiagramSvg(
         shown.tables,
         shown.relationships,
         resolveThemedElements(shown.elements, schema.elements),
         resolveThemedSequences(
            {
               diagrams: shown.sequenceDiagrams,
               lifelines: shown.lifelines.filter(mine),
               messages: shown.sequenceMessages.filter(mine),
            },
            schema.elements
         ),
         undefined,
         await this.imageData(shown.elements)
      ).svg;
   }

   private async slideSvg(
      schema: SchemaModel,
      index: FramePictureIndex,
      frame: CanvasElementModel,
      frames: CanvasElementModel[]
   ): Promise<string> {
      const mine = index.contentFor(frame, layoutOf(frame, frames)?.id, masterOf(frame, frames)?.id);
      return buildDiagramSvg(
         mine.tables,
         schema.relationships,
         resolveThemedElements(mine.elements, schema.elements),
         resolveThemedSequences(
            { diagrams: mine.diagrams, lifelines: mine.lifelines, messages: mine.messages },
            schema.elements
         ),
         { x: frame.x, y: frame.y, width: frame.width, height: frame.height, frameId: frame.id, trim: true },
         await this.imageData(mine.elements)
      ).svg;
   }

   /** Still images (first frames of GIFs and videos) as data URIs, by file id. */
   private async imageData(elements: readonly CanvasElementModel[]): Promise<Map<string, string>> {
      const ids = [
         ...new Set(
            elements
               .filter((e) => (e.type === 'image' || e.type === 'embed') && e.fileId)
               .map((e) => e.fileId as string)
         ),
      ];
      const data = new Map<string, string>();
      await Promise.all(
         ids.map(async (fileId) => {
            const url = await this.images.stillDataUrl(fileId);
            if (url) {
               data.set(fileId, url);
            }
         })
      );
      return data;
   }
}

/** The slides a viewer would see, in order. */
function shownSlides(frames: CanvasElementModel[]): CanvasElementModel[] {
   return frames.filter((f) => f.slide && !f.slide.layout && !f.slide.master && !f.slide.hidden);
}

function indexOf(schema: SchemaModel): FramePictureIndex {
   return new FramePictureIndex({
      elements: schema.elements,
      tables: schema.tables,
      relationships: schema.relationships,
      diagrams: schema.sequenceDiagrams,
      lifelines: schema.lifelines,
      messages: schema.sequenceMessages,
   });
}
