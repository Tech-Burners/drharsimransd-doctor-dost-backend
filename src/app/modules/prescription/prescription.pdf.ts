// Renders the prescription PDF. Pure apart from reading the (optional) signature image: no
// network, no database. The doctor's registration number is legally required and is always
// printed. When the call ended early (the patient's wallet ran out) a line says so; the SERVER
// decides that from Call.endReason, the doctor never types it.
import PDFDocument from 'pdfkit';
import { readLegacyPublicFile } from '../doctor/doctorDocument.service';
import { TMedicine } from './prescription.interface';

export interface PrescriptionPdfData {
  callId: string;
  submittedAt: Date;
  doctor: {
    name: string;
    qualification: string;
    registrationNumber: string;
    medicalCouncil: string;
  };
  patient: { name: string; gender?: string; ageYears?: number | null };
  chiefComplaint: string;
  comorbidities: string[];
  medicines: TMedicine[];
  advice: string;
  callEndedEarly: boolean;
  /** PNG or JPEG bytes of the doctor's signature, when one is on file. */
  signature?: Buffer | null;
}

// ---------------------------------------------------------------- printable text
// The PDF uses PDFKit's built-in Helvetica (WinAnsi encoding): printable ASCII, Latin-1, and the
// Windows-1252 extras below. Anything else (Bengali, Hindi, emoji, ...) prints as a blank glyph, so
// the submit refuses it (English only for the MVP). Newlines are line breaks. The unit test checks
// this set against PDFKit's own glyph table, so it cannot drift from the font.
const WIN_ANSI_EXTRAS = new Set([
  0x0152, 0x0153, 0x0160, 0x0161, 0x0178, 0x017d, 0x017e, 0x0192, 0x02c6, 0x02dc, 0x2013, 0x2014,
  0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e, 0x2020, 0x2021, 0x2022, 0x2026, 0x2030, 0x2039,
  0x203a, 0x20ac, 0x2122,
]);

export const isPrintableChar = (cp: number): boolean =>
  cp === 0x0a || (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WIN_ANSI_EXTRAS.has(cp);

const isPrintable = (s: string): boolean => {
  for (const ch of s) if (!isPrintableChar(ch.codePointAt(0)!)) return false;
  return true;
};

/** The first free-text field the PDF font cannot print, as a body path (`medicines.0.name`), or null. */
export const findUnprintableText = (input: {
  chiefComplaint: string;
  comorbidities: string[];
  advice: string;
  medicines: TMedicine[];
}): { path: string } | null => {
  if (!isPrintable(input.chiefComplaint)) return { path: 'chiefComplaint' };
  const c = input.comorbidities.findIndex((s) => !isPrintable(s));
  if (c >= 0) return { path: `comorbidities.${c}` };
  for (let i = 0; i < input.medicines.length; i++) {
    for (const f of ['name', 'dosage', 'frequency', 'duration', 'instructions'] as const) {
      if (!isPrintable(input.medicines[i][f] ?? '')) return { path: `medicines.${i}.${f}` };
    }
  }
  if (!isPrintable(input.advice)) return { path: 'advice' };
  return null;
};

export const CALL_ENDED_EARLY_LINE =
  'Note: this consultation ended early because the patient\'s wallet balance ran out.';

/**
 * A LEGACY signature path (/uploads/profile/x.png under public/, before signatures moved to
 * private storage). Only files inside public/ are read (no path traversal). The service reads
 * current signatures through doctorDocumentService.loadBytes, which falls back to this.
 */
export const loadSignatureImage = (signaturePath: string | undefined | null): Buffer | null =>
  signaturePath ? readLegacyPublicFile(signaturePath) : null;

export const renderPrescriptionPdf = (data: PrescriptionPdfData): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    // compress:false keeps the text streams readable, which also makes the content verifiable.
    const doc = new PDFDocument({ size: 'A4', margin: 50, compress: false, info: { Title: 'Prescription', Author: 'DoctorDost' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const d = data.doctor;
    doc.fontSize(20).text('DoctorDost', { align: 'left' });
    doc.fontSize(10).fillColor('#555555').text('Online consultation prescription').fillColor('#000000');
    doc.moveDown(0.5).moveTo(50, doc.y).lineTo(545, doc.y).stroke().moveDown(0.5);

    doc.fontSize(12).text(`Dr. ${d.name}`, { continued: false });
    if (d.qualification) doc.fontSize(10).text(d.qualification);
    doc.fontSize(10).text(`Registration No: ${d.registrationNumber}${d.medicalCouncil ? ` (${d.medicalCouncil})` : ''}`);
    doc.moveDown(0.5);

    doc.fontSize(10).text(`Date: ${data.submittedAt.toISOString().slice(0, 10)}`);
    doc.text(`Reference: ${data.callId}`);
    const ageGender = [data.patient.ageYears != null ? `${data.patient.ageYears} yrs` : '', data.patient.gender || ''].filter(Boolean).join(', ');
    doc.text(`Patient: ${data.patient.name || 'Patient'}${ageGender ? ` (${ageGender})` : ''}`);
    doc.moveDown();

    if (data.callEndedEarly) {
      doc.fontSize(10).fillColor('#9a3412').text(CALL_ENDED_EARLY_LINE).fillColor('#000000').moveDown();
    }

    const section = (title: string, body: string) => {
      if (!body) return;
      doc.fontSize(11).text(title, { underline: true }).moveDown(0.2);
      doc.fontSize(10).text(body).moveDown();
    };
    section('Chief complaint', data.chiefComplaint);
    section('Comorbidities', data.comorbidities.join(', '));

    if (data.medicines.length) {
      doc.fontSize(11).text('Medicines', { underline: true }).moveDown(0.2);
      data.medicines.forEach((m, i) => {
        doc.fontSize(10).text(`${i + 1}. ${m.name}`, { continued: false });
        const line = [m.dosage, m.frequency, m.duration].filter(Boolean).join(' | ');
        if (line) doc.fontSize(9).fillColor('#444444').text(`   ${line}`).fillColor('#000000');
        if (m.instructions) doc.fontSize(9).fillColor('#444444').text(`   ${m.instructions}`).fillColor('#000000');
      });
      doc.moveDown();
    }
    section('Advice', data.advice);

    doc.moveDown();
    if (data.signature) {
      try {
        doc.image(data.signature, { fit: [140, 60] });
      } catch {
        // an unreadable image must not stop the prescription being issued
        doc.fontSize(9).text('(signature image unavailable)');
      }
    }
    doc.fontSize(10).text(`Dr. ${d.name}`);
    doc.fontSize(8).fillColor('#666666').text('Generated electronically by DoctorDost.');
    doc.end();
  });
