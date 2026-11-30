// URLs of an item's full-size media. Standalone (no imports) so the frame page
// can use them without loading the rest of the app.

export function imageUrl(uuid) {
  return `/api/getImage?uuid=${encodeURIComponent(uuid)}`;
}

// Large screens get the original video; smaller ones the compressed copy.
export function videoUrl(uuid) {
  const quality = window.innerWidth >= 1281 ? 'original' : 'compressed';
  return `/api/getVideo?uuid=${encodeURIComponent(uuid)}&quality=${quality}`;
}
