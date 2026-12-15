// Read just the name → codepoint pairs. Loading the stylesheet itself would
// ship four font formats, legacy selectors and global .ph rules.
export function phosphorGlyphs(css: string) {
  const glyphs = new Map<string, string>();
  for (const [, name, hex] of css.matchAll(/\.ph\.ph-([a-z0-9-]+):before\s*\{\s*content:\s*"\\([\da-f]+)"/g)) {
    glyphs.set(name!, String.fromCodePoint(parseInt(hex!, 16)));
  }
  return glyphs;
}

const segmenter = new Intl.Segmenter();
export function singleEmoji(value: string) {
  return /\p{Extended_Pictographic}|\p{Emoji_Presentation}|\u20e3/u.test(value) &&
    [...segmenter.segment(value)].length === 1;
}

export function isIconImage(value: string) {
  return value.length <= 8192 && /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}

export async function iconImage(file: File): Promise<string> {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("Couldn’t read that image. Try a PNG or JPEG.");
  });
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable.");
    const edge = Math.min(image.width, image.height);
    for (const size of [128, 96, 72, 48, 32]) {
      canvas.width = canvas.height = Math.min(size, edge);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, (image.width - edge) / 2, (image.height - edge) / 2, edge, edge, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/webp", 0.86);
      if (isIconImage(url)) return url;
    }
    throw new Error("Couldn’t convert this image to a small WebP.");
  } finally {
    image.close();
  }
}
