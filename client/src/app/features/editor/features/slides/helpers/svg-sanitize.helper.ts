const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/**
 * The only elements kept (security round 2, CL-8): what the slide builder draws, all in
 * the SVG namespace. Anything else (script, foreignObject, iframe, SMIL animation, a
 * stray HTML element) is removed with its subtree. An allow-list, so an element added
 * to browsers later is dropped rather than trusted.
 */
const ALLOWED_TAGS = new Set([
   'svg',
   'g',
   'defs',
   'title',
   'desc',
   'rect',
   'circle',
   'ellipse',
   'line',
   'path',
   'polygon',
   'polyline',
   'text',
   'tspan',
   'image',
   'use',
   'marker',
   'pattern',
   'clippath',
   'mask',
   'lineargradient',
   'radialgradient',
   'stop',
   'a',
   'style',
]);

/** Browsers ignore ASCII whitespace/control chars inside schemes ("java\tscript:"). */
function squash(value: string): string {
   // eslint-disable-next-line no-control-regex -- stripping control characters is the point here
   return value.replace(/[\u0000- ]+/g, '').toLowerCase();
}

/** A same-document fragment or an embedded image: all an image/use/pattern may point at. */
function isSafeResourceHref(value: string): boolean {
   const v = squash(value);
   return v.startsWith('#') || v.startsWith('data:image/');
}

/** A link in slide text: a fragment or a plain http(s) address. */
function isSafeLinkHref(value: string): boolean {
   const v = squash(value);
   return v.startsWith('#') || v.startsWith('http://') || v.startsWith('https://');
}

/**
 * The builder's style sheets are embedded font faces: no `@import`, and every `url()` a
 * `data:` URI, a fragment or a plain http(s) font file (a face's fallback sources keep
 * their address), never `javascript:` or another scheme.
 */
function isSafeStyleSheet(css: string): boolean {
   const v = squash(css);
   if (v.includes('@import')) return false;
   const urls = v.match(/url\(([^)]*)\)/g) ?? [];
   return urls.every((u) => /^url\(['"]?(data:|#|https?:\/\/|\/)/.test(u));
}

/**
 * Strip anything executable from an SVG DOM tree in place: elements outside the
 * allow-list (and their subtrees), style sheets that load anything, every `on*`
 * attribute, and `href` / `xlink:href` values other than a `#fragment` or a
 * `data:image/…` URI (http(s) too on `<a>` links).
 */
export function sanitizeSvgDom(root: Element): void {
   const all = [root, ...Array.from(root.querySelectorAll('*'))];
   for (const el of all) {
      if (!el.isConnected && el !== root && !root.contains(el)) continue; // inside a removed subtree
      const tag = el.localName.toLowerCase();
      if (el.namespaceURI !== SVG_NS || !ALLOWED_TAGS.has(tag)) {
         el.remove();
         continue;
      }
      if (tag === 'style' && !isSafeStyleSheet(el.textContent ?? '')) {
         el.remove();
         continue;
      }
      for (const a of Array.from(el.attributes)) {
         const name = a.localName.toLowerCase();
         if (name.startsWith('on')) {
            el.removeAttributeNode(a);
         } else if (name === 'href' && !(tag === 'a' ? isSafeLinkHref(a.value) : isSafeResourceHref(a.value))) {
            el.removeAttributeNode(a);
         }
      }
   }
}

/**
 * Parse SVG markup inertly (DOMParser documents have no browsing context, so nothing
 * loads or runs) and sanitize it. Returns the root `<svg>`, or null when it doesn't parse.
 */
export function parseSafeSvg(markup: string): SVGSVGElement | null {
   const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
   const root = doc.documentElement;
   if (
      !root ||
      root.localName !== 'svg' ||
      root.namespaceURI !== SVG_NS ||
      root.getElementsByTagName('parsererror').length
   ) {
      return null;
   }
   sanitizeSvgDom(root);
   return root as unknown as SVGSVGElement;
}

/** Sanitized nodes for an SVG fragment (e.g. a DiagramSvg `body`), imported into `document`. */
export function safeSvgFragment(body: string): Node[] {
   const root = parseSafeSvg(`<svg xmlns="${SVG_NS}" xmlns:xlink="${XLINK_NS}">${body}</svg>`);
   return root ? Array.from(root.childNodes).map((n) => document.importNode(n, true)) : [];
}
