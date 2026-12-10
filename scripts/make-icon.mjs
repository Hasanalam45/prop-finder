// Generates icon.png (128x128), the Marketplace icon: a magnifying glass over
// JSX angle brackets on a dark rounded square. Placeholder until a designed
// icon replaces it.
//   node scripts/make-icon.mjs
import sharp from 'sharp';

const BACKGROUND = '#1B1F2A'; // matches galleryBanner.color in package.json
const ACCENT = '#61DAFB'; // React cyan
const FOREGROUND = '#E6EDF3';

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="26" fill="${BACKGROUND}"/>
  <!-- JSX brackets inside the lens -->
  <g fill="none" stroke="${FOREGROUND}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round">
    <polyline points="48,43 37,55 48,67"/>
    <polyline points="64,43 75,55 64,67"/>
  </g>
  <!-- Magnifying glass -->
  <circle cx="56" cy="55" r="31" fill="none" stroke="${ACCENT}" stroke-width="8"/>
  <line x1="79" y1="78" x2="103" y2="102" stroke="${ACCENT}" stroke-width="12" stroke-linecap="round"/>
</svg>`;

await sharp(Buffer.from(svg)).resize(128, 128).png({ compressionLevel: 9 }).toFile(new URL('../icon.png', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
console.log('wrote icon.png (128x128)');
