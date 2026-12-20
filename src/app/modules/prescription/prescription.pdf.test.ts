// UNIT tests (no database): the prescription PDF.
import PDFDocument from 'pdfkit';
import { CALL_ENDED_EARLY_LINE, PrescriptionPdfData, findUnprintableText, isPrintableChar, loadSignatureImage, renderPrescriptionPdf } from './prescription.pdf';

// PDFKit writes standard-font text as hex strings; decode them so the content can be asserted.
const textOf = (pdf: Buffer): string => {
  const raw = pdf.toString('latin1');
  const parts: string[] = [];
  for (const m of raw.matchAll(/<([0-9a-fA-F]+)>/g)) parts.push(Buffer.from(m[1], 'hex').toString('latin1'));
  for (const m of raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)) parts.push(m[1]);
  return parts.join('');
};

const base = (over: Partial<PrescriptionPdfData> = {}): PrescriptionPdfData => ({
  callId: '65f000000000000000000001',
  submittedAt: new Date('2026-03-10T08:00:00Z'),
  doctor: { name: 'Asha Rao', qualification: 'MBBS, MD', registrationNumber: 'TMC/12345', medicalCouncil: 'Tripura Medical Council' },
  patient: { name: 'Ravi Das', gender: 'male', ageYears: 41 },
  chiefComplaint: 'Fever for three days',
  comorbidities: ['Diabetes'],
  medicines: [{ name: 'Paracetamol 500', dosage: '1 tablet', frequency: 'twice a day', duration: '3 days', instructions: 'after food' }],
  advice: 'Drink plenty of fluids',
  callEndedEarly: false,
  ...over,
});

describe('renderPrescriptionPdf', () => {
  it('produces a real PDF', async () => {
    const pdf = await renderPrescriptionPdf(base());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(800);
    expect(pdf.subarray(-6).toString()).toContain('%%EOF');
  });

  it('always prints the doctor\'s registration number (legally required) and the clinical content', async () => {
    const text = textOf(await renderPrescriptionPdf(base()));
    expect(text).toContain('TMC/12345');
    expect(text).toContain('Asha Rao');
    expect(text).toContain('Paracetamol 500');
    expect(text).toContain('Fever for three days');
    expect(text).toContain('Drink plenty of fluids');
    expect(text).toContain('Ravi Das');
  });

  it('prints the "ended early" line ONLY when the call ended early', async () => {
    expect(textOf(await renderPrescriptionPdf(base({ callEndedEarly: true })))).toContain(CALL_ENDED_EARLY_LINE.slice(0, 40));
    expect(textOf(await renderPrescriptionPdf(base({ callEndedEarly: false })))).not.toContain('ended early');
  });

  it('survives a missing optional field and a garbage signature image', async () => {
    const pdf = await renderPrescriptionPdf(base({ comorbidities: [], medicines: [], advice: '', signature: Buffer.from('not an image') }));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('loadSignatureImage', () => {
  it('returns null for nothing, a missing file, and any path outside public/', () => {
    expect(loadSignatureImage('')).toBeNull();
    expect(loadSignatureImage(null)).toBeNull();
    expect(loadSignatureImage('/uploads/profile/definitely-missing.png')).toBeNull();
    expect(loadSignatureImage('../package.json')).toBeNull(); // path traversal is refused, not read
    expect(loadSignatureImage('/../../package.json')).toBeNull();
    expect(loadSignatureImage('/etc/passwd')).toBeNull();
  });
});

describe('printable text (the PDF font: built-in Helvetica)', () => {
  // PDFKit's own glyph lookup for the font the PDF uses: '.notdef' means it prints nothing.
  const glyphOf = (() => {
    const doc = new PDFDocument();
    doc.font('Helvetica');
    const font = (doc as unknown as { _font: { font: { characterToGlyph: (c: number) => string } } })._font.font;
    return (cp: number) => font.characterToGlyph(cp);
  })();

  it('accepts exactly the characters Helvetica has a glyph for (the BMP, checked one by one), plus newline', () => {
    const mismatches: string[] = [];
    for (let cp = 0; cp <= 0xffff; cp++) {
      if (cp === 0x0a) continue;
      // PDFKit indexes its table by WinAnsi byte, so a raw C1 control (0x80-0x9f) would print the
      // WinAnsi glyph at that byte (0x80 = €), not itself: those are not printable as typed.
      const hasGlyph = glyphOf(cp) !== '.notdef' && cp !== 0x7f && !(cp >= 0x80 && cp < 0xa0);
      if (hasGlyph !== isPrintableChar(cp)) mismatches.push(cp.toString(16));
    }
    expect(mismatches).toEqual([]);
    expect(isPrintableChar(0x0a)).toBe(true);
  });

  const input = (over: object = {}) => ({
    chiefComplaint: 'Fever', comorbidities: ['Diabetes'], advice: 'Rest',
    medicines: [{ name: 'Paracetamol', dosage: '', frequency: '', duration: '', instructions: '' }], ...over,
  });

  it('names the first field that cannot be printed, or null', () => {
    expect(findUnprintableText(input())).toBeNull();
    expect(findUnprintableText(input({ advice: 'Café – “ok” €5 ±2°\nline two' }))).toBeNull();
    expect(findUnprintableText(input({ chiefComplaint: 'জ্বর' }))).toEqual({ path: 'chiefComplaint' });
    expect(findUnprintableText(input({ comorbidities: ['ok', 'मधुमेह'] }))).toEqual({ path: 'comorbidities.1' });
    expect(findUnprintableText(input({ medicines: [{ name: 'Pan', dosage: '1', frequency: '', duration: '', instructions: '😀' }] })))
      .toEqual({ path: 'medicines.0.instructions' });
    expect(findUnprintableText(input({ advice: 'tab\there' }))).toEqual({ path: 'advice' }); // the route turns tabs into spaces first
  });
});
