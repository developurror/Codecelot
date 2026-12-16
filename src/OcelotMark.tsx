// OcelotMark is the monochrome Codecelot glyph: one currentColor silhouette
// with the stripes, eyes, and nose cut out (fill-rule evenodd). It inherits
// the surrounding text colour, so it works on any background.
const MARK_PATH = [
  // Ears and head silhouette.
  "M64 62 Q60 36 90 48 L190 104 Q256 84 322 104 L422 48 Q452 36 448 62 L426 240 Q436 362 356 430 Q256 494 156 430 Q76 362 86 240 Z",
  // Inner ears.
  "M104 214 L88 104 L164 150 Q138 176 128 214 Z",
  "M408 214 L424 104 L348 150 Q374 176 384 214 Z",
  // Forehead stripes and centre spots.
  "M196 116 Q186 176 198 240 L224 232 Q214 172 222 122 Z",
  "M316 116 Q326 176 314 240 L288 232 Q298 172 290 122 Z",
  "M256 136 L271 160 L256 184 L241 160 Z",
  "M256 196 L267 214 L256 232 L245 214 Z",
  // Eyes: almond cutout, pupil filled back in, highlight cut out again.
  "M118 300 Q160 252 224 262 Q238 306 196 332 Q140 340 118 300 Z",
  "M161 296 a17 17 0 1 0 34 0 a17 17 0 1 0 -34 0 Z",
  "M180 288 a6 6 0 1 0 12 0 a6 6 0 1 0 -12 0 Z",
  "M394 300 Q352 252 288 262 Q274 306 316 332 Q372 340 394 300 Z",
  "M317 296 a17 17 0 1 0 34 0 a17 17 0 1 0 -34 0 Z",
  "M336 288 a6 6 0 1 0 12 0 a6 6 0 1 0 -12 0 Z",
  // Cheek stripes and spots.
  "M96 356 Q140 330 184 330 L190 356 Q140 362 108 388 Z",
  "M416 356 Q372 330 328 330 L322 356 Q372 362 404 388 Z",
  "M139 398 a11 11 0 1 0 22 0 a11 11 0 1 0 -22 0 Z",
  "M351 398 a11 11 0 1 0 22 0 a11 11 0 1 0 -22 0 Z",
  // Nose and mouth line.
  "M224 386 Q256 372 288 386 Q282 416 256 424 Q230 416 224 386 Z",
  "M250 422 h12 v20 h-12 Z",
].join(" ");

// OcelotMark renders the glyph at the given pixel size (default 24).
export function OcelotMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      className="ocelotMark"
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d={MARK_PATH} fillRule="evenodd" />
    </svg>
  );
}
