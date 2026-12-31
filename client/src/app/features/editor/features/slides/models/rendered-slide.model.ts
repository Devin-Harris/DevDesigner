import type {
   AnimationPlan,
   CanvasElementModel,
   LifelineModel,
   MorphItem,
   RelationshipModel,
   SequenceDiagramModel,
   SequenceMessageModel,
   SlideTransition,
   TableModel,
} from '@devdesigner/shared';
import type { ImageView } from '../../../models/shape-view.model';

/** An element or table that appears on a slide, in slide-local coordinates. */
export interface SlideItem extends MorphItem {
   /** Matches the `data-eid` / `data-tid` tag on the item's group in the slide SVG. */
   id: string;
   /** Rotation in radians (0 for tables). */
   angle: number;
   /** The source model (world coordinates), used to re-draw the item mid-morph. */
   element?: CanvasElementModel;
   table?: TableModel;
}

/** How slides are drawn. */
export interface SlideRenderOptions {
   /** Embed web fonts (needed for display). */
   fonts: boolean;
   /** Draw empty placeholders faded, as the editor shows them (thumbnails). */
   ghosts?: boolean;
   /**
    * Presenting: live frames draw their plain card (the page loads over it), never a snapshot,
    * which may not line up with what the page shows now.
    */
   liveEmbeds?: boolean;
   /** Only `svg` is wanted, so the animation steps and scroll layers are skipped. */
   picture?: boolean;
}

/** Slides of one moment of the project, drawn when asked for. */
export interface SlideDrawing {
   size: number;
   /** Load every slide's pictures at once, ahead of drawing. */
   loadPictures(): Promise<void>;
   /** What is known about a slide before it is drawn: its size, notes and transition. */
   pending(at: number): RenderedSlide;
   slide(at: number): Promise<RenderedSlide>;
}

/** One slide, rendered to a self-contained vector image plus what a morph needs. */
export interface RenderedSlide {
   /** The frame this slide shows. */
   id: string;
   name: string;
   /** Not drawn yet: only its size, notes and transition are real. */
   pending?: boolean;
   width: number;
   height: number;
   /** Top-left of the frame in canvas world coordinates (for mapping lasers). */
   originX: number;
   originY: number;
   /** The slide with every object shown (thumbnails, export). */
   svg: string;
   /**
    * Animation groups on the slide (0 = none). Step 0 is the slide before anything has
    * played, step k the state after the k-th group; when the first group has no click it
    * plays by itself as soon as the slide appears.
    */
   maxStep: number;
   /** One SVG per step 0..maxStep; empty when there are no animations. */
   stepSvgs: string[];
   /**
    * `mixSvgs[k]` (k >= 1) shows everything visible before OR after group k, the picture
    * the changing objects are animated on while moving from step k-1 to k.
    */
   mixSvgs: string[];
   /** Ids hidden at each step (index = step). */
   hiddenByStep: ReadonlyArray<ReadonlySet<string>>;
   plan: AnimationPlan;
   /** relationship id -> its two tables, so connectors follow their tables' animations. */
   relationshipEnds: ReadonlyMap<string, [string, string]>;
   background: string;
   /** The slide's own fill (what its items' colors are kept readable against). */
   pageColor?: string;
   notes: string;
   /** The transition into this slide. */
   transition: SlideTransition;
   /** GIFs and videos on the slide, played live over the slide picture while presenting. */
   media: SlideMedia[];
   /** Scrollable frames whose content overflows, scrolled live over the slide picture while presenting. */
   scrolls: SlideScroll[];
   /** The slide without those frames' content: the fixed backdrop each scroll box shows behind its content. */
   scrollUnder?: string;
   items: SlideItem[];
   /** Relationships and image data the slide draws with (for live morph rendering). */
   relationships: readonly RelationshipModel[];
   /** Sequence diagrams that overlap the slide (world coordinates). */
   sequences: {
      diagrams: SequenceDiagramModel[];
      lifelines: LifelineModel[];
      messages: SequenceMessageModel[];
   };
   imageData: ReadonlyMap<string, string>;
}

/** A scrollable frame on a slide: its whole content as one picture, placed in percent of the slide. */
export interface SlideScroll {
   id: string;
   /** Elements the frame holds (the layer hides while an animation step hides any of them). */
   members: string[];
   left: number;
   top: number;
   width: number;
   height: number;
   /** The content's size as a multiple of the frame's (>= 1 each). */
   contentRatio: number;
   contentRatioX: number;
   /** Behind the picture: the frame's own fill is in it, this covers the clipped slide copy. */
   background: string;
   svg: string;
}

/** A GIF or video on a slide, placed in percent of the slide (so it scales with it). */
export interface SlideMedia {
   id: string;
   kind: 'gif' | 'video' | 'embed';
   /** The media file ('' for a live frame). */
   fileId: string;
   /** Live frames: the page's URL. */
   url?: string;
   /** Live frames: corner rounding as a CSS border-radius in % of the box (`x% / y%`). */
   radius?: string;
   left: number;
   top: number;
   width: number;
   height: number;
   /** Rotation in degrees about the box centre. */
   angle: number;
   opacity: number;
   /** The picture in its own box (crop, clip, playback). */
   view: ImageView;
}
