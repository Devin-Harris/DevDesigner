import { embedFonts, withoutEmbeddedFonts } from './font-embed.helper';

describe('withoutEmbeddedFonts', () => {
   it('takes out what embedFonts added but the text shaping', async () => {
      const plain = '<svg><defs></defs><text>a</text></svg>';
      const embedded = await embedFonts(plain);
      const withFace = embedded.replace('</style>', '@font-face{src:url(data:x)}</style>');
      expect(withoutEmbeddedFonts(withFace)).not.toContain('@font-face');
      expect(withoutEmbeddedFonts(withFace)).toContain('text-rendering');
      expect(withoutEmbeddedFonts(withFace)).toContain('</style></defs><text>a</text></svg>');
   });

   it('leaves other pictures alone', () => {
      expect(withoutEmbeddedFonts('<svg><defs/></svg>')).toBe('<svg><defs/></svg>');
   });
});
