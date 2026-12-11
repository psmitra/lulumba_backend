/**
 * Puts the watermark picture on every page of a PDF or Word (.docx) file,
 * in the bottom-right corner, as on photos and videos.
 *
 * Runs as its own process (see stampDocument() in document-watermark.ts):
 *
 *     node document-stamp.js <pdf|docx> <input> <badge.png> <output>
 *
 * so that a hostile or huge document can only crash this process, never the
 * API. Tests start it as TypeScript, so it must stay self-contained:
 * packages only, no imports of our own files.
 */
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { argv } from 'node:process';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { degrees, PDFDocument } from 'pdf-lib';

/** Points per badge pixel, as a share of the page's short side. */
const BADGE_SCALE = 0.5 / 1000;
/** Short side of an A4 page in points; Word files all use it. */
const A4_SHORT_SIDE = 595;
const EMU_PER_POINT = 12_700;
/** The most text read from one part of a .docx (zip bomb guard). */
const MAX_PART_BYTES = 50 * 1024 * 1024;

export async function stampPdf(
  file: Uint8Array,
  badge: Uint8Array,
): Promise<Uint8Array> {
  // Throws for password-protected files.
  const pdf = await PDFDocument.load(file, { updateMetadata: false });
  const image = await pdf.embedPng(badge);
  for (const page of pdf.getPages()) {
    const box = page.getCropBox();
    const scale = Math.min(box.width, box.height) * BADGE_SCALE;
    const width = image.width * scale;
    const height = image.height * scale;
    const right = box.x + box.width;
    const top = box.y + box.height;
    // /Rotate turns the page clockwise when shown: find the corner that
    // ends up bottom-right, and turn the badge back the other way.
    const turn = ((page.getRotation().angle % 360) + 360) % 360;
    const corner =
      turn === 90
        ? { x: right, y: top - width }
        : turn === 180
          ? { x: box.x + width, y: top }
          : turn === 270
            ? { x: box.x, y: box.y + width }
            : { x: right - width, y: box.y };
    page.drawImage(image, { ...corner, width, height, rotate: degrees(turn) });
  }
  return pdf.save({ updateFieldAppearances: false });
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006';
const HEADER_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const XML_DECLARATION =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const CONTENT_TYPES = '[Content_Types].xml';

/**
 * Word repeats headers on every page, so the badge goes there: into every
 * header the document has, and into new ones for page kinds without one.
 */
export async function stampDocx(
  file: Uint8Array,
  badge: Uint8Array,
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(file);
  // Unique names: the file may be a watermarked copy uploaded again.
  const tag = `wm${randomBytes(4).toString('hex')}`;

  const mainPart = await findMainPart(zip);
  const mainDir = posix.dirname(mainPart);
  const mainRels = relsPath(mainPart);
  let document = await readPart(zip, mainPart);
  const w = new RegExp(`xmlns:([\\w.-]+)=["']${W}["']`).exec(document)?.[1];
  if (!w) throw new Error('Not a Word document this can read');

  const imagePart = posix.join(mainDir, 'media', `${tag}.png`);
  zip.file(imagePart, badge);
  const paragraph = badgeParagraph(`rId${tag}`, badgeSize(badge));
  const linkImage = async (part: string) => {
    const rels = relsPath(part);
    const target = posix.relative(posix.dirname(part), imagePart);
    zip.file(
      rels,
      appendChild(
        zip.file(rels) ? await readPart(zip, rels) : emptyRels(),
        'Relationships',
        relationship(`rId${tag}`, 'image', target),
      ),
    );
  };

  // The headers it has.
  let rels = zip.file(mainRels) ? await readPart(zip, mainRels) : emptyRels();
  const headers = new Set<string>();
  for (const tagText of rels.match(/<[\w.:-]*Relationship\s[^>]*>/g) ?? []) {
    if (!attribute(tagText, 'Type')?.endsWith('/header')) continue;
    if (attribute(tagText, 'TargetMode') === 'External') continue;
    const part = resolvePart(mainDir, attribute(tagText, 'Target') ?? '');
    if (!zip.file(part) || headers.has(part)) continue;
    headers.add(part);
    zip.file(
      part,
      appendChild(await readPart(zip, part), 'hdr', () => paragraph),
    );
    await linkImage(part);
  }

  // The kinds the first section lacks; later sections without one of their
  // own repeat the first's. `first` and `even` only show in documents that
  // ask for a different first page or different even pages.
  const section = new RegExp(`<${w}:sectPr\\b[^>]*>`).exec(document);
  const rest = section ? document.slice(section.index + section[0].length) : '';
  const sectionEnd = new RegExp(`</${w}:sectPr>|<${w}:sectPrChange\\b`);
  const selfClosing = section?.[0].endsWith('/>') ?? false;
  const properties =
    section && !selfClosing ? rest.slice(0, rest.search(sectionEnd)) : '';
  const present = new Set(
    (properties.match(new RegExp(`<${w}:headerReference\\b[^>]*>`, 'g')) ?? [])
      .map((text) => attribute(text, `${w}:type`))
      .map((type) => type ?? 'default'),
  );

  let references = '';
  let contentTypes = await readPart(zip, CONTENT_TYPES);
  for (const type of ['default', 'first', 'even']) {
    if (present.has(type)) continue;
    const id = `rId${tag}${type}`;
    const name = `${tag}-${type}.xml`;
    const part = posix.join(mainDir, name);
    zip.file(
      part,
      `${XML_DECLARATION}<w:hdr xmlns:w="${W}">${paragraph}</w:hdr>`,
    );
    await linkImage(part);
    rels = appendChild(rels, 'Relationships', relationship(id, 'header', name));
    contentTypes = appendChild(
      contentTypes,
      'Types',
      (p) =>
        `<${p}Override PartName="/${part}" ContentType="${HEADER_CONTENT_TYPE}"/>`,
    );
    references += `<${w}:headerReference ${w}:type="${type}" r:id="${id}" xmlns:r="${R}"/>`;
  }
  if (!/Extension=["']png["']/i.test(contentTypes)) {
    contentTypes = appendChild(
      contentTypes,
      'Types',
      (p) => `<${p}Default Extension="png" ContentType="image/png"/>`,
    );
  }

  if (references) {
    if (!section) {
      document = appendChild(
        document,
        'body',
        () => `<${w}:sectPr>${references}</${w}:sectPr>`,
        false,
      );
    } else {
      const open = selfClosing
        ? `${section[0].slice(0, -2)}>${references}</${w}:sectPr>`
        : section[0] + references;
      document =
        document.slice(0, section.index) +
        open +
        document.slice(section.index + section[0].length);
    }
  }

  zip.file(mainPart, document);
  zip.file(mainRels, rels);
  zip.file(CONTENT_TYPES, contentTypes);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/**
 * The badge floating over the bottom-right corner of the page, in a
 * paragraph too thin to move anything. `align` puts it flush with the page
 * edges: the margin is part of the badge picture.
 */
function badgeParagraph(
  imageId: string,
  size: { cx: number; cy: number },
): string {
  const extent = `cx="${size.cx}" cy="${size.cy}"`;
  return (
    `<w:p xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${DRAWING}/wordprocessingDrawing">` +
    '<w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr>' +
    '<w:r><w:rPr><w:noProof/><w:sz w:val="2"/></w:rPr><w:drawing>' +
    '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
    'relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="0" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="page"><wp:align>right</wp:align></wp:positionH>' +
    '<wp:positionV relativeFrom="page"><wp:align>bottom</wp:align></wp:positionV>' +
    `<wp:extent ${extent}/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>` +
    '<wp:docPr id="990001" name="Watermark"/><wp:cNvGraphicFramePr/>' +
    `<a:graphic xmlns:a="${DRAWING}/main"><a:graphicData uri="${DRAWING}/picture">` +
    `<pic:pic xmlns:pic="${DRAWING}/picture">` +
    '<pic:nvPicPr><pic:cNvPr id="990001" name="Watermark"/><pic:cNvPicPr/></pic:nvPicPr>' +
    `<pic:blipFill><a:blip r:embed="${imageId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>'
  );
}

/** Size of the badge on the page, from the PNG header. */
function badgeSize(png: Uint8Array): { cx: number; cy: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const emuPerPixel = A4_SHORT_SIDE * BADGE_SCALE * EMU_PER_POINT;
  return {
    cx: Math.round(view.getUint32(16) * emuPerPixel),
    cy: Math.round(view.getUint32(20) * emuPerPixel),
  };
}

/** The package's main document, usually word/document.xml. */
async function findMainPart(zip: JSZip): Promise<string> {
  const rels = await readPart(zip, '_rels/.rels');
  for (const tagText of rels.match(/<[\w.:-]*Relationship\s[^>]*>/g) ?? []) {
    if (attribute(tagText, 'Type')?.endsWith('/officeDocument')) {
      return resolvePart('.', attribute(tagText, 'Target') ?? '');
    }
  }
  throw new Error('No main document in the file');
}

/** Reads a part as text, stopping once it is larger than it should be. */
async function readPart(zip: JSZip, part: string): Promise<string> {
  const entry = zip.file(part);
  if (!entry) throw new Error(`${part} is missing`);
  // JSZip's stream is an old kind, without async iteration.
  const stream = new Readable().wrap(entry.nodeStream('nodebuffer'));
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = chunk as Buffer;
    size += bytes.length;
    if (size > MAX_PART_BYTES) throw new Error(`${part} is too large`);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/^\uFEFF/, '');
}

function relsPath(part: string): string {
  return posix.join(
    posix.dirname(part),
    '_rels',
    `${posix.basename(part)}.rels`,
  );
}

/** A relationship target as a path in the zip. */
function resolvePart(dir: string, target: string): string {
  return target.startsWith('/')
    ? posix.normalize(target.slice(1))
    : posix.normalize(posix.join(dir, target));
}

function emptyRels(): string {
  return (
    `${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    '</Relationships>'
  );
}

function relationship(id: string, type: string, target: string) {
  return (prefix: string) =>
    `<${prefix}Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`;
}

function attribute(tagText: string, name: string): string | undefined {
  return new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tagText)?.[1];
}

/**
 * Adds a child at the end of the last `name` element: the root, unless
 * `isRoot` is false. `child` gets the element's namespace prefix (`w:`).
 */
function appendChild(
  xml: string,
  name: string,
  child: (prefix: string) => string,
  isRoot = true,
): string {
  const end = isRoot ? '\\s*$' : '';
  const close = new RegExp(`</((?:[\\w.-]+:)?)${name}\\s*>${end}`).exec(xml);
  if (close) {
    return (
      xml.slice(0, close.index) + child(close[1]!) + xml.slice(close.index)
    );
  }
  const empty = new RegExp(
    `<((?:[\\w.-]+:)?)${name}((?:\\s[^>]*)?)/>${end}`,
  ).exec(xml);
  if (!empty) throw new Error(`No ${name} element`);
  const [, prefix, attributes] = empty as unknown as [string, string, string];
  return (
    xml.slice(0, empty.index) +
    `<${prefix}${name}${attributes}>${child(prefix)}</${prefix}${name}>`
  );
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const [kind, input, badge, output] = argv.slice(2) as [
    string,
    string,
    string,
    string,
  ];
  const stamp = kind === 'pdf' ? stampPdf : stampDocx;
  await writeFile(
    output,
    await stamp(await readFile(input), await readFile(badge)),
  );
}
