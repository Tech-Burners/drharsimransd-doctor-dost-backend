// Renders the prescription PDF. Pure apart from reading the (optional) signature image: no
// network, no database. The doctor's registration number is legally required and is always
// printed. When the call ended early (the patient's wallet ran out) a line says so; the SERVER
// decides that from Call.endReason, the doctor never types it.
import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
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

export const CALL_ENDED_EARLY_LINE =
  'Note: this consultation ended early because the patient\'s wallet balance ran out.';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');

/**
 * The doctor's signature image is stored as a path like /uploads/profile/x.png under public/.
 * Only files inside public/ are read (no path traversal). Returns null when there is none.
 */
export const loadSignatureImage = (signaturePath: string | undefined | null): Buffer | null => {
  if (!signaturePath) return null;
  try {
    const full = path.resolve(PUBLIC_DIR, signaturePath.replace(/^[/\\]+/, ''));
    if (!full.startsWith(PUBLIC_DIR + path.sep)) return null;
    return fs.existsSync(full) ? fs.readFileSync(full) : null;
  } catch {
    return null;
  }
};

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
