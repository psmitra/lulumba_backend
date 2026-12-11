import JSZip from 'jszip';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { stampDocx, stampPdf } from './document-stamp.js';
import { stampDocument } from './document-watermark.js';

// 1x1 transparent PNG.
const BADGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';

async function pdfFile(rotations: number[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (const rotation of rotations) {
    const page = pdf.addPage([600, 800]);
    page.drawText('Scene 1', { x: 50, y: 700 });
    page.setRotation(degrees(rotation));
  }
  return pdf.save();
}

/** A minimal Word file with these parts. */
function docxFile(input: {
  body: string;
  rels?: string;
  parts?: Record<string, string>;
}): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<Types xmlns="${PKG}/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${input.body}</w:body></w:document>`,
  );
  if (input.rels) {
    zip.file(
      'word/_rels/document.xml.rels',
      `<Relationships xmlns="${PKG}/relationships">${input.rels}</Relationships>`,
    );
  }
  for (const [name, text] of Object.entries(input.parts ?? {})) {
    zip.file(name, text);
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

async function textOf(file: Uint8Array, part: string): Promise<string> {
  const zip = await JSZip.loadAsync(file);
  return zip.file(part)!.async('text');
}

async function partsOf(file: Uint8Array): Promise<string[]> {
  return Object.keys((await JSZip.loadAsync(file)).files);
}

const PARAGRAPH = '<w:p><w:r><w:t>Scene 1</w:t></w:r></w:p>';

describe('stampPdf', () => {
  it('puts the badge on every page, whichever way it is turned', async () => {
    const stamped = await PDFDocument.load(
      await stampPdf(await pdfFile([0, 90, 180, 270]), BADGE),
    );
    expect(stamped.getPageCount()).toBe(4);
    for (const page of stamped.getPages()) {
      const images = page.node.Resources()?.lookup(PDFName.of('XObject'));
      expect(String(images)).toContain('Image');
    }
  });

  it('refuses something that is not a PDF', async () => {
    await expect(stampPdf(Buffer.from('nope'), BADGE)).rejects.toThrow();
  });
});

describe('stampDocx', () => {
  it('adds headers to a document without any', async () => {
    const out = await stampDocx(
      await docxFile({ body: `${PARAGRAPH}<w:sectPr><w:pgSz/></w:sectPr>` }),
      BADGE,
    );

    const document = await textOf(out, 'word/document.xml');
    expect(document).toContain(PARAGRAPH);
    // References come first in <w:sectPr>, as Word requires.
    expect(document).toMatch(
      /<w:sectPr>(<w:headerReference w:type="(default|first|even)" [^>]*\/>){3}<w:pgSz\/>/,
    );
    const parts = await partsOf(out);
    expect(
      parts.filter((name) => /^word\/wm\w+-\w+\.xml$/.test(name)),
    ).toHaveLength(3);
    const types = await textOf(out, '[Content_Types].xml');
    expect(types.match(/header\+xml/g)).toHaveLength(3);
    expect(types).toContain('Extension="png"');
  });

  it.each([
    ['no section properties', PARAGRAPH],
    ['empty section properties', `${PARAGRAPH}<w:sectPr/>`],
  ])('handles %s', async (_, body) => {
    const out = await stampDocx(await docxFile({ body }), BADGE);
    expect(await textOf(out, 'word/document.xml')).toMatch(
      /<w:sectPr>(<w:headerReference [^>]*\/>){3}<\/w:sectPr><\/w:body>/,
    );
  });

  it('keeps the headers a document has, adding the badge to them', async () => {
    const out = await stampDocx(
      await docxFile({
        body: `${PARAGRAPH}<w:sectPr><w:headerReference w:type="default" r:id="rId7"/></w:sectPr>`,
        rels: `<Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/>`,
        parts: {
          'word/header1.xml': `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>My script</w:t></w:r></w:p></w:hdr>`,
        },
      }),
      BADGE,
    );

    const header = await textOf(out, 'word/header1.xml');
    expect(header).toMatch(/My script.*<w:drawing>.*<\/w:hdr>$/);
    const imageId = /r:embed="(\w+)"/.exec(header)![1];
    expect(await textOf(out, 'word/_rels/header1.xml.rels')).toMatch(
      new RegExp(`Id="${imageId}"[^>]*Target="media/wm\\w+\\.png"`),
    );
    const document = await textOf(out, 'word/document.xml');
    expect(document.match(/w:type="default"/g)).toHaveLength(1);
    expect(document).toContain('w:type="first"');
  });

  it('can stamp its own output again', async () => {
    const once = await stampDocx(await docxFile({ body: PARAGRAPH }), BADGE);
    const twice = await stampDocx(once, BADGE);
    const rels = await textOf(twice, 'word/_rels/document.xml.rels');
    const ids = [...rels.matchAll(/ Id="(\w+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('refuses a zip that is not a Word document', async () => {
    const zip = new JSZip().file('a.txt', 'hello');
    await expect(
      stampDocx(await zip.generateAsync({ type: 'uint8array' }), BADGE),
    ).rejects.toThrow('_rels/.rels is missing');
  });
});

describe('stampDocument', () => {
  let dir: string;
  const files = { input: 'in', badge: 'badge.png', output: 'out' };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lulumba-document-'));
    await writeFile(join(dir, 'badge.png'), BADGE);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('stamps in a separate process', async () => {
    await writeFile(join(dir, 'in'), await pdfFile([0]));
    await stampDocument('pdf', files, { cwd: dir });
    const out = await PDFDocument.load(await readFile(join(dir, 'out')));
    expect(out.getPageCount()).toBe(1);

    await writeFile(join(dir, 'in'), await docxFile({ body: PARAGRAPH }));
    await stampDocument('docx', files, { cwd: dir });
    expect(
      await textOf(await readFile(join(dir, 'out')), 'word/document.xml'),
    ).toContain('headerReference');
  });

  it('reports a file it cannot stamp', async () => {
    await writeFile(join(dir, 'in'), 'not a pdf');
    await expect(
      stampDocument('pdf', files, { cwd: dir }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining('PDF') });
  });
});
